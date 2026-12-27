// What a colleague waits for from the person shows in the conversation, one card
// under the other, and what is answered leaves: the next one comes up to its
// place. The second click of a double click landed on it and allowed that one
// too, unread, or began linking an account. In For you, it sent the answer half
// written in it. A click of its own does, and so do Enter and Space. The real
// store and cards, with the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import { CONNECT_ACCOUNT } from "../src/shared/types";
import type {
  Agent,
  Approval,
  Connector,
  Delegation,
  Inbox,
  Message,
  Person,
} from "../src/shared/types";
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
const { focus, press } = keyboardOf({ document, window });
focusShows(window, () => true);

const FAR = Number.MAX_SAFE_INTEGER;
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
const LEO: Agent = { ...LIA, handle: "leo", id: "leo", name: "Leo" };
const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
// Services each person links their own account on.
let auth: Connector["auth"];
const service = (id: string): Connector => ({
  auth,
  id,
  kind: "remote",
  name: id,
  scope: "person",
  status: "disconnected",
  tools: [],
});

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
  messageId: `m-${id}`,
  state: "pending",
  tool: "zzz",
  why: `Because of ${id}.`,
  ...more,
});
const account = (id: string): Approval =>
  approval(id, {
    account: "ana",
    connectorId: `service-${id}`,
    connectorName: `service-${id}`,
    tool: CONNECT_ACCOUNT,
  });

// Who waits for the person, and for what: one card each.
interface Card {
  asks: Approval;
  who: Agent;
}
let cards: Card[];
let questions: Inbox["questions"];
let people: Person[];
let emit: (e: CoreEvent) => void = noop;
// What the server was told, in order.
const told = vi.fn<(method: Method, id: string, answer?: unknown) => void>();

const inboxNow = (): Inbox => ({
  approvals: cards.map((c) => c.asks),
  questions,
});
const handed = ({ asks, who }: Card): Delegation => ({
  approval: asks.id,
  conversationId: "dm",
  createdAt: 1,
  from: "tuca",
  id: `part-${who.id}`,
  originConversationId: "dm",
  originMessageId: "whole",
  requestedBy: "ana",
  rootId: `q-${who.id}`,
  state: "open",
  text: `Do ${who.id}`,
  to: who.id,
});
const reply = ({ asks, who }: Card): Message => ({
  at: 2,
  author: { id: who.id, kind: "agent" },
  conversationId: "dm",
  id: `m-${who.id}`,
  run: {
    approvalId: asks.id,
    replyTo: `q-${who.id}`,
    status: "waiting_approval",
    steps: [],
  },
  text: "",
});
// Answered: it waits no more, and whoever has the page open hears so.
const settle = (id: string, state: Approval["state"]): void => {
  const was = cards.find((c) => c.asks.id === id)!;
  cards = cards.filter((c) => c !== was);
  emit({ approval: { ...was.asks, state }, type: "approval" });
  emit({ inbox: inboxNow(), type: "inbox" });
};
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  answerQuestion: ({ id, text }) => {
    told("answerQuestion", id, text);
    questions = questions.filter((q) => q.id !== id);
    emit({ inbox: inboxNow(), type: "inbox" });
  },
  connectMyAccount: ({ approval: id }) => {
    told("connectMyAccount", id!);
    settle(id!, "approved");
    return {};
  },
  decideApproval: ({ decision, id }) => {
    told("decideApproval", id, decision);
    settle(id, decision);
  },
  setMyConnectorToken: ({ approval: id, token }) => {
    told("setMyConnectorToken", id!, token);
    settle(id!, "approved");
  },
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [LIA, LEO],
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
        messages: cards.map(reply),
        pendingDms: [],
        people,
        you: "ana",
      },
      { installation: "Casa", methods: [], name: "Ana", prefs: {} }
    );
    return {
      ...snapshot,
      approvals: cards.map((c) => c.asks),
      connectors: cards.map((c) => service(c.asks.connectorId)),
      delegations: cards.map(handed),
      inbox: inboxNow(),
      settings: { ...snapshot.settings, viewMode: "leve" },
    };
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
const { MessageRow, questionDrafts } =
  await import("../src/renderer/src/components/Conversation");
const { InboxPage } = await import("../src/renderer/src/components/Pages");
const { Decide } = await import("../src/renderer/src/components/leve/Decide");
const { LeveHanded } =
  await import("../src/renderer/src/components/leve/Message");

let root: Root;
type Find = () => Element | undefined;
const all = (selector: string): Element[] => [
  ...document.querySelectorAll(selector),
];
// The buttons of the card on top.
const go: Find = () => all(".lvq .lv-btn--go")[0];
const button =
  (label: string): Find =>
  () =>
    all("button").find((b) => b.textContent.trim() === L(label));
const notNow = button("ui.leve.connect.notNow");
const see = button("ui.leve.connect.see");
const answer = button("ui.conversation.answer");

// A click as the browser makes it: `count` is which one of the same burst it is
// (none, for the one Enter makes in a field), and the button of a form sends it.
const clickOn = (el: Element, count: number): void => {
  if (el.matches(":disabled")) {
    return;
  }
  const event = Object.assign(
    new window.Event("click", { bubbles: true, cancelable: true }),
    { detail: count }
  );
  el.dispatchEvent(event);
  const form = el.getAttribute("type") === "button" ? null : el.closest("form");
  if (form && !event.defaultPrevented) {
    form.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
  }
};
const click = async (find: Find, count: number): Promise<void> => {
  const el = find();
  expect(el).toBeDefined();
  await act(async () => {
    clickOn(el!, count);
    await settled();
  });
};
const type = async (field: Element, text: string): Promise<void> => {
  await act(async () => {
    // As the browser types: React hears only what doesn't go through its own setter.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    await settled();
  });
};
const enterInField = async (field: Element, repeat = false): Promise<void> => {
  const taken = await press("Enter", { repeat });
  if (!taken && field.isConnected) {
    await act(async () => {
      clickOn(field.closest("form")!.querySelector("button")!, 0);
      await settled();
    });
  }
};

const Handed = (): ReactNode => (
  <LeveHanded
    refs={[LIA, LEO].map(({ id }) => ({
      conversationId: "dm",
      id: `part-${id}`,
      rootId: `q-${id}`,
      to: id,
    }))}
  />
);
const Replies = (): ReactNode => {
  const messages = store.useStore((s) => s.messages.dm);
  return messages?.map((m) => (
    <MessageRow key={m.id} grouped={false} message={m} />
  ));
};
// What the server has now, all at once: as the page opens, or comes back.
const load = async (now: Card[]): Promise<void> => {
  cards = now;
  await act(async () => {
    await store.start();
    await settled();
  });
};
const show = async (page: ReactNode, now: Card[]): Promise<void> => {
  await load(now);
  await act(async () => {
    root.render(page);
    await settled();
  });
};
const both = (one: Approval, two: Approval): Card[] => [
  { asks: one, who: LIA },
  { asks: two, who: LEO },
];

beforeEach(() => {
  setLang("pt");
  told.mockClear();
  auth = "oauth";
  cards = [];
  questions = [];
  people = [ANA];
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

const approved = (id: string): unknown[] => ["decideApproval", id, "approved"];
const refused = (id: string): unknown[] => ["decideApproval", id, "refused"];
const linked = (id: string): unknown[] => ["connectMyAccount", id];
describe.each([
  { page: <Handed />, where: "Two colleagues with a part of the request" },
  { page: <Replies />, where: "Two replies in a conversation" },
])("$where", ({ page }) => {
  it.each([
    { ask: approval, press: go, says: approved, what: "Go ahead" },
    { ask: account, press: go, says: linked, what: "Connect" },
    { ask: account, press: notNow, says: refused, what: "Not now" },
  ])(
    "answers one with a double click on $what, and leaves the one that came up",
    async ({ ask, press: pressed, says }) => {
      await show(page, both(ask("one"), ask("two")));
      expect(all(".lvq")).toHaveLength(2);
      await click(pressed, 1);
      expect(all(".lvq")).toHaveLength(1);
      expect(told.mock.calls).toStrictEqual([says("one")]);
      await click(pressed, 2);
      expect(all(".lvq")).toHaveLength(1);
      expect(told).toHaveBeenCalledOnce();
      await click(pressed, 1);
      expect(told.mock.calls).toStrictEqual([says("one"), says("two")]);
    }
  );

  it("does not begin linking an account with the double click that allowed something else", async () => {
    await show(page, both(approval("one"), account("two")));
    await click(go, 1);
    await click(go, 2);
    expect(told.mock.calls).toStrictEqual([approved("one")]);
  });

  it("does not go to the page of the one that came up", async () => {
    await show(
      page,
      both(approval("one"), approval("two", { highRisk: true }))
    );
    await act(async () => {
      store.navigate({ kind: "home" });
      await settled();
    });
    await click(go, 1);
    await click(go, 2);
    expect(store.getState().view).toStrictEqual({ kind: "home" });
    await click(go, 1);
    expect(store.getState().view).toStrictEqual({ id: "two", kind: "decide" });
    expect(told.mock.calls).toStrictEqual([approved("one")]);
  });

  it.each(["Enter", " "])("answers each with the key %j", async (key) => {
    await show(page, both(approval("one"), approval("two")));
    await focus(go());
    await press(key);
    await focus(go());
    await press(key);
    expect(told.mock.calls).toStrictEqual([approved("one"), approved("two")]);
  });

  it("answers one with Enter held down", async () => {
    await show(page, both(approval("one"), approval("two")));
    await focus(go());
    await press("Enter");
    await press("Enter", { repeat: true });
    expect(told.mock.calls).toStrictEqual([approved("one")]);
  });
});

// The same colleague may wait for something else by the time the page hears of it,
// as when the phone comes back from the browser: the card on top is another one.
describe.each([
  { page: <Handed />, where: "A colleague with a part of the request" },
  { page: <Replies />, where: "A reply in a conversation" },
])("$where, waiting for something else now", ({ page }) => {
  it("is not answered by the Enter still held down", async () => {
    await show(page, [{ asks: approval("one"), who: LIA }]);
    const pressed = go();
    await focus(pressed);
    vi.spyOn(answers, "decideApproval").mockImplementationOnce(({ id }) => {
      told("decideApproval", id, "approved");
    });
    await press("Enter");
    expect(told.mock.calls).toStrictEqual([approved("one")]);
    await load([{ asks: approval("two"), who: LIA }]);
    expect(go()?.matches(":enabled")).toBeTruthy();
    // Not every browser takes the focus from a button that is off for a moment,
    // and none leaves it on one that is gone.
    if (pressed?.isConnected === true) {
      await focus(pressed);
    }
    await press("Enter", { repeat: true });
    expect(told.mock.calls).toStrictEqual([approved("one")]);
  });

  it("does not say the sign-in of the one before is open", async () => {
    const open = L("ui.leve.connect.finishSigningInInTheBrowser");
    await show(page, [{ asks: account("one"), who: LIA }]);
    vi.spyOn(answers, "connectMyAccount").mockReturnValueOnce({});
    await click(go, 1);
    expect(document.body.textContent).toContain(open);
    await load([{ asks: account("two"), who: LIA }]);
    expect(all('[data-approval="two"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain(open);
  });
});

const Page = (): ReactNode => {
  const view = store.useStore((s) => s.view);
  return view?.kind === "decide" ? <Decide id={view.id} /> : <Handed />;
};
const connect: Find = () => all("form .lv-btn--go")[0];
describe("The page of a request to link an account", () => {
  it("opens with a double click, and links nothing until another", async () => {
    await show(<Page />, [{ asks: account("one"), who: LIA }]);
    await click(see, 1);
    expect(connect()).toBeDefined();
    await click(connect, 2);
    expect(told).not.toHaveBeenCalled();
    await click(connect, 1);
    expect(told.mock.calls).toStrictEqual([linked("one")]);
  });
});

describe("For you, with two accounts to link", () => {
  const connectMine = button("ui.connectorStore.connectMyAccount");

  it("begins linking one with a double click, and leaves the one that came up", async () => {
    await show(<InboxPage />, both(account("one"), account("two")));
    await click(connectMine, 1);
    await click(connectMine, 2);
    expect(told.mock.calls).toStrictEqual([linked("one")]);
    await click(connectMine, 1);
    expect(told.mock.calls).toStrictEqual([linked("one"), linked("two")]);
  });

  it("does not send the token already pasted for the one that came up", async () => {
    auth = "token";
    await show(<InboxPage />, both(account("one"), account("two")));
    for (const [i, field] of all(".key-request__form input").entries()) {
      // oxlint-disable-next-line no-await-in-loop -- One field after the other, as the person's.
      await type(field, `token-${i}`);
    }
    await click(connectMine, 1);
    await click(connectMine, 2);
    const one = ["setMyConnectorToken", "one", "token-0"];
    expect(told.mock.calls).toStrictEqual([one]);
    await click(connectMine, 1);
    expect(told.mock.calls).toStrictEqual([
      one,
      ["setMyConnectorToken", "two", "token-1"],
    ]);
  });
});

const asked = (id: string): Inbox["questions"][number] => ({
  agentId: "lia",
  askedTo: "ana",
  conversationId: "dm",
  createdAt: 1,
  deadlineAt: FAR,
  id,
  requestedBy: "bia",
  state: "open",
  text: `What about ${id}?`,
});
const fields = (): Element[] => all(".question__answer input");
describe("For you, with two questions to answer in writing", () => {
  const one = ["answerQuestion", "one", "Half of one"];
  const two = ["answerQuestion", "two", "Half of two"];
  beforeEach(async () => {
    people = [ANA, BIA];
    questions = [asked("one"), asked("two")];
    questionDrafts.set("one", "Half of one");
    questionDrafts.set("two", "Half of two");
    await show(<InboxPage />, []);
  });

  it("sends one with a double click, and leaves what is written in the other", async () => {
    expect(fields()).toHaveLength(2);
    await click(answer, 1);
    expect(fields()).toHaveLength(1);
    await click(answer, 2);
    expect(told.mock.calls).toStrictEqual([one]);
    expect(fields()).toHaveLength(1);
    await click(answer, 1);
    expect(told.mock.calls).toStrictEqual([one, two]);
  });

  it("sends each with Enter in its field, and one when it is held down", async () => {
    const [first, second] = fields();
    await focus(first);
    await enterInField(first!);
    await enterInField(first!, true);
    expect(told.mock.calls).toStrictEqual([one]);
    await focus(second);
    await enterInField(second!);
    expect(told.mock.calls).toStrictEqual([one, two]);
  });
});
