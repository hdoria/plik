// What the windows say of themselves (tree.ts), as an agent is told it
// (look.ts): what can be read or used and nothing of how it is laid out, each
// where it really is on the screen. Nothing of a password field leaves here.
import { cut } from "../../shared/cut.ts";
import { HIDDEN, LOOK_LIMITS } from "./look.ts";
import type { Item, Kind, Look, Mark, Spot, Titled } from "./look.ts";
import { SIZE } from "./picture.ts";
import { isIn, ROLE } from "./tree.ts";
import type { Node } from "./tree.ts";
import type { Place } from "./windows.ts";

// By the numbers the bus has for them. The rest only holds others.
const KIND_OF: ReadonlyMap<number, Kind> = new Map<number, Kind>([
  [7, "check box"],
  [8, "menu item"],
  [10, "column"],
  [11, "combo box"],
  [26, "image"],
  [27, "image"],
  [29, "label"],
  [32, "list item"],
  [33, "menu"],
  [35, "menu item"],
  [37, "tab"],
  [40, "password"],
  [43, "button"],
  [44, "radio button"],
  [45, "menu item"],
  [47, "cell"],
  [51, "slider"],
  [52, "spin box"],
  [55, "table"],
  [56, "cell"],
  [57, "column"],
  [58, "cell"],
  [61, "field"],
  [62, "toggle"],
  [65, "table"],
  [66, "table"],
  [73, "paragraph"],
  [76, "field"],
  [77, "field"],
  [79, "field"],
  [82, "document"],
  [83, "heading"],
  [88, "link"],
  [90, "list item"],
  [91, "list item"],
  [92, "document"],
  [93, "document"],
  [94, "document"],
  [95, "document"],
  [96, "document"],
  [105, "paragraph"],
  [116, "label"],
  [129, "button"],
]);

// What these have is said as one, by their name.
const SAID_AS_ONE: ReadonlySet<Kind> = new Set<Kind>([
  "button",
  "check box",
  "link",
  "list item",
  "menu item",
  "radio button",
  "toggle",
]);
const WORDS: ReadonlySet<Kind> = new Set<Kind>(["image", "label"]);
// Nothing to say of one with nothing in it.
const EMPTY_SAYS_NOTHING: ReadonlySet<Kind> = new Set<Kind>([
  "cell",
  "image",
  "label",
  "paragraph",
  "text",
]);
// The ones a person can use or not. The rest don't say, or say it wrong.
const USED: ReadonlySet<Kind> = new Set<Kind>([
  "button",
  "check box",
  "combo box",
  "field",
  "menu",
  "menu item",
  "password",
  "radio button",
  "slider",
  "spin box",
  "tab",
  "toggle",
]);
// What is in one of these and goes past its sides doesn't show: tables, pages
// that scroll and documents.
const SIDES = new Set([31, 49, 55, 65, 66, 68, 92, 93, 94, 95, 98]);
// A window that is only a menu or a list over the others, or a note next to the
// pointer, which nobody uses.
const NOTE = 64;
const LOOSE = new Set([41, NOTE, 69]);
export const isLoose = ({ role }: Pick<Node, "role">): boolean =>
  LOOSE.has(role);
export const isNote = ({ role }: Pick<Node, "role">): boolean => role === NOTE;

interface Shift {
  x: number;
  y: number;
}
const NONE: Shift = { x: 0, y: 0 };

interface Inside {
  // Of the nearest one that is called something, and where it is.
  called: { at: Place; name: string } | undefined;
  // Its words are said already, by what they are in.
  isSaid: boolean;
  over: boolean;
  parent: Node | undefined;
  shift: Shift;
  sides: Place;
}

const SCREEN: Place = { ...SIZE, x: 0, y: 0 };

const isSame = (a: Place, b: Place, by = 0): boolean =>
  Math.abs(a.x - b.x) <= by &&
  Math.abs(a.y - b.y) <= by &&
  Math.abs(a.width - b.width) <= by &&
  Math.abs(a.height - b.height) <= by;

const within = (at: Place, sides: Place): Place | undefined => {
  const x = Math.max(at.x, sides.x);
  const y = Math.max(at.y, sides.y);
  const width = Math.min(at.x + at.width, sides.x + sides.width) - x;
  const height = Math.min(at.y + at.height, sides.y + sides.height) - y;
  return width > 0 && height > 0 ? { height, width, x, y } : undefined;
};

// LibreOffice leaves the height of its menus out of where most of its window is.
// What draws that part is as large as what holds it, and says another place. The
// parts of the window that others draw say it right, and are again as large as
// what holds them.
const shiftOf = (node: Node, { parent, shift }: Inside): Shift => {
  const at = parent?.at;
  if (
    node.at === undefined ||
    at === undefined ||
    node.at.width !== at.width ||
    node.at.height !== at.height
  ) {
    return shift;
  }
  const off = { x: at.x - node.at.x, y: at.y - node.at.y };
  if (node.role === ROLE.root) {
    return { x: off.x + shift.x, y: off.y + shift.y };
  }
  return off.x === -shift.x && off.y === -shift.y ? NONE : shift;
};

const short = (v: string): string =>
  cut(v.trim(), LOOK_LIMITS.name).text.trim();

const marksOf = (node: Node, kind: Kind): Mark[] => {
  const writes = isIn(node, "editable");
  const marks: [Mark, boolean][] = [
    ["cut", node.cut === true && kind !== "password"],
    ["focused", isIn(node, "focused")],
    ["lines", writes && isIn(node, "lines")],
    [
      "off",
      USED.has(kind) && !(isIn(node, "enabled") && isIn(node, "sensitive")),
    ],
    ["on", isIn(node, "checked") || isIn(node, "pressed")],
    ["selected", isIn(node, "selected")],
    ["writable", writes],
  ];
  return marks.filter(([, is]) => is).map(([mark]) => mark);
};

const kindOf = (node: Node): Kind | undefined => {
  const kind = KIND_OF.get(node.role);
  return kind === "field" && !isIn(node, "editable") ? "text" : kind;
};

// The words inside, for what has none of its own.
const wordsIn = (node: Node): string =>
  node.kids
    .map((kid) => {
      const kind = kindOf(kid);
      return kind !== undefined && WORDS.has(kind)
        ? kid.name || (kid.text ?? "")
        : wordsIn(kid);
    })
    .filter((one) => one !== "")
    .join(" ");

const nameOf = (node: Node, kind: Kind, inside: Inside, at: Place): string => {
  if (node.name.trim() !== "") {
    return node.name;
  }
  if (SAID_AS_ONE.has(kind)) {
    const words = wordsIn(node);
    if (words !== "") {
      return words;
    }
  }
  const { called, parent } = inside;
  // The arrow of a list that can be written in is what has its name.
  const beside =
    parent?.role === ROLE.combo
      ? parent.kids.find(({ name, role }) => role === ROLE.combo && name !== "")
      : undefined;
  if (beside !== undefined) {
    return beside.name;
  }
  return called !== undefined && isSame(called.at, at) ? called.name : "";
};

const isLeftOut = (
  node: Node,
  kind: Kind,
  { isSaid, parent }: Inside
): boolean => {
  // What shows a password isn't for an agent to press.
  const shows =
    (kind === "toggle" || kind === "check box") &&
    parent?.kids.some(({ role }) => role === ROLE.password) === true;
  // Its two parts are said, and each has its name.
  const isBoth =
    kind === "combo box" && node.kids.some(({ role }) => role === ROLE.combo);
  return shows || isBoth || (isSaid && WORDS.has(kind));
};

class Sight {
  readonly items: Item[] = [];
  isCut = false;
  private left: number = LOOK_LIMITS.texts;

  see(node: Node, inside: Inside): void {
    // One with no height or width is there for something else than to be seen.
    if (node.at?.width === 0 || node.at?.height === 0) {
      return;
    }
    const shift = shiftOf(node, inside);
    const at = node.at && {
      ...node.at,
      x: node.at.x + shift.x,
      y: node.at.y + shift.y,
    };
    const kind = kindOf(node);
    if (at !== undefined && kind !== undefined) {
      this.says(node, kind, at, inside);
    }
    for (const kid of node.kids) {
      this.see(kid, {
        called:
          at !== undefined && node.name.trim() !== ""
            ? { at, name: node.name }
            : inside.called,
        isSaid: inside.isSaid || (kind !== undefined && SAID_AS_ONE.has(kind)),
        over: inside.over || node.role === ROLE.menu,
        parent: node,
        shift,
        sides:
          at !== undefined && SIDES.has(node.role)
            ? (within(at, inside.sides) ?? inside.sides)
            : inside.sides,
      });
    }
  }

  private says(node: Node, kind: Kind, place: Place, inside: Inside): void {
    const at = within(place, inside.sides);
    if (at === undefined || isLeftOut(node, kind, inside)) {
      return;
    }
    const called = nameOf(node, kind, inside, place);
    const isWords = WORDS.has(kind) || kind === "paragraph";
    const name = isWords ? "" : short(called);
    const marks = marksOf(node, kind);
    const own = node.text ?? "";
    const all = isWords && own === "" ? called : own;
    // The name of a cell of a sheet is only where it is, and it is said empty when
    // that is where one is. Elsewhere the name is what the cell has.
    if (
      all.trim() === "" &&
      EMPTY_SAYS_NOTHING.has(kind) &&
      ((name === "" && kind !== "paragraph") ||
        !(marks.includes("focused") || node.text === undefined))
    ) {
      return;
    }
    if (this.items.length === LOOK_LIMITS.items) {
      this.isCut = true;
      return;
    }
    const text = kind === "password" ? HIDDEN : this.takes(all, marks);
    this.items.push({ at, is: marks, kind, name, over: inside.over, text });
  }

  private takes(all: string, marks: Mark[]): string {
    const { text } = cut(all, Math.min(LOOK_LIMITS.text, this.left));
    this.left -= text.length;
    if (text.length < all.length && !marks.includes("cut")) {
      marks.unshift("cut");
    }
    return text;
  }
}

export interface Seen {
  front: Titled | undefined;
  isCut: boolean;
  // The window that is used, and what is over it.
  parts: readonly Node[];
  windows: readonly Titled[];
}

export const titled = (
  { name }: Pick<Node, "name">,
  program: Titled["program"]
): Titled => ({ program, title: short(name) });

export const lookFrom = ({ front, isCut, parts, windows }: Seen): Look => {
  const sight = new Sight();
  for (const part of parts) {
    sight.see(part, {
      called: undefined,
      isSaid: false,
      over: isLoose(part),
      parent: undefined,
      shift: NONE,
      sides: SCREEN,
    });
  }
  return {
    front,
    items: sight.items,
    whole: !isCut && !sight.isCut && windows.length <= LOOK_LIMITS.windows,
    windows: windows.slice(0, LOOK_LIMITS.windows),
  };
};

// A program may draw it again a little further.
const NEAR = 3;

export const isNear = (a: { at: Place }, b: { at: Place }): boolean =>
  isSame(a.at, b.at, NEAR);

// What it is, what it is called and where. What is written in it may have changed.
export const isSameItem = (a: Spot, b: Spot): boolean =>
  a.kind === b.kind && a.name === b.name && a.over === b.over && isNear(a, b);

// The same thing in another look at the same window.
export const sameIn = (
  { front, items }: Look,
  item: Spot,
  of: Titled
): Item | undefined =>
  front?.program === of.program && front.title === of.title
    ? items.find((one) => isSameItem(one, item))
    : undefined;

// What is typed in, unless that is a password, which isn't always among the items
// (Secret in look.ts). A button that was just used may say it is, beside what
// really is. LibreOffice doesn't always say so of a document, so one with nothing
// else to type in, and no menu over it, is.
export const focusOf = ({ items, whole }: Look): Item | undefined => {
  const focused = items.filter(({ is }) => is.includes("focused"));
  return (
    focused.findLast(({ is }) => is.includes("writable")) ??
    focused.at(-1) ??
    (whole && !items.some(({ over }) => over)
      ? items.find(({ kind }) => kind === "document")
      : undefined)
  );
};
