// The hands of whoever is in control of an agent's desktop: what each thing
// done over its screen asks for (src/renderer/src/desk-acts.ts), and in what
// order (desk-hands.ts).
import { setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  added,
  lettersIn,
  manyOf,
  pressOf,
  typeActs,
} from "../src/renderer/src/desk-acts";
import { AT_REST, DeskHands } from "../src/renderer/src/desk-hands";
import type { HandsState } from "../src/renderer/src/desk-hands";
import { deferred } from "../src/runner/browser/deferred.ts";
import { ACT_LIMITS } from "../src/runner/desk/act-limits.ts";
import { askingOf } from "../src/runner/desk/acts.ts";
import type { Act } from "../src/runner/desk/acts.ts";
import { isQuick } from "../src/runner/desk/letters.ts";
import { DESK_LIMITS } from "../src/shared/desks";

type Pressed = Parameters<typeof pressOf>[0];
const key = (
  name: string,
  { altGr = false, ...more }: Partial<Pressed> & { altGr?: boolean } = {}
): Pressed => ({
  altKey: false,
  code: "",
  ctrlKey: false,
  getModifierState: (one) => one === "AltGraph" && altGr,
  isComposing: false,
  key: name,
  metaKey: false,
  shiftKey: false,
  ...more,
});
const types = (text: string): Act => ({ do: "type", text });
const move = (x: number): Act => ({ do: "move", x, y: 0 });
const click = (x: number): Act => ({ button: "left", do: "press", x, y: 0 });
const letGo = (x: number): Act => ({ button: "left", do: "release", x, y: 0 });
const FREE: Act = { do: "free" };
const boxHears = (act: unknown): Act | undefined =>
  askingOf(typeof act === "object" ? { ...act, turn: 1 } : act)?.act;
const wheel = (down: number): Act => ({ do: "scroll", down, x: 0, y: 0 });

const handsOver = () => {
  const sent: (readonly Act[])[] = [];
  const said: HandsState[] = [];
  const answers: ReturnType<typeof deferred<undefined>>[] = [];
  const hands = new DeskHands(
    async (acts) => {
      sent.push(acts);
      const answer = deferred<undefined>();
      answers.push(answer);
      await answer.promise;
    },
    (now) => {
      said.push(now);
    }
  );
  const answered = async (n: number): Promise<void> => {
    answers[n]?.resolve(undefined);
    await setTimeout(1);
  };
  const failed = async (n: number): Promise<void> => {
    answers[n]?.reject(new Error("no answer"));
    await setTimeout(1);
  };
  return { answered, failed, hands, said, sent };
};

// What is held down on a desktop, whatever page asks for it.
const desktop = () => {
  const held = new Set<string>();
  let dragged = false;
  let at = 0;
  let loses: "after" | "before" | undefined;
  const does = (act: Act): void => {
    if (act.do === "free") {
      held.clear();
    } else if (act.do === "press") {
      held.add(act.button);
      dragged = false;
    } else if (act.do === "release") {
      held.delete(act.button);
    } else if (act.do === "move") {
      dragged ||= held.size > 0;
      ({ x: at } = act);
    }
  };
  return {
    at: () => at,
    down: () => [...held],
    dragged: () => dragged,
    handsOf: (): DeskHands =>
      new DeskHands(async (acts) => {
        await Promise.resolve();
        const how = loses;
        loses = undefined;
        if (how !== "before") {
          for (const act of acts) {
            does(act);
          }
        }
        if (how !== undefined) {
          throw new Error("no answer");
        }
      }, vi.fn<(now: HandsState) => void>()),
    isLosing: () => loses !== undefined,
    // The next request, on its way there or on its way back.
    loses: (how: "after" | "before") => {
      loses = how;
    },
  };
};

describe("a key pressed over the screen of an agent's desktop", () => {
  it("is one there when it writes nothing", () => {
    expect(pressOf(key("Backspace"), false)).toStrictEqual({
      do: "key",
      key: "backspace",
      with: [],
    });
    expect(
      pressOf(key("ArrowLeft", { ctrlKey: true, shiftKey: true }), false)
    ).toStrictEqual({ do: "key", key: "arrowleft", with: ["ctrl", "shift"] });
    expect(pressOf(key("Enter"), false)).toStrictEqual(types("\n"));
    expect(pressOf(key("Enter", { shiftKey: true }), false)).toStrictEqual({
      do: "key",
      key: "enter",
      with: ["shift"],
    });
  });

  it("is left to the field when it writes, or is half of an accent", () => {
    for (const e of [
      key("a"),
      key("Ç", { shiftKey: true }),
      key("Dead"),
      key("Shift", { shiftKey: true }),
      key("Enter", { isComposing: true }),
      // Windows says Ctrl and Alt for AltGr.
      key("@", { altGr: true, altKey: true, ctrlKey: true }),
    ]) {
      expect(pressOf(e, false)).toBeUndefined();
    }
    expect(pressOf(key("ø", { altKey: true }), true)).toBeUndefined();
  });

  it("goes with Ctrl and Alt, by its place when it writes no Latin letter", () => {
    const ctrl = { ctrlKey: true };
    expect(pressOf(key("S", ctrl), false)).toStrictEqual({
      do: "key",
      key: "s",
      with: ["ctrl"],
    });
    expect(pressOf(key("ы", { ...ctrl, code: "KeyS" }), false)).toStrictEqual({
      do: "key",
      key: "s",
      with: ["ctrl"],
    });
    expect(pressOf(key(" ", ctrl), false)).toStrictEqual({
      do: "key",
      key: "space",
      with: ["ctrl"],
    });
    expect(pressOf(key("f", { altKey: true }), false)).toStrictEqual({
      do: "key",
      key: "f",
      with: ["alt"],
    });
    expect(pressOf(key("v", ctrl), false)).toBe("paste");
  });

  it("is Ctrl there when it is Cmd on a Mac, but for what is the Mac's own", () => {
    const cmd = { metaKey: true };
    expect(pressOf(key("c", cmd), true)).toStrictEqual({
      do: "key",
      key: "c",
      with: ["ctrl"],
    });
    expect(pressOf(key("v", cmd), true)).toBe("paste");
    for (const own of ["q", "w", "r", "t", "n"]) {
      expect(pressOf(key(own, cmd), true)).toBeUndefined();
    }
    // The Windows key is Windows's.
    expect(pressOf(key("c", cmd), false)).toBeUndefined();
  });

  it("is always one that the box knows", () => {
    const named = "Tab Escape Delete Insert Home End PageUp PageDown F1 F12";
    for (const name of named.split(" ")) {
      const act = pressOf(key(name), false);
      expect(act).toBeTypeOf("object");
      expect(boxHears(act)).toStrictEqual(act);
    }
  });
});

describe("a text for an agent's desktop", () => {
  it("is cut in parts that each fit, and loses nothing", () => {
    const text = `${"a b".repeat(1500)}${"漢".repeat(600)}\nfim`;
    const acts = typeActs(text);
    const parts = acts.map((act) => (act.do === "type" ? act.text : ""));
    expect(parts.join("")).toBe(text);
    expect(parts.length).toBeGreaterThan(4);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(ACT_LIMITS.text);
      const slow = Array.from(part, isQuick).filter((quick) => !quick);
      expect(slow.length).toBeLessThanOrEqual(ACT_LIMITS.slow);
      expect(boxHears(types(part))).toStrictEqual(types(part));
    }
    expect(manyOf(acts)).toBe(1);
  });

  it("has whole letters and lines of one kind", () => {
    expect(typeActs("cafe\u0301\r\nna\u0303o\r")).toStrictEqual([
      types("caf\u00E9\nn\u00E3o\n"),
    ]);
    expect(typeActs("a\u0000b\u000Bc\uD800d")).toStrictEqual([types("abcd")]);
    expect(typeActs("")).toStrictEqual([]);
  });

  it("goes with what was typed just before, while both fit", () => {
    expect(added([types("a")], types("b"))).toStrictEqual([types("ab")]);
    const full = types("a".repeat(ACT_LIMITS.text));
    expect(added([full], types("b"))).toStrictEqual([full, types("b")]);
    expect(lettersIn([full, move(1), types("b")])).toBe(ACT_LIMITS.text + 1);
  });

  it("is of one request only as far as it fits", () => {
    const half = types("a".repeat(ACT_LIMITS.text / 2));
    expect(manyOf([half, click(1), half, click(1), half])).toBe(4);
    const clicks = Array.from({ length: 70 }, () => click(1));
    expect(manyOf(clicks)).toBe(DESK_LIMITS.acts);
  });
});

describe("a pointer over the screen of an agent's desktop", () => {
  it("is only where it is now, and a wheel is turned further", () => {
    expect(added([move(0.1)], move(0.2))).toStrictEqual([move(0.2)]);
    expect(added([click(0.1)], move(0.2))).toStrictEqual([
      click(0.1),
      move(0.2),
    ]);
    expect(added([wheel(2)], wheel(3))).toStrictEqual([wheel(5)]);
    expect(added([wheel(2)], wheel(-1))).toHaveLength(2);
    expect(added([wheel(ACT_LIMITS.scroll)], wheel(1))).toHaveLength(2);
  });
});

describe("the hands on an agent's desktop", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ask one thing at a time, in order, and send each repeat of a held key", async () => {
    const { answered, hands, sent } = handsOver();
    const back: Act = { do: "key", key: "backspace", with: [] };
    hands.do(click(0.5));
    hands.do(back);
    hands.do(back);
    hands.do(back);
    hands.do(types("ok"));
    expect(sent).toStrictEqual([[FREE, click(0.5)]]);
    await answered(0);
    expect(sent.slice(1)).toStrictEqual([[back, back, back, types("ok")]]);
    await answered(1);
    expect(sent).toHaveLength(2);
  });

  it("throw away what waited when one isn't confirmed, and say so", async () => {
    const { failed, hands, said, sent } = handsOver();
    hands.do(click(0.5));
    hands.do(types("a password"));
    await failed(0);
    expect(said.at(-1)).toStrictEqual({ isStopped: true, letters: 0 });
    hands.do(types("and more"));
    await setTimeout(5);
    // Not even the one that failed goes again by itself.
    expect(sent).toStrictEqual([[FREE, click(0.5)]]);

    hands.resume();
    expect(said.at(-1)).toStrictEqual(AT_REST);
    hands.do(types("again"));
    expect(sent.at(-1)).toStrictEqual([FREE, types("again")]);
  });

  // The ways in which a button is still down there, and the page that goes on
  // doesn't know. Each ends with hands whose person holds nothing.
  it.each<[string, (desk: ReturnType<typeof desktop>) => Promise<DeskHands>]>([
    [
      "its release was lost, and they left the page and came back",
      async ({ handsOf, loses }) => {
        const hands = handsOf();
        hands.do(click(0.1));
        await setTimeout(1);
        loses("before");
        hands.do(letGo(0.3));
        await setTimeout(1);
        hands.drop();
        return handsOf();
      },
    ],
    [
      "the page was loaded again with it down",
      async ({ handsOf }) => {
        handsOf().do(click(0.1));
        await setTimeout(1);
        return handsOf();
      },
    ],
    [
      "nobody confirmed its press, and it came up while they were stopped",
      async ({ handsOf, loses }) => {
        const hands = handsOf();
        loses("after");
        hands.do(click(0.1));
        await setTimeout(1);
        hands.do(letGo(0.3));
        hands.resume();
        return hands;
      },
    ],
    [
      "a text was given up before its release",
      async ({ handsOf }) => {
        const hands = handsOf();
        const text = typeActs("a".repeat(ACT_LIMITS.text * 3));
        hands.do(click(0.1), ...text, letGo(0.3));
        hands.drop();
        await setTimeout(1);
        return hands;
      },
    ],
    [
      "the first thing they did was lost",
      async (desk) => {
        desk.handsOf().do(click(0.1));
        await setTimeout(1);
        const hands = desk.handsOf();
        desk.loses("before");
        hands.do(move(0.2));
        await setTimeout(1);
        return hands;
      },
    ],
  ])("drag nothing when %s", async (_when, held) => {
    const desk = desktop();
    const hands = await held(desk);
    expect(desk.down()).toStrictEqual(["left"]);
    hands.do(move(0.6));
    await vi.waitFor(() => {
      expect(desk.at()).toBe(0.6);
    });
    expect(desk.dragged()).toBeFalsy();
    // And what they press themselves does drag.
    hands.do(click(0.6), move(0.8));
    await vi.waitFor(() => {
      expect(desk.at()).toBe(0.8);
    });
    expect(desk.dragged()).toBeTruthy();
  });

  it("let nothing go in the middle of a drag, though a move is lost", async () => {
    const desk = desktop();
    const hands = desk.handsOf();
    hands.do(click(0.1));
    await setTimeout(1);
    desk.loses("before");
    hands.do(move(0.2));
    await vi.waitFor(() => {
      expect(desk.isLosing()).toBeFalsy();
    });
    hands.do(move(0.6));
    await vi.waitFor(() => {
      expect(desk.at()).toBe(0.6);
    });
    expect(desk.dragged()).toBeTruthy();
  });

  it("go on after a pointer that only moved", async () => {
    const { failed, hands, said, sent } = handsOver();
    hands.do(move(0.1));
    hands.do(click(0.5));
    await failed(0);
    expect(sent.at(-1)).toStrictEqual([FREE, click(0.5)]);
    expect(said).toStrictEqual([]);
  });

  it("send where the pointer is a few times a second", async () => {
    // On a clock that only moves when told to: on a busy machine, more than the
    // time between two moves can pass from one line here to the next.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const { answered, hands, sent } = handsOver();
    hands.do(move(0.1));
    await answered(0);
    hands.do(move(0.2));
    hands.do(move(0.3));
    await vi.advanceTimersByTimeAsync(79);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.slice(1)).toStrictEqual([[move(0.3)]]);
    await answered(1);
    // A click doesn't wait for that: not a moment has passed.
    hands.do(click(0.5));
    expect(sent.slice(2)).toStrictEqual([[click(0.5)]]);
    await answered(2);
    // Behind a move that waits already, it goes with it, and after it.
    hands.do(move(0.6));
    hands.do(click(0.7));
    await vi.advanceTimersByTimeAsync(80);
    expect(sent.slice(3)).toStrictEqual([[move(0.6), click(0.7)]]);
  });

  it("say how much of a long text is still to be typed, and stop it", async () => {
    const { answered, hands, said, sent } = handsOver();
    hands.do(...typeActs("a".repeat(ACT_LIMITS.text * 3)));
    expect(said.at(-1)?.letters).toBe(ACT_LIMITS.text * 2);
    await answered(0);
    expect(said.at(-1)?.letters).toBe(ACT_LIMITS.text);
    hands.drop();
    expect(said.at(-1)).toStrictEqual(AT_REST);
    await answered(1);
    expect(sent).toHaveLength(2);
  });
});
