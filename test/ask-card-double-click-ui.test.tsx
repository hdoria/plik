// A card with more than one question shows them one at a time, at the same place:
// what is answered brings the next one there. The second click of a double click
// landed on it and answered it too, unread, or sent everything before the person
// checked it, and a key held down did the same. What comes up there may also be
// another card, in a list of what waits for the person. The real store and pages,
// with the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { Answer, Decision } from "../src/shared/questions";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type {
  Agent,
  Delegation,
  Inbox,
  Message,
  Person,
} from "../src/shared/types";
import { AGAIN, fingerOf, LATER } from "./helpers/finger";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  tucano: { onNavigate: noop, viewing: noop },
});
Object.assign(window.HTMLElement.prototype, {
  animate: noop,
  getBoundingClientRect: () => ({ height: 0, left: 0, top: 0, width: 0 }),
});
Object.assign(globalThis, {
  Element: window.Element,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    observe = noop;
    unobserve = noop;
    disconnect = noop;
  },
  addEventListener: window.addEventListener.bind(window),
  cancelAnimationFrame: clearTimeout,
  document,
  getComputedStyle: () => ({ transform: "none" }),
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  removeEventListener: window.removeEventListener.bind(window),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});
const { active, focus, press } = keyboardOf({ document, window });
const finger = fingerOf({ document, window });
focusShows(window, () => true);

const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "lia",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};
const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };

const COLOR: Decision = {
  kind: "single",
  options: [{ label: "Red", recommended: true }, { label: "Blue" }],
  question: "Which color?",
};
const SIZE: Decision = {
  kind: "single",
  options: [{ label: "Small", recommended: true }, { label: "Large" }],
  question: "Which size?",
};
const DAYS: Decision = {
  kind: "multiple",
  options: [{ label: "Monday" }, { label: "Tuesday" }],
  question: "Which days?",
};
const REASON: Decision = { kind: "text", question: "Why?" };
const STEPS: Decision = {
  kind: "multiple",
  nextSteps: true,
  options: [{ label: "Run it" }, { label: "Send it" }],
  question: "What now?",
};

// A card that waits for the person, on the server.
interface Card {
  answers?: (Answer | null)[];
  id: string;
  questions: Decision[];
}
let waiting: Card[];
let emit: (e: CoreEvent) => void = noop;
// What the server was told, in order.
const told =
  vi.fn<(method: Method, card: string, ...more: unknown[]) => void>();

const inboxNow = (): Inbox => ({
  approvals: [],
  questions: waiting.map(({ answers: saved, id, questions }) => ({
    agentId: "lia",
    askedTo: "ana",
    conversationId: "dm",
    createdAt: 1,
    deadlineAt: Number.MAX_SAFE_INTEGER,
    decisions: questions,
    id,
    requestedBy: "ana",
    state: "open",
    text: "",
    ...(saved ? { answers: saved } : {}),
  })),
});
const asking = ({ answers: saved, id, questions }: Card): Message => ({
  at: 2,
  author: { id: "lia", kind: "agent" },
  conversationId: "dm",
  id,
  run: {
    questions,
    replyTo: `q-${id}`,
    status: "waiting_input",
    steps: [],
    ...(saved ? { answers: saved } : {}),
  },
  text: "",
});
const handed = ({ id }: Card): Delegation => ({
  asking: id,
  conversationId: "dm",
  createdAt: 1,
  from: "lia",
  id: `part-${id}`,
  originConversationId: "dm",
  originMessageId: "whole",
  requestedBy: "ana",
  rootId: `q-${id}`,
  state: "open",
  text: `Do ${id}`,
  to: "lia",
});
// Answered or closed: it waits no more, and whoever has the page open hears so.
const leaves = (id: string): void => {
  const card = waiting.find((c) => c.id === id);
  waiting = waiting.filter((c) => c.id !== id);
  emit({ inbox: inboxNow(), type: "inbox" });
  if (card) {
    const was = asking(card);
    emit({
      message: { ...was, run: { ...was.run!, status: "working" } },
      type: "message",
    });
  }
};
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  answerDecision: ({ answer, index, messageId }) => {
    told("answerDecision", messageId, index, answer);
  },
  cancelQuestion: ({ messageId }) => {
    told("cancelQuestion", messageId);
    leaves(messageId);
  },
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [LIA],
        boardReplies: [],
        conversations: [
          {
            id: "dm",
            kind: "dm",
            members: ["lia"],
            name: "lia",
            owner: "ana",
          },
        ],
        former: [],
        managesAgents: true,
        memories: [],
        messages: waiting.map(asking),
        pendingDms: [],
        people: [ANA],
        you: "ana",
      },
      { installation: "Casa", methods: [], name: "Ana", prefs: {} }
    );
    return {
      ...snapshot,
      delegations: waiting.map(handed),
      inbox: inboxNow(),
    };
  },
  submitDecisions: ({ answers: sent, messageId }) => {
    told("submitDecisions", messageId, sent);
    leaves(messageId);
  },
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
    return await Promise.resolve(answer(params!));
  },
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { AskCard } = await import("../src/renderer/src/components/Decisions");
const { InboxPage } = await import("../src/renderer/src/components/Pages");
const { LeveHanded } =
  await import("../src/renderer/src/components/leve/Message");

let root: Root;
// What is typed or ticked is kept by card for as long as the page is open, which
// here is the whole file: each test has cards of its own.
let run = 0;
const own = (id: string): string => `${id}-${run}`;

type Find = () => Element | undefined;
const all = (selector: string): Element[] => [
  ...document.querySelectorAll(selector),
];
const button =
  (label: string): Find =>
  () =>
    all("button").find((b) => b.textContent.trim() === L(label));
const explain = button("ui.decisions.explainBetter");
const skip = button("ui.decisions.skip");
const next = button("ui.decisions.next");
const send = button("ui.decisions.send");
const doThese = button("ui.decisions.doThese");
const recommended = button("ui.decisions.goWithTheRecommendation");
const close: Find = () => all(".ask__close")[0];
const back: Find = () => all(".ask__nav button")[0];
const forward: Find = () => all(".ask__next")[0];
const body: Find = () => all(".ask__body")[0];
const field: Find = () => all(".ask__text")[0];
const option =
  (label: string): Find =>
  () =>
    all(".ask-option").find(
      (o) =>
        o.querySelector(".ask-option__label")?.firstChild?.textContent === label
    );
const row =
  (question: string): Find =>
  () =>
    all(".ask-review__row").find(
      (r) => r.querySelector(".ask-review__q")?.textContent === question
    );
const title = (): string | undefined => all(".ask__title")[0]?.textContent;
const ticked = (): (string | undefined)[] =>
  all('.ask-option[aria-checked="true"]').map(
    (o) => o.querySelector(".ask-option__label")?.textContent
  );
const review = (): string => L("ui.decisions.checkBeforeSending");
const sent = (): unknown[] =>
  told.mock.calls.filter(([method]) => method === "submitDecisions");
// The cards the server heard of.
const heard = (): string[] => [
  ...new Set(told.mock.calls.map(([, card]) => card)),
];

// `count`: which click of the same burst it is, as the browser tells it.
const click = async (find: Find, count: number): Promise<void> => {
  const el = find();
  expect(el).toBeDefined();
  await act(async () => {
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), {
        detail: count,
      })
    );
    await settled();
  });
};
const tap = async (find: Find, after: number): Promise<void> => {
  const el = find();
  expect(el).toBeDefined();
  await act(async () => {
    const says = finger(el!, after);
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), says)
    );
    await settled();
  });
};
// The mouse, coming to rest on it or going away from it.
const mouse = async (
  find: Find,
  type: "mouseout" | "mouseover"
): Promise<void> => {
  await act(async () => {
    find()!.dispatchEvent(new window.Event(type, { bubbles: true }));
    await settled();
  });
};
const show = async (page: ReactNode, cards: Card[] = []): Promise<void> => {
  waiting = cards;
  await act(async () => {
    await store.start();
  });
  await act(async () => {
    root.render(page);
    await settled();
  });
};
const ask = async (
  questions: Decision[],
  saved?: (Answer | null)[]
): Promise<void> => {
  await show(
    <AskCard
      badge=""
      id={own("card")}
      mode="answer"
      questions={questions}
      {...(saved ? { saved } : {})}
    />
  );
};

beforeEach(() => {
  run += 1;
  setLang("pt");
  told.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

const explained = (): Answer => ({
  other: L("ui.decisions.explainBetterAnswer"),
});
describe("A double click on a question", () => {
  it.each([
    { answer: option("Red"), says: () => ({ chosen: [0] }), what: "an option" },
    { answer: explain, says: explained, what: "Didn't get it" },
    { answer: skip, says: () => ({ skipped: true }), what: "Skip" },
  ])("answers only that one, with $what", async ({ answer, says }) => {
    await ask([COLOR, SIZE]);
    await click(answer, 1);
    const first = ["answerDecision", own("card"), 0, says()];
    expect(told.mock.calls).toStrictEqual([first]);
    expect(title()).toBe("Which size?");
    // Wherever it lands on the one that came up.
    for (const there of [option("Small"), explain, skip]) {
      // oxlint-disable-next-line no-await-in-loop -- One click after the other, as the person's.
      await click(there, 2);
      expect(told.mock.calls).toStrictEqual([first]);
      expect(title()).toBe("Which size?");
    }
    await click(option("Small"), 1);
    expect(told.mock.calls).toStrictEqual([
      first,
      ["answerDecision", own("card"), 1, { chosen: [0] }],
    ]);
    expect(title()).toBe(review());
  });

  it("answers only that one with a double tap on an iPhone, and leaves the answers to be checked", async () => {
    await ask([COLOR, SIZE]);
    await tap(option("Red"), LATER);
    await tap(option("Small"), AGAIN);
    expect(title()).toBe("Which size?");
    await tap(option("Small"), LATER);
    expect(title()).toBe(review());
    await tap(send, AGAIN);
    expect(sent()).toStrictEqual([]);
    await tap(send, LATER);
    expect(sent()).toHaveLength(1);
  });

  it("answers only that one, with Next", async () => {
    await ask([DAYS, SIZE]);
    await click(option("Monday"), 1);
    await click(next, 1);
    expect(title()).toBe("Which size?");
    await click(skip, 2);
    expect(title()).toBe("Which size?");
    expect(told.mock.calls).toStrictEqual([
      ["answerDecision", own("card"), 0, { chosen: [0] }],
    ]);
  });

  it("does not open the field of the one that came up", async () => {
    await ask([COLOR, SIZE]);
    await click(option("Red"), 1);
    const other = option(L("ui.decisions.somethingElse"));
    await click(other, 2);
    expect(other()).toBeDefined();
    await click(other, 1);
    expect(other()).toBeUndefined();
  });

  it.each([
    { answer: option("Small"), last: SIZE, what: "an option" },
    { answer: explain, last: SIZE, what: "Didn't get it" },
    { answer: skip, last: SIZE, what: "Skip" },
    { answer: next, last: DAYS, what: "Next" },
  ])(
    "leaves the answers to be checked when it is the last, with $what",
    async ({ answer, last }) => {
      await ask([COLOR, last], [{ chosen: [1] }, null]);
      expect(title()).toBe(last.question);
      if (last === DAYS) {
        await click(option("Monday"), 1);
      }
      await click(answer, 1);
      expect(title()).toBe(review());
      await click(send, 2);
      await click(row("Which color?"), 2);
      expect(sent()).toStrictEqual([]);
      expect(title()).toBe(review());
      await click(send, 1);
      expect(sent()).toHaveLength(1);
    }
  );

  it("opens an answer to be changed, and does not leave it", async () => {
    await ask([COLOR, DAYS], [{ chosen: [1] }, { chosen: [0] }]);
    await click(row("Which days?"), 1);
    expect(title()).toBe("Which days?");
    await click(next, 2);
    expect(title()).toBe("Which days?");
    await click(next, 1);
    expect(title()).toBe(review());
  });
});

describe("A question with more than one answer", () => {
  it("is ticked as fast as the clicks come", async () => {
    await ask([DAYS, SIZE]);
    await click(option("Monday"), 1);
    expect(ticked()).toStrictEqual(["Monday"]);
    await click(option("Monday"), 2);
    expect(ticked()).toStrictEqual([]);
    await click(option("Monday"), 3);
    expect(ticked()).toStrictEqual(["Monday"]);
    await click(option("Tuesday"), 1);
    expect(ticked()).toStrictEqual(["Monday", "Tuesday"]);
  });

  it("is not ticked by the double click that answered the one before", async () => {
    await ask([COLOR, DAYS]);
    await click(option("Red"), 1);
    expect(title()).toBe("Which days?");
    await click(option("Monday"), 2);
    expect(ticked()).toStrictEqual([]);
    // Nor once the person has been there.
    await click(option("Tuesday"), 1);
    await click(option("Tuesday"), 1);
    await click(back, 1);
    await click(option("Blue"), 1);
    expect(title()).toBe("Which days?");
    await click(option("Monday"), 2);
    expect(ticked()).toStrictEqual([]);
    await click(option("Monday"), 1);
    expect(ticked()).toStrictEqual(["Monday"]);
  });

  it("is not ticked by the double tap that answered the one before, on an iPhone", async () => {
    await ask([COLOR, DAYS]);
    await tap(option("Red"), LATER);
    await tap(option("Monday"), AGAIN);
    expect(title()).toBe("Which days?");
    expect(ticked()).toStrictEqual([]);
    // Once the person is there, it is ticked as fast as the taps come.
    await tap(option("Monday"), LATER);
    expect(ticked()).toStrictEqual(["Monday"]);
    await tap(option("Monday"), AGAIN);
    expect(ticked()).toStrictEqual([]);
  });

  it("of next steps goes once, with what was ticked", async () => {
    await ask([STEPS]);
    await click(option("Run it"), 1);
    await click(option("Run it"), 2);
    await click(option("Send it"), 1);
    expect(ticked()).toStrictEqual(["Send it"]);
    await click(doThese, 1);
    await click(doThese, 2);
    expect(sent()).toStrictEqual([
      ["submitDecisions", own("card"), [{ chosen: [1] }]],
    ]);
  });
});

const refs = (): Parameters<typeof LeveHanded>[0]["refs"] =>
  waiting.map((card) => {
    const { conversationId, id, rootId, to } = handed(card);
    return { conversationId, id, rootId, to };
  });
const both = (questions: Decision[], saved?: (Answer | null)[]): Card[] =>
  ["one", "two"].map((id) => ({
    id: own(id),
    questions,
    ...(saved ? { answers: saved } : {}),
  }));
describe.each([
  { page: () => <InboxPage />, where: "For you" },
  { page: () => <LeveHanded refs={refs()} />, where: "A conversation in Leve" },
])("$where, with two cards", ({ page }) => {
  const list = async (cards: Card[]): Promise<void> => {
    waiting = cards;
    await show(page(), cards);
    expect(all(".ask--answer")).toHaveLength(2);
  };

  it.each([
    { cards: () => both([COLOR]), press: option("Red"), what: "an option" },
    { cards: () => both([COLOR]), press: explain, what: "Didn't get it" },
    { cards: () => both([COLOR]), press: skip, what: "Skip" },
    { cards: () => both([COLOR]), press: close, what: "Close" },
    {
      cards: () => both([COLOR, SIZE]),
      press: recommended,
      what: "the recommendation",
    },
    {
      cards: () => both([DAYS], [{ chosen: [0] }]),
      press: send,
      what: "Send",
    },
    {
      cards: () => both([COLOR, SIZE], [{ chosen: [0] }, { chosen: [0] }]),
      press: send,
      what: "Send, once checked",
    },
  ])(
    "answers one with a double click on $what, and leaves the one that came up",
    async ({ cards, press: answer }) => {
      await list(cards());
      await click(answer, 1);
      expect(all(".ask--answer")).toHaveLength(1);
      expect(heard()).toStrictEqual([own("one")]);
      await click(answer, 2);
      expect(heard()).toStrictEqual([own("one")]);
      await click(answer, 1);
      expect(heard()).toStrictEqual([own("one"), own("two")]);
    }
  );

  it("does not tick the one that came up", async () => {
    const [one, two] = both([COLOR]);
    await list([one!, { ...two!, questions: [DAYS] }]);
    await click(option("Monday"), 1);
    await mouse(option("Monday"), "mouseout");
    await click(option("Red"), 1);
    await click(option("Monday"), 2);
    expect(ticked()).toStrictEqual(["Monday"]);
  });
});

describe("A key on a question", () => {
  it.each([
    { from: body, key: "1", what: "a number" },
    { from: option("Red"), key: "Enter", what: "Enter on an option" },
    { from: option("Red"), key: " ", what: "Space on an option" },
  ])("answers it, and only it when held down: $what", async ({ from, key }) => {
    await ask([COLOR, SIZE]);
    await focus(from());
    await press(key);
    const first = ["answerDecision", own("card"), 0, { chosen: [0] }];
    expect(told.mock.calls).toStrictEqual([first]);
    expect(title()).toBe("Which size?");
    // The mouse may be where the option came up.
    await mouse(option("Small"), "mouseover");
    await press(key, { repeat: true });
    expect(told.mock.calls).toStrictEqual([first]);
    expect(title()).toBe("Which size?");
    // Let go and pressed again, it answers.
    await press(key === " " ? "1" : key);
    expect(told).toHaveBeenCalledTimes(2);
    expect(title()).toBe(review());
  });

  it("ticks once when held down", async () => {
    await ask([DAYS, SIZE]);
    await focus(body());
    await press("1");
    await press("1", { repeat: true });
    expect(ticked()).toStrictEqual(["Monday"]);
    await press("1");
    expect(ticked()).toStrictEqual([]);
  });

  it("leaves the answers to be checked when Enter is held down on the last", async () => {
    await ask([COLOR, SIZE], [{ chosen: [1] }, null]);
    await focus(skip());
    await press("Enter");
    expect(title()).toBe(review());
    expect(active()).toBe(send());
    await press("Enter", { repeat: true });
    expect(sent()).toStrictEqual([]);
    expect(title()).toBe(review());
    await press("Enter");
    expect(sent()).toHaveLength(1);
  });

  it("leaves them to be checked when Enter is held down in a field", async () => {
    await ask([COLOR, REASON], [{ chosen: [1] }, { text: "Because" }]);
    await click(row("Why?"), 1);
    expect(active()).toBe(field());
    await press("Enter");
    expect(title()).toBe(review());
    await press("Enter", { repeat: true });
    expect(sent()).toStrictEqual([]);
    await press("Enter");
    expect(sent()).toHaveLength(1);
  });

  it("leaves them to be checked when Enter is held down on the way there", async () => {
    await ask([COLOR, SIZE], [{ chosen: [1] }, { chosen: [0] }]);
    await click(back, 1);
    expect(title()).toBe("Which size?");
    await focus(forward());
    await press("Enter");
    expect(title()).toBe(review());
    expect(active()).toBe(send());
    await press("Enter", { repeat: true });
    expect(sent()).toStrictEqual([]);
  });

  it("moves through the options while an arrow is held down", async () => {
    await ask([COLOR, SIZE]);
    await focus(body());
    await press("ArrowDown");
    await press("ArrowDown", { repeat: true });
    await press("Enter");
    expect(told.mock.calls).toStrictEqual([
      ["answerDecision", own("card"), 0, { chosen: [1] }],
    ]);
  });
});
