// "For you", the person's day (docs/postgres-notices.md, "O dia"): the real
// page, sidebar and store, with the server replaced at the RPC boundary. When it
// reads again and what it keeps of a failure is in day-reader.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { DAY_RECENT } from "../src/shared/day-work";
import type { DayCard, DayRequest, DayWork } from "../src/shared/day-work";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type {
  Agent,
  Conversation,
  Inbox,
  InboxNotice,
} from "../src/shared/types";
import { Gate } from "./helpers/gate";

const noop = (): void => {
  // Nothing to do.
};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
    unobserve = noop;
  },
  cancelAnimationFrame: clearTimeout,
  document,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});

const none = { items: [] };
const empty: DayWork = {
  cards: none,
  earlier: none,
  refreshInMs: 24 * 60 * 60_000,
  today: none,
  underway: none,
};
const work = (title: string, more: Partial<DayRequest> = {}): DayRequest => ({
  agents: ["desk"],
  at: 1_700_000_000_000,
  conversationId: "room",
  id: `ask ${title}`,
  kind: "request",
  messageId: `ask ${title}`,
  state: "done",
  title,
  ...more,
});
const card: DayCard = {
  id: "card",
  kind: "card",
  team: { id: "design", name: "Design" },
  title: "Cover of the report",
};
const full: DayWork = {
  ...empty,
  cards: { items: [card] },
  earlier: { items: [work("Last week's numbers", { state: "stopped" })] },
  today: {
    items: [
      work("Write to the supplier", {
        messageId: "said",
        threadId: "ask Write to the supplier",
      }),
      work("Morning digest", { kind: "routine", state: "failed" }),
    ],
  },
  underway: {
    items: [
      work("Compare the three offers", { state: "working" }),
      work("", { conversationId: "desk-dm", state: "queued" }),
    ],
  },
};
const question: Inbox["questions"][number] = {
  agentId: "desk",
  askedTo: "me",
  createdAt: 1,
  deadlineAt: Number.MAX_SAFE_INTEGER,
  id: "ask",
  requestedBy: "me",
  state: "open",
  text: "Which one goes first?",
};
const called: InboxNotice = {
  at: 3,
  author: { id: "noa", kind: "person" },
  conversationId: "room",
  id: "m-call",
  text: "@Alex, can you look?",
  why: "mention",
};
const decide: Inbox = { approvals: [], questions: [question] };
const clear: Inbox = { approvals: [], questions: [] };
const agent = (id: string, name: string): Agent => ({
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: id,
  id,
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name,
  role: "",
  used: 0,
});

let emit: (e: CoreEvent) => void = noop;
let snapshot: Result<"snapshot">;
const read = vi.fn<() => Promise<DayWork>>();
const inbox = vi.fn<() => Promise<Inbox>>();
const marked = vi.fn<(method: Method) => void>();
const marks = (method: Method) => async (): Promise<void> => {
  marked(method);
  await Promise.resolve();
};
type Answers = { [M in Method]?: (params: Params<M>) => Promise<Result<M>> };
const answers: Answers = {
  dayWork: read,
  inbox,
  markRead: marks("markRead"),
  readNotices: marks("readNotices"),
  snapshot: async () => await Promise.resolve(snapshot),
};
type Args<M extends Method> = Params<M> extends undefined ? [] : [Params<M>];
const answered = async <M extends Method>(
  method: M,
  ...[params]: Args<M>
): Promise<Result<M>> => {
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  return await answer(params!);
};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: answered,
  callWithTimeout: async <M extends Method>(
    _ms: number | undefined,
    method: M,
    ...params: Args<M>
  ): Promise<Result<M>> => await answered(method, ...params),
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));
const { createRoot } = await import("react-dom/client");
const { InboxPage } = await import("../src/renderer/src/components/Pages");
const { Rail } = await import("../src/renderer/src/components/Rail");
const store = await import("../src/renderer/src/store");

const METHODS: Method[] = ["dayWork", "inbox", "markRead", "readNotices"];
let root: Root;
// What the day's reader waits for, without the seconds it waits.
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const person = (id: string, name: string) =>
  ({ about: "", id, name, role: "member" }) as const;
const show = async ({
  page = <InboxPage />,
  served = METHODS,
  waiting = clear,
  you = "me",
}: {
  page?: React.ReactNode;
  served?: Method[];
  waiting?: Inbox;
  you?: string;
} = {}): Promise<void> => {
  snapshot = {
    ...postgresSnapshot(
      {
        agents: [agent("desk", "Desk"), agent("scout", "Scout")],
        boardReplies: [],
        conversations: [
          { id: "room", kind: "channel", members: [], name: "planning" },
          {
            id: "desk-dm",
            kind: "dm",
            members: ["desk"],
            name: "desk",
            owner: you,
          },
        ],
        former: [],
        managesAgents: false,
        messages: [],
        pendingDms: [],
        people: [person("me", "Alex"), person("noa", "Noa")],
        you,
      },
      {
        installation: "Team",
        methods: served,
        name: "Alex",
        prefs: { language: "en" },
      }
    ),
    inbox: waiting,
  };
  await act(async () => {
    await store.start();
  });
  await act(async () => {
    store.openPanel(null);
    store.navigate({ kind: "approvals" });
    root.render(page);
  });
  await after(0);
};
const news = async (e: CoreEvent): Promise<void> => {
  await act(async () => {
    emit(e);
    await Promise.resolve();
  });
};
// Something of their work moved.
const moved: CoreEvent = { id: "design", type: "team_board" };
const text = (): string => document.body.textContent ?? "";
const day = (): HTMLElement | null =>
  document.querySelector(`[aria-label="${L("ui.dayWork.name")}"]`);
// Each group by the name a screen reader says, with its lines.
const groups = (): Record<string, string[]> =>
  Object.fromEntries(
    [...(day()?.querySelectorAll("section") ?? [])].map((section) => [
      document.querySelector(
        `[id="${section.getAttribute("aria-labelledby")}"]`
      )?.textContent ?? "",
      [...section.querySelectorAll(".to-read__text")].map(
        (line) => line.textContent ?? ""
      ),
    ])
  );
const line = (title: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button.to-read__open")].find(
    (button) => button.textContent?.includes(title)
  );
const open = async (title: string): Promise<void> => {
  await act(async () => {
    line(title)?.click();
    await Promise.resolve();
  });
};

// What the button of this page says besides its name.
const number = (): string | undefined =>
  [...document.querySelectorAll(".rail button")]
    .find((b) => b.textContent?.includes(L("ui.pages.forYou")))
    ?.textContent?.replace(L("ui.pages.forYou"), "");

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset().mockResolvedValue(full);
  inbox.mockReset().mockResolvedValue(clear);
  marked.mockReset();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  vi.useRealTimers();
});

describe("the day", () => {
  it("comes after what needs a decision and what is to read, in groups by name", async () => {
    await show({ waiting: { ...decide, notices: [called] } });
    expect(groups()).toStrictEqual({
      [L("ui.dayWork.underway", { count: 3 })]: [
        "Compare the three offers",
        L("ui.notices.onlyFiles"),
        card.title,
      ],
      [L("ui.dayWork.today", { count: 2 })]: [
        "Write to the supplier",
        "Morning digest",
      ],
      [L("ui.dayWork.earlier", { count: 1, days: DAY_RECENT })]: [
        "Last week's numbers",
      ],
    });
    const at = [question.text, called.text, "Compare the three offers"].map(
      (words) => text().indexOf(words)
    );
    expect(at).toStrictEqual(at.toSorted((a, b) => a - b));
    expect(at).not.toContain(-1);
    expect(text()).toContain(L("ui.dayWork.subtitle"));
  });

  it("says of each who does it, where, and how it is", async () => {
    await show();
    const where = L("ui.dayWork.inChannel", {
      channel: "planning",
      names: "Desk",
    });
    expect(line("Compare the three")?.textContent).toContain(
      `${where} · ${L("ui.dayWork.working")}`
    );
    expect(line("Write to the")?.textContent).toContain(
      `${where} · ${L("ui.dayWork.done")}`
    );
    expect(line("Morning digest")?.textContent).toContain(
      `${L("ui.board.routine")} · ${where} · ${L("ui.dayWork.failed")}`
    );
    expect(line(L("ui.notices.onlyFiles"))?.textContent).toContain(
      `${L("ui.board.dmWithName", { name: "Desk" })} · ${L("ui.dayWork.queued")}`
    );
    expect(line(card.title)?.textContent).toContain(
      L("ui.dayWork.onBoard", { team: "Design" })
    );
  });

  it("goes to the message, the answer in its thread or the board, and marks only what the chat does when it opens", async () => {
    await show();
    await open("Compare the three");
    expect(store.getState().view).toMatchObject({
      id: "room",
      kind: "conversation",
      message: "ask Compare the three offers",
    });
    expect(store.getState().panel).toBeNull();
    await open("Write to the");
    expect(store.getState().panel).toMatchObject({
      focus: "said",
      id: "ask Write to the supplier",
      kind: "thread",
    });
    await open(card.title);
    expect(store.getState().view).toStrictEqual({
      card: "card",
      kind: "board",
      team: "design",
    });
    // A conversation is read when it opens. What calls them in it is still to read until they see it.
    expect(new Set(marked.mock.calls.flat())).toStrictEqual(
      new Set(["markRead"])
    );
  });

  it("says that there is nothing, and that there are others", async () => {
    read.mockResolvedValue(empty);
    await show();
    expect(text()).toContain(L("ui.dayWork.noneUnderway"));
    expect(text()).toContain(L("ui.dayWork.noneToday"));
    expect(Object.keys(groups())).toHaveLength(2);
    read.mockResolvedValue({
      ...full,
      today: { ...full.today, more: true },
    });
    await news(moved);
    await after(3000);
    expect(text()).toContain(L("ui.dayWork.more", { count: 2 }));
    expect(text()).not.toContain(L("ui.dayWork.noneToday"));
  });

  it("doesn't count in the number of what waits", async () => {
    const page = (
      <>
        <Rail />
        <InboxPage />
      </>
    );
    await show({ page, served: ["inbox"], waiting: decide });
    const before = number();
    expect(before).toContain("1");
    await show({ page, waiting: decide });
    expect(text()).toContain(card.title);
    expect(number()).toBe(before);
  });

  it("isn't there on a server that doesn't have it, nor spoken of", async () => {
    await show({ served: ["inbox", "readNotices"] });
    expect(read).not.toHaveBeenCalled();
    expect(day()).toBeNull();
    expect(text()).toContain(L("ui.notices.approvalsQuestionsToRead"));
  });
});

describe("what couldn't be read", () => {
  it("is named, and never looks like nothing", async () => {
    read.mockResolvedValue({ ...empty, missing: ["asked", "ended"] });
    await show();
    expect(day()?.querySelector('[role="alert"]')?.textContent).toContain(
      `${L("ui.dayWork.missingAsked")} ${L("ui.dayWork.missingEnded")}`
    );
    expect(text()).not.toContain(L("ui.dayWork.noneUnderway"));
    expect(text()).not.toContain(L("ui.dayWork.noneToday"));
    read.mockResolvedValue({ ...full, cards: none, missing: ["cards"] });
    await after(5000);
    expect(text()).toContain(L("ui.dayWork.missingCards"));
    expect(text()).not.toContain(L("ui.dayWork.missingAsked"));
    expect(text()).toContain("Compare the three offers");
  });

  it("is asked for again by the person, whose focus stays in the day", async () => {
    read.mockRejectedValue(new Error("Offline"));
    await show();
    expect(text()).toContain(L("ui.dayWork.failedAll"));
    const again = day()?.querySelector<HTMLElement>('[role="alert"] button');
    expect(again?.textContent).toBe(L("ui.peopleRoles.tryAgain"));
    read.mockResolvedValue(full);
    await act(async () => {
      again?.click();
      await Promise.resolve();
    });
    await after(0);
    expect(text()).toContain("Compare the three offers");
    expect(day()?.querySelector('[role="alert"]')).toBeNull();
    read.mockRejectedValue(new Error("Offline"));
    await news(moved);
    await after(3000);
    expect(text()).toContain(L("ui.dayWork.old"));
    expect(text()).toContain("Compare the three offers");
  });
});

// Who is on a team, or what somebody may do, changed.
const access: CoreEvent = {
  people: [person("me", "Alex"), person("noa", "Noa")],
  type: "people",
};

describe("what is no longer theirs", () => {
  it("takes the cards of the teams and their count away at once, before the server answers", async () => {
    const others = { ...full.underway, more: true as const };
    read.mockResolvedValueOnce({
      ...full,
      cards: { items: [card], more: true },
      underway: others,
    });
    await show();
    expect(text()).toContain(card.title);
    expect(text()).toContain(L("ui.dayWork.more", { count: 3 }));
    const answer = new Gate();
    read.mockImplementation(async () => {
      await answer.passed();
      return { ...full, cards: none };
    });
    await news(access);
    const underway = ["Compare the three offers", L("ui.notices.onlyFiles")];
    const waiting = (): void => {
      expect(text()).not.toContain(card.title);
      expect(text()).not.toContain(card.team.name);
      expect(groups()).toMatchObject({
        [L("ui.dayWork.underway", { count: 2 })]: underway,
      });
      for (const count of [2, 3]) {
        expect(text()).not.toContain(L("ui.dayWork.more", { count }));
      }
      expect(day()?.textContent).toContain(L("ui.workspaceManager.loading"));
    };
    waiting();
    await after(10_000);
    expect(read).toHaveBeenCalledTimes(2);
    waiting();
    answer.open();
    await after(0);
    expect(text()).not.toContain(card.title);
    expect(day()?.textContent).not.toContain(L("ui.workspaceManager.loading"));
  });

  it("doesn't say that nothing is under way while the cards are read again", async () => {
    read.mockResolvedValueOnce({ ...empty, cards: { items: [card] } });
    await show();
    read.mockReturnValue(
      new Promise(() => {
        // The server is still to answer without it.
      })
    );
    await news(access);
    expect(text()).not.toContain(card.title);
    expect(text()).not.toContain(L("ui.dayWork.noneUnderway"));
    expect(text()).not.toContain(L("ui.dayWork.noneToday"));
    expect(day()?.textContent).toContain(L("ui.workspaceManager.loading"));
    // Nor by its number.
    expect(groups()).toStrictEqual({
      [L("ui.dayWork.underway", { count: "…" })]: [],
      [L("ui.dayWork.today", { count: "…" })]: [],
    });
  });

  it("goes at once with its conversation, before the server answers", async () => {
    await show();
    read.mockReturnValue(
      new Promise(() => {
        // The server is still to answer without it.
      })
    );
    await news({ id: "room", type: "conversation_removed" });
    expect(groups()).toStrictEqual({
      [L("ui.dayWork.underway", { count: 1 })]: [L("ui.notices.onlyFiles")],
      [L("ui.dayWork.today", { count: "…" })]: [],
    });
  });

  it("goes at once with its last agent, before the server answers", async () => {
    const both = work("Plan the trip", { agents: ["desk", "scout"] });
    read.mockResolvedValueOnce({ ...full, today: { items: [both] } });
    await show();
    read.mockReturnValue(
      new Promise(() => {
        // The server is still to answer without it.
      })
    );
    await news({ id: "desk", type: "agent_removed" });
    expect(groups()).toStrictEqual({
      [L("ui.dayWork.underway", { count: "…" })]: [],
      [L("ui.dayWork.today", { count: 1 })]: ["Plan the trip"],
    });
  });

  it("never shows what was asked for someone else who was on this page", async () => {
    const late = new Gate();
    await show();
    read.mockImplementationOnce(async () => {
      await late.passed();
      return full;
    });
    await news(moved);
    await after(3000);
    read.mockResolvedValue({
      ...empty,
      today: { items: [work("What Noa asked")] },
    });
    await show({ you: "noa" });
    expect(text()).toContain("What Noa asked");
    expect(text()).not.toContain(card.title);
    await act(async () => {
      late.open();
      await Promise.resolve();
    });
    await after(0);
    expect(text()).toContain("What Noa asked");
    expect(text()).not.toContain(card.title);
  });

  it("shows nothing of the person before while the first answer is on its way, nor if none comes", async () => {
    await show();
    const first = new Gate();
    read.mockImplementation(async () => {
      await first.passed();
      throw new Error("Offline");
    });
    await show({ you: "noa" });
    expect(text()).not.toContain(card.title);
    expect(day()?.textContent).toBe(L("ui.workspaceManager.loading"));
    await act(async () => {
      first.open();
      await Promise.resolve();
    });
    await after(0);
    expect(text()).toContain(L("ui.dayWork.failedAll"));
    expect(text()).not.toContain(card.title);
  });
});

describe("what happened elsewhere", () => {
  it("is read again when a decision was made on another device", async () => {
    await show({ waiting: decide });
    expect(text()).toContain(question.text);
    read.mockResolvedValue({
      ...empty,
      underway: {
        items: [work("What they decided on", { state: "working" })],
      },
    });
    await news({ type: "inbox" });
    await after(3000);
    expect(text()).not.toContain(question.text);
    expect(text()).toContain("What they decided on");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("is read again when a question runs out of time, which nobody says", async () => {
    await show({ waiting: { ...decide, refreshInMs: 60_000 } });
    expect(text()).toContain(question.text);
    read.mockResolvedValue({
      ...empty,
      today: { items: [work("What they never decided")] },
    });
    await after(59_000);
    expect(read).toHaveBeenCalledOnce();
    await after(2000);
    expect(text()).not.toContain(question.text);
    expect(text()).toContain("What they never decided");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("is read again when a conversation changes, and not for what is new to read in it", async () => {
    await show();
    const conversation = {
      id: "room",
      kind: "channel",
      members: [],
      name: "planning",
    } satisfies Conversation;
    await news({
      conversation: { ...conversation, unread: 4 },
      type: "conversation",
    });
    await after(3000);
    expect(read).toHaveBeenCalledOnce();
    await news({
      conversation: { ...conversation, archived: true },
      type: "conversation",
    });
    await after(3000);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
