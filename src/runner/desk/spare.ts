// The keys that nothing is on (letters.ts), lent to characters that have none of
// their own. A program may look at what a key has long after it was pressed: the
// first ideogram stops a text program for a moment, while it looks for a font. So
// what is put on one stays there until all the others had their turn.
export const SPARE_KEYS = [
  93, 97, 103, 109, 121, 122, 123, 124, 132, 145, 146,
] as const;

export class SpareKeys {
  // What each has, the one used longest ago first.
  private readonly has = new Map<number, string>();
  private readonly put: (key: number, code: string) => Promise<void>;

  constructor(put: (key: number, code: string) => Promise<void>) {
    this.put = put;
  }

  // The key that makes a character, now.
  async of(code: string): Promise<number> {
    const had = [...this.has].find(([, one]) => one === code)?.[0];
    const key =
      had ??
      SPARE_KEYS.find((one) => !this.has.has(one)) ??
      [...this.has.keys()][0] ??
      SPARE_KEYS[0];
    this.has.delete(key);
    if (had === undefined) {
      await this.put(key, code);
    }
    this.has.set(key, code);
    return key;
  }
}
