import { createElement as h } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { DecodableLike, JSON as Json } from "../../core/Models";
import { decodeWith } from "../../core/Models";
import type { ToolProposal } from "../../core/Proposals";
import { AgentReply } from "../../core/Replies";
import { Incoming } from "../../core/Wire";
import { clearScreen, onScreen } from "../../screens/__tests__/onScreen";
import type { Piece } from "../../screens/__tests__/onScreen";
import { ApprovalsScreen } from "../../screens/Approvals";
import { ChatProposal, Proposal } from "../../screens/Proposals";
import { endingWords } from "../../ui/ProposalEnding";
import { LocalTabShown } from "../Nav";
import type { Server } from "../Servers";
import { LocalStore, Store } from "../Store";

/**
 * What a screen reader is given when a proposal ends: the Store and the cards are the app's, and only the server and the
 * phone are invented. Three things speak: a live region whose words come up, each bar (Root.tsx), and an announcement.
 */
const { line, phone, Refused } = vi.hoisted(() => ({
  Refused: class extends Error {
    readonly offline = false;
    readonly code = null;
    readonly why: string;
    constructor(why: string) {
      super(why);
      this.why = why;
    }
  },
  line: {
    call: (_method: string, _params: unknown): unknown => null,
    hear: (_: unknown): unknown => null,
  },
  phone: { heard: [] as string[] },
}));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    announceForAccessibility: (words: string) => phone.heard.push(words),
  },
  Platform: { OS: "android" },
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800 }),
}));
vi.mock("expo-crypto", () => import("./phone"));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
  },
}));
vi.mock("../../ui/Components", () => ({ AgentFace: "AgentFace" }));
vi.mock("../../ui/Design", () => ({
  QuietButton: "QuietButton",
  SoftButton: "SoftButton",
  card: () => ({}),
}));
vi.mock("../../ui/L10n", () => ({
  L10n: { isEnglish: false, locale: "en" },
  t: (words: string) => words,
}));
vi.mock("../../ui/Scaffolds", () => ({ Screen: "Screen", Sheet: "Sheet" }));
vi.mock("../../ui/Theme", () => ({ body: () => ({}), useTheme: () => ({}) }));
vi.mock("../../screens/TeamKit", () => ({
  FormColumn: "FormColumn",
  FormError: "FormError",
  FormField: "FormField",
  FormSection: "FormSection",
  FormSheet: "FormSheet",
  rememberHaptics: () => ({ success: () => 0 }),
}));
vi.mock("../Notifications", () => ({
  Notifications: {
    leave: () => 0,
    liveServer: null,
    token: () => Promise.resolve(null),
    watchToken: () => () => 0,
  },
}));
vi.mock("../Offline", () => ({
  Offline: class {
    pending = [];
    cache = () => 0;
    chatPins = () => new Set<string>();
    conversations = () => new Set<string>();
    favorites = () => [];
    leave = () => 0;
    muted = () => [];
    places = () => null;
    recent = () => null;
    reset = () => 0;
    savePlaces = () => 0;
  },
  eraseOffline: () => 0,
}));
vi.mock("../../core/Link", () => ({
  Link: class {
    static Failure = {
      Offline: class {},
      Refused,
      SignedOut: class {},
      Timeout: class {},
    };
    comeBack = () => false;
    incoming = (hear: (i: unknown) => unknown) => {
      line.hear = hear;
      return () => 0;
    };
    stop = () => 0;
    viewing = () => Promise.resolve(true);
    call = async (
      method: string,
      a?: unknown,
      b?: DecodableLike<unknown>
    ): Promise<unknown> => {
      const typed =
        typeof a === "function" ||
        typeof (a as { decode?: unknown } | undefined)?.decode === "function";
      const type = typed ? (a as DecodableLike<unknown>) : b;
      const answer = (await line.call(method, typed ? {} : a)) as Json;
      return type === undefined ? answer : decodeWith(answer, type);
    };
  },
}));

const LONG = "It does not fit. ".repeat(40);
const service = (id: string, status: string, words = "{}"): Json => ({
  agentId: "a",
  conversationId: "c",
  createdAt: 1,
  id: `r${id}`,
  proposal: {
    arguments: words,
    call: "send_message",
    createdAt: 1,
    expiresAt: 9,
    id,
    service: "Mail",
    state: status,
    status,
    tool: "service_propose",
  },
  requestId: "m1",
  status: "done",
});
const settled = (): Promise<void> =>
  new Promise((done) => {
    setTimeout(done);
  });

let store: Store;
let replies: Json[];
let decide: () => unknown;
let readable: boolean;
let now: number;
/** What is on screen, or null when the person went elsewhere. */
let place: (() => ReactNode) | null;
let live: string[];
let bars: (string | null)[];
let drawn: Piece[];
let drawing: boolean;
let stale: boolean;

/** Around a screen kept alive under another: nothing in it is heard. */
const HIDDEN = "Hidden";
const under = (screen: () => ReactNode): ReactNode =>
  h(LocalTabShown.Provider, { value: false }, h(HIDDEN, null, screen()));

const wordsOf = (node: unknown): string => {
  if (Array.isArray(node)) {
    return node.map(wordsOf).join("");
  }
  return typeof node === "string" ? node : "";
};
/** Draws it as a phone does at each change, and hears what came up in a live region or in a bar. */
const draw = (): void => {
  stale = true;
  if (drawing) {
    return;
  }
  drawing = true;
  while (stale) {
    stale = false;
    drawn = onScreen(
      place && h(LocalStore.Provider, { value: store }, place())
    );
    for (const { props } of drawn) {
      props.onLayout?.({
        nativeEvent: { layout: { height: 200, width: 336, x: 12, y: 300 } },
      });
    }
    const before = [...live];
    live = drawn
      .filter(
        ({ props, type, within }) =>
          type === "Text" &&
          !within.some((outer) => outer.type === HIDDEN) &&
          [props, ...within.map((outer) => outer.props)].some(
            (p) => p.accessibilityLiveRegion !== undefined
          )
      )
      .map(({ props }) => wordsOf(props.children));
    for (const words of live) {
      const at = before.indexOf(words);
      if (at === -1) {
        phone.heard.push(words);
      } else {
        before.splice(at, 1);
      }
    }
    const said = [store.notice, store.problem];
    for (const [i, words] of said.entries()) {
      if (words !== null && words !== bars[i]) {
        phone.heard.push(words);
      }
    }
    bars = said;
  }
  drawing = false;
};
const go = (to: (() => ReactNode) | null): void => {
  place = to;
  draw();
};
const tap = (title: string): void => {
  now += 600;
  const button = drawn.findLast(({ props }) => props.title === title);
  button?.props.onClick?.();
  draw();
};
const news = async (list: Json[]): Promise<void> => {
  replies = list;
  await line.hear(
    Incoming.parse(
      "message",
      JSON.stringify({
        event: { conversationId: "c", replies: list, type: "agent_replies" },
      })
    )
  );
  await settled();
  draw();
};
/** The server takes it, and it is like this from then on. */
const takes =
  (...after: Json[]) =>
  (): null => {
    replies = after;
    return null;
  };
const answer = async (title: string): Promise<void> => {
  tap(title);
  await settled();
  draw();
};
const heardOf = (words: string): string[] =>
  phone.heard.filter((said) => said.includes(words));

const chat = (): ReactNode =>
  h(ChatProposal, { conversationId: "c", threadRootId: null });
/** Today and the inbox: only what waits. */
const today = (): ReactNode =>
  store
    .proposals()
    .map((reply) => h(Proposal, { among: "", key: reply.id, reply }));
const approvals = (): ReactNode => h(ApprovalsScreen);

const snapshot = (): Json => ({
  agents: [{ id: "a", name: "Ana" }],
  conversations: [{ id: "c", kind: "channel", members: ["a"], name: "team" }],
  inbox: { approvals: [], questions: [] },
  people: [{ id: "me", name: "Me" }],
  postgres: {
    agents: { manage: false, service: "available" },
    boardReplies: [
      {
        agentId: "a",
        approvalUntil: 9,
        conversationId: "c",
        requestId: "m1",
        status: "done",
      },
    ],
    methods: ["agentReplies", "decideApproval", "inbox"],
  },
  settings: { workspaceName: "Me" },
  you: "me",
});

vi.mock("../Nav", async (original) => ({
  ...(await original<object>()),
  useNav: () => ({ back: () => 0 }),
}));

beforeEach(async () => {
  clearScreen();
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  phone.heard = [];
  replies = [service("p", "pending")];
  readable = true;
  decide = takes(service("p", "done"));
  [place, live, bars, drawn, drawing] = [null, [], [null, null], [], false];
  line.call = (method) => {
    switch (method) {
      case "agentReplies": {
        if (readable) {
          return replies;
        }
        throw new Error("the line fell");
      }
      case "decideApproval": {
        return decide();
      }
      case "snapshot": {
        return snapshot();
      }
      default: {
        return null;
      }
    }
  };
  store = new Store(
    { id: "s", origin: "http://localhost", pin: null } as Server,
    "test"
  );
  store.subscribe(draw);
  store.start();
  await line.hear({ client: "x", kind: "hello" });
  await settled();
  expect(store.proposals()).toHaveLength(1);
});
afterEach(() => {
  store.stop();
  vi.restoreAllMocks();
});

const PLACES: [string, () => ReactNode][] = [
  ["the conversation", chat],
  ["Today", today],
  ["Approvals", approvals],
];
const DONE = endingWords("serviceDone");
const FAILED = endingWords("serviceFailed");
const REFUSED = endingWords("refusedSent");
const RUNNING = endingWords("serviceRunning");

describe.each(PLACES)("decided in %s", (_, where) => {
  test.each([
    ["Aprovar", "done", DONE],
    ["Aprovar", "failed", FAILED],
    ["Recusar", "refused", REFUSED],
  ])("%s, that ended %s, is said once", async (title, status, words) => {
    decide = takes(service("p", status));
    go(where);
    await answer(title);
    expect(heardOf(words)).toStrictEqual([words]);
  });

  test("opened whole, is said once", async () => {
    await news([service("p", "pending", LONG)]);
    decide = takes(service("p", "done", LONG));
    go(where);
    tap("Ver e aprovar");
    expect(drawn.some(({ type }) => type === "Sheet")).toBeTruthy();
    await answer("Aprovar");
    expect(heardOf(DONE)).toStrictEqual([DONE]);
  });

  test("with a service still running, is said to be, and then its end, once each", async () => {
    decide = takes(service("p", "running"));
    go(where);
    await answer("Aprovar");
    expect(heardOf(RUNNING)).toHaveLength(1);
    // The bar goes by itself.
    store.notice = null;
    await news([service("p", "done")]);
    await news([service("p", "done")]);
    expect(heardOf(DONE)).toHaveLength(1);
    expect(heardOf(RUNNING)).toHaveLength(1);
  });

  test("with its answer lost, is said once, when it is known", async () => {
    decide = () => {
      readable = false;
      throw new Error("the line fell");
    };
    go(where);
    await answer("Aprovar");
    expect(heardOf(DONE)).toStrictEqual([]);
    expect(heardOf("não consegui ver como terminou")).toHaveLength(1);
    readable = true;
    await news([service("p", "done")]);
    expect(heardOf(DONE)).toHaveLength(1);
  });

  test("with the news of its end before the answer, is said once", async () => {
    let answers: (_: null) => void = () => 0;
    decide = () =>
      new Promise((resolve) => {
        answers = resolve;
      });
    go(where);
    await answer("Aprovar");
    await news([service("p", "done")]);
    answers(null);
    await settled();
    draw();
    expect(heardOf(DONE)).toHaveLength(1);
  });

  test.each([
    ["left", null],
    ["under another screen", () => under(where)],
  ])("and %s before the answer, is said once", async (_how, elsewhere) => {
    let answers: (_: null) => void = () => 0;
    decide = () =>
      new Promise((resolve) => {
        answers = resolve;
      });
    go(where);
    await answer("Aprovar");
    go(elsewhere);
    replies = [service("p", "done")];
    answers(null);
    await settled();
    draw();
    // Nothing in a screen that is not shown is heard: only a bar or an announcement.
    expect([store.notice, ...heardOf(DONE)]).toStrictEqual([DONE, DONE]);
  });

  test("the server's no is said once, opened whole too", async () => {
    await news([service("p", "pending", LONG)]);
    decide = () => {
      throw new Refused("No longer yours.");
    };
    go(where);
    tap("Ver e aprovar");
    await answer("Aprovar");
    expect(heardOf("No longer yours.")).toHaveLength(1);
    expect(
      drawn.filter(({ props }) => props.children === "No longer yours.")
    ).toHaveLength(1);
  });
});

describe.each([
  ["the conversation", chat],
  ["Approvals", approvals],
])("with the card in %s", (_, where) => {
  test.each([
    ["done", DONE],
    ["expired", endingWords("expiredSent")],
  ])(
    "an end that this phone did not decide, %s, is said once",
    async (status, words) => {
      go(where);
      await news([service("p", status)]);
      await news([service("p", status)]);
      expect(heardOf(words)).toStrictEqual([words]);
    }
  );

  test("one that ended with the line down is said once, when it is back", async () => {
    go(where);
    await line.hear({ kind: "down" });
    draw();
    replies = [service("p", "expired")];
    await line.hear({ client: "y", kind: "hello" });
    await store.reload();
    await settled();
    draw();
    expect(heardOf(endingWords("expiredSent"))).toHaveLength(1);
  });

  test("one that ended while the person was on another screen is said once they are back", async () => {
    go(where);
    go(() => under(where));
    await news([service("p", "expired")]);
    expect(phone.heard).toStrictEqual([]);
    go(where);
    go(null);
    go(where);
    expect(heardOf(endingWords("expiredSent"))).toHaveLength(1);
  });

  test("how it had ended before it came up is not told as news", async () => {
    await news([service("p", "done")]);
    go(where);
    await news([service("p", "done")]);
    expect(phone.heard).toStrictEqual([]);
  });
});

test("what one person saw waiting is not told to the next one", async () => {
  go(chat);
  go(null);
  store.phase = "signedOut";
  replies = [service("p", "done")];
  store.phase = "live";
  await news(replies);
  store.sawProposal(AgentReply.list(replies)[0]?.proposal as ToolProposal);
  expect(store.notice).toBeNull();
  expect(phone.heard).toStrictEqual([]);
});

test("in the conversation it is said there, with no bar over it", async () => {
  go(chat);
  await answer("Aprovar");
  expect([store.notice, store.problem]).toStrictEqual([null, null]);
  expect(drawn.map(({ props }) => props.children)).toContain(DONE);
});

test("with another one waiting in its place, the bar says it", async () => {
  const second = { ...(service("q", "pending") as object) };
  await news([second, service("p", "pending")]);
  decide = takes(second, service("p", "done"));
  go(chat);
  await answer("Aprovar");
  expect(store.notice).toBe(DONE);
  expect(heardOf(DONE)).toHaveLength(1);
});

test("two that ended at once, with neither decided here, are both said in Approvals", async () => {
  await news([service("q", "pending"), service("p", "pending")]);
  go(approvals);
  await news([service("q", "failed"), service("p", "expired")]);
  expect(phone.heard.at(-1)).toContain(FAILED);
  expect(phone.heard.at(-1)).toContain(endingWords("expiredSent"));
});

test.each(PLACES.filter(([, where]) => where !== today))(
  "one already decided elsewhere says both the server's no and how it ended, in %s",
  async (_, where) => {
    decide = () => {
      replies = [service("p", "expired")];
      throw new Refused("Already decided.");
    };
    go(where);
    await answer("Aprovar");
    expect(phone.heard.at(-1)).toContain("Already decided.");
    expect(heardOf(endingWords("expiredSent"))).not.toHaveLength(0);
  }
);

test("one decided in Today, with an older one waiting in the conversation, is said by the bar there", async () => {
  await news([service("q", "pending"), service("p", "pending")]);
  let answers: (_: null) => void = () => 0;
  decide = () =>
    new Promise((resolve) => {
      answers = resolve;
    });
  go(today);
  await answer("Aprovar");
  go(chat);
  replies = [service("q", "done"), service("p", "pending")];
  answers(null);
  await settled();
  draw();
  expect(store.notice).toBe(DONE);
  expect(heardOf(DONE)).toHaveLength(1);
});
