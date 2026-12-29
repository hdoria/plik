// Reads what the windows say of themselves on the bus (bus.ts), from one program
// down to its buttons and texts, no further than what is on the screen and never
// more than it may. What it means is in sight.ts.
import { setTimeout } from "node:timers/promises";

import type { Call, Word } from "./bus-wire.ts";
import { GONE, ITSELF } from "./bus.ts";
import type { Ask } from "./bus.ts";
import { LOOK_LIMITS } from "./look.ts";
import type { Secret } from "./look.ts";
import type { Place } from "./windows.ts";

export const TREE_LIMITS = {
  // Of a list, asked for one by one. A longer one is read where it shows.
  kids: 500,
  // For all of it.
  ms: 2000,
  nodes: 3000,
} as const;

// The numbers the bus has for what a thing is and how it is.
export const ROLE = {
  application: 75,
  combo: 11,
  label: 29,
  menu: 33,
  password: 40,
  root: 46,
  table: 55,
} as const;
export const STATE_OF = {
  active: 1,
  checked: 4,
  editable: 7,
  enabled: 8,
  focused: 12,
  iconified: 13,
  lines: 17,
  pressed: 20,
  selected: 23,
  sensitive: 24,
  showing: 25,
  visible: 30,
} as const;

export interface Node {
  // Undefined: it doesn't say, as when it only holds others.
  at?: Place;
  cut?: true;
  kids: Node[];
  name: string;
  role: number;
  states: readonly number[];
  text?: string;
}

export const isIn = (
  { states }: Pick<Node, "states">,
  state: keyof typeof STATE_OF
): boolean => {
  const at = STATE_OF[state];
  return (
    Math.floor((states[Math.floor(at / 32)] ?? 0) / 2 ** (at % 32)) % 2 === 1
  );
};

type Ref = readonly [to: string, path: string];

const A11Y = "org.a11y.atspi";
const LIST = [
  "org.a11y.atspi.Registry",
  "/org/a11y/atspi/accessible/root",
] as const;
const PROPERTIES = "org.freedesktop.DBus.Properties";
// Of the ways to say where something is: from the corner of the screen.
const ON_SCREEN: Word = ["u", 0];
// Says what this one is called.
const LABELLED_BY = 2;
// Those whose text is asked for, since their name doesn't say it.
const WITH_TEXT = new Set([
  11, 29, 52, 56, 60, 61, 73, 76, 77, 79, 83, 88, 93, 94, 95, 105, 116,
]);
const WITH_LABEL = new Set([11, 40, 51, 52, 61, 79]);

// What a closed one has isn't typed in, and there is much of it.
const IN_MENU = new Set<number>([8, ROLE.menu, 35, 45]);

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const refOf = (v: unknown): Ref | undefined => {
  const [to, path] = listOf(v);
  return typeof to === "string" &&
    typeof path === "string" &&
    to !== "" &&
    !path.endsWith("/null")
    ? [to, path]
    : undefined;
};
const refsOf = (v: unknown): Ref[] =>
  listOf(v)
    .map((one) => refOf(one))
    .filter((one) => one !== undefined);
const numberOf = (v: unknown): number => (typeof v === "number" ? v : 0);
const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

const placeOf = (v: unknown): Place | undefined => {
  const [x, y, width, height] = listOf(v).map(numberOf);
  return x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width < 0 ||
    height < 0
    ? undefined
    : { height, width, x, y };
};

export class Tree {
  // Whether anything was left out, or may have been.
  isCut = false;
  // Whether what is asked now may still be answered later.
  isLate = false;
  // Of all that was read, also of what isn't told because it doesn't show.
  secret: Secret = "none";
  private readonly ask: Ask;
  private left: number = TREE_LIMITS.nodes;
  private readonly late: Promise<unknown[]>;

  constructor(ask: Ask, ms: number = TREE_LIMITS.ms) {
    this.ask = ask;
    this.late = (async () => {
      await setTimeout(ms, undefined, { ref: false });
      this.isLate = true;
      return [];
    })();
  }

  // Each program that has windows, by its process, which is the kernel's word.
  async programs(): Promise<{ at: Ref; pid: number }[]> {
    const [all] = await this.of(LIST, "Accessible", "GetChildren");
    this.needs(Array.isArray(all));
    const found = await Promise.all(
      refsOf(all).map(async (at) => {
        const [pid] = await this.said({
          ...ITSELF,
          member: "GetConnectionUnixProcessID",
          words: [["s", at[0]]],
        });
        return { at, pid: numberOf(pid) };
      })
    );
    return found.filter(({ pid }) => pid > 0);
  }

  // Its windows, with nothing of what they have.
  async windows(program: Ref): Promise<{ at: Ref; node: Node }[]> {
    const kids = await this.kids(program);
    const all = await Promise.all(
      kids.map(async (at) => ({ at, node: await this.alone(at) }))
    );
    return all.flatMap(({ at, node }) =>
      node === undefined ? [] : [{ at, node }]
    );
  }

  // One with all that shows of it.
  async whole(at: Ref, node: Node): Promise<Node> {
    if (node.role !== ROLE.password) {
      const kids = await this.shown(at, node);
      const all = await Promise.all(
        kids.map(async (kid) => await this.part(kid))
      );
      node.kids.push(...all.filter((one) => one !== undefined));
    }
    return node;
  }

  // Undefined: it doesn't show. What is out of view, as where a page was scrolled
  // from, is read all the same: the keyboard may still be there.
  private async part(at: Ref): Promise<Node | undefined> {
    const node = await this.alone(at);
    if (node === undefined) {
      return node;
    }
    const shows = isIn(node, "showing");
    if (shows || (isIn(node, "visible") && !IN_MENU.has(node.role))) {
      await this.whole(at, node);
    }
    return shows ? node : undefined;
  }

  // Nothing of it, when it doesn't answer: it may be gone, or stand still.
  private async said(call: Call): Promise<unknown[]> {
    if (this.isLate) {
      this.isCut = true;
      return [];
    }
    try {
      const said = await Promise.race([this.ask(call), this.late]);
      this.isCut ||= this.isLate;
      return said;
    } catch (error) {
      this.needs(error !== GONE);
      return [];
    }
  }

  // Something could be missing without this.
  private needs(isThere: boolean): void {
    this.isCut ||= !isThere;
  }

  private async of(
    [to, path]: Ref,
    of: string,
    member: string,
    ...words: Word[]
  ): Promise<unknown[]> {
    return await this.said({
      interface: `${A11Y}.${of}`,
      member,
      path,
      to,
      words,
    });
  }

  private async property([to, path]: Ref, of: string, name: string) {
    const [v] = await this.said({
      interface: PROPERTIES,
      member: "Get",
      path,
      to,
      words: [
        ["s", `${A11Y}.${of}`],
        ["s", name],
      ],
    });
    return v;
  }

  // Of its own program alone: no other answers in its place.
  private async kids(at: Ref): Promise<Ref[]> {
    const [kids] = await this.of(at, "Accessible", "GetChildren");
    this.needs(Array.isArray(kids));
    return refsOf(kids).filter((ref) => this.itsOwn(at, ref));
  }

  private itsOwn(at: Ref, [to]: Ref): boolean {
    const own = to === at[0];
    this.needs(own);
    return own;
  }

  private async alone(at: Ref): Promise<Node | undefined> {
    if (this.left <= 0 || this.isLate) {
      this.isCut = true;
      return undefined;
    }
    this.left -= 1;
    const [[role], [states], name, [place]] = await Promise.all([
      this.of(at, "Accessible", "GetRole"),
      this.of(at, "Accessible", "GetState"),
      this.property(at, "Accessible", "Name"),
      this.of(at, "Component", "GetExtents", ON_SCREEN),
    ]);
    this.needs(typeof role === "number" && Array.isArray(states));
    const where = placeOf(place);
    const node: Node = {
      kids: [],
      name: textOf(name),
      role: numberOf(role),
      states: listOf(states).map(numberOf),
    };
    if (where !== undefined) {
      node.at = where;
    }
    if (node.role === ROLE.password) {
      this.needs(where !== undefined);
      this.hides(node);
    }
    if (isIn(node, "showing")) {
      await this.reads(at, node);
    }
    return node;
  }

  private hides(node: Node): void {
    if (isIn(node, "focused")) {
      this.secret = "focused";
    } else if (
      this.secret === "none" &&
      (isIn(node, "showing") || isIn(node, "visible"))
    ) {
      this.secret = "there";
    }
  }

  // What is written in it, and what it is called by what is next to it.
  private async reads(at: Ref, node: Node): Promise<void> {
    if (WITH_LABEL.has(node.role) && node.name === "") {
      node.name = await this.label(at);
    }
    if (
      WITH_TEXT.has(node.role) &&
      !(node.role === ROLE.label && node.name !== "")
    ) {
      const count = await this.property(at, "Text", "CharacterCount");
      if (typeof count !== "number") {
        if (node.role === ROLE.combo) {
          node.text = await this.chosen(at);
        }
        return;
      }
      const size = count;
      node.text = "";
      const [from, to] = await this.visible(at, node, size);
      if (to > from) {
        const [text] = await this.of(
          at,
          "Text",
          "GetText",
          ["i", from],
          ["i", to]
        );
        node.text = textOf(text);
        if (to - from < size) {
          node.cut = true;
        }
      }
    }
  }

  // Of a list to choose from, which only shows this one.
  private async chosen(at: Ref): Promise<string> {
    const [one] = await this.of(at, "Selection", "GetSelectedChild", ["i", 0]);
    const of = refOf(one);
    return of !== undefined && of[0] === at[0]
      ? textOf(await this.property(of, "Accessible", "Name"))
      : "";
  }

  // Of a long text, the part that shows.
  private async visible(
    at: Ref,
    { at: place }: Node,
    size: number
  ): Promise<[number, number]> {
    if (size <= LOOK_LIMITS.text || place === undefined) {
      return [0, Math.min(size, LOOK_LIMITS.text)];
    }
    const { height, width, x, y } = place;
    const offset = async (across: number, down: number): Promise<number> => {
      const [found] = await this.of(
        at,
        "Text",
        "GetOffsetAtPoint",
        ["i", across],
        ["i", down],
        ON_SCREEN
      );
      return numberOf(found);
    };
    const [from, to] = await Promise.all([
      offset(x + 1, y + 1),
      offset(x + width - 2, y + height - 2),
    ]);
    const first = Math.min(size, Math.max(0, from));
    const last = to > first ? to + 1 : size;
    return [first, Math.min(size, last, first + LOOK_LIMITS.text)];
  }

  private async label(at: Ref): Promise<string> {
    const [all] = await this.of(at, "Accessible", "GetRelationSet");
    const by = listOf(all).find((one) => listOf(one)[0] === LABELLED_BY);
    const [of] = refsOf(listOf(by)[1]);
    return of !== undefined && of[0] === at[0]
      ? textOf(await this.property(of, "Accessible", "Name"))
      : "";
  }

  // What to look for inside.
  private async shown(at: Ref, node: Node): Promise<Ref[]> {
    const count = await this.property(at, "Accessible", "ChildCount");
    this.needs(typeof count === "number");
    const many = numberOf(count);
    if (many === 0) {
      return [];
    }
    return many <= TREE_LIMITS.kids
      ? await this.kids(at)
      : await this.grid(at, node);
  }

  // Of a sheet or a long list, the cells between those in two of its corners.
  private async grid(at: Ref, { at: place, role }: Node): Promise<Ref[]> {
    if (role !== ROLE.table || place === undefined) {
      this.isCut = true;
      return [];
    }
    const { height, width, x, y } = place;
    const [first, last] = await Promise.all([
      this.cell(at, x + 2, y + 2),
      this.cell(at, x + width - 3, y + height - 3),
    ]);
    if (first === undefined || last === undefined) {
      this.isCut = true;
      return [];
    }
    const columns = last.column - first.column + 1;
    const all = columns * (last.row - first.row + 1);
    const most = Math.max(0, Math.min(all, TREE_LIMITS.nodes));
    if (columns < 1 || most < all) {
      this.isCut = true;
    }
    const cells = await Promise.all(
      Array.from({ length: columns < 1 ? 0 : most }, async (_none, nth) => {
        const [cell] = await this.of(
          at,
          "Table",
          "GetAccessibleAt",
          ["i", first.row + Math.floor(nth / columns)],
          ["i", first.column + (nth % columns)]
        );
        this.needs(Array.isArray(cell));
        return refOf(cell);
      })
    );
    return cells
      .filter((one) => one !== undefined)
      .filter((ref) => this.itsOwn(at, ref));
  }

  // The row and the column of what is there.
  private async cell(
    at: Ref,
    x: number,
    y: number
  ): Promise<{ column: number; row: number } | undefined> {
    const [there] = await this.of(
      at,
      "Component",
      "GetAccessibleAtPoint",
      ["i", x],
      ["i", y],
      ON_SCREEN
    );
    const cell = refOf(there);
    if (cell === undefined || cell[0] !== at[0]) {
      return undefined;
    }
    const [nth] = await this.of(cell, "Accessible", "GetIndexInParent");
    const [[row], [column]] = await Promise.all([
      this.of(at, "Table", "GetRowAtIndex", ["i", numberOf(nth)]),
      this.of(at, "Table", "GetColumnAtIndex", ["i", numberOf(nth)]),
    ]);
    return typeof row === "number" &&
      typeof column === "number" &&
      row >= 0 &&
      column >= 0
      ? { column, row }
      : undefined;
  }
}
