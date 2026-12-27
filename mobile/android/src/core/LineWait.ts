/**
 * How long to wait before the next try, once a line ended (LineWait.swift). Each wait is twice the last one, up to the
 * longest, until a line lasts at least as long as that last wait: a server that takes the line only to end it again is
 * left alone, and one that fell once is not waited for because of what happened before.
 */
export class LineWait {
  /** The shortest and the longest wait, in seconds. */
  static readonly SHORTEST = 1
  static readonly LONGEST = 15

  /** The last wait; none (0) once a line lasted. */
  private last = 0

  /**
   * In seconds; 0: at once. `lasted`: how long the line was good for, since its hello, and null when it never said one.
   * `closed`: the server ended it, with no error.
   */
  after(lasted: number | null, closed: boolean): number {
    if (lasted !== null && lasted >= Math.max(this.last, LineWait.SHORTEST)) {
      this.last = 0
      if (closed) return 0
    }
    this.last = Math.min(Math.max(this.last * 2, LineWait.SHORTEST), LineWait.LONGEST)
    return this.last
  }

  /**
   * What is left of the wait, in seconds, once the person comes back to the app, or the network does. `tried`: how long
   * ago the last try began. Only this wait is cut short: the ones after it go on growing, so a server that is not there is
   * not tried from the start each time.
   */
  cutShort(tried: number): number {
    return Math.min(Math.max(LineWait.SHORTEST - tried, 0), LineWait.SHORTEST)
  }

  /** For a line opened for another reason than the end of the last one. */
  startOver(): void {
    this.last = 0
  }
}
