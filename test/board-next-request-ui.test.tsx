// A task split in parts is one card of the board, and opened beside it, it shows
// what one part waits for at a time. Each request is a card of its own there: what
// was open or written on one never goes to the next, which may be for another
// service, and an Enter still held down answers nothing the person has not read.
// Nor does another part take its place by asking, or another reply of the same part:
// it stays until it is answered.
// The real store, with the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type {
  Agent,
  Approval,
  Delegation,
  Inbox,
  Message,
  Person,
} from "../src/shared/types";
import { COFRE } from "../src/shared/vault";
import { focusShows } from "./helpers/focus-shows";
import { Gate } from "./helpers/gate";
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
  scrollIntoView: noop,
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
focusShows(window, () => true);
// linkedom sends no form by itself.
document.addEventListener("click", ({ target }) => {
  if (target instanceof window.Element) {
    target
      .closest('button[type="submit"]')
      ?.closest("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
  }
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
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
type Question = Inbox["questions"][number];
const IDS = ["one", "two"] as const;
// The parts of the task, in the order they started, each with its replies that
// wait for something, the oldest first.
type Parts = Record<string, readonly string[]>;
const APART: Parts = { one: ["one"], two: ["two"] };
const TOGETHER: Parts = { one: ["one", "two"] };
const FAR = Number.MAX_SAFE_INTEGER;
const approval = (id: string, more: Partial<Approval> = {}): Approval => ({
  agentId: "lia",
  args: {},
  connectorId: "tracker",
  connectorName: "Tracker",
  conversationId: "dm",
  createdAt: 1,
  expiresAt: FAR,
  hash: id,
  highRisk: false,
  id,
  messageId: id,
  state: "pending",
  tool: "zzz",
  why: `Because of ${id}.`,
  ...more,
});
const question = (id: string, more: Partial<Question> = {}): Question => ({
  agentId: "lia",
  askedTo: "ana",
  confirm: "yes",
  conversationId: "dm",
  createdAt: 1,
  deadlineAt: FAR,
  id,
  requestedBy: "ana",
  state: "open",
  text: `Which day for ${id}?`,
  ...more,
});

// What waits, on the server.
let approvals: Approval[];
let questions: Question[];
let delegations: Delegation[];
let messages: Message[];
let people: Person[];
let parts = APART;
let lia: Agent;
let emit: (e: CoreEvent) => void = noop;
// Closed, it is the server that takes its time.
let slow: Gate | undefined;
// What the server was told, in order.
const told = vi.fn<(method: Method, id: string, answer?: unknown) => void>();

const inboxNow = (): Inbox => ({ approvals, questions });
const approvalOf = (reply: string): Approval | undefined =>
  approvals.find((a) => a.messageId === reply);
const status = (id: string): NonNullable<Message["run"]>["status"] => {
  if (approvalOf(id) !== undefined) {
    return "waiting_approval";
  }
  return questions.some((q) => q.id === id) ? "waiting_input" : "working";
};
// A part: what it was asked, and its replies so far.
const part = (
  name: string,
  replies: readonly string[],
  at: number
): Message[] => [
  {
    at,
    author: { id: "ana", kind: "person" },
    conversationId: "dm",
    id: `q-${name}`,
    text: `Do ${name}`,
  },
  ...replies.map((id, i): Message => ({
    at: at + 1 + i,
    author: { id: "lia", kind: "agent" },
    conversationId: "dm",
    id,
    run: {
      approvalId: approvalOf(id)?.id ?? id,
      handed: `part-${name}`,
      replyTo: `q-${name}`,
      status: status(id),
      steps: [],
    },
    text: "",
  })),
];
const said = (): Message[] => [
  {
    at: 1,
    author: { id: "ana", kind: "person" },
    conversationId: "dm",
    id: "q-whole",
    text: "Do it all",
  },
  {
    at: 2,
    author: { id: "lia", kind: "agent" },
    conversationId: "dm",
    id: "whole",
    run: { replyTo: "q-whole", status: "done", steps: [] },
    text: "",
  },
  ...Object.entries(parts).flatMap(([name, replies], i) =>
    part(name, replies, 3 + i * 10)
  ),
];
// The two things the page hears once something is answered or asked.
const tellInbox = (): void => {
  emit({ inbox: inboxNow(), type: "inbox" });
};
const tellReply = (id: string): void => {
  messages = said();
  emit({ message: messages.find((m) => m.id === id)!, type: "message" });
};
const settle = (id: string): void => {
  const reply = approvals.find((a) => a.id === id)?.messageId ?? id;
  approvals = approvals.filter((a) => a.id !== id);
  questions = questions.filter((q) => q.id !== id);
  tellInbox();
  tellReply(reply);
};

type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  answerDecision: noop,
  answerKeyRequest: ({ answer }) => {
    told("answerKeyRequest", answer.id);
    settle(answer.id);
  },
  answerQuestion: ({ id, text }) => {
    told("answerQuestion", id, text);
    settle(id);
  },
  decideApproval: ({ decision, id, reason }) => {
    told("decideApproval", id, reason ?? decision);
    settle(id);
  },
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [lia],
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
        messages,
        pendingDms: [],
        people,
        you: "ana",
      },
      { installation: "Casa", methods: [], name: "Ana", prefs: {} }
    );
    return { ...snapshot, approvals, delegations, inbox: inboxNow() };
  },
  submitDecisions: ({ messageId }) => {
    told("submitDecisions", messageId);
    settle(messageId);
  },
  tasks: () => [],
  vaultKeys: () => [],
  vaultLogins: () => [],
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
    await slow?.passed();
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
const { BoardPage } = await import("../src/renderer/src/components/Board");
const { ConversationView } =
  await import("../src/renderer/src/components/Conversation");

let root: Root;
const change = async (act_: () => void): Promise<void> => {
  await act(async () => {
    act_();
    await settled();
  });
};
const panel = (): Element => document.querySelector(".bd-side")!;
const button = (label: string): Element | undefined =>
  [...document.querySelectorAll(".bd-side button")].find((b) =>
    b.textContent.trim().endsWith(label)
  );
const field = (name: string): HTMLInputElement =>
  document.querySelector(`[aria-label="${name}"], [placeholder="${name}"]`)!;
const click = async (el: Element | undefined): Promise<void> => {
  await change(() => {
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 })
    );
  });
};
const write = async (el: HTMLInputElement, text: string): Promise<void> => {
  await focus(el);
  await change(() => {
    // Read by React to know that this field takes text.
    if (el.localName === "input" && !el.type) {
      el.type = "text";
    }
    const { prototype } =
      el.localName === "input"
        ? window.HTMLInputElement
        : window.HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

// Not every browser takes the focus from a button that is off for a moment, and
// none leaves it on one that is gone.
const stayOn = async (el: Element | undefined): Promise<void> => {
  if (el?.isConnected === true) {
    await focus(el);
  }
};

interface Asks {
  agent?: Partial<Agent>;
  approvals?: Approval[];
  messages?: Message[];
  people?: Person[];
  questions?: Question[];
}
const show = async (asks: Asks, page: ReactNode): Promise<void> => {
  approvals = asks.approvals ?? [];
  questions = asks.questions ?? [];
  people = asks.people ?? [ANA];
  lia = { ...LIA, ...asks.agent };
  messages = asks.messages ?? said();
  await act(async () => {
    await store.start();
  });
  await change(() => {
    root.render(page);
  });
};
// The task on the board, as one card.
const board = async (asks: Asks): Promise<void> => {
  delegations = Object.keys(parts).map((id, i) => ({
    conversationId: "dm",
    createdAt: 3 + i * 10,
    from: "lia",
    id: `part-${id}`,
    originConversationId: "dm",
    originMessageId: "whole",
    requestedBy: "ana",
    rootId: `q-${id}`,
    state: "open",
    text: `Do ${id}`,
    to: "lia",
  }));
  await show(asks, <BoardPage />);
  expect(document.querySelectorAll("[data-card]")).toHaveLength(1);
};
const card = (): Element => document.querySelector("[data-card]")!;
// The same, opened beside the board.
const open = async (asks: Asks): Promise<void> => {
  await board(asks);
  await click(card());
};
// Another reply asks while the page is open.
const askToo = async (asks: Asks): Promise<void> => {
  await change(() => {
    const replies = [
      ...(asks.approvals ?? []).map((a) => a.messageId),
      ...(asks.questions ?? []).map((q) => q.id),
    ];
    approvals = [...(asks.approvals ?? []), ...approvals];
    questions = [...(asks.questions ?? []), ...questions];
    tellInbox();
    for (const reply of replies) {
      tellReply(reply);
    }
  });
};
const calls = (more?: Partial<Approval>): Asks => ({
  approvals: IDS.map((id) => approval(id, more)),
});
// The keys of two services, each asked for by a part.
const keyOf = (id: string): string => `KEY_${id.toUpperCase()}`;
const keys: Approval[] = IDS.map((id) =>
  approval(id, { args: { name: keyOf(id) }, connectorId: COFRE })
);
const logins: Approval[] = IDS.map((id) =>
  approval(id, {
    args: { site: `https://${id}.example` },
    connectorId: COFRE,
  })
);
const keyField = (id: string): string =>
  L("ui.vault.valueOfNome", { keyName: keyOf(id) });
const loginFields = (): string[] => [
  L("ui.vault.usernameOrEmail"),
  L("ui.vault.password"),
];
const firstUse: Asks = { ...calls(), agent: { askFirst: ["tracker"] } };
const DECISIONS = [
  {
    kind: "single" as const,
    options: [{ label: "Monday" }, { label: "Friday" }],
    question: "Which day?",
  },
];
// The same, saying whose it is.
const choice = (id: string, createdAt: number): Question =>
  question(id, {
    createdAt,
    decisions: [{ ...DECISIONS[0]!, question: `Which day for ${id}?` }],
  });
const choices: Asks = {
  questions: IDS.map((id) => question(id, { decisions: DECISIONS })),
};

const approve = (): string => L("ui.conversation.approve");
const refuse = (): string => L("ui.conversation.refuse");
const details = (): string => L("ui.conversation.seeDetails");
const reason = (): HTMLInputElement =>
  panel().querySelector(".approval__refuse textarea")!;
const answer = (): HTMLInputElement => field(L("ui.conversation.yourAnswer"));
const message = (): HTMLInputElement => field(L("ui.board.writeToTheAgent"));
// The requests that were answered.
const answered = (): string[] => told.mock.calls.map(([, id]) => id);
const options = (): Element[] => [...panel().querySelectorAll(".ask-option")];

beforeEach(() => {
  setLang("pt");
  told.mockClear();
  slow = undefined;
  parts = APART;
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  vi.useRealTimers();
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

describe("The next request of the task", () => {
  it("does not come with the details of the one before open", async () => {
    await open(calls());
    await click(button(details()));
    expect(button(details())?.getAttribute("aria-expanded")).toBe("true");
    await click(button(approve()));
    expect(told.mock.calls).toStrictEqual([
      ["decideApproval", "one", "approved"],
    ]);
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    expect(button(details())?.getAttribute("aria-expanded")).toBe("false");
  });

  it("is not being refused, nor for the reason of the one before", async () => {
    await open(calls());
    await click(button(refuse()));
    await write(reason(), "Not today");
    await click(button(refuse()));
    expect(told.mock.calls).toStrictEqual([
      ["decideApproval", "one", "Not today"],
    ]);
    expect(reason()).toBeNull();
    await click(button(refuse()));
    expect(reason().value).toBe("");
  });

  it("waits for the reason being written to the one before", async () => {
    await open({ approvals: [approval("two", { createdAt: 1 })] });
    await click(button(refuse()));
    await write(reason(), "Not today");
    await askToo({ approvals: [approval("one", { createdAt: 2 })] });
    expect(reason().value).toBe("Not today");
    await click(button(refuse()));
    expect(told.mock.calls).toStrictEqual([
      ["decideApproval", "two", "Not today"],
    ]);
  });

  it("does not say that the answer to the one before failed", async () => {
    await open(calls());
    const { decideApproval } = answers;
    answers.decideApproval = () => {
      throw new Error("Offline");
    };
    await click(button(approve()));
    answers.decideApproval = decideApproval!;
    const failed = L("ui.conversation.couldntConfirmTheDecision");
    expect(panel().textContent).toContain(failed);
    // Answered somewhere else.
    await change(() => {
      settle("one");
    });
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    expect(panel().textContent).not.toContain(failed);
  });

  it("is not approved by whoever was holding to approve the one before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await open(calls({ highRisk: true }));
    const hold = button(L("ui.conversation.holdToApproveHighRiskAction"));
    await focus(hold);
    await press("Enter");
    expect(hold?.className).toContain("is-holding");
    // Answered somewhere else.
    await change(() => {
      settle("one");
    });
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    await change(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(told).not.toHaveBeenCalled();
  });

  it("has nothing chosen of the question before", async () => {
    await open(choices);
    await click(options()[0]);
    expect(told.mock.calls).toStrictEqual([["submitDecisions", "one"]]);
    expect(options()).not.toHaveLength(0);
    expect(panel().querySelector(".is-on, [aria-checked=true]")).toBeNull();
  });

  it("has nothing written to the question before", async () => {
    await open({
      people: [ANA, BIA],
      questions: IDS.map((id) => question(id)),
    });
    await write(answer(), "Monday");
    await change(() => {
      settle("one");
    });
    expect(panel().textContent).toContain("Which day for two?");
    expect(answer().value).toBe("");
  });

  it("keeps what is being written to the agent as the request changes", async () => {
    await open(calls());
    await write(message(), "And one more thing");
    await click(button(approve()));
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    expect(message().value).toBe("And one more thing");
  });
});

// The three places a request is read and answered from, which have to agree on
// which one it is: what is read in one of them may be answered in another.
const PLACES = [
  {
    answer: async () => {
      await click(card().querySelector(".bd-btn.go")!);
    },
    asks: ".bd-ask",
    // Its button takes to the question, open beside the board.
    choose: async () => {
      await click(card().querySelector(".bd-btn.ink")!);
      await click(options()[0]);
    },
    show: board,
    what: "the closed card",
  },
  {
    answer: async () => {
      await click(button(approve()));
    },
    asks: ".bd-side .bd-box",
    choose: async () => {
      await click(options()[0]);
    },
    show: open,
    what: "the card open beside the board",
  },
  {
    answer: async () => {
      await press("a");
    },
    asks: ".bd-ask",
    choose: async () => {
      await press("1");
    },
    show: async (asks: Asks) => {
      await board(asks);
      await press("ArrowDown");
      expect(active()).toBe(card());
    },
    what: "the card answered with the keys",
  },
];
const REPLIES = PLACES.flatMap((place) => [
  { ...place, of: "two parts", parts: APART },
  { ...place, of: "one part", parts: TOGETHER },
]);
// The reply whose request is read there.
const askedAt = (place: string): string | undefined =>
  /(?:Because of|Which day for) (?:ask-)?(?<reply>one|two|three)/u.exec(
    document.querySelector(place)?.textContent ?? ""
  )?.groups?.reply;
describe.each(REPLIES)("The request on $what, of $of", (place) => {
  const asking = (): string | undefined => askedAt(place.asks);
  beforeEach(() => {
    ({ parts } = place);
  });

  it("stays when a reply that started before asks after it", async () => {
    await place.show({ approvals: [approval("two", { createdAt: 1 })] });
    await askToo({ approvals: [approval("one", { createdAt: 2 })] });
    expect(asking()).toBe("two");
    await place.answer();
    expect(answered()).toStrictEqual(["two"]);
    expect(asking()).toBe("one");
  });

  // Asked before to someone who let the time to answer pass, it is theirs now.
  it("stays when an older question comes to the person", async () => {
    await place.show({
      approvals: [approval("two", { createdAt: 2 })],
      people: [ANA, BIA],
    });
    await askToo({
      questions: [question("one", { askedTo: "bia", createdAt: 1 })],
    });
    expect(asking()).toBe("two");
    await place.answer();
    expect(answered()).toStrictEqual(["two"]);
    expect(asking()).toBe("one");
  });

  it("stays when it is a question and an older one comes to the person", async () => {
    await place.show({ people: [ANA, BIA], questions: [choice("two", 2)] });
    await askToo({ questions: [choice("one", 1)] });
    expect(asking()).toBe("two");
    await place.choose();
    expect(told.mock.calls).toStrictEqual([["submitDecisions", "two"]]);
    expect(asking()).toBe("one");
  });

  it("is approved by its own id, which is not the one of the reply", async () => {
    const [older, newer] = IDS.map((id, i) =>
      approval(`ask-${id}`, { createdAt: i, messageId: id })
    );
    await place.show({ approvals: [newer!] });
    await askToo({ approvals: [older!] });
    expect(asking()).toBe("two");
    await place.answer();
    expect(answered()).toStrictEqual(["ask-two"]);
    expect(asking()).toBe("one");
  });

  it("gives its place to the next once someone else answers it", async () => {
    await place.show({ approvals: [approval("two", { createdAt: 1 })] });
    await askToo({ approvals: [approval("one", { createdAt: 2 })] });
    await change(() => {
      settle("two");
    });
    expect(asking()).toBe("one");
    await place.answer();
    expect(answered()).toStrictEqual(["one"]);
  });

  it("is what was asked first, on a page that just opened", async () => {
    await place.show({
      approvals: [
        approval("one", { createdAt: 2 }),
        approval("two", { createdAt: 1 }),
      ],
    });
    expect(asking()).toBe("two");
    await place.answer();
    expect(answered()).toStrictEqual(["two"]);
  });
});

// The card asks for the first part, and the second one waits too, for "three".
const showParts = async (of: Parts): Promise<void> => {
  parts = of;
  await board({
    approvals: [
      approval("one", { createdAt: 1 }),
      approval("three", { createdAt: 3 }),
    ],
  });
};
// The second part by itself, from the story of the task.
const openPart = async (of: Parts): Promise<void> => {
  await showParts(of);
  await click(card());
  await click(
    [...document.querySelectorAll(".bd-story button")].find((b) =>
      b.textContent.includes("Do two")
    )
  );
};
describe("The request of a part that is not the one the card asks for", () => {
  it("stays while the part is open by itself", async () => {
    await openPart({ one: ["one"], two: ["two", "three"] });
    await askToo({ approvals: [approval("two", { createdAt: 2 })] });
    expect(askedAt(".bd-side .bd-box")).toBe("three");
    expect(askedAt(".bd-ask")).toBe("one");
    await click(button(approve()));
    expect(answered()).toStrictEqual(["three"]);
    expect(askedAt(".bd-side .bd-box")).toBe("two");
  });

  it("is the next of the card while the part is open by itself", async () => {
    await openPart({ one: ["one", "two"], two: ["three"] });
    await askToo({ approvals: [approval("two", { createdAt: 2 })] });
    await change(() => {
      settle("one");
    });
    expect(askedAt(".bd-side .bd-box")).toBe("three");
    expect(askedAt(".bd-ask")).toBe("three");
    await click(button(approve()));
    expect(answered()).toStrictEqual(["three"]);
    expect(askedAt(".bd-ask")).toBe("two");
  });

  it("is what was asked first when nobody has read any of them", async () => {
    await showParts({ one: ["one"], two: ["two", "three"] });
    await askToo({ approvals: [approval("two", { createdAt: 2 })] });
    expect(askedAt(".bd-ask")).toBe("one");
    await click(card().querySelector(".bd-btn.go")!);
    expect(answered()).toStrictEqual(["one"]);
    expect(askedAt(".bd-ask")).toBe("two");
  });
});

// Settled somewhere else while someone writes a password in it, the field of one
// service would turn into another's.
describe("A key or a login asked for by a part", () => {
  it.each([
    { asked: keys, fields: (id: string) => [keyField(id)], what: "a key" },
    { asked: logins, fields: loginFields, what: "a login" },
  ])("never goes to the next request: $what", async ({ asked, fields }) => {
    const [one, two] = asked;
    await open({ approvals: [two!] });
    for (const name of fields("two")) {
      // oxlint-disable-next-line no-await-in-loop -- one field after the other
      await write(field(name), "made-up");
    }
    await askToo({ approvals: [one!] });
    for (const name of fields("two")) {
      expect(field(name).value).toBe("made-up");
    }
    await change(() => {
      settle("two");
    });
    for (const name of fields("one")) {
      expect(field(name).value).toBe("");
    }
    // Nor does the rest of what was being typed.
    expect(active().className).toContain("bd-box");
  });

  it("stays as it was written while the server only says more of it", async () => {
    const [asked] = keys;
    await open({ approvals: [asked!] });
    const key = field(keyField("one"));
    await write(key, "made-up");
    await change(() => {
      approvals = [{ ...asked!, why: "Said better." }];
      emit({ approval: approvals[0]!, type: "approval" });
      tellInbox();
      tellReply("one");
    });
    expect(panel().textContent).toContain("Said better.");
    expect(active()).toBe(key);
    expect(key.value).toBe("made-up");
  });
});

// How each kind of card is answered with one press.
const ANSWERS = [
  { asks: calls(), at: () => button(approve()), what: "Approve" },
  {
    asks: calls(),
    at: () => button(refuse()),
    before: async () => {
      await click(button(refuse()));
    },
    what: "Refuse, under the reason",
  },
  {
    asks: firstUse,
    at: () => button(L("ui.conversation.allowThisOnce")),
    what: "Allow this once",
  },
  {
    asks: firstUse,
    at: () => button(L("ui.conversation.notNow")),
    what: "Not now",
  },
  { asks: choices, at: () => options()[0], what: "an option" },
];
describe.each(ANSWERS)("The keyboard on $what", ({ asks, at, before }) => {
  it("answers one request with Enter held down", async () => {
    await open(asks);
    await before?.();
    const pressed = at();
    await focus(pressed);
    await press("Enter");
    await change(noop);
    await stayOn(pressed);
    await press("Enter", { repeat: true });
    await change(noop);
    expect(answered()).toStrictEqual(["one"]);
    // The board is still under it, and opens nothing either.
    expect(panel().querySelector(".bd-box")).not.toBeNull();
  });

  it("goes to the card of the next request, and not to its button", async () => {
    await open(asks);
    await before?.();
    // Nobody is taken there by the first one, only shown it.
    await focus(at());
    await press("Enter");
    expect(active().className).toContain("bd-box");
    expect(active().getAttribute("aria-label")).toBe(
      L("ui.board.nameAsks", { name: "Lia" })
    );
    // Tab goes into it from there.
    await press("Tab");
    expect(active().closest(".bd-box")).not.toBeNull();
    expect(active().localName).toBe("button");
    expect(answered()).toStrictEqual(["one"]);
  });
});

describe("Where the keyboard is", () => {
  it("is not taken by the card as it opens", async () => {
    await open(calls());
    expect(active()).toBe(document.body);
  });

  it("goes to the next request also when the answer takes its time", async () => {
    await open(calls());
    await focus(button(approve()));
    slow = new Gate();
    await press("Enter");
    // Off, the button keeps no focus.
    expect(active()).toBe(document.body);
    slow.open();
    await change(noop);
    expect(told).toHaveBeenCalledOnce();
    expect(active().className).toContain("bd-box");
  });

  it("is nowhere once the last answer that took its time is in", async () => {
    await open({ approvals: [approval("one")] });
    await focus(button(approve()));
    slow = new Gate();
    await press("Enter");
    slow.open();
    await change(noop);
    expect(told).toHaveBeenCalledOnce();
    // The board is still there, without the request.
    expect(panel().querySelector(".bd-box")).toBeNull();
    expect(active()).toBe(document.body);
  });

  it("is nowhere once the card is closed with the request in it", async () => {
    await open(calls());
    await focus(button(approve()));
    // On nothing, as after a click beside it.
    await focus(undefined);
    await press("Escape");
    expect(panel()).toBeNull();
    expect(document.querySelector("[data-card]")).not.toBeNull();
  });

  it("goes to the next request when it only comes later", async () => {
    await open({ approvals: [approval("one")] });
    await focus(button(approve()));
    await press("Enter");
    expect(panel().querySelector(".bd-box")).toBeNull();
    await change(() => {
      approvals = [approval("two")];
      tellInbox();
      tellReply("two");
    });
    expect(active().className).toContain("bd-box");
  });

  it("goes from an approval to the question that comes next", async () => {
    await open({
      approvals: [approval("one")],
      questions: [question("two", { decisions: DECISIONS })],
    });
    await focus(button(approve()));
    await press("Enter");
    expect(options()).not.toHaveLength(0);
    expect(active().className).toContain("bd-box");
  });

  it("stays where the person went meanwhile", async () => {
    await open(calls());
    await focus(button(approve()));
    await focus(message());
    await change(() => {
      settle("one");
    });
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    expect(active()).toBe(message());
  });

  it("is not taken back by the request from whoever left it", async () => {
    await open(calls());
    await focus(button(approve()));
    await focus(message());
    await focus(undefined);
    await change(() => {
      settle("one");
    });
    expect(panel().querySelector("[data-approval='two']")).not.toBeNull();
    expect(active()).toBe(document.body);
  });
});

// Under the reply that handed the work on, a line says how it goes, with what it
// waits for. A page that lost the server may find another request there.
const handedOn = (waitsFor: string): Delegation[] => [
  {
    approval: waitsFor,
    conversationId: "dm",
    createdAt: 3,
    from: "lia",
    id: "part",
    originConversationId: "dm",
    originMessageId: "whole",
    requestedBy: "ana",
    rootId: "q-part",
    state: "open",
    text: "Do a part",
    to: "lia",
  },
];

describe("Under what was handed on", () => {
  it("asks for another key on a card of its own", async () => {
    const [asked, whole] = said();
    const out = {
      conversationId: "dm",
      id: "part",
      rootId: "q-part",
      to: "lia",
    };
    delegations = handedOn("one");
    await show(
      {
        approvals: keys,
        messages: [
          asked!,
          { ...whole!, run: { ...whole!.run!, delegations: [out] } },
        ],
      },
      <ConversationView id="dm" />
    );
    await write(field(keyField("one")), "made-up");
    await change(() => {
      emit({ delegations: handedOn("two"), type: "delegations" });
    });
    expect(field(keyField("two")).value).toBe("");
  });
});
