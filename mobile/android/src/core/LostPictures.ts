import { Link } from './Link'
import { NotSaved } from './OpenFile'

// The pictures of the conversations, and the ones the network lost on their way,
// asked for again as the page does (src/renderer/src/lost-pictures.ts), with its
// waits. The iPhone has the same (LostPictures.swift), and
// test/mobile-lost-pictures.test.ts holds the three together.
//
// The ones that come on screen are asked for a few at a time. Once lost, it is one
// question at a time for all of them: what doesn't bring one makes the others wait
// too, so a conversation full of pictures asks no more than one of them would.

/** How long before each new request. After the last one, only the line coming back or the person asks. */
const WAITS_MS = [1000, 2000, 4000, 8000, 16_000]
/** How many of them go by before the person is told that it didn't come. It goes on being asked for meanwhile. */
const PATIENCE = 3
/** The ones to be asked for this soon after one that didn't come wait with it. */
const TOGETHER_MS = 1000
/**
 * How many that came on screen are on their way at once. Android sends five requests at a time to a server, and the open
 * line is one of them: a picture left behind the others would be given up on before it was sent.
 */
const AT_ONCE = 3
const NEVER = Number.POSITIVE_INFINITY

/** Why a picture didn't come (Link.fetch), in the words of a file that didn't: the same ones for the same cause. */
export function whyNot(e: unknown): NotSaved {
  if (e instanceof Link.Failure.Offline) return new NotSaved('offline')
  if (e instanceof Link.Failure.SignedOut) return new NotSaved('signedOut')
  const no = e instanceof Link.Failure.Refused && e.code !== null ? NotSaved.of(Number(e.code)) : null
  return no ?? new NotSaved('failed')
}

export interface PictureNews<P> {
  /** It came. */
  readonly onHere: (picture: P) => void
  /** It didn't come, and the person should know. Said each time. */
  readonly onMissing: () => void
}

export interface WatchedPicture {
  /** The person wants it now. */
  readonly ask: () => void
  /** It isn't on screen anymore. */
  readonly forget: () => void
  /** It came on screen. */
  readonly load: () => void
}

interface Asked<P> {
  /** Only `Link.Failure.Offline` says that asking again may bring it. */
  readonly bring: (signal: AbortSignal) => Promise<P>
  /** When to ask for it again, on `performance.now()`. */
  due: number
  /** Lets go of the first request. */
  readonly leave: AbortController
  readonly news: PictureNews<P>
  onScreen: boolean
  tries: number
}

export class LostPictures<P> {
  /** On screen, and not asked for yet, in the order they came. */
  private readonly fresh = new Set<Asked<P>>()
  private loading = 0
  private readonly lost = new Set<Asked<P>>()
  private presses = 0
  /** The one that is being asked for again. */
  private question: { readonly of: Asked<P>; readonly stop: AbortController } | null = null
  private paused = false
  private timer: ReturnType<typeof setTimeout> | undefined

  watch(bring: Asked<P>['bring'], news: PictureNews<P>): WatchedPicture {
    const picture: Asked<P> = { bring, due: NEVER, leave: new AbortController(), news, onScreen: false, tries: 0 }
    return {
      ask: () => {
        // Before all the others, and the last one pressed before the first.
        this.presses += 1
        picture.due = -this.presses
        picture.tries = Math.max(picture.tries, PATIENCE)
        picture.onScreen = true
        this.lost.add(picture)
        this.cut()
        this.plan()
      },
      forget: () => {
        picture.onScreen = false
        picture.tries = 0
        this.fresh.delete(picture)
        picture.leave.abort()
        this.lost.delete(picture)
        if (this.question?.of === picture) this.cut()
        this.plan()
      },
      load: () => {
        picture.onScreen = true
        this.fresh.add(picture)
        this.loadMore()
      },
    }
  }

  /** The app is out of sight, or this server was left: what was lost isn't asked for until `back`. */
  pause(): void {
    this.paused = true
    this.cut()
    this.plan()
  }

  /** The line is back, or the app: from the first wait again, for the ones given up on too. */
  back(): void {
    this.paused = false
    for (const picture of this.lost) {
      picture.due = 0
      picture.tries = 0
    }
    // Now, and not after one that may be lost with the network of before.
    this.cut()
    this.plan()
  }

  private cut(): void {
    this.question?.stop.abort()
    this.question = null
  }

  private loadMore(): void {
    for (const picture of this.fresh) {
      if (this.loading >= AT_ONCE) return
      this.fresh.delete(picture)
      void this.load(picture)
    }
  }

  private async load(picture: Asked<P>): Promise<void> {
    this.loading += 1
    const end = await this.bring(picture, picture.leave.signal)
    this.loading -= 1
    this.loadMore()
    // It left the screen, or the person is asking for it already.
    if (!picture.onScreen || this.lost.has(picture)) return
    if (end === 'lost') {
      this.lost.add(picture)
      this.wait(picture)
      this.plan()
    } else this.said(picture, end)
  }

  private async askAgain(picture: Asked<P>): Promise<void> {
    const question = { of: picture, stop: new AbortController() }
    this.question = question
    const end = await this.bring(picture, question.stop.signal)
    // Cut: it is asked for again, or nobody waits for it.
    if (this.question !== question) return
    this.question = null
    if (end === 'lost') this.waitTogether(picture)
    else {
      this.lost.delete(picture)
      this.said(picture, end)
    }
    this.plan()
  }

  private async bring(picture: Asked<P>, signal: AbortSignal): Promise<'lost' | 'refused' | { readonly here: P }> {
    try {
      return { here: await picture.bring(signal) }
    } catch (e) {
      return e instanceof Link.Failure.Offline ? 'lost' : 'refused'
    }
  }

  private said(picture: Asked<P>, end: 'refused' | { readonly here: P }): void {
    picture.tries = 0
    if (end === 'refused') picture.news.onMissing()
    else picture.news.onHere(end.here)
  }

  private wait(picture: Asked<P>): void {
    picture.due = performance.now() + (WAITS_MS[picture.tries] ?? NEVER)
    picture.tries += 1
    if (picture.tries > PATIENCE) picture.news.onMissing()
  }

  private waitTogether(unanswered: Asked<P>): void {
    // Behind the others next time: it may be the only one the server fails on.
    this.lost.delete(unanswered)
    this.lost.add(unanswered)
    // The same network for all: the ones about to be asked for wait too.
    const soon = performance.now() + TOGETHER_MS
    for (const picture of this.lost) if (picture.due < soon) this.wait(picture)
  }

  /** The next one, when the first of them is due. */
  private plan(): void {
    clearTimeout(this.timer)
    if (this.paused || this.question !== null) return
    let next: Asked<P> | undefined
    for (const picture of this.lost) if (picture.due < (next?.due ?? NEVER)) next = picture
    if (next === undefined) return
    const picture = next
    // Not at once: many that leave the screen together would each start the next one.
    this.timer = setTimeout(() => void this.askAgain(picture), Math.max(0, picture.due - performance.now()))
  }
}
