// The question that comes up on a card may be one to write an answer to: its
// field takes the focus, and it has a microphone in the corner. What answered the
// one before it isn't over yet: the key is still down, and wrote in the field, or
// there is a second click to come, and it fell on the microphone, which records as
// soon as it is pressed, or offers to turn dictation on when it is off. And the
// keys that compose a character in that field, which are the keyboard's, as are
// those of dictation where the server has none. The real card and dictation, with
// the microphone itself and the server replaced.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Recording } from "../src/renderer/src/voice";
import { L, setLang } from "../src/shared/lang";
import type { Decision } from "../src/shared/questions";
import type { Method, Params, Result } from "../src/shared/rpc";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";
import { latch } from "./helpers/latch";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
// Where each thing is on the page, for a test that needs one beside another.
let places = new Map<Element | undefined, { left: number; width: number }>();
Object.assign(document, {
  elementFromPoint: (x: number) =>
    [...places].find(
      ([, { left, width }]) => x >= left && x < left + width
    )?.[0] ?? null,
  oninput: null,
});
// What follows the presses on the page hears each one before what it falls on, as
// in a browser. linkedom would tell it last.
const hearsFirst: ((event: Event) => void)[] = [];
const listen = document.addEventListener.bind(document);
Object.assign(document, {
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions
  ) => {
    if (type === "pointerdown" && options?.capture === true) {
      hearsFirst.push(listener);
    } else {
      listen(type, listener, options);
    }
  },
});
Object.assign(window, { getSelection: () => ({ rangeCount: 0 }) });
Object.assign(window.HTMLElement.prototype, {
  // linkedom leaves the focus where it is.
  blur: () => {
    document.body.focus();
  },
  getBoundingClientRect(this: Element) {
    return { height: 20, left: 0, top: 90, width: 0, ...places.get(this) };
  },
  setPointerCapture: noop,
});
// What a field opens with, which linkedom doesn't show in it.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: Element) {
    return this.textContent;
  },
  set(this: Element, text: string) {
    this.textContent = text;
  },
});
Object.assign(globalThis, {
  Element: window.Element,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  window,
});
const { active, focus, press } = keyboardOf({ document, window });
focusShows(window, () => true);

const COLOR: Decision = {
  kind: "single",
  options: [{ label: "Red" }, { label: "Blue" }],
  question: "Which color?",
};
const REASON: Decision = { kind: "text", question: "Why?" };
const PLACE: Decision = { kind: "text", question: "Where?" };

type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
// Whether the person has turned dictation on, and when the server says so.
let isOn = true;
let voiceKnown = Promise.resolve();
// What the server was told.
const told = vi.fn<(method: Method) => void>();
const answers: Answers = {
  answerDecision: () => {
    told("answerDecision");
  },
  submitDecisions: () => {
    told("submitDecisions");
  },
  transcribe: () => ({ text: "It rains" }),
  voiceStatus: () =>
    isOn ? { bin: "/whisper", model: "/model", ready: true } : { ready: false },
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    if (method === "voiceStatus") {
      await voiceKnown;
    }
    return await Promise.resolve(answer(params!));
  },
}));
const record = vi.fn<() => Promise<Recording>>();
const finished = vi.fn<() => Promise<string>>();
vi.mock(import("../src/renderer/src/voice"), async (original) => ({
  ...(await original()),
  canRecord: () => true,
  record,
}));

const { createRoot } = await import("react-dom/client");
const { AskCard } = await import("../src/renderer/src/components/Decisions");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

type Find = () => Element | undefined;
const all = (selector: string): Element[] => [
  ...document.querySelectorAll(selector),
];
const body: Find = () => all(".ask__body")[0];
const field: Find = () => all(".ask__body textarea")[0];
const mic: Find = () => all(".ask__mic .voice-btn")[0];
const back: Find = () => all(".ask__nav button")[0];
const forward: Find = () => all(".ask__next")[0];
const option =
  (label: string): Find =>
  () =>
    all(".ask-option").find(
      (o) =>
        o.querySelector(".ask-option__label")?.firstChild?.textContent === label
    );
const other: Find = () => option(L("ui.decisions.somethingElse"))();
const next: Find = () =>
  all("button").find((b) => b.textContent.trim() === L("ui.decisions.next"));
const title = (): string | undefined => all(".ask__title")[0]?.textContent;
const isRecording = (): string | null | undefined =>
  mic()?.getAttribute("aria-pressed");
// Whether the balloon that turns dictation on is open, as the button says it too.
const isOffered = (): boolean => {
  const isShown = all(".voice-pop").length > 0;
  expect(mic()?.getAttribute("aria-expanded")).toBe(String(isShown));
  return isShown;
};

let root: Root;
// What is typed is kept by card for as long as the page is open.
let run = 0;
// When and where the last press was. The recording reads the same clock.
let now = 0;
let across = 0;

const show = async (page: ReactNode): Promise<void> => {
  await act(async () => {
    root.render(page);
    await settled();
  });
};
const card = (...questions: Decision[]): ReactNode => (
  <AskCard
    badge=""
    id={`card-${run}`}
    key="card"
    mode="answer"
    questions={questions}
  />
);

// Whether the browser goes on to do what it does with it.
const hear = async (
  el: Element,
  type: string,
  more: object = {}
): Promise<boolean> => {
  const event = Object.assign(
    new window.Event(type, { bubbles: true, cancelable: true }),
    more
  );
  await act(async () => {
    if (type === "pointerdown") {
      Object.assign(event, { target: el });
      for (const tell of hearsFirst) {
        tell(event);
      }
    }
    el.dispatchEvent(event);
    await settled();
  });
  return !event.defaultPrevented;
};

// Past what React keeps of the field, or it hears no change.
const text = Object.getOwnPropertyDescriptor(
  window.HTMLTextAreaElement.prototype,
  "value"
)!;
const textOf = (el: Element | undefined): string => {
  const value: unknown = text.get!.call(el);
  return String(value);
};
const written = (): string => textOf(field());
const typed = (was: string, key: string): string => {
  if (key === "Backspace") {
    return was.slice(0, -1);
  }
  return was + (key === "Enter" ? "\n" : key);
};
type Held = Parameters<typeof press>[1];
// A key, and what a browser does with it in a field when the page lets it. Where
// it sits on the keyboard is the same with Shift.
const type = async (key: string, held: Held = {}): Promise<void> => {
  const here = active();
  const isKept = await press(key, { code: key.toLowerCase(), ...held });
  if (!isKept && here.matches("textarea")) {
    text.set!.call(here, typed(textOf(here), key));
    await hear(here, "input");
  }
};
const hold = async (key: string, held: Held = {}): Promise<void> => {
  await type(key, { ...held, repeat: true });
  await type(key, { ...held, repeat: true });
};
// Words at once, where the focus is.
const write = async (words: string): Promise<void> => {
  const here = active();
  text.set!.call(here, words);
  await hear(here, "input");
};
// A key of a character being composed. The page doesn't take it: the keyboard
// needs it.
const compose = async (key: string): Promise<void> => {
  await expect(
    press(key, { code: key, isComposing: true })
  ).resolves.toBeFalsy();
};
// Esc on an accent still to be put on a letter, which is in the field until then.
const giveUp = async (): Promise<void> => {
  const was = textOf(active());
  await write(`${was}´`);
  await compose("Escape");
  await write(was);
};
// The browser goes on repeating Esc, with the character gone by then.
const holdEsc = async (): Promise<void> => {
  await expect(press("Escape", { repeat: true })).resolves.toBeTruthy();
  await expect(press("Escape", { repeat: true })).resolves.toBeTruthy();
};
// Whether the page took the keys that start dictation.
const dictate = async (held: Held = {}): Promise<boolean> => {
  const isTaken = await press(" ", { altKey: true, code: "Space", ...held });
  await act(async () => {
    await settled();
  });
  return isTaken;
};

interface Press {
  // How long after the one before, and how far from it.
  after?: number;
  away?: number;
  // Which click of the same burst it is, as the browser tells it.
  count?: number;
  // How long it is held down.
  held?: number;
  pointerType?: "mouse" | "touch";
}
const tap = async (
  find: Find,
  {
    after = 200,
    away = 0,
    count = 1,
    held = 0,
    pointerType = "mouse",
  }: Press = {}
): Promise<void> => {
  now += after;
  across += away;
  const el = find();
  expect(el).toBeDefined();
  const at = {
    clientX: across,
    clientY: 100,
    pointerId: 1,
    pointerType,
    timeStamp: now,
  };
  // What is pressed takes the focus.
  const mouseDown = async (): Promise<void> => {
    if (
      await hear(el!, "mousedown", { ...at, detail: count, timeStamp: now })
    ) {
      await focus(el);
    }
  };
  await hear(el!, "pointerdown", at);
  if (pointerType === "mouse") {
    await mouseDown();
  }
  now += held;
  await hear(el!, "pointerup", { ...at, timeStamp: now });
  // Of a finger, the browser tells it only once it is up.
  if (pointerType === "touch") {
    await mouseDown();
  }
  await hear(el!, "click", { ...at, detail: count, timeStamp: now });
};

beforeEach(() => {
  run += 1;
  now += 60_000;
  isOn = true;
  voiceKnown = Promise.resolve();
  places = new Map();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  setLang("pt");
  told.mockReset();
  finished.mockReset().mockResolvedValue("sound");
  record.mockReset().mockResolvedValue({ cancel: noop, stop: finished });
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await settled();
  });
  vi.restoreAllMocks();
});

describe("A key held down as the field of an answer comes up", () => {
  it("writes nothing there when it answered the question before", async () => {
    await show(card(COLOR, REASON));
    await focus(body());
    await type("1");
    expect(title()).toBe("Why?");
    expect(active()).toBe(field());
    await hold("1");
    expect(written()).toBe("");
    // Let go and pressed again, it writes at once, and goes on.
    await type("1");
    expect(written()).toBe("1");
    await hold("1");
    expect(written()).toBe("111");
  });

  it("writes nothing there when it opened Something else", async () => {
    await show(card(COLOR));
    await focus(body());
    await type("3");
    expect(active()).toBe(field());
    await hold("3");
    expect(written()).toBe("");
    await type("3");
    expect(written()).toBe("3");
  });

  it.each([
    { from: body, where: "on the card" },
    { from: () => document.body, where: "on the page" },
  ])(
    "writes nothing there when it is a letter pressed $where",
    async ({ from }) => {
      await show(card(COLOR, REASON));
      await focus(from());
      await type("a");
      await tap(option("Red"));
      expect(active()).toBe(field());
      await hold("a");
      expect(written()).toBe("");
      await type("b");
      await hold("b");
      expect(written()).toBe("bbb");
      // The one from before is still down.
      await hold("a");
      expect(written()).toBe("bbb");
    }
  );

  it("writes nothing there when it was writing the answer before", async () => {
    await show(card(PLACE, REASON));
    await focus(field());
    await type("a");
    await hold("a");
    expect(written()).toBe("aaa");
    await tap(next);
    expect(title()).toBe("Why?");
    expect(active()).toBe(field());
    await hold("a");
    expect(written()).toBe("");
  });

  it("erases nothing there", async () => {
    await show(card(COLOR, REASON));
    await tap(forward);
    await type("a");
    await type("b");
    await tap(back);
    expect(title()).toBe("Which color?");
    await focus(option("Red")());
    await type("Backspace");
    await tap(forward);
    expect(active()).toBe(field());
    expect(written()).toBe("ab");
    await hold("Backspace");
    expect(written()).toBe("ab");
    await type("Backspace");
    await hold("Backspace");
    expect(written()).toBe("");
  });

  it("breaks no line there", async () => {
    await show(card(COLOR, REASON));
    await focus(option("Red")());
    await type("Enter", { shiftKey: true });
    expect(title()).toBe("Why?");
    expect(active()).toBe(field());
    await hold("Enter", { shiftKey: true });
    expect(written()).toBe("");
    await type("Enter", { shiftKey: true });
    await hold("Enter", { shiftKey: true });
    expect(written()).toBe("\n\n\n");
  });
});

describe("A key held down in the field of an answer", () => {
  beforeEach(async () => {
    await show(card(REASON, COLOR));
    await focus(field());
  });

  it("goes on writing, also when Shift comes in between", async () => {
    await type("a");
    await hold("a");
    await press("Shift", { code: "ShiftLeft", shiftKey: true });
    await hold("A", { shiftKey: true });
    expect(written()).toBe("aaaAA");
  });

  it("goes on when it was putting a letter together", async () => {
    // Its press may not come to the page, only what it repeats.
    await press("Process", { code: "a", isComposing: true, repeat: true });
    await hold("a");
    expect(written()).toBe("aa");
  });

  it.each([
    { held: { metaKey: true }, key: "z", what: "a shortcut with Command" },
    { held: { ctrlKey: true }, key: "z", what: "a shortcut with Ctrl" },
    { held: {}, key: "Tab", what: "Tab" },
    { held: {}, key: "ArrowLeft", what: "an arrow" },
  ])(
    "is left alone, also pressed elsewhere, when it is $what",
    async ({ held, key }) => {
      await focus(body());
      await press(key, { ...held, code: key });
      await focus(field());
      await expect(
        press(key, { ...held, code: key, repeat: true })
      ).resolves.toBeFalsy();
    }
  );
});

describe("A character being composed in the field of an answer", () => {
  const inWriting = { from: field, question: REASON, what: "in writing" };
  const inOther = { from: other, question: COLOR, what: "Something else" };
  // Where an Esc of its own leaves the person, and whether the field stays.
  const offCard = { at: () => document.body, isOpen: true };
  const onCard = { at: body, isOpen: true };
  const closed = { at: body, isOpen: false };

  it.each([
    { ...inWriting, after: offCard, was: "" },
    { ...inWriting, after: offCard, was: "caf" },
    { ...inOther, after: closed, was: "" },
    { ...inOther, after: onCard, was: "caf" },
  ])(
    "leaves them there with Esc, held too, until another one: $what, $was",
    async ({ after, from, question, was }) => {
      await show(card(question));
      await tap(from);
      const into = field();
      await write(was);
      await giveUp();
      await holdEsc();
      expect(active()).toBe(into);
      expect(field()).toBe(into);
      expect(written()).toBe(was);
      await expect(press("Escape")).resolves.toBeTruthy();
      expect(active()).toBe(after.at());
      expect(field()).toBe(after.isOpen ? into : undefined);
      // Held, that one goes no further either.
      await press("Escape", { repeat: true });
      expect(active()).toBe(after.at());
      expect(told).not.toHaveBeenCalled();
    }
  );

  it.each(["ArrowUp", "ArrowDown"])(
    "is chosen with %s, which goes to the options only after that",
    async (key) => {
      await show(card(COLOR));
      await tap(other);
      const into = field();
      await compose(key);
      expect(active()).toBe(into);
      expect(all(".ask-option.is-focus")).toHaveLength(0);
      await expect(press(key)).resolves.toBeTruthy();
      expect(active()).toBe(body());
      expect(all(".ask-option.is-focus")).toHaveLength(1);
    }
  );

  it.each([inWriting, inOther])(
    "ends with a number or Enter, and only another Enter answers: $what",
    async ({ from, question }) => {
      await show(card(question));
      await tap(from);
      await type("a");
      await compose("1");
      await compose("Enter");
      await hold("Enter");
      expect(written()).toBe("a");
      expect(told).not.toHaveBeenCalled();
      await type("Enter");
      expect(told.mock.calls).toStrictEqual([
        ["answerDecision"],
        ["submitDecisions"],
      ]);
    }
  );

  it("drops no recording with Esc, held too, until another one", async () => {
    await show(card(REASON));
    await tap(field);
    await dictate();
    await giveUp();
    await holdEsc();
    expect(isRecording()).toBe("true");
    await press("Escape");
    expect(isRecording()).toBe("false");
    expect(finished).not.toHaveBeenCalled();
    // The card stays.
    expect(active()).toBe(field());
  });

  it("starts no recording with the keys of dictation", async () => {
    await show(card(REASON));
    await tap(field);
    await expect(dictate({ isComposing: true })).resolves.toBeFalsy();
    expect(record).not.toHaveBeenCalled();
    await expect(dictate()).resolves.toBeTruthy();
    expect(record).toHaveBeenCalledOnce();
  });
});

describe.each([
  { held: { altKey: true }, platform: "mac" },
  { held: { altKey: false, ctrlKey: true }, platform: "windows" },
])("The keys of dictation, on $platform", ({ held, platform }) => {
  const methods: Method[] = ["answerDecision", "submitDecisions"];
  beforeEach(() => {
    Object.assign(getState(), { platform });
  });
  afterEach(() => {
    Object.assign(getState(), { platform: "mac" });
    setServed({});
  });

  it.each([
    { from: field, question: REASON, what: "in writing" },
    { from: other, question: COLOR, what: "Something else" },
  ])(
    "are left alone until the server transcribes: $what",
    async ({ from, question }) => {
      setServed({ postgres: { methods } });
      await show(card(question));
      await tap(from);
      const into = field();
      await write("Look:");
      await expect(dictate(held)).resolves.toBeFalsy();
      expect(active()).toBe(into);
      await focus(body());
      await expect(dictate(held)).resolves.toBeFalsy();
      expect(active()).toBe(body());
      expect(field()).toBe(into);
      expect(all(".ask__note")).toHaveLength(0);
      expect(record).not.toHaveBeenCalled();
      expect(told).not.toHaveBeenCalled();

      // The same card, once it does.
      setServed({
        postgres: { methods: [...methods, "transcribe", "voiceStatus"] },
      });
      await focus(into);
      await expect(dictate(held)).resolves.toBeTruthy();
      expect(record).toHaveBeenCalledOnce();
      now += 400;
      await expect(dictate(held)).resolves.toBeTruthy();
      expect(finished).toHaveBeenCalledOnce();
      expect(written()).toBe("Look: It rains");
    }
  );
});

describe("The second click of a double click on the microphone", () => {
  it("records nothing when it answered the question before", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    expect(title()).toBe("Why?");
    await tap(mic, { away: 6, count: 2 });
    // Nor does a third.
    await tap(mic, { after: 400, count: 3 });
    expect(record).not.toHaveBeenCalled();
    expect(isRecording()).toBe("false");
    // One of its own does.
    await tap(mic, { after: 600 });
    expect(record).toHaveBeenCalledOnce();
    expect(isRecording()).toBe("true");
  });

  it("records nothing when it opened Something else", async () => {
    await show(card(COLOR));
    await tap(other);
    await tap(mic, { count: 2 });
    expect(record).not.toHaveBeenCalled();
    await tap(mic, { after: 600 });
    expect(record).toHaveBeenCalledOnce();
  });

  it("leaves the focus in the field, where a number is no option", async () => {
    await show(card(COLOR));
    await tap(other);
    expect(active()).toBe(field());
    await tap(mic, { count: 2 });
    expect(active()).toBe(field());
    await type("2");
    expect(written()).toBe("2");
    expect(told).not.toHaveBeenCalled();
  });

  it("records nothing when it went on to the next question", async () => {
    await show(card(COLOR, REASON));
    await tap(forward);
    expect(title()).toBe("Why?");
    await tap(mic, { count: 2 });
    expect(record).not.toHaveBeenCalled();
  });

  it("records nothing when the card came up to where something else was", async () => {
    await show([
      <button key="above" type="button">
        Allow
      </button>,
      card(REASON),
    ]);
    await tap(() => all("button")[0]);
    await show([card(REASON)]);
    await tap(mic, { count: 2 });
    expect(record).not.toHaveBeenCalled();
    await tap(mic, { after: 600 });
    expect(record).toHaveBeenCalledOnce();
  });

  it("records nothing when it let the person answer for someone else", async () => {
    await show(
      <AskCard badge="" id={`card-${run}`} mode="view" questions={[REASON]}>
        <button type="button">Answer for Bia</button>
      </AskCard>
    );
    expect(mic()).toBeUndefined();
    await tap(() => all("button")[0]);
    await show(card(REASON));
    await tap(mic, { count: 2 });
    expect(record).not.toHaveBeenCalled();
    await tap(mic, { after: 600 });
    expect(record).toHaveBeenCalledOnce();
  });
});

describe("A press of its own on the microphone", () => {
  it("records at once, however soon", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    await tap(mic, { after: 150, away: 120 });
    expect(record).toHaveBeenCalledOnce();
    expect(isRecording()).toBe("true");
  });

  it("records right after one in the field, next to it", async () => {
    await show(card(REASON));
    await tap(field);
    await tap(mic, { away: 20 });
    expect(record).toHaveBeenCalledOnce();
  });

  it("ends the recording with the next one, however soon", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    await tap(mic, { after: 600 });
    expect(isRecording()).toBe("true");
    await tap(mic, { after: 350, count: 2 });
    expect(finished).toHaveBeenCalledOnce();
    expect(isRecording()).toBe("false");
    expect(written()).toBe("It rains");
  });

  it("ends one the keyboard began, where the click before fell", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    await press(" ", { altKey: true, code: "Space" });
    await act(async () => {
      await settled();
    });
    expect(isRecording()).toBe("true");
    await tap(mic, { after: 350, count: 2 });
    expect(finished).toHaveBeenCalledOnce();
    expect(isRecording()).toBe("false");
  });
});

// A phone calls each tap a first click, also the second of a double tap.
describe.each([
  { again: 2, pointerType: "mouse" as const, press: "click" },
  { again: 1, pointerType: "touch" as const, press: "tap" },
])(
  "The second $press of a double one on a microphone still to turn on",
  ({ again, pointerType }) => {
    beforeEach(() => {
      isOn = false;
    });
    const second = { count: again, pointerType };
    const own = { after: 600, pointerType };

    it("offers nothing when it answered the question before", async () => {
      await show(card(COLOR, REASON));
      await tap(option("Red"), { pointerType });
      expect(title()).toBe("Why?");
      await tap(mic, { ...second, away: 6 });
      expect(isOffered()).toBeFalsy();
      // Nor does a third.
      await tap(mic, { ...second, after: 400 });
      expect(isOffered()).toBeFalsy();
      // One of its own does, and the next one closes it.
      await tap(mic, own);
      expect(isOffered()).toBeTruthy();
      await tap(mic, own);
      expect(isOffered()).toBeFalsy();
    });

    it("offers nothing when it opened Something else", async () => {
      await show(card(COLOR));
      await tap(other, { pointerType });
      await tap(mic, second);
      expect(isOffered()).toBeFalsy();
      await tap(mic, own);
      expect(isOffered()).toBeTruthy();
      await tap(mic, own);
      expect(isOffered()).toBeFalsy();
    });

    it("offers nothing when it went on to the next question", async () => {
      await show(card(COLOR, REASON));
      await tap(forward, { pointerType });
      expect(title()).toBe("Why?");
      await tap(mic, second);
      expect(isOffered()).toBeFalsy();
    });

    it("offers nothing when it is held down for a while", async () => {
      await show(card(COLOR, REASON));
      await tap(option("Red"), { pointerType });
      await tap(mic, { ...second, held: 900 });
      expect(isOffered()).toBeFalsy();
    });

    it("leaves the focus in the field", async () => {
      await show(card(COLOR));
      await tap(other, { pointerType });
      expect(active()).toBe(field());
      await tap(mic, second);
      expect(active()).toBe(field());
      await type("2");
      expect(written()).toBe("2");
      expect(told).not.toHaveBeenCalled();
    });
  }
);

describe("A microphone still to turn on", () => {
  beforeEach(() => {
    isOn = false;
  });

  it("offers it at once to a press of its own, however soon", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    await tap(mic, { after: 150, away: 120 });
    expect(isOffered()).toBeTruthy();
  });

  it("offers it right after a press in the field, next to it", async () => {
    await show(card(REASON));
    await tap(field);
    await tap(mic, { away: 20 });
    expect(isOffered()).toBeTruthy();
  });

  it("closes what it offers with the second click of its own", async () => {
    await show(card(REASON));
    await tap(mic);
    expect(isOffered()).toBeTruthy();
    await tap(mic, { count: 2 });
    expect(isOffered()).toBeFalsy();
  });

  it("offers it to a finger that goes on to it from the button beside it", async () => {
    await show([
      <button key="beside" type="button">
        Allow
      </button>,
      card(REASON),
    ]);
    const [beside] = all("button");
    places = new Map([
      [beside, { left: across, width: 20 }],
      [mic(), { left: across + 24, width: 20 }],
    ]);
    await tap(() => beside, { away: 10, pointerType: "touch" });
    await tap(mic, { away: 24, pointerType: "touch" });
    expect(isOffered()).toBeTruthy();
  });

  it.each(["Enter", " "])(
    "offers it to the key %j, also after a second click",
    async (key) => {
      await show(card(COLOR, REASON));
      await tap(option("Red"));
      await tap(mic, { count: 2 });
      await focus(mic());
      await press(key);
      expect(isOffered()).toBeTruthy();
      await press(key);
      expect(isOffered()).toBeFalsy();
    }
  );

  it("offers it to a key after a second press that ended outside it", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    now += 200;
    await hear(mic()!, "pointerdown", {
      clientX: across,
      clientY: 100,
      timeStamp: now,
    });
    await focus(mic());
    await press("Enter");
    expect(isOffered()).toBeTruthy();
  });

  it("offers it to a screen reader, which clicks with no press", async () => {
    await show(card(COLOR, REASON));
    await tap(option("Red"));
    // Safari has it say that it is a first click, at the middle of the button.
    const click = { clientX: across, clientY: 100, detail: 1, timeStamp: now };
    await hear(mic()!, "click", click);
    expect(isOffered()).toBeTruthy();
    await hear(mic()!, "click", click);
    expect(isOffered()).toBeFalsy();
  });

  it("offers nothing to a finger that was down before it came up", async () => {
    await show(card(COLOR, REASON));
    const { open, opened } = latch();
    voiceKnown = opened;
    await tap(option("Red"), { pointerType: "touch" });
    now += 200;
    const at = { clientX: across, clientY: 100, detail: 1, timeStamp: now };
    await hear(field()!, "pointerdown", { ...at, pointerType: "touch" });
    expect(mic()).toBeUndefined();
    await act(async () => {
      open();
      await settled();
    });
    // Chrome on Android looks for what is under the finger only as it goes up.
    await hear(mic()!, "mousedown", at);
    await hear(mic()!, "click", at);
    expect(isOffered()).toBeFalsy();
  });

  it("offers it to one tap beside it, which Safari gives to it", async () => {
    await show(card(REASON));
    const at = { clientX: across, clientY: 100, detail: 1, timeStamp: now };
    await hear(body()!, "pointerdown", { ...at, pointerType: "touch" });
    await hear(mic()!, "mousedown", at);
    await hear(mic()!, "click", at);
    expect(isOffered()).toBeTruthy();
  });
});
