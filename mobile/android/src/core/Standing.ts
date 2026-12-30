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
 * What was over something: a menu, a sheet or a question, or a whole screen. It may be gone at the first tap on it, or by
 * itself, and the next tap falls on what was under it, which neither moved nor came up.
 */
export class Cover {
  private gone = -Infinity
  private bottom = Infinity
  /** Since when it is over the whole screen; null once it left. */
  private over: number | null = null

  /** `bottom`: how far down the screen it went, when it covered only the top. */
  left(now: number, bottom = Infinity): void {
    this.gone = now
    this.bottom = bottom
    this.over = null
  }

  /**
   * It is over the whole screen from now until it says that it left. The first tap heard before that was not meant for this,
   * but one from after it came says that nothing is over it any more, whether or not the word that it left ever comes.
   */
  came(now: number): void {
    this.over = now
  }

  /**
   * Whether what was under it has been in sight long enough to be what a tap was meant for. `y`: how far down that one is;
   * null with no finger, as with a screen reader, which says what it is on wherever that is.
   */
  takes(now: number, y: number | null = null): boolean {
    if (this.over !== null) {
      if (now > this.over) this.left(now)
      return false
    }
    return now - this.gone >= SETTLING || (y ?? Infinity) > this.bottom
  }
}

/**
 * Whether a tap on Stop was meant for that reply. With one stopped another may come to its place at once, and the second
 * tap of a double one would stop that one too. Only a tap right after another Stop is held back: the list also changes by
 * itself, as when a reply begins, and whoever is in a hurry to stop it has to be heard.
 */
export class Stops {
  private last: { readonly id: string; readonly among: string; readonly at: number } | null = null

  /** `among`: the ones on screen, as `Standing` takes them. With the same ones as at the last tap, each is where it was. */
  takes(id: string, among: string, now: number): boolean {
    const { last } = this
    if (last !== null && last.id !== id && last.among !== among && now - last.at < SETTLING) return false
    this.last = { id, among, at: now }
    return true
  }
}

/**
 * When the finger of a tap went down, and how far down the screen. The app may be busy and get to the tap much later, with
 * the card already there long enough: what counts is what was on screen under the finger. The iPhone's app has none of
 * this: it counts from when it handles the tap.
 */
export class Finger {
  private since: number | null = null
  private at: number | null = null

  /** `joins`: others are down already. What the first one is on gets them all, and is pressed as the last one goes up. */
  down(at: number, joins = false, y: number | null = null): void {
    if (joins && this.since !== null) return
    this.since = at
    this.at = y
  }

  up(): void {
    this.since = null
    this.at = null
  }

  /** null with no finger down, as with a screen reader. */
  get y(): number | null {
    return this.at
  }

  /** `now` with no finger down (a screen reader, a keyboard), or with a time that is not of this clock. */
  tapped(now: number): number {
    return this.since !== null && this.since <= now ? this.since : now
  }
}
