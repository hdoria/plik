// What is on the desktop, in words (docs/adr/0021), for an agent that sees no
// picture. The box makes it (sight.ts), and whoever gets it checks it again
// (lookOf): a program that a file took over can say anything of its windows.
import { isRecord } from "../protocol.ts";
import { SIZE } from "./picture.ts";
import type { Place } from "./windows.ts";

export const LOOK_LIMITS = {
  items: 900,
  // Characters of a name or a title, of one text, and of all of them.
  name: 200,
  text: 4000,
  texts: 24_000,
  // Bytes, as it is sent.
  size: 512 * 1024,
  // Those that aren't in front.
  windows: 20,
} as const;

// All that an item may be, whatever a program calls it.
export const KINDS = [
  "button",
  "cell",
  "check box",
  "column",
  "combo box",
  "document",
  "field",
  "heading",
  "image",
  "label",
  "link",
  "list item",
  "menu",
  "menu item",
  "paragraph",
  "password",
  "radio button",
  "slider",
  "spin box",
  "tab",
  "table",
  "text",
  "toggle",
] as const;
export type Kind = (typeof KINDS)[number];

// What may be said of one, besides.
export const MARKS = [
  // Not all of its text is here.
  "cut",
  "focused",
  // More than one line may be written in it.
  "lines",
  "off",
  // Ticked, or pressed in.
  "on",
  "selected",
  "writable",
] as const;
export type Mark = (typeof MARKS)[number];

export const PROGRAMS_HERE = [
  "files",
  "images",
  "office",
  "pdf",
  "text",
] as const;
export type ProgramName = (typeof PROGRAMS_HERE)[number];

export interface Titled {
  program: ProgramName;
  title: string;
}

// Which one of them it is.
export interface Spot {
  at: Place;
  kind: Kind;
  name: string;
  // In a menu or a list over the window, and not in the window itself.
  over: boolean;
}

export interface Item extends Spot {
  is: Mark[];
  text: string;
}

export interface Look {
  // Undefined: no window is open, or it is put away.
  front: Titled | undefined;
  items: Item[];
  // Whether no item was left out. One whose text isn't all here says so itself.
  whole: boolean;
  windows: Titled[];
}

// Whether there is a password field in what was read, and whether the keyboard is
// in it. An item doesn't say it all: one that is out of view isn't among them.
export const SECRETS = ["focused", "none", "there"] as const;
export type Secret = (typeof SECRETS)[number];

// In place of what a password field has, however much that is.
export const HIDDEN = "(hidden)";

const isText = (v: unknown, most: number): v is string =>
  typeof v === "string" && v.length <= most;

const isUpTo = (v: unknown, most: number): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= most;

const placeOf = (v: unknown): Place | undefined => {
  if (!isRecord(v)) {
    return undefined;
  }
  const { height, width, x, y } = v;
  return isUpTo(x, SIZE.width) &&
    isUpTo(y, SIZE.height) &&
    isUpTo(width, SIZE.width - x) &&
    isUpTo(height, SIZE.height - y)
    ? { height, width, x, y }
    : undefined;
};

export const titledOf = (v: unknown): Titled | undefined => {
  const { program, title } = isRecord(v) ? v : {};
  const known = PROGRAMS_HERE.find((one) => one === program);
  return known !== undefined && isText(title, LOOK_LIMITS.name)
    ? { program: known, title }
    : undefined;
};

export const spotOf = (v: unknown): Spot | undefined => {
  const { at: place, kind: of, name, over } = isRecord(v) ? v : {};
  const at = placeOf(place);
  const kind = KINDS.find((one) => one === of);
  return at !== undefined &&
    kind !== undefined &&
    typeof over === "boolean" &&
    isText(name, LOOK_LIMITS.name)
    ? { at, kind, name, over }
    : undefined;
};

const itemOf = (v: unknown): Item | undefined => {
  const { is, text } = isRecord(v) ? v : {};
  const spot = spotOf(v);
  if (spot === undefined || !Array.isArray(is)) {
    return undefined;
  }
  const marks = MARKS.filter((one) => is.includes(one));
  return marks.length === is.length &&
    isText(text, LOOK_LIMITS.text) &&
    (spot.kind !== "password" || text === HIDDEN)
    ? { ...spot, is: marks, text }
    : undefined;
};

const allOf = <T>(
  v: unknown,
  most: number,
  of: (one: unknown) => T | undefined
): T[] | undefined => {
  if (!Array.isArray(v) || v.length > most) {
    return undefined;
  }
  const all = v.map((one: unknown) => of(one));
  const known = all.filter((one) => one !== undefined);
  return known.length === all.length ? known : undefined;
};

// Undefined: not one.
export const lookOf = (v: unknown): Look | undefined => {
  if (!isRecord(v) || typeof v.whole !== "boolean") {
    return undefined;
  }
  const front = titledOf(v.front);
  const items = allOf(v.items, LOOK_LIMITS.items, itemOf);
  const windows = allOf(v.windows, LOOK_LIMITS.windows, titledOf);
  return items !== undefined &&
    windows !== undefined &&
    (front !== undefined || v.front === undefined) &&
    items.reduce((sum, { text }) => sum + text.length, 0) <= LOOK_LIMITS.texts
    ? { front, items, whole: v.whole, windows }
    : undefined;
};
