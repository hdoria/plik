// What an agent is told of a desktop's windows (docs/adr/0021): what their
// programs say of them, read within a limit, and what is said of that.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FOLDER_LIMITS, folderOf } from "../src/runner/desk/files-said.ts";
import { HIDDEN, LOOK_LIMITS, lookOf } from "../src/runner/desk/look.ts";
import type { Item, Look, Titled } from "../src/runner/desk/look.ts";
import { isFileName, STARTS, wordsFor } from "../src/runner/desk/opens.ts";
import { focusOf, lookFrom, titled } from "../src/runner/desk/sight.ts";
import { Tree, TREE_LIMITS } from "../src/runner/desk/tree.ts";
import type { Node } from "../src/runner/desk/tree.ts";
import type { Place } from "../src/runner/desk/windows.ts";
import { BusWindows, nodeOf, PID } from "./helpers/bus-windows.ts";
import type { Said } from "./helpers/bus-windows.ts";
import { keptAt, longAt } from "./helpers/cuts.ts";

// By the numbers the bus has for them.
const ROLE = {
  bar: 34,
  button: 43,
  cell: 56,
  combo: 11,
  document: 94,
  field: 79,
  label: 29,
  list: 31,
  listItem: 32,
  loose: 69,
  menu: 33,
  menuItem: 35,
  paragraph: 73,
  password: 40,
  root: 46,
  table: 55,
  text: 61,
  toggle: 62,
  window: 23,
} as const;
const ON = ["enabled", "sensitive", "showing"] as const;
const WRITES = [...ON, "editable"] as const;
const FRONT: Titled = { program: "text", title: "Nota" };

const box = (x: number, y: number, width: number, height: number): Place => ({
  height,
  width,
  x,
  y,
});
const ALL = box(0, 0, 1280, 800);

const readAll = async (
  bus: BusWindows,
  ms?: number
): Promise<{ cut: boolean; windows: Node[] }> => {
  const tree = new Tree(bus.ask, ms);
  const windows: Node[] = [];
  for (const { at, pid } of await tree.programs()) {
    expect(pid).toBe(PID);
    // oxlint-disable no-await-in-loop -- one after the other, as they are asked
    for (const one of await tree.windows(at)) {
      windows.push(await tree.whole(one.at, one.node));
    }
    // oxlint-enable no-await-in-loop
  }
  return { cut: tree.isCut, windows };
};

const lookAt = (...parts: Said[]): Look =>
  lookFrom({
    front: FRONT,
    isCut: false,
    parts: parts.map((one) => nodeOf(one)),
    windows: [],
  });
const said = ({ items }: Look): string[] =>
  items.map(({ is, kind, name, text }) =>
    [kind, name, text, is.join(" ")].filter((one) => one !== "").join(" | ")
  );
const item = (over: Partial<Item>): Item => ({
  at: ALL,
  is: [],
  kind: "button",
  name: "",
  over: false,
  text: "",
  ...over,
});
const focus = (whole: boolean, ...items: Item[]): string | undefined =>
  focusOf({ front: FRONT, items, whole, windows: [] })?.name;
const itemsOf = (...kids: Said[]): string[] =>
  said(lookAt({ at: ALL, kids, role: ROLE.window }));
// Of a paragraph with each, what is told and whether it says it is cut.
const textsOf = (...all: string[]): [string, boolean][] =>
  lookAt({
    at: ALL,
    kids: all.map((text) => ({ at: ALL, role: ROLE.paragraph, text })),
    role: ROLE.window,
  }).items.map(({ is, text }) => [text, is.includes("cut")]);

describe("the windows, as their programs say them", () => {
  it("are read down to what shows, with what is written", async () => {
    const label: Said = { at: box(0, 0, 40, 20), name: "Name", role: 29 };
    const { cut, windows } = await readAll(
      new BusWindows({
        at: ALL,
        kids: [
          label,
          {
            at: box(40, 0, 200, 20),
            is: WRITES,
            label,
            role: ROLE.text,
            text: "nota.txt",
          },
          { is: [], name: "away", role: ROLE.button },
        ],
        name: "Nota",
        role: ROLE.window,
      })
    );
    expect(cut).toBeFalsy();
    expect(windows).toHaveLength(1);
    expect(windows[0]?.kids).toMatchObject([
      { name: "Name" },
      { at: box(40, 0, 200, 20), name: "Name", text: "nota.txt" },
    ]);
  });

  it("never have what a password is, nor how long it is, asked for", async () => {
    const bus = new BusWindows({
      at: ALL,
      kids: [
        {
          at: box(0, 0, 100, 20),
          is: WRITES,
          kids: [{ name: "inside", role: ROLE.label }],
          name: "secret",
          role: ROLE.password,
          text: "●●●●",
        },
      ],
      role: ROLE.window,
    });
    const { windows } = await readAll(bus);
    expect(windows[0]?.kids).toMatchObject([{ kids: [], name: "secret" }]);
    expect(windows[0]?.kids[0]).not.toHaveProperty("text");
    expect(
      bus.asked.filter((what) => /Text|Count secret|inside/u.test(what))
    ).toStrictEqual([]);
  });

  it("have nothing of what another program has", async () => {
    const { windows } = await readAll(
      new BusWindows({
        at: ALL,
        kids: [{ at: ALL, name: "not its own", of: ":1.9", role: ROLE.button }],
        role: ROLE.window,
      })
    );
    expect(windows[0]?.kids).toStrictEqual([]);
  });

  it("say of a long text only what shows of it", async () => {
    const text = "0123456789".repeat(1000);
    const { windows } = await readAll(
      new BusWindows({
        at: ALL,
        kids: [{ at: box(0, 0, 500, 40), role: ROLE.text, text }],
        role: ROLE.window,
      })
    );
    expect(windows[0]?.kids).toMatchObject([
      { cut: true, text: text.slice(1, 39) },
    ]);
  });

  it("say of a large sheet only the cells that show", async () => {
    const columns = 100;
    const cells = Array.from({ length: columns * 50 }, (_none, nth): Said => {
      const column = nth % columns;
      const row = Math.floor(nth / columns);
      return {
        at: box(column * 80, row * 20, 80, 20),
        name: `${column}:${row}`,
        role: ROLE.cell,
        text: "",
      };
    });
    const { cut, windows } = await readAll(
      new BusWindows({
        at: ALL,
        kids: [{ at: box(0, 0, 240, 40), columns, kids: cells, role: 55 }],
        role: ROLE.window,
      })
    );
    expect(cut).toBeFalsy();
    expect(windows[0]?.kids[0]?.kids.map(({ name }) => name)).toStrictEqual([
      "0:0",
      "1:0",
      "2:0",
      "0:1",
      "1:1",
      "2:1",
    ]);
  });

  it("are left in the middle when there is no end to them", async () => {
    // Each list is short enough to be asked for.
    const kids = Array.from({ length: 10 }, () => ({
      at: ALL,
      kids: Array.from({ length: TREE_LIMITS.kids }, () => ({
        at: ALL,
        name: "x",
        role: ROLE.button,
      })),
      role: ROLE.list,
    }));
    const { cut, windows } = await readAll(
      new BusWindows({ at: ALL, kids, role: ROLE.window })
    );
    expect(cut).toBeTruthy();
    const found = windows[0]?.kids.flatMap((one) => one.kids) ?? [];
    expect(found.length).toBeLessThan(TREE_LIMITS.nodes);
  });

  it("say that a part may be missing when a list of them is refused", async () => {
    const sheet = new BusWindows({
      at: ALL,
      kids: [
        {
          at: box(0, 0, 80, 20),
          kids: Array.from({ length: TREE_LIMITS.kids + 1 }, (_none, nth) => ({
            at: box(0, nth * 20, 80, 20),
            role: ROLE.cell,
          })),
          name: "Sheet",
          role: ROLE.table,
        },
      ],
      role: ROLE.window,
    });
    await expect(readAll(sheet)).resolves.toMatchObject({ cut: false });
    sheet.refuses = ["GetAccessibleAt Sheet"];
    await expect(readAll(sheet)).resolves.toMatchObject({ cut: true });

    const programs = new Tree(async () => {
      await Promise.resolve();
      throw new Error("Refused");
    });
    await expect(programs.programs()).resolves.toStrictEqual([]);
    expect(programs.isCut).toBeTruthy();
  });

  it("are given up when a program doesn't answer in time", async () => {
    const bus = new BusWindows({ at: ALL, role: ROLE.window });
    bus.lateMs = 60_000;
    await expect(readAll(bus, 50)).resolves.toStrictEqual({
      cut: true,
      windows: [],
    });
  });
});

describe("what an agent is told of them", () => {
  it("is what one can read or use, by the name it shows", () => {
    expect(
      itemsOf(
        {
          at: ALL,
          kids: [
            {
              at: box(0, 0, 50, 20),
              kids: [{ at: box(0, 0, 50, 20), name: "Save", role: ROLE.label }],
              role: ROLE.button,
            },
            { at: box(50, 0, 50, 20), is: ["showing"], name: "Undo", role: 43 },
          ],
          role: ROLE.bar,
        },
        { at: box(0, 20, 50, 20), name: "", role: ROLE.label },
        { at: box(0, 40, 0, 20), name: "no width", role: ROLE.button },
        {
          at: box(0, 60, 500, 500),
          is: [...WRITES, "focused", "lines"],
          role: ROLE.text,
          text: "Olá",
        },
        {
          at: box(0, 600, 50, 20),
          is: ON,
          name: "Read only",
          role: ROLE.field,
          text: "one",
        }
      )
    ).toStrictEqual([
      "button | Save",
      "button | Undo | off",
      "field | Olá | focused lines writable",
      "text | Read only | one",
    ]);
  });

  it("says nothing of a password but that it is one", () => {
    const look = lookAt({
      at: ALL,
      kids: [
        {
          at: box(0, 0, 100, 20),
          is: [...WRITES, "focused"],
          name: "Password",
          role: ROLE.password,
          text: "●●●●",
        },
        // Shows it, which isn't for an agent.
        { at: box(100, 0, 20, 20), name: "Show characters", role: 62 },
      ],
      role: ROLE.window,
    });
    expect(said(look)).toStrictEqual([
      `password | Password | ${HIDDEN} | focused writable`,
    ]);
    expect(JSON.stringify(look)).not.toMatch(/●|cut/u);
  });

  it("is where it shows, and nothing past the sides of what holds it", () => {
    const { items } = lookAt({
      at: ALL,
      kids: [
        {
          at: box(0, 0, 100, 50),
          kids: [
            { at: box(0, 40, 100, 20), name: "half", role: ROLE.listItem },
            { at: box(0, 60, 100, 20), name: "under", role: ROLE.listItem },
          ],
          role: ROLE.list,
        },
        { at: box(1270, 0, 100, 20), name: "side", role: ROLE.button },
      ],
      role: ROLE.window,
    });
    expect(items.map(({ at, name }) => [name, at])).toStrictEqual([
      ["half", box(0, 40, 100, 10)],
      ["side", box(1270, 0, 10, 20)],
    ]);
  });

  // LibreOffice says most of its window higher than it is, by its menus.
  it("is where it really is in a window that says it wrong", () => {
    const { items } = lookAt({
      at: ALL,
      kids: [
        { at: box(0, 0, 50, 25), name: "File", role: ROLE.menu },
        {
          at: box(0, 25, 1280, 775),
          kids: [
            {
              at: box(0, 0, 1280, 775),
              kids: [
                { at: box(10, 10, 20, 20), name: "Bold", role: ROLE.toggle },
                {
                  at: box(100, 100, 300, 40),
                  kids: [
                    // One that others draw, and which says it right.
                    {
                      at: box(100, 125, 300, 40),
                      kids: [
                        {
                          at: box(110, 130, 50, 20),
                          name: "Close",
                          role: ROLE.button,
                        },
                      ],
                      role: 39,
                    },
                  ],
                  role: 39,
                },
              ],
              role: ROLE.root,
            },
          ],
          role: 39,
        },
      ],
      role: ROLE.window,
    });
    expect(items.map(({ at, name }) => [name, at.x, at.y])).toStrictEqual([
      ["File", 0, 0],
      ["Bold", 10, 35],
      ["Close", 110, 130],
    ]);
  });

  it("sets apart what is in a menu over the window", () => {
    const { items } = lookAt(
      {
        at: ALL,
        kids: [{ at: ALL, name: "Behind", role: ROLE.button }],
        role: ROLE.window,
      },
      {
        at: box(0, 0, 100, 100),
        kids: [{ at: box(0, 0, 100, 20), name: "Copy", role: ROLE.menuItem }],
        role: ROLE.loose,
      }
    );
    expect(items.map(({ name, over }) => [name, over])).toStrictEqual([
      ["Behind", false],
      ["Copy", true],
    ]);
  });

  it("is cut where it is too much, and says so", () => {
    const many = Array.from(
      { length: LOOK_LIMITS.items + 1 },
      (_none, nth) => ({
        at: ALL,
        name: `b${nth}`,
        role: ROLE.button,
      })
    );
    const look = lookAt({ at: ALL, kids: many, role: ROLE.window });
    expect(look.items).toHaveLength(LOOK_LIMITS.items);
    expect(look.whole).toBeFalsy();

    const texts = Array.from({ length: 8 }, () => ({
      at: ALL,
      role: ROLE.paragraph,
      text: "x".repeat(LOOK_LIMITS.text + 1),
    }));
    const long = lookAt({ at: ALL, kids: texts, role: ROLE.window });
    expect(long.items.map(({ text }) => text.length)).toStrictEqual([
      4000, 4000, 4000, 4000, 4000, 4000, 0, 0,
    ]);
    expect(long.items.every(({ is }) => is.includes("cut"))).toBeTruthy();
    // No item is missing.
    expect(long.whole).toBeTruthy();
    expect(lookOf(structuredClone(long))).toStrictEqual(long);
    expect(Buffer.byteLength(JSON.stringify(look))).toBeLessThan(
      LOOK_LIMITS.size
    );
  });

  it("has no half of an emoji where a name or a title is cut", () => {
    const { name: most } = LOOK_LIMITS;
    const names = [
      // The spaces before it don't count.
      ...longAt(most).map((name) => `  ${name}`),
      // What is before the emoji is a space, which goes too.
      `${"x".repeat(most - 2)} 😀 and more`,
    ];
    const kept = [...keptAt(most), "x".repeat(most - 2)];
    const { items } = lookAt({
      at: ALL,
      kids: names.map((name) => ({ at: ALL, name, role: ROLE.button })),
      role: ROLE.window,
    });
    expect(items.map(({ name }) => name)).toStrictEqual(kept);
    expect(names.map((name) => titled({ name }, "text").title)).toStrictEqual(
      kept
    );
  });

  it("has no half of an emoji where a text is cut, and says it is", () => {
    const { text: most, texts } = LOOK_LIMITS;
    expect(textsOf(...longAt(most))).toStrictEqual(
      keptAt(most).map((text) => [text, true])
    );
    // Only the emoji doesn't fit.
    const short = "x".repeat(most - 1);
    expect(textsOf(`${short}😀`)).toStrictEqual([[short, true]]);
    // Nor in the one place left of all of them, which the next one has.
    const before = Array.from({ length: texts / most }, (_none, nth) =>
      "x".repeat(nth === 0 ? most - 1 : most)
    );
    expect(textsOf(...before, "😀", "yz").slice(-2)).toStrictEqual([
      ["", true],
      ["y", true],
    ]);
  });

  it("knows what is typed in", () => {
    const field = item({ is: ["focused", "writable"], name: "field" });
    const pressed = item({ is: ["focused"], name: "pressed" });
    const page = item({ is: ["writable"], kind: "document", name: "page" });
    expect(focus(true, field, pressed)).toBe("field");
    expect(focus(true, item({}), pressed)).toBe("pressed");
    // A document doesn't always say so of itself.
    expect(focus(true, page)).toBe("page");
    expect(focus(false, page)).toBeUndefined();
    expect(focus(true, page, item({ over: true }))).toBeUndefined();
  });
});

describe("what comes from the box", () => {
  const one: Item = {
    at: box(0, 0, 10, 10),
    is: ["writable"],
    kind: "field",
    name: "Name",
    over: false,
    text: "x",
  };
  const look: Look = {
    front: FRONT,
    items: [one],
    whole: true,
    windows: [{ program: "files", title: "Files" }],
  };

  it("is a look only when all of it is one", () => {
    expect(lookOf(look)).toStrictEqual(look);
    expect(lookOf({ ...look, front: undefined })).toBeDefined();
    const wrong: unknown[] = [
      null,
      [],
      { ...look, whole: undefined },
      { ...look, front: { program: "bash", title: "x" } },
      { ...look, front: { ...FRONT, title: "x".repeat(LOOK_LIMITS.name + 1) } },
      { ...look, windows: Array.from({ length: 21 }, () => FRONT) },
      ...[
        { kind: "shell" },
        { is: ["mine"] },
        { is: ["writable", "writable"] },
        { at: box(-1, 0, 10, 10) },
        { at: box(1275, 0, 10, 10) },
        { at: box(0.5, 0, 10, 10) },
        { over: "no" },
        { text: "x".repeat(LOOK_LIMITS.text + 1) },
        // The server's own check: how long a password is says something of it.
        { kind: "password", text: "●●●" },
      ].map((over) => ({ ...look, items: [{ ...one, ...over }] })),
    ];
    expect(wrong.filter((v) => lookOf(v) !== undefined)).toStrictEqual([]);
  });

  it("is a list of files only when all of it is one", () => {
    const file = { changed: 1, isFolder: false, name: "a/b.txt", size: 2 };
    const folder = { files: [file], whole: true };
    expect(folderOf(folder)).toStrictEqual(folder);
    const wrong: unknown[] = [
      null,
      { files: [file] },
      { ...folder, files: [{ ...file, name: "../b.txt" }] },
      { ...folder, files: [{ ...file, size: "2" }] },
      {
        ...folder,
        files: Array.from({ length: FOLDER_LIMITS.files + 1 }, () => file),
      },
    ];
    expect(wrong.filter((v) => folderOf(v) !== undefined)).toStrictEqual([]);
  });
});

describe("what an agent may open", () => {
  it("is what the bar offers, started the same way", () => {
    const toolbar = readFileSync(
      path.join(import.meta.dirname, "../docker/runner/desk/icewm/toolbar"),
      "utf-8"
    );
    const offered = Array.from(
      toolbar.matchAll(/^prog "(?<name>\w+)" \S+ (?<words>.+)$/gmu),
      ({ groups }) => [groups?.name?.toLowerCase(), groups?.words]
    );
    expect(Object.fromEntries(offered)).toStrictEqual(
      Object.fromEntries(
        Object.entries(STARTS).map(([name, words]) => [name, words.join(" ")])
      )
    );
  });

  it("is a file of the folder, in the program for its kind", () => {
    expect(wordsFor("contas/Março.XLSX")).toStrictEqual([
      ...STARTS.spreadsheets,
      "/work/Files/contas/Março.XLSX",
    ]);
    expect(wordsFor("x.sh")).toBeUndefined();
    expect(wordsFor("pdf")).toBeUndefined();
    expect(["a.txt", "a/b c.txt"].filter(isFileName)).toHaveLength(2);
    const wrong = ["", "/a", "../a", "a/../b", ".a", "a//b", "a/.b", "a\0", 1];
    expect(wrong.filter(isFileName)).toStrictEqual([]);
  });
});
