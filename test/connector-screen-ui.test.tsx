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
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method, params }: Asked): void => {
    asked.push({ method, params });
    const data = { id, ...(answers[method]?.() ?? { result: null }) };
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
const hearing = new Set<() => void>();
vi.mock(import("../src/renderer/src/postgres-agents"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original()),
    useReplyOf: () =>
      useSyncExternalStore(
        (hear) => {
          hearing.add(hear);
          return () => {
            hearing.delete(hear);
          };
        },
        () => reply
      ),
  };
});

const { createRoot } = await import("react-dom/client");
const { ConnectionDialog } =
  await import("../src/renderer/src/components/ConnectionDialog");
const { ConnectorScreen } =
  await import("../src/renderer/src/components/ConnectorScreen");
const { ToolProposals } =
  await import("../src/renderer/src/components/PostgresToolApprovals");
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
  page: "./connector-screen/0f8fad5b-d9cb-469f-a165-70867728950e",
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
const loads = async (): Promise<void> => {
  await act(async () => {
    frame()?.dispatchEvent(new window.Event("load"));
    await Promise.resolve();
  });
};
const opens = async (): Promise<void> => {
  await shows(<ConnectorScreen message={message} />);
  await press("ui.connectorScreen.open");
  const shown = frame();
  if (shown === null) {
    throw new Error("The card did not open");
  }
  Object.defineProperty(shown, "contentWindow", { value: page });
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
  page.postMessage.mockClear();
  answers = { openConnectorScreen: () => ({ result: OPENED }) };
  setServed({
    postgres: {
      methods: [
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

// Long enough for the clock to move.
const wait = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
};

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
      params: { arguments: {}, replyId: "reply-1", tool: "find_issues" },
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

  it("gives the keyboard back when the page takes it by itself", async () => {
    Object.assign(window, { matchMedia: () => ({ matches: false }) });
    await opens();
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    const shown = frame();
    shown?.setAttribute("tabindex", "0");
    const taken = (): boolean => {
      shown?.focus();
      window.dispatchEvent(new window.Event("blur"));
      return document.activeElement === shown;
    };
    document.dispatchEvent(new window.Event("focusin"));
    expect(taken()).toBeFalsy();
    expect(document.activeElement).toBe(field);
    shown?.dispatchEvent(new window.Event("pointerenter"));
    expect(taken()).toBeTruthy();

    // Writing with the pointer resting on the card, and then going there.
    field.focus();
    document.dispatchEvent(new window.Event("focusin"));
    await wait();
    document.dispatchEvent(
      Object.assign(new window.Event("keydown"), { key: "a" })
    );
    expect(taken()).toBeFalsy();
    await wait();
    shown?.dispatchEvent(new window.Event("pointerenter"));
    expect(taken()).toBeTruthy();
    field.remove();
  });
});

describe("the approval of what a card asked for", () => {
  it("can't be given in the moment it comes up", async () => {
    await shows(
      <ToolProposals replies={[{ ...REPLY, proposal: proposal() }]} />
    );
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

  it("is as ever for what the agent asked for", async () => {
    const { screen: _, ...without } = REPLY;
    await shows(
      <ToolProposals replies={[{ ...without, proposal: proposal() }]} />
    );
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
