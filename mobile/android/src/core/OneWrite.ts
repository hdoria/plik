/** Several asks in a row become one write, a moment after the first: none waits for the others to end. */
export class OneWrite {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly write: () => void, private readonly wait = 500) {}

  soon(): void {
    this.timer ??= setTimeout(() => this.now(), this.wait)
  }

  /** The app is going: what was asked for is written before it does. */
  now(): void {
    if (this.timer === null) return
    this.drop()
    this.write()
  }

  /** Another write took its place, or there is nothing to keep any more. */
  drop(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
}
