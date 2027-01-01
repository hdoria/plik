// A new to-do asked for again after its answer was lost, from the board
// (src/renderer/src/made-once.ts), to a server that keeps receipts as
// PostgreSQL's does and to one from before them. The store is the page's own, so
// the list is what a person sees. Everything is made up, and nothing leaves the
// test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Task, TaskInput } from "../src/shared/types";
import { Gate } from "./helpers/gate";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(window.HTMLElement.prototype, {
  animate: () => ({ cancel: () => {}, onfinish: null }),
  getBoundingClientRect: () => ({
    bottom: 36,
    height: 36,
    left: 0,
    right: 200,
    top: 0,
    width: 200,
  }),
  scrollIntoView: () => {},
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  addEventListener: window.addEventListener.bind(window),
  document,
  getComputedStyle: () => ({ transform: "none" }),
  matchMedia: () => ({ matches: false }),
  removeEventListener: window.removeEventListener.bind(window),
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, {
  tucano: { onNavigate: () => {}, viewing: () => {} },
});

interface Sent {
  clientId?: string;
  task: TaskInput;
}
type Tell = (event: CoreEvent) => void;
const { line, rpc } = vi.hoisted(() => ({
  line: { tell: undefined as Tell | undefined },
  rpc: vi.fn<(method: Method, params?: unknown) => Promise<unknown>>(),
}));
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: rpc as never,
  connect: async (tell: Tell) => {
    line.tell = tell;
    await Promise.resolve();
  },
}));
vi.mock(import("open-bot-avatar/dom"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- no picture is drawn here
  mountAvatar: (() =>
    new Proxy({}, { get: () => () => {} })) as unknown as never,
}));
// A page that was signed out saves nothing more (test/board-reload-ui.test.tsx). Here the same one goes on, with the next
// test.
vi.mock(import("../src/renderer/src/to-do-saves"), async (original) => ({
  ...(await original()),
  forgetToDoSaves: () => {},
}));
const { createRoot } = await import("react-dom/client");
const { getState, navigate, start } = await import("../src/renderer/src/store");
const { setServed } = await import("../src/renderer/src/served");
const { BoardPage } = await import("../src/renderer/src/components/Board");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");
const { L } = await import("../src/shared/lang");

const METHODS: Method[] = ["snapshot", "tasks", "saveTask", "removeTask"];
const TEXT = "Ask for the price";
const GONE = L("core.postgresTasks.madeAndGone");
const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;
// The person's list as the server has it, and what each request with an id made.
let list: Task[] = [];
let receipts = new Map<string, { content: string; made: string }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests to save, in order: made with the answer lost, that answer and the news of the list
// lost, or refused with nothing made.
let next: ("deaf" | "lost" | "refused" | undefined)[] = [];
let answered = 0;

const news = (): void => {
  line.tell?.({ for: "ana", type: "tasks" });
};

const save = ({ clientId, task }: Sent): Task => {
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  const content = JSON.stringify(task);
  const before =
    knowsIds && clientId !== undefined ? receipts.get(clientId) : undefined;
  if (before !== undefined && before.content !== content) {
    throw new RpcRejection("Another content.");
  }
  const id = before?.made ?? task.id ?? `t${(count += 1)}`;
  if (before === undefined) {
    const was = list.find((one) => one.id === id);
    const others = list.filter((one) => one.id !== id);
    list = [
      {
        createdAt: 1,
        owner: "ana",
        position: -count,
        title: "",
        ...was,
        ...task,
        id,
      },
      ...others,
    ];
    if (clientId !== undefined) {
      receipts.set(clientId, { content, made: id });
    }
  }
  const saved = list.find((one) => one.id === id);
  if (saved === undefined) {
    throw new Refused(GONE, "not-found");
  }
  if (fate !== "deaf") {
    news();
  }
  if (fate !== undefined) {
    throw new NoAnswer("No answer.");
  }
  return saved;
};

const isSent = (params: unknown): params is Sent =>
  typeof params === "object" && params !== null && "task" in params;
const sent = (): Sent[] =>
  rpc.mock.calls.flatMap(([method, params]) =>
    method === "saveTask" && isSent(params) ? [params] : []
  );
const reads = (): number =>
  rpc.mock.calls.filter(([method]) => method === "tasks").length;
const ids = (): (string | undefined)[] => sent().map((one) => one.clientId);
const said = (): (string | undefined)[] =>
  getState().toasts.map(({ text }) => text);
const cards = (): (string | null | undefined)[] =>
  [...host.querySelectorAll('[data-card^="t:"] .bd-c-title')].map(
    (card) => card.textContent
  );

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// However long the computer takes to get there.
const until = async (what: string, ok: () => boolean): Promise<void> => {
  const end = Date.now() + 15_000;
  while (!ok()) {
    if (Date.now() > end) {
      throw new Error(`${what} never happened`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other
    await settle();
  }
};

const field = (): HTMLInputElement => {
  const input = host.querySelector<HTMLInputElement>(".bd-add input");
  if (input === null) {
    throw new Error("No field");
  }
  return input;
};
const write = async (text: string): Promise<void> => {
  const input = field();
  input.type = "text";
  // React listens to the native setter, as when someone types.
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )?.set?.call(input, text);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  await settle();
};
const enter = async (): Promise<void> => {
  field().dispatchEvent(
    Object.assign(
      new window.Event("keydown", { bubbles: true, cancelable: true }),
      { isComposing: false, key: "Enter" }
    )
  );
  await settle();
};
// As the person asks for it: what was typed is still there when it failed.
const ask = async (text = TEXT): Promise<void> => {
  if (field().value !== text) {
    await write(text);
  }
  await enter();
  await until("the answer", () => answered === sent().length);
  await settle();
};

const open = async (): Promise<void> => {
  root = createRoot(host);
  root.render(<BoardPage />);
  await until("the list", () => getState().tasks !== undefined);
  await settle();
};
const leave = async (): Promise<void> => {
  root.unmount();
  await settle();
};
const signOut = (): void => {
  closeWithAccess(root);
  window.dispatchEvent(new window.Event("tucano:signed-out"));
};

const answer = async (method: Method, params: unknown): Promise<unknown> => {
  await Promise.resolve();
  if (method === "snapshot") {
    return {
      ...getState(),
      agents: [
        { handle: "desk", id: "desk", name: "Desk" },
        { handle: "lamp", id: "lamp", name: "Lamp" },
      ],
      conversations: [],
      former: [],
      messages: [],
      people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
      postgres: { methods: METHODS },
      since: {},
      you: "ana",
    };
  }
  if (method === "tasks") {
    return [...list];
  }
  if (method === "saveTask" && isSent(params)) {
    try {
      return save(params);
    } finally {
      answered += 1;
    }
  }
  return undefined;
};

rpc.mockImplementation(answer);
await start();

beforeEach(async () => {
  list = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  answered = 0;
  rpc.mockReset().mockImplementation(answer);
  getState().toasts.length = 0;
  setServed({ postgres: { methods: METHODS } });
  navigate({ kind: "board" });
  await open();
});
afterEach(async () => {
  signOut();
  await settle();
});

describe("a to-do asked for again on the board", () => {
  it("is one after a lost answer, and what was typed stays until it is known", async () => {
    next = ["deaf", "refused", "deaf"];
    await ask();
    expect(said()).toContain("No answer.");
    expect(field().value).toBe(TEXT);
    // A no to the second try says nothing of the first.
    await ask();
    expect(said()).toContain("No room.");
    expect(field().value).toBe(TEXT);
    await ask();
    expect(field().value).toBe(TEXT);
    await ask();
    expect(field().value).toBe("");
    expect(sent()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(list).toHaveLength(1);
  });

  it("shows on the list once by the repeated answer, when the page had heard nothing of it", async () => {
    next = ["deaf"];
    await ask();
    expect(cards()).toStrictEqual([]);
    await ask();
    await until("the card", () => cards().length > 0);
    expect(cards()).toStrictEqual([TEXT]);
  });

  it("stays on the list once, when the news of it came though its answer was lost", async () => {
    next = ["lost"];
    await ask();
    await until("the card", () => cards().length > 0);
    expect(field().value).toBe(TEXT);
    const before = reads();
    await ask();
    await until("the list read again", () => reads() > before);
    await settle();
    expect(cards()).toStrictEqual([TEXT]);
    expect(field().value).toBe("");
  });

  it("isn't made again once it was started in another tab: what was typed stays, and asking once more makes another", async () => {
    next = ["lost"];
    await ask();
    await until("the card", () => cards().length > 0);
    list = [];
    news();
    await until("the card gone", () => cards().length === 0);
    await ask();
    expect(said()).toContain(GONE);
    expect(field().value).toBe(TEXT);
    expect(list).toStrictEqual([]);
    await ask();
    expect(field().value).toBe("");
    expect(list.map(({ id }) => id)).toStrictEqual(["t2"]);
  });

  it("is the same request on the board opened again", async () => {
    next = ["lost"];
    await ask();
    await leave();
    await open();
    await ask();
    expect(list).toHaveLength(1);
  });

  it("is another with other words or another agent, and the first again when they are put back", async () => {
    next = ["lost", "lost", "lost", "lost", "lost"];
    await ask(`@desk ${TEXT}`);
    await ask(`@desk ${TEXT} today`);
    await ask(`@lamp ${TEXT}`);
    await ask(TEXT);
    await ask(`@desk ${TEXT}`);
    const [first, ...others] = ids();
    expect(new Set(ids())).toHaveProperty("size", 4);
    expect(others.at(-1)).toBe(first);
    expect(sent()[0]?.task).toStrictEqual({ agentId: "desk", title: TEXT });
  });

  it("is another when it is asked for again on purpose", async () => {
    await ask();
    await ask();
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(list).toHaveLength(2);
  });

  it("goes once when it is asked for on the board opened again while on its way", async () => {
    const come = new Gate();
    rpc.mockImplementation(async (method, params) => {
      if (method === "saveTask") {
        await come.passed();
      }
      return await answer(method, params);
    });
    await write(TEXT);
    await enter();
    await leave();
    await open();
    await write(TEXT);
    await enter();
    expect(sent()).toHaveLength(1);
    come.open();
    await until("both heard", () => field().value === "");
    expect(sent()).toHaveLength(1);
    expect(list).toHaveLength(1);
  });

  it("leaves nothing for whoever signs in next, also when its answer is lost after", async () => {
    next = ["lost", "lost"];
    await ask();
    const come = new Gate();
    rpc.mockImplementationOnce(async (method, params) => {
      await come.passed();
      return await answer(method, params);
    });
    await enter();
    signOut();
    come.open();
    await until("the answer", () => answered === 2);
    await open();
    await ask();
    const [first, second, third] = ids();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("works as before with a server that doesn't know the id", async () => {
    knowsIds = false;
    next = ["lost"];
    await ask();
    await ask();
    expect(field().value).toBe("");
    expect(list).toHaveLength(2);
  });

  it("goes without an id to the SQLite core", async () => {
    setServed({});
    next = ["lost"];
    await ask();
    await ask();
    expect(sent()).toStrictEqual([
      { task: { title: TEXT } },
      { task: { title: TEXT } },
    ]);
  });

  it("goes without an id when it is a change to one that is there", async () => {
    await ask();
    await until("the card", () => cards().length > 0);
    host
      .querySelector('[data-card="t:t1"]')
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await until("the panel", () => host.querySelector(".bd-side") !== null);
    // Given to an agent: the panel's own button.
    host
      .querySelector(".bd-side [aria-pressed=false]")
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await until("the change", () => sent().length === 2);
    expect(sent()[1]?.clientId).toBeUndefined();
    expect(sent()[1]?.task).toMatchObject({ agentId: "desk", id: "t1" });
  });
});
