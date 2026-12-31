// Where agents run code, in People and roles: what is said before there is any
// computer, the key that is shown once, how each one stands, and which agents
// may use it.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComputersView, RunnerView } from "../src/shared/computers";
import { L, locale } from "../src/shared/lang";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});

const main: RunnerView = {
  connected: true,
  id: "main",
  name: "Main server",
  ready: 2,
  refused: 0,
  silent: 0,
};
const KEY = "popos-runner-fixture-that-opens-nothing";

let view: ComputersView;
let refused: string | undefined;
// The server doesn't answer: nothing, or not even the list.
let silent = false;
const sent: { method: string; params?: unknown }[] = [];
interface Asked {
  id: number;
  method: string;
  params?: unknown;
}
const answer = (method: string): unknown => {
  if (method === "agentComputers") {
    return view;
  }
  return method === "addRunner" ? { id: "new", key: KEY } : undefined;
};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method, params }: Asked): void => {
    const change = method !== "agentComputers";
    if (change) {
      sent.push({ method, params });
    }
    const refusal = change ? refused : undefined;
    const answered =
      refusal === undefined
        ? { id, result: answer(method) }
        : { error: refusal, id };
    const data = silent ? { id, transport: 502 } : answered;
    queueMicrotask(() => {
      port.onmessage({ data });
    });
  },
};
Object.assign(window, {
  tucano: {
    connect: () => {
      const event = new window.Event("message");
      const data = "core:port";
      Object.assign(event, { data, ports: [port], source: window });
      window.dispatchEvent(event);
    },
  },
});

const { createRoot } = await import("react-dom/client");
const { AgentComputersCard } =
  await import("../src/renderer/src/components/AgentComputers");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const show = async (o: Partial<ComputersView>): Promise<void> => {
  view = {
    agents: [],
    reaches: true,
    runners: [],
    server: "https://popos.example",
    ...o,
  };
  await act(async () => {
    root.render(<AgentComputersCard />);
    await Promise.resolve();
  });
  await settle();
};
const text = (selector = "body"): string =>
  document.querySelector(selector)?.textContent ?? "";
const button = (label: string): Element => {
  const found = [...document.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent).includes(label)
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
};
const press = async (label: string): Promise<void> => {
  await act(async () => {
    button(label).dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};
// What React gave a field: this document keeps no value of its own.
interface Field {
  onChange?: (e: object) => void;
  value: string;
}
const isField = (props: unknown): props is Field =>
  typeof props === "object" && props !== null && "value" in props;
const field = (selector: string): Field => {
  const kept = Object.values(document.querySelector(selector) ?? {});
  const props = kept.find(isField);
  if (props === undefined) {
    throw new Error(`no field ${selector}`);
  }
  return props;
};
// The notices of this test: one from another may still be on the screen.
let seen = 0;
const notices = (): string[] =>
  getState()
    .toasts.filter(({ id }) => id > seen)
    .map((one) => one.text);
const nameIt = async (value: string): Promise<void> => {
  await press(L("ui.computers.connect"));
  await act(async () => {
    field("form input").onChange?.({ target: { value } });
    await Promise.resolve();
  });
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    await Promise.resolve();
  });
  await settle();
};

beforeEach(async () => {
  refused = undefined;
  silent = false;
  seen = Math.max(0, ...getState().toasts.map(({ id }) => id));
  sent.length = 0;
  setServed({
    postgres: {
      methods: [
        "agentComputers",
        "addRunner",
        "checkRunner",
        "removeRunner",
        "setComputerAccess",
      ],
    },
  });
  await connect(vi.fn<() => void>());
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

describe("the agents' computer", () => {
  it("starts off, with nothing to choose until there is one", async () => {
    await show({});
    expect(text()).toContain(L("ui.computers.empty"));
    expect(text()).not.toContain(L("ui.computers.access"));
  });

  it("shows the key once, with the lines the program needs", async () => {
    await show({});
    await nameIt("  Main server ");
    expect(sent).toStrictEqual([
      { method: "addRunner", params: { name: "Main server" } },
    ]);
    expect(field("textarea").value).toBe(
      `POPOS_SERVER_URL=https://popos.example\nPOPOS_RUNNER_KEY=${KEY}`
    );
    expect(text()).toContain(L("ui.computers.keyOnce"));
    expect(text()).not.toContain(L("ui.computers.keyNetwork"));
    expect(text()).not.toContain(L("ui.computers.keyAddress"));
    await press(L("ui.computers.done"));
    expect(document.querySelector("textarea")).toBeNull();
    expect(text()).not.toContain(KEY);
  });

  it("asks which addresses to keep the internet from, where there may be one", async () => {
    await show({ network: true });
    await nameIt("Main server");
    expect(field("textarea").value).toBe(
      `POPOS_SERVER_URL=https://popos.example\nPOPOS_RUNNER_KEY=${KEY}\nPOPOS_REFUSED_ADDRESSES=`
    );
    expect(text()).toContain(L("ui.computers.keyNetwork"));
  });

  it("says when the address only works inside the server", async () => {
    await show({ reaches: false, server: "http://localhost:7337" });
    await nameIt("Main server");
    expect(text()).toContain(L("ui.computers.keyAddress"));
  });

  it("keeps the name when the server refuses it", async () => {
    refused = L("core.computers.nameTaken");
    await show({});
    await nameIt("Main server");
    expect(text('[role="alert"]')).toBe(refused);
    expect(field("form input").value).toBe("Main server");
  });

  it("says how each one stands, and tests only one that is there", async () => {
    const away = { ...main, connected: false, id: "away", name: "Away" };
    const open = { ...main, id: "open", name: "Open", ready: 0, refused: 2 };
    const slow = { ...main, id: "slow", name: "Slow", ready: 1, silent: 1 };
    await show({ runners: [main, away, open, slow] });
    expect(text('[data-runner="main"]')).toContain(L("ui.computers.on"));
    expect(text('[data-runner="main"]')).toContain(
      L("ui.computers.ready", { n: 2 })
    );
    expect(text('[data-runner="away"]')).toContain(L("ui.computers.offHint"));
    expect(
      document
        .querySelector('[data-runner="away"] button')
        ?.hasAttribute("disabled")
    ).toBeTruthy();
    expect(text('[data-runner="open"]')).toContain(
      L("ui.computers.refusedHint", { n: 2 })
    );
    expect(text('[data-runner="open"]')).toContain(L("ui.computers.refused"));
    expect(text('[data-runner="slow"]')).toContain(L("ui.computers.on"));
    expect(text('[data-runner="slow"]')).toContain(
      L("ui.computers.silentHint", { n: 1 })
    );
    await press(L("ui.computers.test"));
    expect(sent).toStrictEqual([
      { method: "checkRunner", params: { id: "main" } },
    ]);
  });

  it("says that the internet of one is out, and how to have it back", async () => {
    const lost = { ...main, id: "lost", name: "Lost", offline: true } as const;
    const gone = { ...lost, connected: false, id: "gone", name: "Gone" };
    await show({ network: true, runners: [main, lost, gone] });
    const row = text('[data-runner="lost"]');
    expect(row).toContain(L("ui.computers.offline"));
    expect(row).toContain(L("ui.computers.offlineHint"));
    // Its environments still run code.
    expect(row).toContain(L("ui.computers.ready", { n: 2 }));
    // Of one that isn't there, nobody knows.
    for (const id of ["main", "gone"]) {
      expect(text(`[data-runner="${id}"]`)).not.toContain(
        L("ui.computers.offlineHint")
      );
    }
  });

  const [lia, rui, zoe] = ["Lia", "Rui", "Zoe"].map((name) => ({
    id: `id-of-${name}`,
    name,
  }));
  const holding = { ...main, holds: [lia!, rui!] };
  const whose = L("ui.computers.holds", {
    names: new Intl.ListFormat(locale()).format(["Lia", "Rui"]),
  });

  it("says whose files go with one, and erases them only when asked to", async () => {
    // Read again: a desktop there closed since the list came.
    await show({ runners: [main] });
    view = { ...view, runners: [holding] };
    await press(L("ui.computers.remove"));
    expect(text('[role="dialog"]')).toContain(whose);
    expect(text('[role="dialog"]')).toContain(L("ui.computers.holdsOn"));
    await press(L("ui.dialogs.cancel"));
    expect(text()).not.toContain(whose);
    expect(sent).toStrictEqual([]);

    await press(L("ui.computers.remove"));
    await press(L("ui.computers.removeOnly"));
    await press(L("ui.computers.remove"));
    await press(L("ui.computers.removeAndErase"));
    expect(sent).toStrictEqual([
      { method: "removeRunner", params: { id: "main" } },
      {
        method: "removeRunner",
        params: { erase: [lia!.id, rui!.id], id: "main" },
      },
    ]);
  });

  it("erases the files of nobody who wasn't on that list", async () => {
    await show({ runners: [holding] });
    await press(L("ui.computers.remove"));
    // The server knows of one more than the page did.
    view = { ...view, runners: [{ ...main, holds: [lia!, rui!, zoe!] }] };
    refused = L("core.desks.others");
    await press(L("ui.computers.removeAndErase"));
    expect(getState().toasts.map((one) => one.text)).toContain(refused);
    expect(text('[role="dialog"]')).toContain("Zoe");
    refused = undefined;
    await press(L("ui.computers.removeAndErase"));
    expect(sent.map(({ params }) => params)).toStrictEqual([
      { erase: [lia!.id, rui!.id], id: "main" },
      { erase: [lia!.id, rui!.id, zoe!.id], id: "main" },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("doesn't ask again when nobody else has files there", async () => {
    await show({ runners: [holding] });
    await press(L("ui.computers.remove"));
    refused = L("core.desks.busy");
    await press(L("ui.computers.removeAndErase"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("says to look first when a removal got no answer, even with the list lost too", async () => {
    await show({ runners: [holding] });
    await press(L("ui.computers.remove"));
    silent = true;
    await press(L("ui.computers.removeAndErase"));
    expect(notices()).toContain(L("ui.rpc.changeNotConfirmed"));
    expect(notices()).not.toContain(L("ui.rpc.notAnswered"));
  });

  it("says to try again when only the list got no answer", async () => {
    await show({ runners: [holding] });
    silent = true;
    await press(L("ui.computers.remove"));
    expect(sent).toStrictEqual([]);
    expect(notices()).toStrictEqual([L("ui.rpc.notAnswered")]);
  });

  it("says that the files stay on a machine that is away", async () => {
    await show({
      runners: [{ ...main, connected: false, leaving: ["Lia"] }],
    });
    await press(L("ui.computers.remove"));
    const said = text('[role="dialog"]');
    expect(said).toContain(L("ui.computers.leaving", { names: "Lia" }));
    expect(said).toContain(L("ui.computers.holdsOff"));
    expect(said).not.toContain(L("ui.computers.removeAndErase"));
    await press(L("ui.computers.removeOnly"));
    expect(sent).toStrictEqual([
      { method: "removeRunner", params: { id: "main" } },
    ]);
  });

  it("still shows who may use one when the last is gone", async () => {
    await show({ agents: ["Bia"] });
    expect(text()).toContain(L("ui.computers.empty"));
    expect(text()).toContain(L("ui.computers.access"));
  });

  it.each([
    ["it has no network", {}, "ui.computers.lead"],
    [
      "a person approves the internet",
      { network: true },
      "ui.computers.leadNetwork",
    ],
  ] as const)("says that %s", async (_what, more, key) => {
    await show(more);
    expect(text()).toContain(L(key));
  });

  it("lets an agent use it, or stops it", async () => {
    const was = getState().agents;
    const agents = ["Ana", "Bia"].map((name) => ({
      createdAt: 1,
      handle: name.toLowerCase(),
      id: name,
      name,
    }));
    Object.assign(getState(), { agents });
    await show({ agents: ["Bia"], runners: [main] });
    expect(button("Ana").getAttribute("aria-checked")).toBe("false");
    expect(button("Bia").getAttribute("aria-checked")).toBe("true");
    await press("Ana");
    await press("Bia");
    expect(sent).toStrictEqual([
      {
        method: "setComputerAccess",
        params: { agentId: "Ana", allowed: true },
      },
      {
        method: "setComputerAccess",
        params: { agentId: "Bia", allowed: false },
      },
    ]);
    Object.assign(getState(), { agents: was });
  });
});
