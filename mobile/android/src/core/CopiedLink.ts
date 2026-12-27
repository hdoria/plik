import { INVITE_LIMITS } from './Invites'

/** The phone's clipboard, for a link that lets someone in. What is on it is never read: only whether it is that link, and since when. */
export interface LinkClipboard {
  /** Puts it there, marked. False where this app couldn't tell it from the rest later: nothing was copied. */
  put(link: string): boolean
  /** When the link there was copied (ms). null when what is there is anything else, or the system doesn't let this app look now. */
  since(): number | null
  /** Empties it, if it still is the link copied then. */
  clear(since: number): void
}

const LASTS = INVITE_LIMITS.copiedMinutes * 60_000
/** Back on screen, how long until the system surely lets the app look at the clipboard. */
const SETTLES = 1000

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
    return this.clipboard.since() !== null
  }

  /** The app opened, or is in use again. */
  back(): void {
    this.look()
    setTimeout(() => this.look(), SETTLES)
  }

  private look(): void {
    clearTimeout(this.next)
    const since = this.clipboard.since()
    if (since === null) return
    const left = since + LASTS - Date.now()
    if (left <= 0) this.clipboard.clear(since)
    else this.next = setTimeout(() => this.look(), Math.min(left, LASTS)) // more than that: the phone's clock went back
  }
}
