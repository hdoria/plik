// The card of a connected service's own interface under an agent's answer
// (src/renderer/src/components/ConnectorScreen.tsx): closed until they open it,
// deaf to anyone but the page in its own frame, and over, with the text above,
// once it can't go on. Also where an administrator allows it, and the approval
// of what it asked for, which is never pressed by a click meant for the page.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentReplyView } from "../src/shared/agents";
import type { ConnectionView } from "../src/shared/connections";
import { SCREEN_CLOSED, SCREEN_SANDBOX } from "../src/shared/connector-screen";
import { L } from "../src/shared/lang";
import type { ToolProposalView } from "../src/shared/tool-approvals";
import type { Message } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(globalThis, {
  CSS: { escape: (words: string) => words, supports: () => false },
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  sessionStorage: {
    getItem: () => null,
    removeItem: () => {},
    setItem: () => {},
  },
  window,
});

// What reaches the server, and what it says to each.
interface Asked {
  id: number;
  method: string;
  params: Record<string, unknown>;
}
const asked: Omit<Asked, "id">[] = [];
let answers: Record<string, () => object> = {};
// Nothing ever comes back to it.
const SILENCE = {};
// The server never said.
const LOST = { transport: 0 };
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method, params }: Asked): void => {
    asked.push({ method, params });
    const answer = answers[method]?.() ?? { result: null };
    if (answer === SILENCE) {
      return;
    }
    const data = { id, ...answer };
    queueMicrotask(() => {
      port.onmessage({ data });
    });
  },
};
Object.assign(window, {
  tucano: {
    connect: () => {
      const event = new window.Event("message");
      Object.assign(event, {
        data: "core:port",
        ports: [port],
        source: window,
      });
      window.dispatchEvent(event);
    },
  },
});

// The replies this page holds, as the server last said them.
let reply: AgentReplyView | undefined;
// Whether it has those of the conversation at all.
let listed = false;
// The page's own store instead, which only what it reads and hears fills.
let stored = false;
const hearing = new Set<() => void>();
const hears = (hear: () => void): (() => void) => {
  hearing.add(hear);
  return () => {
    hearing.delete(hear);
  };
};
vi.mock(import("../src/renderer/src/postgres-agents"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const real = await original();
  return {
    ...real,
    useRepliesRead: (conversationId) => {
      const isRead = real.useRepliesRead(conversationId);
      const said = useSyncExternalStore(hears, () => listed);
      return stored ? isRead : said;
    },
    useReplyOf: (answer) => {
      const kept = real.useReplyOf(answer);
      const said = useSyncExternalStore(hears, () => reply);
      return stored ? kept : said;
    },
  };
});

const { createRoot } = await import("react-dom/client");
const { ConnectionDialog } =
  await import("../src/renderer/src/components/ConnectionDialog");
const { ConnectorScreen } =
  await import("../src/renderer/src/components/ConnectorScreen");
const { ProposalForYou, ToolProposals } =
  await import("../src/renderer/src/components/PostgresToolApprovals");
const { agentNews, readAgentReplies, setAgentAccess } =
  await import("../src/renderer/src/postgres-agents");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");

const message: Message = {
  at: 1,
  author: { id: "lia", kind: "agent" },
  conversationId: "dm",
  id: "answer",
  text: "One issue is open",
};
const proposal = (
  status: ToolProposalView["status"] = "pending"
): ToolProposalView => ({
  arguments: '{\n  "title": "Pear tree"\n}',
  call: "create_issue",
  createdAt: 1,
  expiresAt: Date.now() + 60_000,
  id: "request-1",
  service: "Tracker",
  state: status === "pending" ? "pending" : "approved",
  status,
  tool: "service_propose",
});
const REPLY: AgentReplyView = {
  agentId: "lia",
  answerId: "answer",
  conversationId: "dm",
  createdAt: 1,
  id: "reply-1",
  requestId: "question",
  screen: { service: "Tracker" },
  status: "done",
};
const OPENED = {
  arguments: { q: "pear" },
  key: "key-1",
  page: "./connector-screen/0f8fad5b-d9cb-469f-a165-70867728950e",
  reads: ["find_issues"],
  result: { content: [{ text: "Issue 7", type: "text" }] },
};

let root: Root;
const shows = async (ui: ReactNode): Promise<void> => {
  await act(async () => {
    root.render(ui);
    await Promise.resolve();
  });
};
const says = (key: string, values: Record<string, string> = {}): boolean =>
  (document.body.textContent ?? "").includes(
    L(key, { service: "Tracker", ...values })
  );
const button = (key: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (one) => one.textContent === L(key)
  );
const press = async (key: string): Promise<void> => {
  await act(async () => {
    button(key)?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const now = async (next: AgentReplyView | undefined): Promise<void> => {
  reply = next;
  await act(async () => {
    for (const hear of hearing) {
      hear();
    }
    await vi.advanceTimersByTimeAsync(0);
  });
};

// The page in the frame, as far as the window around it can tell.
const page = { postMessage: vi.fn<(message: unknown, to: string) => void>() };
const frame = (): HTMLIFrameElement | null => document.querySelector("iframe");
const from = async (source: unknown, data: unknown): Promise<void> => {
  const event = new window.Event("message");
  Object.assign(event, { data, source });
  await act(async () => {
    window.dispatchEvent(event);
    await vi.advanceTimersByTimeAsync(0);
  });
};
const rpc = (method: string, params: unknown, id?: number) => ({
  jsonrpc: "2.0",
  method,
  params,
  ...(id === undefined ? {} : { id }),
});
// Our own words in the page.
const tells = async (what: string, key = OPENED.key): Promise<void> => {
  await from(page, rpc("ui/notifications/card", { key, what }));
};
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const loads = async (): Promise<void> => {
  await act(async () => {
    frame()?.dispatchEvent(new window.Event("load"));
    await Promise.resolve();
  });
};
// How many calls reached the server, after one more that the page asks for.
const asks = async (id: number): Promise<number> => {
  await from(page, rpc("tools/call", { name: "create_issue" }, id));
  return asked.filter((one) => one.method === "callConnectorScreen").length;
};
// The number the last thing the page asked for went with.
const numbered = (): string => {
  const sent = asked.findLast((one) => one.method === "callConnectorScreen");
  return String(sent?.params.clientId);
};
// The reply, with that one there.
const waiting = (status?: ToolProposalView["status"]): AgentReplyView => ({
  ...REPLY,
  proposal: { ...proposal(status), id: numbered() },
});
// The server tells of it, as it does of any change.
const brings = (one: AgentReplyView): void => {
  agentNews({
    conversationId: "dm",
    replies: [one],
    type: "agent_replies",
  });
};
const opens = async (comes = true): Promise<void> => {
  await shows(<ConnectorScreen message={message} />);
  await press("ui.connectorScreen.open");
  const shown = frame();
  if (shown === null) {
    throw new Error("The card did not open");
  }
  Object.defineProperty(shown, "contentWindow", { value: page });
  if (comes) {
    await tells("here");
  }
  await loads();
};
const over = (): void => {
  expect(frame()).toBeNull();
  expect(says("ui.connectorScreen.textStays")).toBeTruthy();
};

beforeEach(async () => {
  vi.useFakeTimers();
  asked.length = 0;
  reply = REPLY;
  listed = false;
  stored = false;
  page.postMessage.mockClear();
  answers = { openConnectorScreen: () => ({ result: OPENED }) };
  setAgentAccess({ manage: false, service: "available" });
  setServed({
    postgres: {
      methods: [
        "agentReplies",
        "callConnectorScreen",
        "decideApproval",
        "openConnectorScreen",
        "setConnectionScreens",
      ],
    },
  });
  await connect(vi.fn<() => void>());
  const holder = document.querySelector("#root");
  if (holder === null) {
    throw new Error("no place for the page");
  }
  root = createRoot(holder);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  vi.useRealTimers();
});

describe("the card of a service's own interface", () => {
  it("is not there without one, nor for who did not ask", async () => {
    const { screen: _, ...without } = REPLY;
    for (const none of [undefined, without]) {
      reply = none;
      // oxlint-disable-next-line no-await-in-loop -- one page, one after the other
      await shows(<ConnectorScreen message={message} />);
      expect(document.querySelector(".cscreen")).toBeNull();
    }
  });

  it("asks nothing until they open it, and then shows the page in its cage", async () => {
    await shows(<ConnectorScreen message={message} />);
    expect(says("ui.connectorScreen.title")).toBeTruthy();
    expect(asked).toStrictEqual([]);
    expect(frame()).toBeNull();
    await opens();
    expect(asked).toStrictEqual([
      { method: "openConnectorScreen", params: { replyId: "reply-1" } },
    ]);
    expect(frame()?.getAttribute("src")).toBe(OPENED.page);
    expect(frame()?.getAttribute("sandbox")).toBe(SCREEN_SANDBOX);
    expect(frame()?.getAttribute("title")).toBe(
      L("ui.connectorScreen.frame", { service: "Tracker" })
    );
    expect(says("ui.connectorScreen.from")).toBeTruthy();
    await press("ui.connectorScreen.close");
    expect(frame()).toBeNull();
  });

  it("hears only the page in its own frame", async () => {
    await opens();
    answers.callConnectorScreen = () => ({ result: { result: {} } });
    const call = rpc("tools/call", { arguments: {}, name: "find_issues" }, 1);
    await from(window, call);
    await from({ postMessage: () => {} }, call);
    await from(null, call);
    expect(asked).toHaveLength(1);
    await from(page, call);
    expect(asked.at(-1)).toStrictEqual({
      method: "callConnectorScreen",
      params: {
        arguments: {},
        clientId: numbered(),
        replyId: "reply-1",
        tool: "find_issues",
      },
    });
    expect(page.postMessage).toHaveBeenLastCalledWith(
      { id: 1, jsonrpc: "2.0", result: {} },
      "*"
    );
  });

  it("says what a change it asked for waits for, and tells the page how it ended", async () => {
    await opens();
    answers.callConnectorScreen = () => ({
      result: { approval: "request-1" },
    });
    await from(
      page,
      rpc("tools/call", { arguments: {}, name: "create_issue" }, 1)
    );
    expect(page.postMessage).not.toHaveBeenCalled();
    await now({ ...REPLY, proposal: proposal() });
    expect(says("ui.connectorScreen.waits")).toBeTruthy();
    expect(button("ui.connectorScreen.seeRequest")).toBeDefined();
    await now({ ...REPLY, proposal: proposal("running") });
    expect(page.postMessage).not.toHaveBeenCalled();
    // Read again meanwhile: the card stays as it was.
    await now(undefined);
    expect(frame()).not.toBeNull();
    await now({ ...REPLY, proposal: proposal("refused") });
    expect(says("ui.connectorScreen.refused")).toBeTruthy();
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(page.postMessage.mock.calls[0]?.[0]).toMatchObject({
      id: 1,
      result: { isError: true },
    });
  });

  it("is over, with the text above, once the access is gone", async () => {
    await opens();
    const { screen: _, ...without } = REPLY;
    await now(without);
    over();
    expect(button("ui.connectorScreen.again")).toBeUndefined();
  });

  it("asks again after a refusal only when they went there to do it", async () => {
    await opens();
    const field = document.createElement("textarea");
    document.body.append(field);
    const shown = frame();
    shown?.setAttribute("tabindex", "0");
    answers.callConnectorScreen = () => ({ result: { approval: "request-1" } });
    await expect(asks(1)).resolves.toBe(1);
    await now({ ...REPLY, proposal: proposal("refused") });
    await expect(asks(2)).resolves.toBe(1);
    // A space that was for the conversation.
    field.focus();
    document.dispatchEvent(new window.Event("focusin"));
    shown?.focus();
    await tells("typed");
    await expect(asks(3)).resolves.toBe(1);
    await tells("touched");
    await expect(asks(4)).resolves.toBe(2);
    field.remove();
  });

  it("follows a request whose answer was lost, once it is found there", async () => {
    stored = true;
    brings(REPLY);
    await opens();
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => ({ result: [waiting()] });
    await expect(asks(1)).resolves.toBe(1);
    expect(asked.at(-1)).toStrictEqual({
      method: "agentReplies",
      params: { conversationId: "dm" },
    });
    expect(says("ui.connectorScreen.waits")).toBeTruthy();
    await after(20_000);
    expect(page.postMessage).not.toHaveBeenCalled();
    brings(waiting("done"));
    await after(0);
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(page.postMessage.mock.calls[0]?.[0]).toStrictEqual({
      id: 1,
      jsonrpc: "2.0",
      result: {
        content: [
          {
            text: L("ui.connectorScreen.done", { service: "Tracker" }),
            type: "text",
          },
        ],
      },
    });
    expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
  });

  it("finds it in the news too, when nothing else is answered", async () => {
    await opens();
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => {
      brings(waiting());
      return LOST;
    };
    await asks(1);
    await after(20_000);
    expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
    await now(waiting("refused"));
    expect(page.postMessage.mock.calls[0]?.[0]).toMatchObject({
      result: {
        content: [{ text: L("ui.connectorScreen.refused") }],
        isError: true,
      },
    });
  });

  it("looks again while the connection comes back", async () => {
    await opens();
    let looks = 0;
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => {
      looks += 1;
      return looks < 3 ? LOST : { result: [waiting("done")] };
    };
    await asks(1);
    expect(page.postMessage).not.toHaveBeenCalled();
    await after(6000);
    expect(looks).toBe(3);
    await now(waiting("done"));
    expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(page.postMessage.mock.calls[0]?.[0]).not.toHaveProperty(
      "result.isError"
    );
  });

  it.each([
    ["it isn't there", () => ({ result: [REPLY] })],
    [
      "another one is",
      () => ({ result: [{ ...REPLY, proposal: proposal() }] }),
    ],
    ["that isn't answered either", () => LOST],
    ["the server fails", () => ({ code: "failed", error: "It failed" })],
  ])(
    "says that nobody can tell, to them and to the page, when %s",
    async (_, read) => {
      await opens();
      // The one before was made: that is not news of this one.
      await now({ ...REPLY, proposal: proposal("done") });
      answers.callConnectorScreen = () => LOST;
      answers.agentReplies = read;
      await expect(asks(1)).resolves.toBe(1);
      expect(page.postMessage).not.toHaveBeenCalled();
      await after(12_000);
      expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
      expect(says("ui.connectorScreen.done")).toBeFalsy();
      expect(page.postMessage).toHaveBeenCalledOnce();
      expect(page.postMessage.mock.calls[0]?.[0]).toMatchObject({
        id: 1,
        result: {
          content: [
            {
              text: L("ui.connectorScreen.notConfirmed", {
                service: "Tracker",
              }),
            },
          ],
          isError: true,
        },
      });
      // It asks for nothing else by itself.
      await expect(asks(2)).resolves.toBe(1);
      await tells("touched");
      // Asking for something else says nothing of the one that was lost.
      answers.callConnectorScreen = () => SILENCE;
      await expect(asks(3)).resolves.toBe(2);
      expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
      await now(waiting());
      expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
    }
  );

  it("still shows the change that waits when a later request is lost", async () => {
    await opens();
    answers.callConnectorScreen = () => ({ result: { approval: numbered() } });
    await asks(1);
    const first = waiting();
    await now(first);
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => ({ result: [first] });
    await asks(2);
    await after(12_000);
    expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
    expect(says("ui.connectorScreen.waits")).toBeTruthy();
    expect(button("ui.connectorScreen.seeRequest")).toBeDefined();
    await now({
      ...REPLY,
      proposal: { ...proposal("done"), id: first.proposal?.id ?? "" },
    });
    expect(says("ui.connectorScreen.done")).toBeTruthy();
    expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
  });

  it("still says that nobody knows how the one before ended, when a later one is lost", async () => {
    await opens();
    const first = { ...REPLY, proposal: proposal("unknown") };
    await now(first);
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => ({ result: [first] });
    await asks(1);
    await after(12_000);
    expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
    expect(says("ui.connectorScreen.unsure")).toBeTruthy();
  });

  it("says nothing to them of a reading that wasn't answered", async () => {
    await opens();
    answers.callConnectorScreen = () => LOST;
    await from(page, rpc("tools/call", { name: "find_issues" }, 1));
    expect(page.postMessage.mock.calls[0]?.[0]).toMatchObject({
      result: { content: [{ text: L("ui.rpc.notAnswered") }], isError: true },
    });
    expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
    answers.callConnectorScreen = () => SILENCE;
    await expect(asks(2)).resolves.toBe(2);
  });

  it("is the same card when its service gets another name", async () => {
    await opens();
    answers.callConnectorScreen = () => ({ result: { approval: numbered() } });
    await asks(1);
    await now(waiting());
    const renamed = { screen: { service: "Renamed" } };
    await now({ ...waiting(), ...renamed });
    await now({ ...waiting("refused"), ...renamed });
    // The page hears how what it asked for ended, and still can't insist.
    expect(page.postMessage).toHaveBeenCalledOnce();
    await now(waiting("refused"));
    await expect(asks(2)).resolves.toBe(1);
  });

  it("says so until the request it lost comes up after all", async () => {
    await opens();
    answers.callConnectorScreen = () => LOST;
    answers.agentReplies = () => ({ result: [REPLY] });
    await asks(1);
    await after(12_000);
    expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
    await now(waiting());
    expect(says("ui.connectorScreen.notConfirmed")).toBeFalsy();
    expect(says("ui.connectorScreen.waits")).toBeTruthy();
  });

  it("doesn't wait forever for an answer that never comes", async () => {
    await opens();
    answers.callConnectorScreen = () => SILENCE;
    answers.agentReplies = () => SILENCE;
    await asks(1);
    await after(44_000);
    expect(asked.at(-1)?.method).toBe("callConnectorScreen");
    await after(2000);
    expect(asked.at(-1)?.method).toBe("agentReplies");
    expect(page.postMessage).not.toHaveBeenCalled();
    await after(20_000);
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(says("ui.connectorScreen.notConfirmed")).toBeTruthy();
  });

  it("finds no replies of whoever signed out meanwhile", async () => {
    answers.agentReplies = () => {
      setAgentAccess(undefined);
      return { result: [REPLY] };
    };
    await expect(readAgentReplies("dm")).resolves.toBeUndefined();
  });

  it("is over when the server says so to what the page asked", async () => {
    await opens();
    answers.callConnectorScreen = () => ({
      code: SCREEN_CLOSED,
      error: "It changed",
    });
    await from(page, rpc("tools/call", { name: "find_issues" }, 1));
    over();
    expect(document.body.textContent).toContain("It changed");
    expect(button("ui.connectorScreen.again")).toBeUndefined();
  });

  it("is over when the page leaves for another, or never stops talking", async () => {
    await opens();
    await loads();
    over();
    expect(says("ui.connectorScreen.left")).toBeTruthy();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    root = createRoot(document.querySelector("#root")!);
    await opens();
    for (let i = 0; i <= 200; i += 1) {
      const event = new window.Event("message");
      Object.assign(event, { data: "noise", source: page });
      act(() => {
        window.dispatchEvent(event);
      });
    }
    over();
    expect(says("ui.connectorScreen.flooded")).toBeTruthy();
  });

  it("can be tried again when the service didn't answer", async () => {
    answers.openConnectorScreen = () => ({ error: "No answer there" });
    await shows(<ConnectorScreen message={message} />);
    await press("ui.connectorScreen.open");
    over();
    expect(document.body.textContent).toContain("No answer there");
    answers.openConnectorScreen = () => ({ result: OPENED });
    await press("ui.connectorScreen.again");
    expect(frame()).not.toBeNull();
  });

  it("says so when the page never came, and may be tried again", async () => {
    await opens(false);
    expect(frame()).not.toBeNull();
    await after(1000);
    over();
    expect(says("ui.connectorScreen.blank")).toBeTruthy();
    await press("ui.connectorScreen.again");
    expect(frame()).not.toBeNull();
  });

  it("is over when the page goes away, which only our own words in it say", async () => {
    await opens();
    await after(1000);
    await tells("gone", "a guess");
    expect(frame()).not.toBeNull();
    await tells("gone");
    over();
    expect(says("ui.connectorScreen.left")).toBeTruthy();
  });

  it("is over once the replies came without it", async () => {
    await opens();
    await now(undefined);
    expect(frame()).not.toBeNull();
    listed = true;
    await now(undefined);
    over();
  });

  it("gives the keyboard back when the page takes it by itself", async () => {
    await opens();
    const field = document.createElement("textarea");
    const other = document.createElement("button");
    document.body.append(field, other);
    const shown = frame();
    shown?.setAttribute("tabindex", "0");
    const on = (ours: HTMLElement): void => {
      ours.focus();
      document.dispatchEvent(new window.Event("focusin"));
    };
    const takes = (): void => {
      shown?.focus();
      window.dispatchEvent(new window.Event("blur"));
    };
    const keeps = async (): Promise<boolean> => {
      takes();
      await after(100);
      return document.activeElement === shown;
    };
    // Nobody is writing anything that could go there.
    on(other);
    await expect(keeps()).resolves.toBeTruthy();

    // The first time, it may still say that somebody touched it.
    on(field);
    takes();
    await after(50);
    await tells("touched");
    await after(100);
    expect(document.activeElement).toBe(shown);

    on(field);
    await tells("touched", "a guess");
    await expect(keeps()).resolves.toBeFalsy();
    expect(document.activeElement).toBe(field);

    // From then on it goes back almost at once, unless they did touch it.
    takes();
    await after(10);
    expect(document.activeElement).toBe(field);
    await tells("touched");
    expect(document.activeElement).toBe(shown);
    on(field);
    takes();
    await tells("touched");
    await after(100);
    expect(document.activeElement).toBe(shown);

    // Back to writing, with a Tab that the field took, and there with another.
    on(field);
    await expect(keeps()).resolves.toBeFalsy();
    const tab = (defaultPrevented: boolean): void => {
      const pressed = new window.Event("keydown");
      Object.defineProperties(pressed, {
        defaultPrevented: { value: defaultPrevented },
        key: { value: "Tab" },
      });
      document.dispatchEvent(pressed);
    };
    tab(true);
    await expect(keeps()).resolves.toBeFalsy();
    tab(false);
    await expect(keeps()).resolves.toBeTruthy();

    // With another window in front, nothing else says that it took it.
    await tells("touched");
    on(field);
    window.dispatchEvent(new window.Event("blur"));
    await after(100);
    shown?.focus();
    await after(250);
    expect(document.activeElement).toBe(field);
    shown?.focus();
    window.dispatchEvent(new window.Event("focus"));
    expect(document.activeElement).toBe(field);
    // As Firefox does: told that it went, and only then who has it.
    window.dispatchEvent(new window.Event("blur"));
    shown?.focus();
    await after(10);
    expect(document.activeElement).toBe(field);
    field.remove();
    other.remove();
  });

  it("is over when the page keeps taking the keyboard, and may be tried again", async () => {
    await opens();
    const field = document.createElement("textarea");
    document.body.append(field);
    const shown = frame();
    shown?.setAttribute("tabindex", "0");
    const writes = (): void => {
      field.focus();
      document.dispatchEvent(new window.Event("focusin"));
    };
    const takes = async (): Promise<void> => {
      shown?.focus();
      window.dispatchEvent(new window.Event("blur"));
      await after(100);
      expect(document.activeElement).toBe(field);
    };
    writes();
    await takes();
    await takes();
    // They went there themselves, and it starts over.
    shown?.focus();
    await tells("touched");
    writes();
    await takes();
    await takes();
    expect(frame()).not.toBeNull();
    await takes();
    over();
    expect(says("ui.connectorScreen.keyboard")).toBeTruthy();
    await press("ui.connectorScreen.again");
    expect(frame()).not.toBeNull();
    field.remove();
  });
});

const saysAgain = async (one: ToolProposalView): Promise<boolean> => {
  await shows(
    <ToolProposals
      replies={[{ ...REPLY, approvalFromScreen: true, proposal: one }]}
    />
  );
  return says("ui.toolApprovals.repeats");
};

describe("the approval of what a card asked for", () => {
  it("can't be given in the moment it comes up", async () => {
    await shows(
      <ToolProposals
        replies={[{ ...REPLY, approvalFromScreen: true, proposal: proposal() }]}
      />
    );
    expect(says("ui.toolApprovals.fromCard")).toBeTruthy();
    const approve = button("ui.conversation.approve");
    expect(approve?.hasAttribute("disabled")).toBeTruthy();
    expect(
      button("ui.conversation.refuse")?.hasAttribute("disabled")
    ).toBeFalsy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(approve?.hasAttribute("disabled")).toBeFalsy();
  });

  it("says that the same one was approved and made before, while it waits", async () => {
    const again = (status?: ToolProposalView["status"]): ToolProposalView => {
      const one = proposal(status);
      return one.tool === "service_propose" ? { ...one, repeats: true } : one;
    };
    await expect(saysAgain(proposal())).resolves.toBeFalsy();
    await expect(saysAgain(again())).resolves.toBeTruthy();
    await expect(saysAgain(again("refused"))).resolves.toBeFalsy();
  });

  it("says that the card asked for it in what waits for them too", async () => {
    await shows(
      <ProposalForYou
        item={{
          agentId: "lia",
          approvalFromScreen: true,
          conversationId: "dm",
          proposal: proposal(),
        }}
        onClose={() => {}}
        onDecide={() => {}}
      />
    );
    expect(says("ui.toolApprovals.fromCard")).toBeTruthy();
    expect(
      button("ui.conversation.approve")?.hasAttribute("disabled")
    ).toBeTruthy();
  });

  it("is as ever for what the agent asked for", async () => {
    await shows(
      <ToolProposals replies={[{ ...REPLY, proposal: proposal() }]} />
    );
    expect(says("ui.toolApprovals.fromCard")).toBeFalsy();
    expect(
      button("ui.conversation.approve")?.hasAttribute("disabled")
    ).toBeFalsy();
  });
});

const dialog = async (c: ConnectionView): Promise<void> => {
  await shows(
    <ConnectionDialog
      connection={c}
      onClose={() => {}}
      onReconnect={() => {}}
    />
  );
};

describe("allowing a service's cards", () => {
  const CONNECTION: ConnectionView = {
    access: [],
    auth: "none",
    checkedAt: 1,
    id: "tracker",
    leftOut: 0,
    name: "Tracker",
    origin: "https://mcp.example.com",
    reads: 1,
    state: "ready",
    writes: 1,
  };

  it("says where the content comes from, and sends it back with the choice", async () => {
    await dialog(CONNECTION);
    expect(
      says("ui.connections.screensHint", { origin: CONNECTION.origin })
    ).toBeTruthy();
    expect(says("ui.connections.screensOff")).toBeTruthy();
    await press("ui.connections.screensAllow");
    const choice = (on: boolean) => ({
      method: "setConnectionScreens",
      params: { id: "tracker", on, origin: CONNECTION.origin },
    });
    expect(asked).toStrictEqual([choice(true)]);
    await dialog({ ...CONNECTION, screens: 2 });
    expect(document.body.textContent).toContain(
      L("ui.connections.screensOn", { n: 2 })
    );
    await press("ui.connections.screensStop");
    expect(asked.at(-1)).toStrictEqual(choice(false));
  });

  it("can't be allowed on a service that needs signing in, only stopped", async () => {
    await dialog({ ...CONNECTION, state: "signin" });
    expect(button("ui.connections.screensAllow")).toBeUndefined();
    await dialog({ ...CONNECTION, screens: 0, state: "signin" });
    expect(button("ui.connections.screensStop")).toBeDefined();
  });

  it("is not offered by a server without it", async () => {
    setServed({ postgres: { methods: [] } });
    await dialog(CONNECTION);
    expect(says("ui.connections.screensOff")).toBeFalsy();
  });
});
