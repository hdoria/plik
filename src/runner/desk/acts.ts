// What a hand may do on the desktop, as it is asked on the line "hands"
// (docs/adr/0021), and the same in xdotool's words. Only numbers and names from
// here reach it: a text goes as the number of each of its characters.
import { isRecord, isTurn } from "../protocol.ts";
import { codeOf, isQuick } from "./letters.ts";
import { SIZE } from "./picture.ts";

const BUTTONS = { left: 1, middle: 2, right: 3 } as const;
type Button = keyof typeof BUTTONS;
const UP = 4;
const DOWN = 5;

export const ACT_LIMITS = {
  clicks: 3,
  scroll: 30,
  // Of a text, those that take longer (SLOW_KEY): whoever asks waits for all of
  // it.
  slow: 500,
  text: 2000,
} as const;

const KEYS: ReadonlyMap<string, string> = new Map([
  ["arrowdown", "Down"],
  ["arrowleft", "Left"],
  ["arrowright", "Right"],
  ["arrowup", "Up"],
  ["backspace", "BackSpace"],
  ["delete", "Delete"],
  ["end", "End"],
  ["enter", "Return"],
  ["escape", "Escape"],
  ["home", "Home"],
  ["insert", "Insert"],
  ["pagedown", "Next"],
  ["pageup", "Prior"],
  ["space", "space"],
  ["tab", "Tab"],
  ...Array.from({ length: 12 }, (_none, n): [string, string] => [
    `f${n + 1}`,
    `F${n + 1}`,
  ]),
]);
const HELD = ["alt", "ctrl", "shift"] as const;
type HeldKey = (typeof HELD)[number];

interface Place {
  x: number;
  y: number;
}

export type Act =
  | (Place & { do: "click"; button: Button; times: number })
  | (Place & { do: "move" })
  | (Place & { do: "press" | "release"; button: Button })
  | (Place & { do: "scroll"; down: number })
  // One key, with what is held down meanwhile.
  | { do: "key"; key: string; with: HeldKey[] }
  | { do: "type"; text: string };

export interface Asking {
  act: Act;
  turn: number;
}

const isShare = (v: unknown): v is number =>
  typeof v === "number" && v >= 0 && v <= 1;

const isWhole = (v: unknown, least: number, most: number): v is number =>
  Number.isSafeInteger(v) && Number(v) >= least && Number(v) <= most;

const buttonOf = (v: unknown): Button | undefined =>
  (["left", "middle", "right"] as const).find((one) => one === v);

// What a text goes on with after a line or a column.
const ENDS: ReadonlyMap<string, string> = new Map([
  ["\n", "Return"],
  ["\t", "Tab"],
]);

// A character of a text, or undefined when no key makes it.
const keyOf = (character: string): string | undefined =>
  /[\p{Cc}\p{Cs}\p{Co}\p{Cn}]/u.test(character)
    ? ENDS.get(character)
    : codeOf(character);

const keyAct = (v: Record<string, unknown>): Act | undefined => {
  const { key, with: held = [] } = v;
  if (typeof key !== "string" || !Array.isArray(held)) {
    return undefined;
  }
  const known = HELD.filter((one) => held.includes(one));
  const named = KEYS.has(key) || /^[\u{21}-\u{7E}]$/u.test(key);
  return named && known.length === held.length
    ? { do: "key", key, with: known }
    : undefined;
};

const typeAct = ({ text }: Record<string, unknown>): Act | undefined =>
  typeof text === "string" &&
  text !== "" &&
  text.length <= ACT_LIMITS.text &&
  Array.from(text, isQuick).filter((one) => !one).length <= ACT_LIMITS.slow &&
  !Array.from(text, keyOf).includes(undefined)
    ? { do: "type", text }
    : undefined;

const placedAct = (v: Record<string, unknown>): Act | undefined => {
  const { button = "left", do: does, down, times = 1, x, y } = v;
  if (!isShare(x) || !isShare(y)) {
    return undefined;
  }
  if (does === "move") {
    return { do: does, x, y };
  }
  if (does === "scroll") {
    return isWhole(down, -ACT_LIMITS.scroll, ACT_LIMITS.scroll) && down !== 0
      ? { do: does, down, x, y }
      : undefined;
  }
  const which = buttonOf(button);
  if (which === undefined) {
    return undefined;
  }
  if (does === "press" || does === "release") {
    return { button: which, do: does, x, y };
  }
  return does === "click" && isWhole(times, 1, ACT_LIMITS.clicks)
    ? { button: which, do: does, times, x, y }
    : undefined;
};

const actOf = (v: Record<string, unknown>): Act | undefined => {
  if (v.do === "key") {
    return keyAct(v);
  }
  return v.do === "type" ? typeAct(v) : placedAct(v);
};

// Undefined: not something a hand may do.
export function askingOf(v: unknown): Asking | undefined {
  const act = isRecord(v) ? actOf(v) : undefined;
  return isRecord(v) && isTurn(v.turn) && act !== undefined
    ? { act, turn: v.turn }
    : undefined;
}

const dot = (share: number, size: number): number =>
  Math.min(Math.round(share * size), size - 1);

const toPlace = ({ x, y }: Place): string =>
  `mousemove ${dot(x, SIZE.width)} ${dot(y, SIZE.height)}`;

// Let go one by one, a few milliseconds apart: a program may miss a key that
// comes and goes at once.
const KEY = "key --delay 4";
// One that isn't quick (letters.ts).
const SLOW_KEY = "key --delay 60";
const CLICK = "click --delay 60 --repeat";
// Of a text at a time, so that whoever loses the turn stops soon.
const PART = 25;

// What is done next: something in the hands' words, or a character that no key
// has, which is lent one first (spare.ts).
export type Step = string | { rare: string };

export const rareWord = (key: number): string => `${SLOW_KEY} ${key}`;

const wordOf = (act: Exclude<Act, { do: "type" }>): string => {
  if (act.do === "key") {
    const key = KEYS.get(act.key) ?? codeOf(act.key);
    return `${KEY} ${[...act.with, key].join("+")}`;
  }
  const place = toPlace(act);
  if (act.do === "move") {
    return place;
  }
  if (act.do === "scroll") {
    const { down } = act;
    return `${place} click --delay 8 --repeat ${Math.abs(down)} ${down > 0 ? DOWN : UP}`;
  }
  const button = BUTTONS[act.button];
  if (act.do === "click") {
    return `${place} ${CLICK} ${act.times} ${button}`;
  }
  return `${place} ${act.do === "press" ? "mousedown" : "mouseup"} ${button}`;
};

// How a character of a text is typed. Nothing: it has to be lent a key.
const wordFor = (character: string): string | undefined => {
  if (isQuick(character)) {
    return KEY;
  }
  return ENDS.has(character) ? SLOW_KEY : undefined;
};

// One after the other.
export function stepsOf(act: Act): Step[] {
  if (act.do !== "type") {
    return [wordOf(act)];
  }
  const parts: { keys: string[]; word: string | undefined }[] = [];
  for (const character of act.text) {
    const key = keyOf(character) ?? "";
    const word = wordFor(character);
    const last = parts.at(-1);
    if (word !== undefined && last?.word === word && last.keys.length < PART) {
      last.keys.push(key);
    } else {
      parts.push({ keys: [key], word });
    }
  }
  return parts.map(({ keys, word }) =>
    word === undefined ? { rare: keys.join("") } : [word, ...keys].join(" ")
  );
}

// The buttons, and what a key is pressed with, which stays down when the hands
// are ended in the middle of it.
export const LET_GO = [
  ...Object.values(BUTTONS).map((button) => `mouseup ${button}`),
  ...HELD.map((key) => `keyup ${key}`),
].join(" ");
