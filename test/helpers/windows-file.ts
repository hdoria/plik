// A text as Excel and the older Notepad save it in Portuguese: a byte for each letter, as Windows has them.
const MARKS = new Map([
  ["€", 0x80],
  ["…", 0x85],
  ["‡", 0x87],
  ["‘", 0x91],
  ["’", 0x92],
  ["“", 0x93],
  ["”", 0x94],
  ["\u2013", 0x96],
  ["\u2014", 0x97],
]);

export const windowsFile = (text: string): Buffer =>
  Buffer.concat(
    Array.from(text, (letter) => {
      const mark = MARKS.get(letter);
      return mark === undefined
        ? Buffer.from(letter, "latin1")
        : Buffer.from([mark]);
    })
  );
