/** How long a card stays as it is before it takes a decision, in milliseconds. */
export const SETTLING = 600

/**
 * Whether a card has been where it is long enough to be the one a tap was meant for. When one is decided the next takes
 * its place at once, and a second quick tap would decide it unread.
 */
export class Standing {
  private among: string | null = null
  private since = 0

  /** It is on screen now, with these around it: any other than before may have moved it. */
  seen(among: string, now: number): void {
    if (among === this.among) return
    this.among = among
    this.since = now
  }

  /** `place`: where it is on screen, when something else than the ones around it moves it. The tap is for both or for none. */
  takes(now: number, place?: Standing): boolean {
    return this.among !== null && now - this.since >= SETTLING && place?.takes(now) !== false
  }
}

/**
 * When the finger of a tap went down. The app may be busy and get to the tap much later, with the card already there
 * long enough: what counts is what was on screen under the finger. The iPhone's app has none of this: it counts from when it
 * handles the tap.
 */
export class Finger {
  private since: number | null = null

  down(at: number): void {
    this.since = at
  }

  up(): void {
    this.since = null
  }

  /** `now` with no finger down (a screen reader, a keyboard), or with a time that is not of this clock. */
  tapped(now: number): number {
    return this.since !== null && this.since <= now ? this.since : now
  }
}
