// The letters and signs the screen's keyboard has beyond those of an American
// one. Left to the hands, one that no key has is put on a spare key, pressed, and
// taken off again: a program that is a little late finds the key empty, and the
// letter is lost. These have a key of their own, so nothing has to change. What
// isn't here is lent one (spare.ts).

const range = (first: number, last: number): string[] =>
  Array.from({ length: last - first + 1 }, (_none, n) =>
    String.fromCodePoint(first + n)
  );

// Western Europe's (no soft hyphen, which nobody types), Central Europe's and
// Turkey's, and what text programs write by themselves.
export const LETTERS: readonly string[] = [
  ...range(0xa1, 0xac),
  ...range(0xae, 0xff),
  ...range(0x1_00, 0x1_7f),
  ..."‘ ’ “ ” „ – — … • € ™".split(" "),
];

const numbered = (name: string, first: number, last: number): string[] =>
  Array.from({ length: last - first + 1 }, (_none, n) => `${name}${first + n}`);

// The names of the keys no keyboard on a desk has, two letters each: the second
// with shift. None of them may be one that is lent (spare.ts), such as CUT and
// HELP, which are 145 and 146.
const SPARE = [
  ...numbered("I", 147, 190),
  ...numbered("I", 208, 255),
  ...numbered("FK", 13, 24),
  ..."I120 I126 I128 I129 STOP AGAI PROP UNDO FRNT COPY OPEN PAST FIND".split(
    " "
  ),
];

export const codeOf = (character: string): string =>
  `U${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;

// A character of a text, or undefined when no key makes it.
export const keyOf = (character: string): string | undefined =>
  /[\p{Cc}\p{Cs}\p{Co}\p{Cn}]/u.test(character)
    ? { "\n": "Return", "\t": "Tab" }[character]
    : codeOf(character);

const OWN = new Set(LETTERS);

// Whether it can be typed as quickly as the hands go. What is lent a key can't:
// the key goes to another one later. Nor can what ends a line: LibreOffice sets
// that aside, and goes on with the letters that already wait.
export const isQuick = (character: string): boolean =>
  /^[\t\u{20}-\u{7E}]$/u.test(character) || OWN.has(character);

// The keyboard, in xkbcomp's words.
export function keyboard(): string {
  if (LETTERS.length > SPARE.length * 2) {
    throw new Error("More letters than keys");
  }
  const keys = Array.from(
    { length: Math.ceil(LETTERS.length / 2) },
    (_none, n) => LETTERS.slice(n * 2, n * 2 + 2).map(codeOf)
  );
  return `xkb_keymap {
  xkb_keycodes { include "evdev+aliases(qwerty)" };
  xkb_types { include "complete" };
  xkb_compat { include "complete" };
  xkb_symbols {
    include "pc+us"
${keys.map((two, n) => `    key <${SPARE[n]}> { type = "TWO_LEVEL", [ ${two.join(", ")} ] };`).join("\n")}
  };
};
`;
}
