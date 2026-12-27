/**
 * What was brought of the files on the screens, by path, while the app runs. Only of the ones there now: a file that
 * goes, with its conversation or without it, leaves nothing here, nor does one that ends coming after that.
 */
export class KeptFiles<T> {
  private readonly kept = new Map<string, T>()
  private here: ReadonlySet<string> = new Set()
  private used = 0

  /** With a `most`, the ones used last are what stays within it, each by its `weight`. */
  constructor(private readonly most = Number.POSITIVE_INFINITY, private readonly weight: (value: T) => number = () => 0) {}

  /** The files there are now. */
  only(paths: Iterable<string>): void {
    this.here = new Set(paths)
    for (const path of [...this.kept.keys()]) if (!this.here.has(path)) this.drop(path)
  }

  get(path: string): T | null {
    const value = this.kept.get(path)
    if (value === undefined) return null
    this.kept.delete(path)
    this.kept.set(path, value)
    return value
  }

  put(path: string, value: T): void {
    this.drop(path)
    if (!this.here.has(path)) return
    this.kept.set(path, value)
    this.used += this.weight(value)
    for (const other of [...this.kept.keys()]) {
      if (this.used <= this.most || other === path) break
      this.drop(other)
    }
  }

  private drop(path: string): void {
    const value = this.kept.get(path)
    if (value === undefined) return
    this.kept.delete(path)
    this.used -= this.weight(value)
  }
}
