// An agent's desktop on its page (src/renderer/src/components/AgentDesk.tsx), at
// each point it may be: what is said, what may be done, and whether there is a
// picture at all. What the hands do over it is in desk-acts.test.ts, and all of
// it in a browser in postgres-web-desks-ui.test.ts.
import { once } from "node:events";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toAgent } from "../src/shared/agents";
import { BEGIN_EMPTY } from "../src/shared/desks";
import type { DeskState, DeskView } from "../src/shared/desks";
import { L, locale } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { Agent, Person } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
keepFocus(window);
// Nor does it scroll.
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: vi.fn<() => void>(),
});
// React asks, or it hears each key as an old browser's.
Object.assign(document, { oninput: null });
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});

const lia = toAgent(
  {
    createdAt: 1,
    handle: "lia",
    id: "lia",
    instructions: "",
    look: { color: "rose" },
    name: "Lia",
    role: "",
    updatedAt: 1,
    wiki: "read",
  },
  true
);
const people = ["ana", "bia", "caio"].map((id): Person => ({
  about: "",
  id,
  name: `Person ${id}`,
  role: "admin",
}));

let view: DeskView;
let refused: string | undefined;
const sent: { method: string; params: unknown }[] = [];
let reads = 0;
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({
    id,
    method,
    params,
  }: {
    id: number;
    method: string;
    params: unknown;
  }): void => {
    const isRead = method === "agentDesk";
    reads += isRead ? 1 : 0;
    if (!isRead) {
      sent.push({ method, params });
    }
    const data =
      !isRead && refused !== undefined
        ? { error: refused, id }
        : { id, result: structuredClone(view) };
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

const revs = { computersRev: 0, desksRev: 0 };
const toast = vi.fn<(text: string) => void>();
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    toast,
    useStore: (select) =>
      select({
        ...real.getState(),
        ...revs,
        people,
        platform: "linux",
        you: "ana",
      }),
  };
});
const confirmDialog =
  vi.fn<
    (question: {
      body?: string;
      confirm: string;
      danger?: boolean;
      title: string;
    }) => Promise<boolean>
  >();
vi.mock(import("../src/renderer/src/confirm"), async (original) => ({
  ...(await original()),
  confirmDialog,
}));

const { createRoot } = await import("react-dom/client");
const { AgentDesk, useDesk } =
  await import("../src/renderer/src/components/AgentDesk");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");

const OnPage = ({ agent }: { agent: Agent }): ReactNode => (
  <AgentDesk agent={agent} desk={useDesk(agent)} />
);

// A button over the screen.
const OVER = ".desk-screen button";

let root: Root;
const pictures = vi.fn<typeof fetch>();
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const show = async (agent: Agent = lia): Promise<void> => {
  await act(async () => {
    root.render(<OnPage agent={agent} />);
    await Promise.resolve();
  });
  await settle();
};
const text = (selector = "body"): string =>
  document.querySelector(selector)?.textContent ?? "";
const buttons = (): string[] =>
  [
    ...(document.querySelector(".desk-view__bar")?.querySelectorAll("button") ??
      []),
  ].map((b) => b.textContent);
const buttonOf = (label: string): Element => {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
};
const press = async (label: string): Promise<void> => {
  const found = buttonOf(label);
  await act(async () => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};
// Whether the desktop takes it, and not the field.
const pressKey = (at: Element | null, key: string): boolean => {
  const e = new window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(e, {
    ctrlKey: true,
    getModifierState: () => false,
    key,
  });
  at?.dispatchEvent(e);
  return e.defaultPrevented;
};
const standing = (
  state: DeskState["state"],
  more: Partial<DeskState> = {}
): DeskState => ({ id: "d1", state, turn: 3, watching: [], ...more });
const day = Date.UTC(2026, 11, 20, 15);
const when = new Date(day).toLocaleString(locale(), {
  dateStyle: "medium",
  timeStyle: "short",
});
const other = (id: string): DeskView => ({
  kept: { at: day, id },
  state: "asks",
  why: "other",
});
const step = (name: string): object => ({
  method: "changeDesk",
  params: { agentId: "lia", id: "d1", step: name, turn: 3 },
});

const serving = (methods: Method[]): void => {
  setServed({ postgres: { methods } });
};

beforeEach(async () => {
  refused = undefined;
  sent.length = 0;
  reads = 0;
  toast.mockReset();
  confirmDialog.mockReset().mockResolvedValue(true);
  // No picture comes: what is asked is what counts here.
  pictures.mockReset().mockImplementation(
    async () =>
      await new Promise<Response>(() => {
        // Never.
      })
  );
  vi.stubGlobal("fetch", pictures);
  serving(["agentDesk", "changeDesk", "eraseDesk", "openDesk"]);
  await connect(vi.fn<() => void>());
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  vi.unstubAllGlobals();
});

describe("an agent's desktop on its page", () => {
  it("is opened, and says so while it opens", async () => {
    view = { state: "closed" };
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.closed"));
    expect(buttons()).toStrictEqual([L("ui.desk.open")]);
    // What becomes of the files is said before anybody opens it.
    expect(text()).toContain(L("ui.desk.files"));

    view = { state: "opening" };
    await press(L("ui.desk.open"));
    expect(sent).toStrictEqual([
      { method: "openDesk", params: { agentId: "lia" } },
    ]);
    expect(text('[role="status"]')).toBe(L("ui.desk.opening"));
    expect(buttons()).toStrictEqual([]);
    expect(pictures).not.toHaveBeenCalled();
  });

  it("lets nothing be done while its files are kept", async () => {
    view = { state: "closing" };
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.closing"));
    expect(buttons()).toStrictEqual([]);
    expect(pictures).not.toHaveBeenCalled();
  });

  it("says when it closed for another agent's", async () => {
    view = { files: "kept", gaveWay: true, state: "closed" };
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.gaveWay"));
  });

  it("asks which files to open with, and says of when they are", async () => {
    view = other("c1");
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.asksOther", { when }));
    expect(when).toContain("2026");
    expect(buttons()).toStrictEqual([
      L("ui.desk.use"),
      L("ui.desk.retry"),
      L("ui.desk.beginEmpty"),
    ]);
    await press(L("ui.desk.use"));
    await press(L("ui.desk.retry"));
    expect(confirmDialog).not.toHaveBeenCalled();
    await press(L("ui.desk.beginEmpty"));
    expect(confirmDialog.mock.calls.map(([asked]) => asked)).toStrictEqual([
      {
        body: L("ui.desk.beginEmptyOther", { when }),
        confirm: L("ui.desk.beginEmpty"),
        danger: true,
        title: L("ui.desk.beginEmptyTitle"),
      },
    ]);
    expect(sent.map(({ params }) => params)).toStrictEqual([
      { agentId: "lia", files: "c1" },
      { agentId: "lia" },
      { agentId: "lia", files: BEGIN_EMPTY },
    ]);
  });

  it.each([
    ["gone", "ui.desk.asksGone", "ui.desk.beginEmptyNone"],
    ["spoiled", "ui.desk.asksSpoiled", "ui.desk.beginEmptySpoiled"],
    ["unseen", "ui.desk.asksUnseen", "ui.desk.beginEmptyNone"],
  ] as const)(
    "tries again first when they are %s, and begins empty only once sure",
    async (why, says, lost) => {
      view = { state: "asks", why };
      await show();
      expect(text('[role="status"]')).toBe(L(says));
      expect(buttons()).toStrictEqual([
        L("ui.desk.retry"),
        L("ui.desk.beginEmpty"),
      ]);
      confirmDialog.mockResolvedValue(false);
      await press(L("ui.desk.beginEmpty"));
      expect(confirmDialog.mock.calls[0]?.[0].body).toBe(L(lost));
      expect(sent).toStrictEqual([]);
    }
  );

  it("erases no copy that came while another one was being confirmed", async () => {
    view = { state: "asks", why: "gone" };
    await show();
    const gate = new EventTarget();
    const sure = async (): Promise<boolean> => {
      await once(gate, "sure");
      return true;
    };
    confirmDialog.mockReturnValue(sure());
    await press(L("ui.desk.beginEmpty"));
    view = other("c2");
    revs.desksRev += 1;
    await show();
    gate.dispatchEvent(new Event("sure"));
    await settle();
    expect(sent).toStrictEqual([]);
    expect(toast).toHaveBeenCalledWith(L("ui.desk.changedMeanwhile"));
  });

  it("closes without its files only when they can't be kept, and once sure", async () => {
    view = standing("shown");
    await show();
    expect(buttons()).not.toContain(L("ui.desk.closeAnyway"));
    view = standing("shown", { unkept: true });
    revs.desksRev += 1;
    await show();
    expect(text('[role="alert"]')).toBe(L("ui.desk.unkept"));
    expect(buttons()).toStrictEqual([
      L("ui.desk.take"),
      L("ui.desk.close"),
      L("ui.desk.closeAnyway"),
    ]);
    confirmDialog.mockResolvedValue(false);
    await press(L("ui.desk.closeAnyway"));
    expect(sent).toStrictEqual([]);
    expect(confirmDialog.mock.calls[0]?.[0]).toMatchObject({
      body: L("ui.desk.closeAnywayBody"),
      danger: true,
    });
    confirmDialog.mockResolvedValue(true);
    await press(L("ui.desk.closeAnyway"));
    expect(sent).toStrictEqual([step("close-anyway")]);
    // Not over somebody else who has it.
    view = standing("held", { personId: "bia", unkept: true });
    revs.desksRev += 1;
    await show();
    expect(buttons()).toStrictEqual([]);
  });

  it.each([
    ["closed", lia, { files: "kept", state: "closed" }, "ui.desk.closed"],
    [
      "of an agent that was put away",
      { ...lia, archived: true },
      { files: "kept", state: "none" },
      "ui.desk.archived",
    ],
    [
      "that can't be opened now",
      lia,
      { files: "kept", state: "none" },
      "ui.desk.notNow",
    ],
  ] as const)(
    "has the files of one %s erased, once sure",
    async (_which, agent, is, says) => {
      view = is;
      await show(agent);
      expect(text('[role="status"]')).toBe(L(says));
      confirmDialog.mockResolvedValue(false);
      await press(L("ui.desk.erase"));
      expect(sent).toStrictEqual([]);
      expect(confirmDialog.mock.calls[0]?.[0]).toMatchObject({
        body: L("ui.desk.eraseBody", { name: "Lia" }),
        danger: true,
      });
      confirmDialog.mockResolvedValue(true);
      view = { ...is, files: "erasing" };
      await press(L("ui.desk.erase"));
      expect(sent).toStrictEqual([
        { method: "eraseDesk", params: { agentId: "lia" } },
      ]);
      // Until its runner did it, nobody says that they are gone.
      expect(text()).toContain(L("ui.desk.erasing"));
      expect(text()).not.toContain(L("ui.desk.keptThere"));
      expect(() => buttonOf(L("ui.desk.erase"))).toThrow("no button");
    }
  );

  it("is read again when somebody puts its agent away, and opens no more", async () => {
    view = { files: "kept", state: "closed" };
    await show();
    expect(buttons()).toStrictEqual([L("ui.desk.open")]);
    view = { files: "kept", state: "none" };
    await show({ ...lia, archived: true });
    expect(text('[role="status"]')).toBe(L("ui.desk.archived"));
    expect(buttons()).toStrictEqual([]);
  });

  it("offers to erase nothing to whoever isn't told of any files", async () => {
    view = { state: "none" };
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.gone"));
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });

  it("is live for whoever may see it, with who else does", async () => {
    view = standing("shown", { watching: ["ana", "caio"] });
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.live"));
    expect(text()).toContain("Person caio");
    expect(text()).not.toContain("Person ana");
    expect(pictures.mock.calls[0]?.[0]).toBe(
      "./desk/lia/picture?after=0&id=d1&turn=3"
    );
    expect(document.querySelector("textarea")).toBeNull();

    await press(L("ui.desk.take"));
    expect(sent).toStrictEqual([step("take")]);
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  it("has no picture while somebody else has it, nor on its way", async () => {
    view = standing("held", { personId: "bia" });
    await show();
    expect(text('[role="status"]')).toBe(
      L("ui.desk.heldBy", { name: "Person bia" })
    );
    expect(buttons()).toStrictEqual([]);
    view = standing("changing", { personId: "bia" });
    revs.desksRev += 1;
    await show();
    expect(text('[role="status"]')).toBe(
      L("ui.desk.changingTo", { name: "Person bia" })
    );
    expect(document.querySelector("canvas")).toBeNull();
    expect(pictures).not.toHaveBeenCalled();
  });

  it("asks before what is hidden is closed unseen", async () => {
    view = standing("hidden");
    await show();
    expect(document.querySelector("canvas")).toBeNull();
    expect(buttons()).toStrictEqual([
      L("ui.desk.takeAndCheck"),
      L("ui.desk.clear"),
      L("ui.desk.close"),
    ]);
    confirmDialog.mockResolvedValue(false);
    await press(L("ui.desk.clear"));
    await press(L("ui.desk.close"));
    expect(sent).toStrictEqual([]);
    expect(confirmDialog.mock.calls.map(([{ title }]) => title)).toStrictEqual([
      L("ui.desk.clearTitle"),
      L("ui.desk.closeTitle"),
    ]);
    confirmDialog.mockResolvedValue(true);
    await press(L("ui.desk.clear"));
    expect(sent).toStrictEqual([step("clear")]);
  });

  it.each([
    ["as it is", "ui.desk.returnAsIs", "return"],
    ["with its programs closed", "ui.desk.closeAndReturn", "return-clean"],
  ] as const)("is given back %s, by who has it", async (_how, label, asked) => {
    view = standing("held", { personId: "ana" });
    await show();
    expect(document.querySelector("textarea")).not.toBeNull();
    await press(L("ui.desk.return"));
    expect(sent).toStrictEqual([]);
    // What the others will see, and what is lost.
    expect(text()).toContain(L("ui.desk.returnBody"));
    expect(text()).toContain(L("ui.desk.returnClean"));
    await press(L(label));
    expect(sent).toStrictEqual([step(asked)]);
    expect(text()).not.toContain(L("ui.desk.returnBody"));
  });

  it.each([
    ["nothing else was", undefined, "document", true],
    ["it was cut here meanwhile", "cut", "document", false],
    ["it was copied here meanwhile", "copy", "document", false],
    ["they went to a button of the page", "focusin", "#root button", false],
    ["they pressed another part of it", "pointerdown", ".desk-view", false],
    ["they pressed one over the screen", "pointerdown", OVER, true],
    ["they went to one over the screen", "focusin", OVER, true],
  ] as const)(
    "pastes what was copied there if %s",
    async (_if, does, at, is) => {
      view = standing("held", { personId: "ana" });
      await show();
      const keys = document.querySelector("textarea");
      pressKey(keys, "c");
      if (does !== undefined) {
        const target =
          at === "document" ? document : document.querySelector(at);
        target?.dispatchEvent(new window.Event(does, { bubbles: true }));
      }
      // Left to the field, it is a paste of what was copied here.
      expect(pressKey(keys, "v")).toBe(is);
      await settle();
    }
  );

  it("keeps the keyboard on its button after a change, however late that is there", async () => {
    confirmDialog.mockResolvedValue(true);
    view = { files: "kept", state: "closed" };
    await show();
    const at = (): string => document.activeElement?.textContent ?? "";
    // As the server says it while the files go.
    view = { state: "closing" };
    await press(L("ui.desk.erase"));
    expect(at()).toBe(L("ui.desk.closing"));
    view = { state: "closed" };
    revs.desksRev += 1;
    await show();
    expect(at()).toBe(L("ui.desk.open"));
    // Once it settled, nothing takes the keyboard from where somebody left it.
    document.querySelector<HTMLElement>('[role="status"]')?.focus();
    revs.desksRev += 1;
    await show();
    expect(at()).toBe(L("ui.desk.closed"));
  });

  it("is read again when a desktop changes, and when a computer does", async () => {
    view = standing("shown");
    await show();
    const before = reads;
    view = standing("hidden");
    revs.desksRev += 1;
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.hidden"));
    view = { state: "none" };
    revs.computersRev += 1;
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.gone"));
    expect(document.querySelector("canvas")).toBeNull();
    expect(reads).toBe(before + 2);
  });

  it("says why when the server refuses, and reads how it is", async () => {
    view = standing("shown");
    await show();
    refused = "Somebody else took it.";
    view = standing("held", { personId: "bia" });
    await press(L("ui.desk.take"));
    expect(toast).toHaveBeenCalledWith(refused);
    expect(text('[role="status"]')).toContain("Person bia");
  });

  it("asks nothing of a server that has none", async () => {
    serving([]);
    view = standing("shown");
    await show();
    expect(text('[role="status"]')).toBe(L("ui.desk.gone"));
    expect(reads).toBe(0);
  });
});
