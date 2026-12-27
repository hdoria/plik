// The letters of Windows, a byte for each, in which Excel saves a CSV and the
// older Notepad a text. The one rule of when a file is in them, for Documentos
// and the wiki's sources (postgres/documents-rules.ts), on the server, and for
// the program that opens files apart from it (wiki-extract.ts).
import { isUtf8 } from "node:buffer";

// Read as the Turkish ones, the same as the Western ones but for a few, such
// as the Icelandic ð and þ.
export const WINDOWS_LETTERS = "windows-1254";

const BROKEN = 0xff_fd;

// From À on every byte is a letter but × and ÷. Ø is also the sign of a
// diameter, in a table with few letters.
const SIGNS = new Set([0xd7, 0xd8, 0xf7, 0xf8]);

// Signs that nobody writes between two letters, or before a small one. They
// are some of the accented letters of DOS and of the older Macintosh, in which
// Excel also saves a CSV: the ç of preço, the ã of São.
const OTHER_LETTERS = /\p{L}(?:[€‚ƒ„†‡ˆ‰‹¡¢£¤¥]\p{L}|Æ\p{Ll})/u;

// The text of a file in these letters. Undefined when it is in UTF-8, or was
// before something broke it: it has the mark of UTF-8 at its start, or at least
// as many of its letters beyond the plain ones are whole in UTF-8 as are
// broken. One whole letter among many broken ones is not enough: an É and the
// quote after it are also a letter of UTF-8.
export function windowsText(data: Uint8Array): string | undefined {
  if (isUtf8(data)) {
    return undefined;
  }
  const read = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data);
  if (read.startsWith("\uFEFF")) {
    return undefined;
  }
  let broken = 0;
  let whole = 0;
  for (let at = 0; at < read.length; at += 1) {
    const letter = read.codePointAt(at) ?? 0;
    if (letter === BROKEN) {
      broken += 1;
    } else if (letter > 0x7f) {
      whole += 1;
    }
  }
  return broken > whole
    ? new TextDecoder(WINDOWS_LETTERS).decode(data)
    : undefined;
}

// Whether a file is a text in these letters, and not a picture or a program
// with the name of one. A text has no control characters but tabs, new lines
// and page breaks, which is also how a byte with no letter in Windows reads.
// Its accented letters are no more than its plain ones, as they would be in
// another alphabet with a byte for each letter. One with little of another
// alphabet, or with none of the signs above, can't be told apart, and is taken.
export function isWindowsText(data: Uint8Array): boolean {
  const text = windowsText(data);
  if (
    text === undefined ||
    /[^\P{Cc}\t\n\f\r]/u.test(text) ||
    OTHER_LETTERS.test(text)
  ) {
    return false;
  }
  let accented = 0;
  let plain = 0;
  for (const byte of data) {
    if (byte >= 0xc0 && !SIGNS.has(byte)) {
      accented += 1;
    } else if (
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a)
    ) {
      plain += 1;
    }
  }
  return accented <= plain;
}
