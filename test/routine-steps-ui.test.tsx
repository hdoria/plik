// The steps of a routine's run under its request in the conversation: asked of the server only when someone opens them,
// and again when something says that the answer is old. The server is a stand-in, and each question waits for the test to
// answer it.
import { parseHTML } from "linkedom";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { AgentReplyView } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import type { RoutineStep, RoutineSteps } from "../src/shared/routine-steps";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Conversation, Message, Routine } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div><div data-request="run-1" id="card" tabindex="-1"></div></body></html>'
);
keepFocus(window);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
  matchMedia: () => ({ matches: true }),
  requestAnimationFrame: () => 1,
  window,
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: vi.fn<() => { destroy: () => void; update: () => void }>(() => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  })),
}));

interface Question {
  answer: (steps: RoutineSteps) => void;
  lose: (error: Error) => void;
  requestId: string;
}
let state: State;
let asked: Question[] = [];
const answers = {
  routineSteps: async ({ requestId }: { requestId: string }) =>
    await new Promise<RoutineSteps>((resolve, reject) => {
      asked.push({ answer: resolve, lose: reject, requestId });
    }),
};
async function fakeCall<M extends Method>(
  method: M,
  ...params: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  const answer: unknown = Reflect.get(answers, method);
  if (typeof answer !== "function") {
    throw new TypeError(`Unexpected method: ${method}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-return -- each answer is of its own method
  return await Reflect.apply(answer, undefined, params);
}
const went = vi.hoisted(() => vi.fn<(view: unknown) => void>());
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  navigate: went,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
const { createRoot } = await import("react-dom/client");
const { Refused } = await import("../src/renderer/src/rpc-errors");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");
const { agentNews, forgetAgentReplies, setAgentAccess } =
  await import("../src/renderer/src/postgres-agents");
const { FinishedWork } =
  await import("../src/renderer/src/components/ReplyRows");

const garden: Conversation = {
  id: "garden",
  kind: "channel",
  members: ["cedar"],
  name: "garden",
};
const weekly: Routine = {
  agentId: "cedar",
  conversationId: garden.id,
  createdAt: 1,
  enabled: true,
  id: "weekly",
  name: "Seeds",
  owner: "fern",
  prompt: "Review the garden log.",
  schedule: { days: [1], time: "09:00" },
  scope: "channel",
};
const AT = new Date(2026, 10, 2, 9, 0).getTime();
const run = (id: string, at = AT): Message => ({
  at,
  author: { id: weekly.id, kind: "routine" },
  conversationId: garden.id,
  id,
  text: weekly.prompt,
});
const word = (key: string): string => L(`ui.routineSteps.${key}`);
const told = (
  steps: RoutineStep[],
  more: Partial<RoutineSteps> = {}
): RoutineSteps => ({ going: false, recorded: true, steps, ...more });
const started: RoutineStep = { at: AT + 1000, what: "start" };
const ended: RoutineStep = { at: AT + 90_000, state: "answered", what: "end" };
const wiki = (
  at: number,
  how?: "done" | "failed" | "working"
): RoutineStep => ({
  at: AT + at,
  kinds: ["wiki"],
  what: "work",
  ...(how === undefined ? {} : { state: how }),
});

let root: ReturnType<typeof createRoot>;
let shown: Message[] = [];
const render = async (patch: Partial<State> = {}): Promise<void> => {
  await act(async () => {
    state = { ...state, ...patch };
    root.render(
      shown.map((message) => (
        <section id={message.id} key={message.id}>
          <FinishedWork File={() => null} message={message} />
        </section>
      ))
    );
    await Promise.resolve();
  });
};
const settle = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await Promise.resolve();
  });
};
// One place for whichever run comes, as at the head of a thread.
const lead = async (message: Message): Promise<void> => {
  await settle(() => {
    root.render(
      <section id="run-1">
        <FinishedWork File={() => null} message={message} />
      </section>
    );
  });
};
const click = async (element: Element | null | undefined): Promise<void> => {
  await settle(() => {
    element?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const toggle = (id = "run-1"): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#${id} .routine-steps > button`);
const panel = (id = "run-1"): Element | null =>
  document.querySelector(`#${id} [role="group"]`);
const rows = (id = "run-1"): string[] =>
  [...document.querySelectorAll(`#${id} .routine-steps__what`)].map((row) =>
    [...row.children].map((part) => part.textContent).join(" | ")
  );
const hours = (): string[] =>
  [...document.querySelectorAll("#run-1 time")].map((t) => t.textContent);
const comes = async (steps: RoutineSteps, nth = -1): Promise<void> => {
  await settle(() => {
    asked.at(nth)?.answer(steps);
  });
};
// What whoever the run is for hears of it.
const hears = async (more: object = {}): Promise<void> => {
  const reply: AgentReplyView = {
    agentId: "cedar",
    conversationId: garden.id,
    createdAt: AT,
    finishedAt: AT + 90_000,
    id: "r1",
    requestId: "run-1",
    status: "done",
    work: { showAt: AT, stages: [] },
    ...more,
  };
  await settle(() => {
    agentNews({
      conversationId: garden.id,
      replies: [reply],
      type: "agent_replies",
    });
  });
  await render();
};
const serve = (...methods: Method[]): void => {
  setServed({ postgres: { methods } });
};

describe("the steps of a routine's run, in the conversation", () => {
  beforeEach(async () => {
    asked = [];
    went.mockClear();
    shown = [run("run-1")];
    state = {
      ...getState(),
      agents: [],
      conversations: [garden],
      messages: {},
      routines: [weekly],
    };
    serve("routineSteps", "decideApproval", "agentReplies");
    setAgentAccess({ manage: false, service: "available" });
    root = createRoot(document.querySelector("#root")!);
    await render();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await settle(() => {
      root.unmount();
    });
    forgetAgentReplies(garden.id);
    setAgentAccess(undefined);
    setServed({});
  });

  it("asks nothing until they open, says the run's hour to a screen reader, and closes again", async () => {
    expect(asked).toStrictEqual([]);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle()?.textContent.trim()).toBe(word("title"));
    expect(toggle()?.getAttribute("aria-label")).toContain(word("title"));
    expect(toggle()?.getAttribute("aria-label")).toMatch(/0?9:00/u);
    toggle()?.focus();
    await click(toggle());
    expect(asked.map((q) => q.requestId)).toStrictEqual(["run-1"]);
    expect(document.querySelector('#run-1 [role="status"]')).not.toBeNull();
    await comes(
      told([started, wiki(2000, "done"), wiki(5000, "failed"), ended])
    );
    expect(rows()).toStrictEqual([
      word("started"),
      `${word("wiki")} | ${word("done")}`,
      `${word("wiki")} | ${word("failed")}`,
      word("answered"),
    ]);
    expect(
      [...document.querySelectorAll("#run-1 .steps__elapsed")].map(
        (e) => e.textContent
      )
    ).toStrictEqual(["3s", "1 min 25s"]);
    expect(panel()?.getAttribute("aria-label")).toBe(
      toggle()?.getAttribute("aria-label")
    );
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(toggle()?.getAttribute("aria-controls")).toBe(
      panel()?.parentElement?.id
    );
    expect(document.activeElement).toBe(toggle());
    await click(toggle());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("tells a run with nothing recorded from one that looked nothing up", async () => {
    await click(toggle());
    await comes(told([started, ended], { recorded: false }));
    expect(panel()?.textContent).toContain(word("unrecorded"));
    expect(panel()?.textContent).not.toContain(word("nothing"));
    await render({ routines: [{ ...weekly }] });
    await comes(told([started, ended]));
    expect(panel()?.textContent).toContain(word("nothing"));
    expect(panel()?.textContent).not.toContain(word("unrecorded"));
  });

  it("says nothing of how a round went when the server doesn't, nor takes a word it doesn't know", async () => {
    await click(toggle());
    const newer: RoutineStep = {
      at: AT + 3000,
      kinds: [],
      what: "work",
    };
    Reflect.set(newer, "kinds", ["telescope"]);
    Reflect.set(newer, "state", "magic");
    // None of its kinds is one that the routine's page tells them.
    const unsaid: RoutineStep = {
      at: AT + 4000,
      kinds: [],
      state: "done",
      what: "work",
    };
    await comes(told([started, wiki(2000), newer, unsaid, ended]));
    expect(rows()).toStrictEqual([
      word("started"),
      word("wiki"),
      word("other"),
      `${word("other")} | ${word("done")}`,
      word("answered"),
    ]);
  });

  it("says the hour of each step, and its day only when it isn't the request's", async () => {
    await click(toggle());
    await comes(told([started, { ...ended, at: AT + 24 * 3_600_000 }]));
    const [first, last] = hours();
    expect(first).toMatch(/^0?9:00(?: AM)?$/u);
    expect(last).toMatch(/^.*3.* · 0?9:00(?: AM)?$/u);
  });

  it("takes whoever decides to the request that waits, and offers no one else the way", async () => {
    const card = document.querySelector<HTMLElement>("#card")!;
    Object.assign(card, { scrollIntoView: vi.fn<() => void>() });
    await click(toggle());
    await comes(told([started, ended, { at: AT + 90_000, what: "approval" }]));
    expect(rows().at(-1)).toBe(
      `${word("approval")} | ${word("approvalTheirs")}`
    );
    expect(panel()?.querySelector("button")).toBeNull();
    await render({ routines: [{ ...weekly }] });
    await comes(
      told([
        started,
        ended,
        { at: AT + 90_000, state: "waiting", what: "approval" },
      ])
    );
    const open = panel()?.querySelector("button");
    expect(open?.textContent).toBe(word("openApproval"));
    const over = (value: Element | null): void => {
      Object.defineProperty(card, "offsetParent", {
        configurable: true,
        value,
      });
    };
    over(document.body);
    await click(open);
    expect(document.activeElement).toBe(card);
    expect(went).not.toHaveBeenCalled();
    // Under the thread, as on a phone.
    over(null);
    await click(open);
    expect(went).toHaveBeenCalledWith({ kind: "approvals" });
  });

  it("takes the open list away once the server refuses it, and all of it with the routine", async () => {
    await click(toggle());
    await comes(told([started, wiki(2000, "done"), ended]));
    expect(rows()).toHaveLength(3);
    // Who reads, or which agents they see, changed: the lists come anew.
    await render({ agents: [], routines: [{ ...weekly }] });
    expect(asked).toHaveLength(2);
    await settle(() => {
      asked[1]?.lose(new Refused("Not yours", "not-found"));
    });
    expect(rows()).toStrictEqual([]);
    expect(panel()?.textContent).not.toContain(word("wiki"));
    await render({ routines: [] });
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();
  });

  it("never lets an answer that comes late take the place of a newer one", async () => {
    await click(toggle());
    await render({ routines: [{ ...weekly }] });
    expect(asked).toHaveLength(2);
    await comes(told([started, wiki(2000, "done"), ended]), 1);
    await comes(told([started], { going: true }), 0);
    expect(rows()).toStrictEqual([
      word("started"),
      `${word("wiki")} | ${word("done")}`,
      word("answered"),
    ]);
  });

  it("asks again about a run that goes on, one question at a time, and stops once it ended", async () => {
    vi.useFakeTimers({ now: AT + 3000 });
    await click(toggle());
    await comes(told([started, wiki(2000, "working")], { going: true }));
    expect(rows().at(-1)).toBe(`${word("wiki")} | ${word("working")}`);
    await settle(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(asked).toHaveLength(1);
    await settle(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(asked).toHaveLength(2);
    // The server takes its time: nothing asks over the question on its way.
    await settle(() => {
      vi.advanceTimersByTime(40_000);
    });
    expect(asked).toHaveLength(2);
    await comes(told([started, wiki(2000, "done"), ended]));
    expect(rows().at(-1)).toBe(word("answered"));
    await settle(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(asked).toHaveLength(2);
  });

  it("keeps each run to its own steps", async () => {
    shown = [run("run-1"), run("run-2", AT + 60_000)];
    await render();
    await click(toggle("run-1"));
    await click(toggle("run-2"));
    expect(asked.map((q) => q.requestId)).toStrictEqual(["run-1", "run-2"]);
    await comes(told([started, wiki(2000, "failed"), ended]), 1);
    expect(rows("run-1")).toStrictEqual([]);
    expect(rows("run-2")).toHaveLength(3);
    await comes(told([started, ended]), 0);
    expect(rows("run-1")).toHaveLength(2);
    expect(rows("run-2")).toHaveLength(3);
    expect(toggle("run-1")?.getAttribute("aria-label")).not.toBe(
      toggle("run-2")?.getAttribute("aria-label")
    );
  });

  it("starts anew when another run takes its place, as in a thread that gives way to another", async () => {
    await lead(run("run-1"));
    await click(toggle());
    await comes(told([started, wiki(2000, "done"), ended]));
    expect(rows()).toHaveLength(3);
    await lead(run("run-2", AT + 60_000));
    expect(rows()).toStrictEqual([]);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(asked.map((q) => q.requestId)).toStrictEqual(["run-1"]);
  });

  it("is the only card of a run, and asks again with each thing its agent does", async () => {
    await hears();
    expect(toggle()).not.toBeNull();
    expect(document.querySelector(".reply-work")).toBeNull();
    await click(toggle());
    await comes(told([started, ended]));
    await hears({ id: "r2", status: "running" });
    expect(asked).toHaveLength(2);
  });

  it("leaves the card from before on an older server", async () => {
    serve("agentReplies");
    await hears();
    expect(toggle()).toBeNull();
    expect(document.querySelector(".reply-work")).not.toBeNull();
  });

  it("isn't there for what a person wrote, nor for a deleted request", async () => {
    shown = [{ ...run("run-1"), author: { id: "fern", kind: "person" } }];
    await render();
    expect(toggle()).toBeNull();
    shown = [{ ...run("run-1"), deletedAt: 5 }];
    await render();
    expect(toggle()).toBeNull();
  });
});
