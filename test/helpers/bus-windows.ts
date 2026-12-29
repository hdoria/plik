// Windows as a program of an agent's desktop says them on the bus
// (src/runner/desk/tree.ts), from a tree of the test's.
import { setTimeout } from "node:timers/promises";

import type { Call } from "../../src/runner/desk/bus-wire.ts";
import type { Ask } from "../../src/runner/desk/bus.ts";
import { STATE_OF } from "../../src/runner/desk/tree.ts";
import type { Node } from "../../src/runner/desk/tree.ts";
import type { Place } from "../../src/runner/desk/windows.ts";

type State = keyof typeof STATE_OF;

export interface Said {
  at?: Place;
  // Of a sheet: how many columns, with its cells for kids.
  columns?: number;
  is?: readonly State[];
  kids?: readonly Said[];
  // The one that says what this one is called.
  label?: Said;
  name?: string;
  // Of another program, when it says somebody else's is inside.
  of?: string;
  role: number;
  text?: string;
}

export const statesOf = (is: readonly State[]): number[] => {
  const words = [0, 0];
  for (const one of is) {
    const nth = Math.floor(STATE_OF[one] / 32);
    words[nth] = (words[nth] ?? 0) + 2 ** (STATE_OF[one] % 32);
  }
  return words;
};

// What the tree has of one, for who only needs what comes after it.
export const nodeOf = ({
  at,
  is = ["enabled", "sensitive", "showing"],
  kids = [],
  name = "",
  role,
  text,
}: Said): Node => ({
  ...(at && { at }),
  ...(text !== undefined && { text }),
  kids: kids.map((kid) => nodeOf(kid)),
  name,
  role,
  states: statesOf(is),
});

const PROGRAM = ":1.7";
export const PID = 41;

const isAt = ({ at }: Said, x: number, y: number): boolean =>
  at !== undefined &&
  x >= at.x &&
  y >= at.y &&
  x < at.x + at.width &&
  y < at.y + at.height;

export class BusWindows {
  // Every question there was, in the words of what was asked for.
  readonly asked: string[] = [];
  // Set, it answers this much later.
  lateMs = 0;
  // Set, these questions are refused, by the words they are noted in.
  refuses: readonly string[] = [];
  private readonly all: Said[] = [];
  private readonly parents = new Map<Said, Said>();

  constructor(...windows: Said[]) {
    const root: Said = { kids: windows, role: 75 };
    this.adds(root);
  }

  readonly ask: Ask = async (call) => {
    if (this.lateMs > 0) {
      await setTimeout(this.lateMs, undefined, { ref: false });
    }
    if (call.member === "GetConnectionUnixProcessID") {
      return [PID];
    }
    if (call.to.endsWith("Registry")) {
      return [[[PROGRAM, "/0"]]];
    }
    const one = this.all[Number(call.path.slice(1))];
    if (one === undefined || call.to !== PROGRAM) {
      throw new Error("Refused");
    }
    const [, name] = call.words ?? [];
    const what = call.member === "Get" ? String(name?.[1]) : call.member;
    const asked = `${what} ${one.name ?? ""}`.trim();
    this.asked.push(asked);
    if (this.refuses.includes(asked)) {
      throw new Error("Refused");
    }
    return [this.says(one, what, call)];
  };

  private adds(one: Said): void {
    this.all.push(one);
    for (const kid of one.kids ?? []) {
      this.parents.set(kid, one);
      this.adds(kid);
    }
  }

  private refOf(one: Said | undefined): [string, string] {
    return one === undefined
      ? ["", "/org/a11y/atspi/null"]
      : [one.of ?? PROGRAM, `/${this.all.indexOf(one)}`];
  }

  private says(one: Said, what: string, { words = [] }: Call): unknown {
    const numbers = words.map(([, v]) => Number(v));
    const { columns = 1, is, kids = [], text } = one;
    const at = one.at ?? { height: 0, width: 0, x: 0, y: 0 };
    const answers: Record<string, () => unknown> = {
      CharacterCount: () => text?.length,
      ChildCount: () => kids.length,
      GetAccessibleAt: () =>
        this.refOf(kids[(numbers[0] ?? 0) * columns + (numbers[1] ?? 0)]),
      GetAccessibleAtPoint: () =>
        this.refOf(
          kids.find((kid) => isAt(kid, numbers[0] ?? 0, numbers[1] ?? 0))
        ),
      GetChildren: () => kids.map((kid) => this.refOf(kid)),
      GetColumnAtIndex: () => (numbers[0] ?? 0) % columns,
      GetExtents: () => [at.x, at.y, at.width, at.height],
      GetIndexInParent: () => this.parents.get(one)?.kids?.indexOf(one),
      // One letter for each dot down, which is enough to tell what shows.
      GetOffsetAtPoint: () => (numbers[1] ?? 0) - at.y,
      GetRelationSet: () =>
        one.label === undefined ? [] : [[2, [this.refOf(one.label)]]],
      GetRole: () => one.role,
      GetRowAtIndex: () => Math.floor((numbers[0] ?? 0) / columns),
      GetSelectedChild: () =>
        this.refOf(kids.find((kid) => kid.is?.includes("selected") === true)),
      GetState: () => statesOf(is ?? ["enabled", "sensitive", "showing"]),
      GetText: () => text?.slice(numbers[0], numbers[1]),
      Name: () => one.name ?? "",
    };
    const said = answers[what]?.();
    if (said === undefined) {
      throw new Error("Refused");
    }
    return said;
  }
}
