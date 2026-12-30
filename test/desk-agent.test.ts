// What an agent may do on a desktop, and what comes of it (docs/adr/0021), with a
// body of the test's in place of a screen. The desktop itself is in
// runner-desk-docker.test.ts.
import { spawn } from "node:child_process";
import { duplexPair } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { stepsOf } from "../src/runner/desk/acts.ts";
import type { Step } from "../src/runner/desk/acts.ts";
import { Agent, AGENT_KEYS, agentAsk } from "../src/runner/desk/agent.ts";
import type { Answer, Body } from "../src/runner/desk/agent.ts";
import type { Seen } from "../src/runner/desk/eyes.ts";
import { Eyes } from "../src/runner/desk/eyes.ts";
import { linesOf } from "../src/runner/desk/lines.ts";
import type { Desktop } from "../src/runner/desk/lines.ts";
import { HIDDEN } from "../src/runner/desk/look.ts";
import type {
  Item,
  Look,
  Secret,
  Spot,
  Titled,
} from "../src/runner/desk/look.ts";
import { STARTS } from "../src/runner/desk/opens.ts";
import { PASSING } from "../src/runner/desk/passing.ts";
import { Pictures } from "../src/runner/desk/picture.ts";
import type { Place, Under } from "../src/runner/desk/windows.ts";
import { firstLine } from "../src/runner/protocol.ts";

const WINDOW: Titled = { program: "text", title: "Nota" };
const AT: Place = { height: 600, width: 800, x: 0, y: 0 };
const PID = 41;
const FILE = { changed: 1, isFolder: false, name: "nota.txt", size: 2 };

const item = (over: Partial<Item> = {}): Item => ({
  at: { height: 20, width: 100, x: 10, y: 10 },
  is: ["focused", "lines", "writable"],
  kind: "field",
  name: "",
  over: false,
  text: "",
  ...over,
});
const spotOf = ({ at, kind, name, over }: Item): Spot => ({
  at,
  kind,
  name,
  over,
});
const lookWith = (items: Item[], over: Partial<Look> = {}): Look => ({
  front: WINDOW,
  items,
  whole: true,
  windows: [],
  ...over,
});
const SAVE = item({ is: [], kind: "button", name: "Save" });
const FIELD = item();
const SECRET = item({ is: ["focused"], kind: "password", text: HIDDEN });
const COPY = item({ is: [], kind: "menu item", name: "Copy", over: true });

// One with this on it, which notes what was done.
const body = (
  look: Look,
  over: Partial<Body> = {},
  secret: Secret = "none"
) => {
  const did: string[] = [];
  const seen: Seen = { at: AT, look, over: undefined, pid: PID, secret };
  const under: Under = { at: AT, isLoose: false, pid: PID };
  const steps = (all: readonly Step[]): void => {
    did.push(
      ...all.map((one) => (typeof one === "string" ? one : JSON.stringify(one)))
    );
  };
  let isOn = true;
  const all: Body = {
    does: async (what) => {
      steps(isOn ? what : []);
      return await Promise.resolve(isOn);
    },
    file: async (name) => await Promise.resolve(name === FILE.name),
    files: async () => await Promise.resolve({ files: [FILE], whole: true }),
    rest: async (ms) => {
      did.push(`rest ${ms}`);
      await Promise.resolve();
    },
    see: async () => await Promise.resolve(seen),
    starts: (words) => {
      did.push(`starts ${words.join(" ")}`);
    },
    under: async () => await Promise.resolve(under),
    wait: async () => {
      await Promise.resolve();
    },
    windows: async () => await Promise.resolve([]),
    ...over,
  };
  return {
    asks: async (what: Record<string, unknown>): Promise<unknown> => {
      const asking = agentAsk({ turn: 1, window: WINDOW, ...what });
      if (asking === undefined) {
        return "invalid";
      }
      const said = await new Agent(all, () => isOn).do(asking.ask);
      return said?.did;
    },
    // Of the pointer, the keyboard and the programs.
    did: () => did.splice(0).filter((one) => !one.startsWith("rest")),
    // Somebody else has it now.
    ends: () => {
      isOn = false;
    },
  };
};

const keyAsk = (name: string) =>
  agentAsk({ do: "key", key: name, turn: 1, window: WINDOW });

const lineTo = (agent: Desktop["agent"], now: { turn: number }) => {
  const desktop: Desktop = {
    agent,
    do: async (_steps, goes) => await Promise.resolve(goes()),
    pictures: new Pictures(),
    release: async () => {
      await Promise.resolve();
    },
  };
  const line = linesOf(desktop, { is: (turn) => turn === now.turn }).get(
    "agent"
  );
  const [near, far] = duplexPair();
  const over = (async () => {
    try {
      await line?.(far);
    } catch {
      // It hung up.
    }
  })();
  return {
    asks: async (what: unknown): Promise<unknown> => {
      near.write(`${JSON.stringify(what)}\n`);
      return JSON.parse(await firstLine(near));
    },
    hangsUp: async () => {
      near.destroy();
      far.destroy();
      await over;
    },
    near,
  };
};

// One that answers each line with what this says, in Node's own words.
const eyesOf = (says: string) => {
  let starts = 0;
  const eyes = new Eyes(() => {
    starts += 1;
    const program = `require("node:readline").createInterface({ input: process.stdin })
      .on("line", (line) => { const n = ${starts}; ${says} });`;
    return spawn(process.execPath, ["-e", program], {
      stdio: ["pipe", "pipe", "ignore"],
    });
  });
  return { eyes, starts: () => starts };
};
const say = (v: unknown): string =>
  `process.stdout.write(${JSON.stringify(`${JSON.stringify(v)}\n`)});`;

describe("what an agent may ask", () => {
  it("is one of a few things, in the words they have", () => {
    const pointed = { item: spotOf(SAVE), turn: 1, window: WINDOW };
    const fine = [
      { do: "look", turn: 1 },
      { do: "files", turn: 1 },
      { do: "open", program: "documents", turn: 1 },
      { do: "open", file: "a/nota.txt", turn: 1 },
      { do: "front", turn: 1, window: WINDOW },
      { do: "click", ...pointed },
      { do: "click", ...pointed, button: "right", times: 1 },
      { do: "scroll", ...pointed, down: -3 },
      { do: "type", text: "Olá", turn: 1, window: WINDOW },
      { do: "key", key: "ctrl+shift+s", turn: 1, window: WINDOW },
    ];
    expect(fine.filter((one) => agentAsk(one) === undefined)).toStrictEqual([]);
    const wrong: unknown[] = [
      null,
      "look",
      { do: "look" },
      { do: "look", turn: 0 },
      { do: "run", turn: 1, window: WINDOW },
      { do: "open", turn: 1 },
      { do: "open", program: "constructor", turn: 1 },
      { do: "open", file: "../nota.txt", turn: 1 },
      { do: "open", file: "nota.txt", program: "text", turn: 1 },
      { do: "front", turn: 1 },
      { do: "front", turn: 1, window: { program: "sh", title: "" } },
      { do: "click", turn: 1, window: WINDOW },
      { do: "click", ...pointed, times: 9 },
      { do: "click", ...pointed, item: { ...pointed.item, kind: "x" } },
      { do: "scroll", ...pointed, down: 0 },
      { do: "press", ...pointed },
      { do: "type", text: "", turn: 1, window: WINDOW },
      { do: "type", text: "x", turn: 1 },
      { do: "type", item: {}, text: "x", turn: 1, window: WINDOW },
    ];
    expect(wrong.filter((one) => agentAsk(one) !== undefined)).toStrictEqual(
      []
    );
  });

  it("has only keys that write no letter", () => {
    expect(AGENT_KEYS.filter((one) => keyAsk(one) === undefined)).toStrictEqual(
      []
    );
    const letters = ["a", "1", "shift+a", "ctrl+alt+t", "alt+f4", "f4", "+"];
    expect(letters.filter((one) => keyAsk(one) !== undefined)).toStrictEqual(
      []
    );
  });
});

describe("an agent that writes", () => {
  it("does so in what is typed in, and is told what is there then", async () => {
    const at = body(lookWith([FIELD]));
    await expect(at.asks({ do: "type", text: "oi" })).resolves.toBe("yes");
    expect(at.did()).toStrictEqual(stepsOf({ do: "type", text: "oi" }));
    await expect(at.asks({ do: "key", key: "ctrl+s" })).resolves.toBe("yes");
    expect(at.did()).toHaveLength(1);
  });

  it.each<[string, Look, Secret]>([
    ["the password field", lookWith([SECRET]), "focused"],
    [
      "a password field, with a button that says it is typed in",
      lookWith([{ ...SAVE, is: ["focused"] }, SECRET]),
      "focused",
    ],
    ["one that is out of view", lookWith([FIELD]), "focused"],
    [
      "one that doesn't say it is typed in",
      lookWith([{ ...SECRET, is: ["writable"] }]),
      "there",
    ],
  ])("does nothing at all in %s", async (_name, look, secret) => {
    const at = body(look, {}, secret);
    await expect(at.asks({ do: "type", text: "x" })).resolves.toBe("secret");
    for (const key of ["space", "ctrl+v", "backspace", "enter"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(at.asks({ do: "key", key })).resolves.toBe("secret");
    }
    expect(at.did()).toStrictEqual([]);
  });

  it.each([
    [
      "the window is another",
      lookWith([FIELD], { front: { ...WINDOW, title: "Other" } }),
      "changed",
    ],
    ["no window is open", lookWith([], { front: undefined }), "changed"],
    [
      "what was read is typed in no more",
      lookWith([item({ name: "Other" })]),
      "changed",
    ],
    [
      "nothing says what is typed in, and a part is missing",
      lookWith([], { whole: false }),
      "focus",
    ],
  ])("does nothing when %s", async (_name, look, why) => {
    const at = body(look);
    await expect(
      at.asks({ do: "type", item: spotOf(FIELD), text: "x" })
    ).resolves.toBe(why);
    await expect(
      at.asks({ do: "key", item: spotOf(FIELD), key: "enter" })
    ).resolves.toBe(why);
    expect(at.did()).toStrictEqual([]);
  });

  it("goes on beside a password field that isn't what is typed in", async () => {
    const at = body(lookWith([FIELD, { ...SECRET, is: [] }]), {}, "there");
    await expect(at.asks({ do: "type", text: "x" })).resolves.toBe("yes");
  });

  it("believes no button of what is typed in when a part is missing", async () => {
    const part = { whole: false };
    const button = body(lookWith([{ ...SAVE, is: ["focused"] }], part));
    await expect(button.asks({ do: "key", key: "enter" })).resolves.toBe(
      "focus"
    );
    expect(button.did()).toStrictEqual([]);
    // A large sheet is never read whole, and its cells don't say they are written in.
    const cell = item({ is: ["focused"], kind: "cell", name: "A1" });
    for (const one of [cell, FIELD, { ...COPY, is: ["focused" as const] }]) {
      const at = body(lookWith([one], part));
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(at.asks({ do: "key", key: "enter" })).resolves.toBe("yes");
    }
  });

  it("writes only where letters go", async () => {
    const button = body(lookWith([{ ...SAVE, is: ["focused"] }]));
    await expect(button.asks({ do: "type", text: "x" })).resolves.toBe("focus");
    await expect(button.asks({ do: "key", key: "enter" })).resolves.toBe("yes");
    expect(button.did()).toHaveLength(1);
    // The menu takes them, whatever says it is typed in.
    const menu = body(lookWith([FIELD, COPY]));
    await expect(menu.asks({ do: "type", text: "x" })).resolves.toBe("focus");
    expect(menu.did()).toStrictEqual([]);
    await expect(menu.asks({ do: "key", key: "escape" })).resolves.toBe("yes");
  });

  it("ends no line where only one fits", async () => {
    const at = body(lookWith([item({ is: ["focused", "writable"] })]));
    await expect(at.asks({ do: "type", text: "a\nb" })).resolves.toBe("lines");
    await expect(at.asks({ do: "type", text: "a\tb" })).resolves.toBe("lines");
    expect(at.did()).toStrictEqual([]);
    const sheet = item({ is: ["focused", "writable"], kind: "table" });
    const cells = body(lookWith([sheet]));
    await expect(cells.asks({ do: "type", text: "1\t2\n" })).resolves.toBe(
      "yes"
    );
  });
});

describe("an agent that points", () => {
  const click = { do: "click", item: spotOf(SAVE) };

  it("goes there first, and clicks on what is under it by then", async () => {
    const at = body(lookWith([SAVE]));
    await expect(at.asks(click)).resolves.toBe("yes");
    const [move, press] = at.did();
    expect(move).toMatch(/^mousemove \d+ \d+$/u);
    expect(press).toContain("click");
  });

  it("clicks on what moved a little, where it is now", async () => {
    const moved = { ...SAVE, at: { ...SAVE.at, x: SAVE.at.x + 3 } };
    const at = body(lookWith([moved]));
    await expect(at.asks(click)).resolves.toBe("yes");
    expect(at.did()[0]).toBe(
      `mousemove ${moved.at.x + moved.at.width / 2} ${moved.at.y + moved.at.height / 2}`
    );
  });

  it.each([
    ["is called something else", { name: "Delete" }],
    ["is somewhere else", { at: { ...SAVE.at, y: 200 } }],
    ["is in a menu now", { over: true }],
    ["is another kind of thing", { kind: "link" as const }],
  ])("touches nothing that %s", async (_name, over) => {
    const at = body(lookWith([{ ...SAVE, ...over }]));
    await expect(at.asks(click)).resolves.toBe("changed");
    expect(at.did()).toStrictEqual([]);
  });

  it.each<[string, Under | undefined]>([
    ["another program's window", { at: AT, isLoose: false, pid: 7 }],
    ["a menu", { at: AT, isLoose: true, pid: PID }],
    ["another window of it", { at: { ...AT, x: 90 }, isLoose: false, pid: 41 }],
    ["only the background", undefined],
  ])("doesn't click when %s is under it", async (_name, under) => {
    const at = body(lookWith([SAVE]), {
      under: async () => await Promise.resolve(under),
    });
    await expect(at.asks(click)).resolves.toBe("changed");
    expect(at.did()).toStrictEqual([
      expect.stringMatching(/^mousemove \d+ \d+$/u),
    ]);
  });

  it("clicks in the menu of the program it is of, and of no other", async () => {
    const look = lookWith([COPY]);
    const over: Partial<Body> = {
      see: async () =>
        await Promise.resolve({
          at: AT,
          look,
          over: 50,
          pid: PID,
          secret: "none",
        }),
    };
    const on = { do: "click", item: spotOf(COPY) };
    for (const [pid, did] of [
      [50, "yes"],
      [PID, "changed"],
    ] as const) {
      const at = body(look, {
        ...over,
        under: async () =>
          await Promise.resolve({ at: AT, isLoose: true, pid }),
      });
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(at.asks(on)).resolves.toBe(did);
    }
  });

  it("stops where it is when somebody takes over", async () => {
    const at = body(lookWith([SAVE]), {
      under: async () => {
        at.ends();
        return await Promise.resolve({ at: AT, isLoose: false, pid: PID });
      },
    });
    await expect(at.asks(click)).resolves.toBeUndefined();
    expect(at.did()).toHaveLength(1);
  });

  it("asks nothing more of the desktop once somebody took over", async () => {
    const under = vi.fn<Body["under"]>();
    const see = vi.fn<Body["see"]>(
      async () =>
        await Promise.resolve({
          at: AT,
          look: lookWith([SAVE]),
          over: undefined,
          pid: PID,
          secret: "none",
        })
    );
    const at = body(lookWith([SAVE]), {
      does: async () => {
        at.ends();
        return await Promise.resolve(true);
      },
      see,
      under,
    });
    await expect(at.asks(click)).resolves.toBeUndefined();
    expect(under).not.toHaveBeenCalled();
    expect(see).toHaveBeenCalledOnce();
    // Nor is one that comes late even read for.
    await expect(at.asks(click)).resolves.toBeUndefined();
    expect(see).toHaveBeenCalledOnce();
  });
});

describe("an agent that opens something", () => {
  it("waits for its window, and starts it once", async () => {
    let looks = 0;
    const at = body(lookWith([]), {
      windows: async () => {
        looks += 1;
        const one = { ...WINDOW, id: 9, pid: PID };
        return await Promise.resolve(looks > 3 ? [one] : []);
      },
    });
    await expect(at.asks({ do: "open", program: "text" })).resolves.toBe("yes");
    expect(looks).toBe(4);
    expect(at.did()).toStrictEqual([`starts ${STARTS.text.join(" ")}`]);
  });

  it("opens a file that is there, with a program for it", async () => {
    const folder = { ...FILE, isFolder: true, name: "pasta.txt" };
    const files = [FILE, folder, { ...FILE, name: "x.zip" }];
    const at = body(lookWith([]), {
      files: async () => await Promise.resolve({ files, whole: true }),
    });
    await expect(at.asks({ do: "open", file: FILE.name })).resolves.toBe("yes");
    expect(at.did()).toStrictEqual([
      `starts ${STARTS.text.join(" ")} /work/Files/nota.txt`,
    ]);
    for (const file of ["pasta.txt", "x.zip", "other.txt"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await expect(at.asks({ do: "open", file })).resolves.toBe("missing");
    }
    expect(at.did()).toStrictEqual([]);
  });

  it("looks up a file directly when the listing is cut", async () => {
    const at = body(lookWith([]), {
      file: async (name: string) => await Promise.resolve(name === FILE.name),
      files: async () =>
        await Promise.resolve({
          files: Array.from({ length: 500 }, (_, index) => ({
            ...FILE,
            name: `a${index}.txt`,
          })),
          whole: false,
        }),
    });
    await expect(at.asks({ do: "open", file: FILE.name })).resolves.toBe("yes");
    await expect(at.asks({ do: "open", file: "other.txt" })).resolves.toBe(
      "missing"
    );
    expect(at.did()).toStrictEqual([
      `starts ${STARTS.text.join(" ")} /work/Files/nota.txt`,
    ]);
  });

  it("starts nothing once somebody took over", async () => {
    const at = body(lookWith([]), {
      windows: async () => {
        at.ends();
        return await Promise.resolve([]);
      },
    });
    await expect(
      at.asks({ do: "open", program: "text" })
    ).resolves.toBeUndefined();
    expect(at.did()).toStrictEqual([]);
  });

  it("puts one that is open in front, and none that isn't", async () => {
    const at = body(lookWith([]), {
      windows: async () =>
        await Promise.resolve([
          { ...WINDOW, id: 8, pid: PID, title: "Other" },
          { ...WINDOW, id: 9, pid: PID },
        ]),
    });
    await expect(at.asks({ do: "front" })).resolves.toBe("yes");
    expect(at.did()).toStrictEqual(["windowactivate 9"]);
    await expect(
      at.asks({ do: "front", window: { ...WINDOW, program: "pdf" } })
    ).resolves.toBe("changed");
  });
});

describe("an agent's line", () => {
  const LOOK = lookWith([FIELD]);
  const yes: Answer = { did: "yes", look: LOOK };

  it("says what was done, and then what is there", async () => {
    const { asks, near } = lineTo(async () => await Promise.resolve(yes), {
      turn: 1,
    });
    const inside = JSON.stringify({ look: LOOK });
    await expect(asks({ do: "look", turn: 1 })).resolves.toStrictEqual({
      did: "yes",
      ok: true,
      size: Buffer.byteLength(inside),
      turn: 1,
    });
    await vi.waitFor(() => {
      expect(String(near.read())).toBe(inside);
    });
  });

  it("says nothing of the desktop once it is another's turn", async () => {
    const now = { turn: 1 };
    const { asks } = lineTo(async (_ask, goes) => {
      now.turn = 2;
      expect(goes()).toBeFalsy();
      return await Promise.resolve(yes);
    }, now);
    await expect(asks({ do: "look", turn: 1 })).resolves.toStrictEqual({
      error: "turn",
      ok: false,
    });
  });

  it("goes on after what it can't do, and says why in one word", async () => {
    let isBroken = true;
    const { asks } = lineTo(
      async () => {
        if (isBroken) {
          isBroken = false;
          throw new Error("something of the box's own");
        }
        return await Promise.resolve(yes);
      },
      { turn: 1 }
    );
    await expect(asks({ do: "run", turn: 1 })).resolves.toStrictEqual({
      error: "invalid",
      ok: false,
    });
    await expect(asks({ do: "look", turn: 1 })).resolves.toStrictEqual({
      error: "broken",
      ok: false,
    });
    await expect(asks({ do: "look", turn: 1 })).resolves.toMatchObject({
      ok: true,
    });
  });

  it("does no more for one who hung up", async () => {
    let goesOn: (() => boolean) | undefined;
    const line = lineTo(
      async (_ask, goes) => {
        goesOn = goes;
        await line.hangsUp();
        return yes;
      },
      { turn: 1 }
    );
    line.near.write(`${JSON.stringify({ do: "look", turn: 1 })}\n`);
    await vi.waitFor(() => {
      expect(goesOn?.()).toBeFalsy();
    });
  });
});

describe("what reads the windows", () => {
  const LOOK = lookWith([]);

  it("is started when it is first asked, and once", async () => {
    const { eyes, starts } = eyesOf(
      say({ at: AT, look: LOOK, pid: PID, secret: "there" })
    );
    expect(starts()).toBe(0);
    const [one, two] = await Promise.all([eyes.look(), eyes.look()]);
    expect(one).toStrictEqual({
      at: AT,
      look: LOOK,
      over: undefined,
      pid: 41,
      secret: "there",
    });
    expect(two).toStrictEqual(one);
    expect(starts()).toBe(1);
    eyes.end();
  });

  it("is believed only as far as what it says is one", async () => {
    const { eyes } = eyesOf(
      `if (n === 1) { ${say({ look: { ...LOOK, items: [SECRET, {}] }, secret: "none" })} } else ${say({ look: LOOK })}`
    );
    await expect(eyes.look()).rejects.toThrow("Not a look");
    // Nor without a word on the passwords.
    eyes.end();
    await expect(eyes.look()).rejects.toThrow("Not a look");
    await expect(eyes.under(1, 1)).resolves.toBeUndefined();
    await expect(eyes.windows()).resolves.toStrictEqual([]);
    eyes.end();
  });

  it("is another one after it ended, or said something else", async () => {
    const { eyes, starts } = eyesOf(
      `if (n === 1) process.exit(); else if (n === 2) console.log("no"); else ${say({ look: LOOK, secret: "none" })}`
    );
    await expect(eyes.look()).rejects.toThrow("ended before");
    await expect(eyes.look()).rejects.toThrow("JSON");
    await expect(eyes.look()).resolves.toMatchObject({ look: LOOK });
    expect(starts()).toBe(3);
    eyes.end();
  });

  it("is ended when it takes too long, and what it says late is nobody's", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { eyes, starts } = eyesOf(
        `if (n > 1) { ${say({ look: LOOK, secret: "none" })} }`
      );
      const [late] = await Promise.all([
        Promise.allSettled([eyes.look()]),
        vi.advanceTimersByTimeAsync(PASSING.eyesMs),
      ]);
      expect(late).toMatchObject([{ status: "rejected" }]);
      await expect(eyes.look()).resolves.toMatchObject({ look: LOOK });
      expect(starts()).toBe(2);
      eyes.end();
    } finally {
      vi.useRealTimers();
    }
  });
});
