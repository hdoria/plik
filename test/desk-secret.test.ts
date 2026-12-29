// An agent writes no password (docs/adr/0021): from what a program says on the bus
// to the hands, wherever the field with the keyboard in it is, and whatever isn't
// said of it.
import { describe, expect, it } from "vitest";

import type { Step } from "../src/runner/desk/acts.ts";
import { Agent, agentAsk } from "../src/runner/desk/agent.ts";
import type { Body } from "../src/runner/desk/agent.ts";
import { GONE } from "../src/runner/desk/bus.ts";
import type { Ask } from "../src/runner/desk/bus.ts";
import type { Titled } from "../src/runner/desk/look.ts";
import { lookFrom } from "../src/runner/desk/sight.ts";
import { Tree } from "../src/runner/desk/tree.ts";
import type { Place } from "../src/runner/desk/windows.ts";
import { BusWindows, PID } from "./helpers/bus-windows.ts";
import type { Said } from "./helpers/bus-windows.ts";

const box = (y: number, height: number): Place => ({
  height,
  width: 500,
  x: 5,
  y,
});
const ON = ["enabled", "sensitive", "showing", "visible"] as const;
const OFF = ["enabled", "sensitive", "visible"] as const;
const FRONT: Titled = { program: "text", title: "Doc" };

// Without anything that says it is typed in, a document is what is.
const PAGE: Said = {
  at: box(60, 100),
  is: [...ON, "editable", "lines"],
  name: "Page",
  role: 95,
  text: "Olá",
};
const secretAt = (y: number, is: Said["is"] = ON): Said => ({
  at: box(y, 20),
  is: [...is, "editable", "focused"],
  name: "Password",
  role: 40,
});
// A page that scrolls, 200 down and 100 high.
const pane = (...kids: Said[]): Said => ({
  at: box(200, 100),
  kids,
  name: "Pane",
  role: 49,
});
const PRESSED: Said = {
  at: box(10, 20),
  is: [...ON, "focused"],
  name: "Bold",
  role: 62,
};

const unused = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("Nobody asks for this");
};

// What a program with these is asked for by an agent that writes, and by one that
// presses a key.
const writes = async (
  kids: Said[],
  through: (windows: BusWindows) => Ask = ({ ask }) => ask
) => {
  const all = new BusWindows({ at: box(0, 400), kids, name: "Doc", role: 23 });
  const hands: Step[] = [];
  const body: Body = {
    does: async (steps) => {
      hands.push(...steps);
      return await Promise.resolve(true);
    },
    file: unused,
    files: unused,
    rest: async () => {
      await Promise.resolve();
    },
    see: async () => {
      const tree = new Tree(through(all));
      const [program] = await tree.programs();
      const windows = program ? await tree.windows(program.at) : [];
      const parts = await Promise.all(
        windows.map(async ({ at, node }) => await tree.whole(at, node))
      );
      const { isCut, secret } = tree;
      const look = lookFrom({ front: FRONT, isCut, parts, windows: [] });
      return { at: box(0, 400), look, over: PID, pid: PID, secret };
    },
    starts: () => {
      throw new Error("Nobody asks for this");
    },
    under: unused,
    wait: unused,
    windows: unused,
  };
  const did: unknown[] = [];
  let isWhole: unknown;
  for (const what of [
    { do: "key", key: "ctrl+v" },
    { do: "type", text: "abc" },
  ]) {
    const asked = agentAsk({ turn: 1, window: FRONT, ...what });
    const said =
      asked &&
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      (await new Agent(body, () => true).do(asked.ask));
    did.push(said?.did);
    isWhole = said && "look" in said ? said.look.whole : undefined;
  }
  return { did, hands: hands.length, isWhole };
};

const refusing =
  (...what: string[]) =>
  (windows: BusWindows): Ask => {
    windows.refuses = what;
    return windows.ask;
  };

describe("a password field with the keyboard in it", () => {
  it.each<[string, Said[]]>([
    ["in view", [PAGE, pane(secretAt(210))]],
    ["past the sides of what scrolls", [PAGE, pane(secretAt(350))]],
    ["said not to show", [PAGE, pane(secretAt(350, OFF))]],
    [
      "inside of what is said not to show",
      [PAGE, pane({ is: OFF, kids: [secretAt(350, OFF)], role: 39 })],
    ],
    [
      "out of view, with a button that still says it is there",
      [PRESSED, PAGE, pane(secretAt(350))],
    ],
  ])("takes nothing from an agent, %s", async (_name, kids) => {
    await expect(writes(kids)).resolves.toStrictEqual({
      did: ["secret", "secret"],
      hands: 0,
      isWhole: true,
    });
  });

  it("takes nothing when it doesn't say where it is", async () => {
    await expect(
      writes([PAGE, secretAt(200)], refusing("GetExtents Password"))
    ).resolves.toStrictEqual({
      did: ["secret", "secret"],
      hands: 0,
      isWhole: false,
    });
  });

  it.each([
    "GetState Password",
    "GetRole Password",
    "ChildCount Pane",
    "GetChildren Pane",
  ])("takes nothing when %s is refused", async (what) => {
    for (const kids of [
      [PAGE, pane(secretAt(210))],
      [PRESSED, PAGE, pane(secretAt(210))],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(writes(kids, refusing(what))).resolves.toStrictEqual({
        did: ["focus", "focus"],
        hands: 0,
        isWhole: false,
      });
    }
  });

  it.each([
    ["a child", pane({ ...secretAt(210), of: ":1.8" })],
    [
      "a cell",
      {
        at: box(200, 300),
        kids: [
          { at: box(200, 5), role: 56 },
          { at: box(300, 5), of: ":1.8", role: 56 },
          { at: box(400, 120), role: 56 },
          ...Array.from({ length: 498 }, () => ({ role: 56 })),
        ],
        role: 55,
      },
    ],
  ] satisfies [string, Said][])(
    "takes nothing when %s belongs to another program",
    async (_name, parent) => {
      await expect(writes([PRESSED, PAGE, parent])).resolves.toStrictEqual({
        did: ["focus", "focus"],
        hands: 0,
        isWhole: false,
      });
    }
  );

  it("takes nothing when the bus ends in the middle", async () => {
    // Wherever that is.
    const kids = [PAGE, pane(secretAt(210))];
    let asked = 0;
    await writes(kids, ({ ask }) => async (call) => {
      asked += 1;
      return await ask(call);
    });
    // Each of the two is read before and after.
    const each = asked / 4;
    expect(each).toBeGreaterThan(20);
    for (let last = 0; last < each; last += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const { did, hands, isWhole } = await writes(kids, ({ ask }) => {
        let nth = 0;
        return async (call) => {
          nth += 1;
          if (nth > last) {
            throw GONE;
          }
          return await ask(call);
        };
      });
      expect({ hands, isWhole, last }).toStrictEqual({
        hands: 0,
        isWhole: false,
        last,
      });
      expect(did).not.toContain("yes");
    }
  });
});

describe("a window without one", () => {
  it("is written in as before", async () => {
    await expect(writes([PAGE])).resolves.toMatchObject({
      did: ["yes", "yes"],
      isWhole: true,
    });
  });

  it("isn't searched through its closed menus", async () => {
    const windows = new BusWindows({
      at: box(0, 400),
      kids: [
        {
          at: box(0, 20),
          is: ON,
          kids: [{ is: OFF, kids: [secretAt(0, OFF)], name: "Save", role: 35 }],
          name: "File",
          role: 33,
        },
      ],
      role: 23,
    });
    const tree = new Tree(windows.ask);
    const [program] = await tree.programs();
    const [one] = program ? await tree.windows(program.at) : [];
    if (one === undefined) {
      throw new Error("No window");
    }
    await tree.whole(one.at, one.node);
    expect(windows.asked).not.toContain("ChildCount Save");
    expect(tree.isCut).toBeFalsy();
  });
});
