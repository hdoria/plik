import { INVITE_LIMITS } from './Invites'

/** A moment by a clock no one sets: how long the phone had been on (ms, asleep too), the `boot`th time it was turned on. */
export interface Moment {
  readonly at: number
  readonly boot: number
}

/** The phone's clipboard, for a link that lets someone in. What is on it is never read: only whether it is that link, and since when. */
export interface LinkClipboard {
  /** Puts it there, marked. False where this app couldn't tell it from the rest later: nothing was copied. */
  put(link: string): boolean
  /** When the link there was copied, and now. null when what is there is anything else, or the system doesn't let this app look now. */
  copied(): { readonly since: Moment; readonly now: Moment } | null
  /** Empties it, if it still is the link copied then. */
  clear(since: Moment): void
}

const LASTS = INVITE_LIMITS.copiedMinutes * 60_000
/** Back on screen, how long until the system surely lets the app look at the clipboard. */
const SETTLES = 1000

/** How long the link still has (ms). None once the phone was restarted: how long it was off, no one knows. */
const left = (since: Moment, now: Moment): number => (since.boot === now.boot && since.at <= now.at ? since.at + LASTS - now.at : 0)

/**
 * A copied link that lets someone in leaves the clipboard when its time is over. The iPhone does that by itself; Android
 * lets an app look at the clipboard only while it is in use. So one whose time ended with the app away, or closed, goes
 * when the person comes back, and what they copied after it stays. (UIPasteboard's expirationDate, in Invites.swift)
 */
export class CopiedLink {
  private next: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly clipboard: LinkClipboard) {}

  /** Copies it. False when this app can't take it back: nothing may be promised of it. */
  copy(link: string): boolean {
    if (!this.clipboard.put(link)) return false
    this.look()
    return this.clipboard.copied() !== null
  }

  /** The app opened, or is in use again. */
  back(): void {
    this.look()
    setTimeout(() => this.look(), SETTLES)
  }

  private look(): void {
    clearTimeout(this.next)
    const copied = this.clipboard.copied()
    if (copied === null) return
    const wait = left(copied.since, copied.now)
    if (wait <= 0) this.clipboard.clear(copied.since)
    else this.next = setTimeout(() => this.look(), wait)
  }
}
