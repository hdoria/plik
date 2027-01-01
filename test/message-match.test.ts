// What PostgreSQL is asked of a message search, tried here on JavaScript's own regular expressions, which read these
// patterns alike. test/postgres-message-search-reading.test.ts tries them on PostgreSQL.
import { describe, expect, it } from "vitest";

import { mayContain } from "../src/core/postgres/message-match";
import { foldText } from "../src/shared/fold-text";

const patterns = new Map<string, RegExp>();
function matches(text: string, words: string): boolean {
  const pattern = mayContain(words);
  let one = patterns.get(pattern);
  if (one === undefined) {
    one = new RegExp(
      pattern.replaceAll(String.raw`\U0010FFFF`, String.raw`\u{10FFFF}`),
      "u"
    );
    patterns.set(pattern, one);
  }
  return one.test(text);
}

describe("what a message may contain", () => {
  it("never leaves out a character that folds to what is searched for", () => {
    const missed: string[] = [];
    for (let code = 1; code <= 0x10_ff_ff; code += 1) {
      const character = String.fromCodePoint(code);
      const folded = foldText(character);
      const half = code >= 0xd8_00 && code <= 0xdf_ff;
      if (
        !half &&
        !(
          matches(character, folded) && matches(`x${character}y`, `x${folded}y`)
        )
      ) {
        missed.push(code.toString(16));
      }
    }
    expect(missed).toStrictEqual([]);
  }, 60_000);

  it.each([
    ["O relatório saiu", "RELATORIO", true],
    ["O relato\u0301rio saiu", "relatório", true],
    ["Işık açıldı", "isık", true],
    ["Işık açıldı", "isik", false],
    ["O relatorio saiu", "relatorios", false],
    ["O relato rio saiu", "relatorio", false],
  ])("of %j, %j: %s", (text, words, found) => {
    expect(matches(text, words)).toBe(found);
  });

  it.each([".*", "a|b", "(?!", "[^x]", String.raw`\d`, "***:", "a{9}", "^$"])(
    "reads no syntax in %j",
    (words) => {
      expect(matches("any text", words)).toBeFalsy();
      expect(matches(`1 ${words} 2`, words)).toBeTruthy();
    }
  );

  it("writes every letter by its number", () => {
    expect(mayContain("9+")).toBe(
      String.raw`[\u0039\u0180-\U0010FFFF][\u0180-\U0010FFFF]*[\u002b\u0180-\U0010FFFF]`
    );
  });

  it("looks for no more than the start of long words", () => {
    expect(mayContain("a".repeat(200))).toBe(mayContain("a".repeat(32)));
    expect(mayContain("한".repeat(200))).toBe(mayContain("한"));
  });
});
