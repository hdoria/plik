// Which messages a search may be about, as PostgreSQL tells them. The words are compared as foldText folds them
// (src/shared/fold-text.ts), without accents or case, and only JavaScript folds that way: PostgreSQL has other Unicode
// tables. So the database leaves out what surely doesn't have the words, and foldText decides on what it sends.
import { foldText } from "../../shared/fold-text";

// The letters of most languages written in Latin letters are below it, and each of them folds to one letter below it.
// From it on are the separate accents, which fold to nothing, and everything else: letters with two accents, other
// alphabets, emoji. Any of those may stand for a letter, or for none.
const OTHERS_FROM = 0x01_80;
const OTHERS = String.raw`\u0180-\U0010FFFF`;

const written = (code: number): string =>
  String.raw`\u${code.toString(16).padStart(4, "0")}`;

// What each letter is written as: "a" as a, A, á, Á, ã...
const SAME = new Map<string, string>();
for (let code = 1; code < OTHERS_FROM; code += 1) {
  const folded = foldText(String.fromCodePoint(code));
  SAME.set(folded, (SAME.get(folded) ?? "") + written(code));
}

// What tells nearly every text apart. However long the words are, PostgreSQL gets no more than this to look for.
const LETTERS = 32;

// A regular expression that every text with these words matches, and few others. Each of its characters is written by
// its number, so nothing that is searched for is read as syntax.
export function mayContain(words: string): string {
  const start = foldText(words).slice(0, LETTERS);
  const letters = start.match(/[\0-\u017F]|[^\0-\u017F]+/gu) ?? [];
  return letters
    .map((letter) => `[${SAME.get(letter) ?? ""}${OTHERS}]`)
    .join(`[${OTHERS}]*`);
}
