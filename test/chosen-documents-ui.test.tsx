// The composer's choice to give the agents a message calls a version of a file
// of Documents, on PostgreSQL (src/renderer/src/chosen-documents.ts), and what
// the page says of it later. None goes until the person chooses it, for that
// message and those agents alone. The server decides what goes
// (test/postgres-chosen-documents.test.ts); this checks only what the page
// offers, sends and says.
import { setTimeout as delay } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { draftFor } from "../src/renderer/src/composer-drafts";
import { agentNews, setAgentAccess } from "../src/renderer/src/postgres-agents";
import { setServed } from "../src/renderer/src/served";
import type { sendMessage, State } from "../src/renderer/src/store";
import { FILES_CHOSEN, FILES_OTHER_AGENTS } from "../src/shared/agent-files";
import { toAgent } from "../src/shared/agents";
import type { AgentReplyView } from "../src/shared/agents";
import type { DocumentOffer } from "../src/shared/chosen-documents";
import { DOCUMENT_OFFERS } from "../src/shared/chosen-documents";
import { L, setLang } from "../src/shared/lang";
import type { Agent, Conversation } from "../src/shared/types";

const { window, document } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
class Watch {
  readonly disconnect = vi.fn<() => void>();
  readonly observe = vi.fn<() => void>();
  readonly unobserve = vi.fn<() => void>();
}
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: Watch,
  document,
  matchMedia: () => ({ matches: false }),
  window,
});
// Otherwise React doesn't hear what is typed.
Object.assign(document, { oninput: null });

interface Asked {
  agentIds: string[];
  conversationId: string;
  ids?: string[];
  personal?: boolean;
  q?: string;
}
// What the server answers here, and what it was asked about Documents.
const server: {
  asked: Asked[];
  // Whatever the field asks.
  calls: string[];
  computers: string[];
  // "failed": no answer.
  offers: (asked: Asked) => DocumentOffer[] | "failed";
  says: object;
} = {
  asked: [],
  calls: [],
  computers: [],
  offers: () => [],
  says: { result: null },
};
const offered = (params: Asked): object => {
  server.asked.push(params);
  const result = server.offers(params);
  return result === "failed" ? { error: "None" } : { result };
};
const port = {
  onmessage: (_message: { data: object }): void => {},
  postMessage: (asked: { id: number; method: string; params: Asked }): void => {
    const { id, method, params } = asked;
    server.calls.push(method);
    const said: Record<string, () => object> = {
      agentsWithComputer: () => ({ result: server.computers }),
      documentsForAgents: () => offered(params),
      sendMessage: () => server.says,
    };
    queueMicrotask(() => {
      port.onmessage({
        data: { id, ...(said[method]?.() ?? { error: "None" }) },
      });
    });
  },
};
Object.assign(window, {
  tucano: {
    connect: (): void => {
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

let fake: State;
const { sent } = vi.hoisted(() => ({
  sent: [] as Parameters<typeof sendMessage>[],
}));
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    getState: () => fake,
    sendMessage: async (...args: Parameters<typeof real.sendMessage>) => {
      sent.push(args);
      return await real.sendMessage(...args);
    },
    useStore: <T,>(select: (s: State) => T): T => select(fake),
    voiceStatus: async () => await new Promise<never>(() => {}),
  };
});
const { createRoot } = await import("react-dom/client");
const { connect } = await import("../src/renderer/src/rpc");
await connect(() => {});
const { Composer } =
  await import("../src/renderer/src/components/Conversation");
const { GivenDocuments } =
  await import("../src/renderer/src/components/GivenDocuments");
const { AgentReplyStatus } =
  await import("../src/renderer/src/components/PostgresAgents");
const { getState } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");

const agent = (id: string, name: string, more = {}): Agent =>
  toAgent(
    {
      createdAt: 1,
      handle: name.toLowerCase(),
      id,
      instructions: "",
      name,
      updatedAt: 1,
      wiki: "none",
      ...more,
    },
    false
  );
const conversation = (
  id: string,
  kind: Conversation["kind"],
  members: string[]
): Conversation => ({ createdAt: 1, id, kind, members, name: id, unread: 0 });
const lia = agent("a1", "Lia");
const rex = agent("a2", "Rex");
const AT = new Date(2026, 0, 5, 14, 32).getTime();

const offer = (
  name: string,
  more: Partial<DocumentOffer> = {}
): DocumentOffer => ({
  current: 2,
  folder: "Sales",
  id: `id-${name}`,
  kind: "xlsx",
  name,
  versions: [
    { at: AT, n: 2, size: 20 },
    { at: AT, n: 1, size: 10 },
  ],
  ...more,
});
const prices = offer("prices.xlsx");
const plan = offer("plan.docx", { kind: "docx" });

let root: Root;
const render = async (conversationId = "dm1"): Promise<void> => {
  await act(async () => {
    root.render(
      <Composer
        conversationId={conversationId}
        members={conversationId === "dm1" ? [lia] : []}
        placeholder="Message"
      />
    );
    await Promise.resolve();
  });
};

beforeEach(() => {
  setLang("en");
  fake = {
    ...getState(),
    agents: [lia, rex],
    conversations: [
      conversation("dm1", "dm", ["a1"]),
      conversation("ch1", "channel", []),
    ],
    messages: {},
    people: [{ about: "", id: "ana", name: "Ana", role: "member" }],
    ready: true,
    you: "ana",
  };
  sent.length = 0;
  Object.assign(server, {
    asked: [],
    calls: [],
    computers: [],
    offers: () => [prices, plan],
    says: { result: null },
  });
  setServed({
    postgres: {
      methods: [
        "snapshot",
        "sendMessage",
        "agentReplies",
        "agentsWithComputer",
        "docs",
        "documentsForAgents",
      ],
    },
  });
  setAgentAccess({ manage: false, service: "available" });
  const at = document.querySelector("#root");
  if (at === null) {
    throw new Error("No root");
  }
  root = createRoot(at);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  for (const id of ["dm1", "ch1"]) {
    draftFor(id).setItems([]);
    draftFor(id).setText("");
    draftFor(id).setRefusal("");
  }
  setServed({});
  setAgentAccess(undefined);
});

const button = (): HTMLButtonElement | null =>
  document.querySelector(".composer__files > button");
const list = (): HTMLElement | null =>
  document.querySelector(".composer__files fieldset");
const boxes = (): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>('[name="chosenDocuments"]'),
];
const names = (): (string | null | undefined)[] =>
  [...document.querySelectorAll(".composer__document")].map(
    (line) => line.querySelector(".composer__pick-text > span")?.textContent
  );
const versions = (): HTMLSelectElement | null =>
  document.querySelector(".composer__document select");
const options = (): (string | null)[] =>
  [...(versions()?.querySelectorAll("option") ?? [])].map(
    (one) => one.textContent
  );
const status = (): string | undefined =>
  list()?.querySelector('[role="status"]')?.textContent ?? undefined;
// What it says while it is closed.
const picked = (): string | undefined =>
  document.querySelector('[data-hint="chosen-documents"]')?.textContent ??
  undefined;
const spoken = (): string | undefined =>
  document.querySelector('.composer__bar [role="status"]')?.textContent ??
  undefined;
const refused = (): string | undefined =>
  document.querySelector(".composer__refusal")?.textContent ?? undefined;
const search = (): HTMLInputElement | null =>
  document.querySelector('[name="searchWeb"]');
const press = async (at: Element | null): Promise<void> => {
  await act(async () => {
    at?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
// What makes the page ask the server for the list, which comes a moment later.
const asks = async (does: () => Promise<void>): Promise<void> => {
  const before = server.asked.length;
  await does();
  await act(async () => {
    await expect.poll(() => server.asked.length).toBeGreaterThan(before);
    await delay(20);
  });
};
const opens = async (): Promise<void> => {
  await asks(async () => {
    await press(button());
  });
};
const ticks = async (name: string, on = true): Promise<void> => {
  const box = boxes()[names().indexOf(name)];
  if (box === undefined) {
    throw new Error(`Not offered: ${name}`);
  }
  box.checked = on;
  await press(box);
};
const turnsTo = async (version: number): Promise<void> => {
  await act(async () => {
    const select = versions();
    if (select === null) {
      throw new Error("No version to choose");
    }
    Object.defineProperty(select, "value", {
      configurable: true,
      value: String(version),
    });
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};
const searches = async (words: string): Promise<void> => {
  await asks(async () => {
    await act(async () => {
      const input =
        document.querySelector<HTMLInputElement>(".composer__search");
      if (input === null) {
        throw new Error("No search");
      }
      // React listens to the native setter, as when someone types.
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, words);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
      await Promise.resolve();
    });
  });
};
const chooses = async (name: string, version?: number): Promise<void> => {
  await opens();
  await ticks(name);
  if (version !== undefined) {
    await turnsTo(version);
  }
  await press(button());
};
const types = async (text: string, id = "dm1"): Promise<void> => {
  await act(async () => {
    draftFor(id).setText(text);
    await Promise.resolve();
  });
};
const submits = async (id = "dm1"): Promise<void> => {
  const before = sent.length;
  await press(document.querySelector(".composer__send"));
  await act(async () => {
    await expect.poll(() => sent.length).toBe(before + 1);
    await expect.poll(() => draftFor(id).read().sending).toBeFalsy();
  });
};
// The versions that went, and to whom.
const went = (i = 0): object | undefined => {
  const chosen = sent[i]?.[11];
  return chosen && { documents: chosen.documents, to: chosen.to };
};
const pricesAt = (version: number): string =>
  L("ui.chosenDocuments.nameAndVersion", { n: version, name: "prices.xlsx" });

describe("giving an agent a file of Documents", () => {
  it("lists what the server offers for those agents, and chooses none", async () => {
    await render();
    expect(button()?.textContent).toContain("Files of Documents");
    expect(button()?.getAttribute("aria-expanded")).toBe("false");
    expect(server.calls).toStrictEqual([]);
    await opens();
    expect(server.calls.toSorted()).toStrictEqual([
      "agentsWithComputer",
      "documentsForAgents",
    ]);
    expect(server.asked).toStrictEqual([
      { agentIds: ["a1"], conversationId: "dm1", q: "" },
    ]);
    expect(names()).toStrictEqual(["prices.xlsx", "plan.docx"]);
    expect(boxes().map((box) => box.checked)).toStrictEqual([false, false]);
    expect(list()?.textContent).toContain("Sales");
    expect(list()?.querySelector("legend")?.textContent).toBe(
      L("ui.chosenDocuments.legend", { name: "Lia" })
    );
    const described = list()?.getAttribute("aria-describedby") ?? "";
    expect(
      document.querySelector(`[id="${described}"]`)?.textContent
    ).toContain(L("ui.chosenDocuments.copies"));
    await press(button());
    await types("What does it say?");
    await submits();
    expect(went()).toBeUndefined();
  });

  it("isn't there where the server has no such list, nor without an agent that answers", async () => {
    await render("ch1");
    expect(button()).toBeNull();
    await types("@lia look", "ch1");
    expect(button()).not.toBeNull();
    setAgentAccess({ manage: false, service: "unavailable" });
    await render("ch1");
    expect(button()).toBeNull();
    setAgentAccess({ manage: false, service: "available" });
    setServed({ postgres: { methods: ["snapshot", "sendMessage", "docs"] } });
    await render("ch1");
    expect(button()).toBeNull();
  });

  it("sends the version chosen, and the one the file was at, for that message alone", async () => {
    await render();
    await types("What changed?");
    await opens();
    await ticks("prices.xlsx");
    // The newest until another is chosen. It says which one that is.
    expect(versions()?.getAttribute("aria-label")).toBe(
      L("ui.chosenDocuments.versionOf", { name: "prices.xlsx" })
    );
    expect(options()).toStrictEqual([
      expect.stringMatching(/^Version 2, the newest · .*:32/u),
      expect.stringMatching(/^Version 1 · .*:32/u),
    ]);
    await turnsTo(1);
    await press(button());
    expect(picked()).toContain(
      L("ui.chosenDocuments.picked", { files: pricesAt(1), name: "Lia" })
    );
    await submits();
    expect(went()).toStrictEqual({
      documents: [{ current: 2, id: "id-prices.xlsx", version: 1 }],
      to: ["a1"],
    });
    expect(sent[0]?.[11]?.there).toStrictEqual([]);
    expect(picked()).toBeUndefined();
    await types("And now?");
    await submits();
    expect(went(1)).toBeUndefined();
  });

  it("brings the version into sight when a file is ticked, and only then", async () => {
    await render();
    await opens();
    const row = [...document.querySelectorAll(".composer__document")].at(-1);
    if (row === undefined) {
      throw new Error("No file");
    }
    // What the row has by the time the list moves to it.
    const shown: boolean[] = [];
    const moves = vi.fn<(to: object) => void>(() => {
      shown.push(row.querySelector("select") !== null);
    });
    Object.assign(row, { scrollIntoView: moves });
    await ticks("plan.docx");
    expect(moves).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(shown).toStrictEqual([true]);
    await turnsTo(1);
    await ticks("plan.docx", false);
    expect(moves).toHaveBeenCalledOnce();
  });

  it("tells the official version from the one that changed since", async () => {
    server.offers = () => [
      offer("contract.docx", {
        current: 3,
        official: 2,
        versions: [{ at: null, n: 2, size: 20 }],
      }),
    ];
    await render();
    await opens();
    await ticks("contract.docx");
    expect(options()).toStrictEqual(["Version 2, the official one"]);
    expect(list()?.textContent).toContain(
      L("ui.chosenDocuments.waits", { n: 3 })
    );
  });

  it("doesn't let the person choose what only opens on a computer the agent hasn't got, and says what it may still do", async () => {
    server.offers = () => [offer("page.html", { kind: "text" }), prices];
    await render();
    await opens();
    expect(boxes().map((box) => box.disabled)).toStrictEqual([true, false]);
    expect(list()?.textContent).toContain(
      L("ui.chosenDocuments.needsComputer")
    );
    await press(button());
    server.computers = ["a1"];
    fake = { ...fake, computersRev: 1 };
    await render();
    await opens();
    expect(boxes().map((box) => box.disabled)).toStrictEqual([false, false]);
  });

  it("searches by name, and keeps what was chosen in sight", async () => {
    server.offers = ({ q }) => (q === "pla" ? [plan] : [prices, plan]);
    await render();
    await opens();
    await ticks("prices.xlsx");
    await searches("pla");
    expect(server.asked.at(-1)).toMatchObject({ q: "pla" });
    expect(names()).toStrictEqual(["prices.xlsx", "plan.docx"]);
    expect(boxes().map((box) => box.checked)).toStrictEqual([true, false]);
  });

  it("says when there is none, none with that name, more than it lists, or no answer", async () => {
    server.offers = () => [];
    await render();
    await opens();
    expect(status()).toBe(L("ui.chosenDocuments.none", { name: "Lia" }));
    await searches("x");
    expect(status()).toBe(L("ui.chosenDocuments.noMatch"));
    server.offers = () =>
      Array.from({ length: DOCUMENT_OFFERS.files }, (_, i) =>
        offer(`${i}.xlsx`)
      );
    await searches("");
    expect(status()).toBe(
      L("ui.chosenDocuments.more", { max: DOCUMENT_OFFERS.files })
    );
    server.offers = () => "failed";
    await searches("y");
    expect(status()).toBe(L("ui.chosenDocuments.failed"));
  });

  it("goes once the message calls another agent, and says so once one of them got a computer", async () => {
    await render("ch1");
    await types("@lia look", "ch1");
    await chooses("prices.xlsx");
    await types("@lia look at this", "ch1");
    expect(picked()).toContain("prices.xlsx");
    await types("@lia @rex look at this", "ch1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe("");
    await types("@lia look at this", "ch1");
    expect(picked()).toBeUndefined();
    await chooses("prices.xlsx");
    server.computers = ["a1"];
    fake = { ...fake, computersRev: 1 };
    await render("ch1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe(L("ui.chosenDocuments.cleared"));
    await submits("ch1");
    expect(went()).toBeUndefined();
  });

  it("offers a file of the person's own only with their leave, and lets it go without it", async () => {
    const own = offer("diary.docx", { kind: "docx", personal: true });
    server.offers = ({ personal }) => (personal === true ? [own] : [prices]);
    await render();
    await types("What did I write?");
    const leave = document.querySelector<HTMLInputElement>(
      '[name="sharePersonalDocs"]'
    );
    if (leave === null) {
      throw new Error("No leave to give");
    }
    await opens();
    expect(names()).toStrictEqual(["prices.xlsx"]);
    leave.checked = true;
    await asks(async () => {
      await press(leave);
    });
    expect(server.asked.at(-1)).toMatchObject({ personal: true });
    await ticks("diary.docx");
    await press(button());
    expect(picked()).toContain("diary.docx");
    leave.checked = false;
    await press(leave);
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe(L("ui.chosenDocuments.cleared"));
  });

  it("leaves nothing for the next message, also once the leave went with the words", async () => {
    const own = offer("diary.docx", { kind: "docx", personal: true });
    server.offers = () => [own, prices];
    await render();
    await types("What did I write?");
    const leave = document.querySelector<HTMLInputElement>(
      '[name="sharePersonalDocs"]'
    );
    if (leave === null) {
      throw new Error("No leave to give");
    }
    leave.checked = true;
    await press(leave);
    await opens();
    await ticks("diary.docx");
    await ticks("prices.xlsx");
    await press(button());
    // As in a browser: each change is on the screen before the next one.
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    try {
      document
        .querySelector(".composer__send")
        ?.dispatchEvent(new window.Event("click", { bubbles: true }));
      await expect.poll(() => draftFor("dm1").read().text).toBe("");
      await delay(50);
    } finally {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    }
    expect(went()).toMatchObject({
      documents: [{ id: "id-diary.docx" }, { id: "id-prices.xlsx" }],
    });
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe("");
  });

  it("says why the server refused, keeps the words and what is still as it was chosen, and shows the rest", async () => {
    await render();
    await types("Compare them");
    await opens();
    await ticks("prices.xlsx");
    await ticks("plan.docx");
    await press(button());
    // One of them got a third version meanwhile.
    server.says = { code: FILES_CHOSEN, error: "It got a new version." };
    const newer = {
      ...prices,
      current: 3,
      versions: [{ at: AT, n: 3, size: 30 }, ...prices.versions],
    };
    server.offers = () => [newer, plan];
    await asks(submits);
    expect(server.asked).toContainEqual({
      agentIds: ["a1"],
      conversationId: "dm1",
      ids: ["id-plan.docx", "id-prices.xlsx"],
    });
    expect(refused()).toBe("It got a new version.");
    expect(draftFor("dm1").read().text).toBe("Compare them");
    expect(names()).toStrictEqual(["prices.xlsx", "plan.docx"]);
    expect(boxes().map((box) => box.checked)).toStrictEqual([false, true]);
    server.says = { result: null };
    await ticks("prices.xlsx");
    await submits();
    expect(went(1)).toMatchObject({
      documents: [
        { id: "id-plan.docx", version: 2 },
        { current: 3, id: "id-prices.xlsx", version: 3 },
      ],
    });
  });

  it("asks for a new choice when the server says the message calls another agent", async () => {
    server.says = { code: FILES_OTHER_AGENTS, error: "It calls others." };
    await render();
    await types("What does it say?");
    await chooses("prices.xlsx");
    await submits();
    expect(refused()).toBe("It calls others.");
    expect(picked()).toBeUndefined();
  });

  it("is the same send asked again, and another with another version", async () => {
    server.says = { code: FILES_CHOSEN, error: "Not now." };
    await render();
    await types("What does it say?");
    await chooses("prices.xlsx");
    await asks(submits);
    await asks(submits);
    expect(sent[1]?.[7]).toBe(sent[0]?.[7]);
    await turnsTo(1);
    await submits();
    expect(sent[2]?.[7]).not.toBe(sent[0]?.[7]);
  });

  it("is told of after the page reloads, by its kind alone, and isn't chosen again", async () => {
    await render();
    await types("What changed?");
    await chooses("prices.xlsx", 1);
    const kept = draftFor("dm1").kept();
    expect(kept).toStrictEqual({
      lostChoices: ["documents"],
      text: "What changed?",
    });
    await render("ch1");
    draftFor("dm1").restore(kept);
    await render();
    await act(async () => {
      await delay(150);
    });
    expect(
      document.querySelector(".composer__lost [role=status]")?.textContent
    ).toContain("“Files of Documents”");
    expect(picked()).toBeUndefined();
    await submits();
    expect(went()).toBeUndefined();
  });

  it("can't be sent with a web search", async () => {
    const looks = agent("a1", "Lia", { web: true, webSearch: true });
    fake = { ...fake, agents: [looks, rex] };
    await render("ch1");
    await types("@lia look", "ch1");
    const box = search();
    if (box === null) {
      throw new Error("No search");
    }
    box.checked = true;
    await press(box);
    await chooses("prices.xlsx");
    expect(search()?.disabled).toBeTruthy();
    expect(search()?.checked).toBeFalsy();
    await submits("ch1");
    expect(sent[0]?.[10]).toBeFalsy();
    expect(went()).toMatchObject({ documents: [{ id: "id-prices.xlsx" }] });
  });

  it("closes with Escape, and gives the focus back", async () => {
    await render();
    await opens();
    const focused = vi.fn<() => void>();
    Object.assign(button() ?? {}, { focus: focused });
    const stopped = vi.fn<() => void>();
    await act(async () => {
      const key = new window.Event("keydown", { bubbles: true });
      Object.assign(key, { key: "Escape", preventDefault: stopped });
      boxes()[0]?.dispatchEvent(key);
      await Promise.resolve();
    });
    expect(list()).toBeNull();
    expect(focused).toHaveBeenCalledOnce();
    expect(stopped).toHaveBeenCalledOnce();
  });
});

const reply = (
  current: number,
  more: Partial<AgentReplyView> = {}
): AgentReplyView => ({
  agentId: "a1",
  conversationId: "dm1",
  createdAt: AT,
  documents: [{ current, id: "id", name: "prices.xlsx", version: 1 }],
  id: `r${current}`,
  requestId: "m1",
  status: "done",
  ...more,
});
const answers = async (
  replies: AgentReplyView[],
  page: ReactNode
): Promise<void> => {
  agentNews({ conversationId: "dm1", replies, type: "agent_replies" });
  await act(async () => {
    root.render(page);
    await Promise.resolve();
  });
};
const given = async (
  replies: AgentReplyView[],
  more: { deletedAt?: number } = {}
): Promise<string | undefined> => {
  const message = { conversationId: "dm1", id: "m1", ...more };
  await answers(replies, <GivenDocuments message={message} />);
  return (
    document.querySelector(".given-documents")?.textContent?.trim() ?? undefined
  );
};

describe("what was given, under the message", () => {
  it("says which version the agent got, and where the file is by now", async () => {
    const to = L("ui.chosenDocuments.given", { name: "Lia" });
    await expect(given([reply(1)])).resolves.toBe(`${to} ${pricesAt(1)}`);
    const older = L("ui.chosenDocuments.nameAndOlder", {
      current: 3,
      n: 1,
      name: "prices.xlsx",
    });
    await expect(given([reply(3)])).resolves.toBe(`${to} ${older}`);
    // A new attempt went without it, and another message is another one's.
    const { documents: _gone, ...again } = reply(3);
    await expect(given([again])).resolves.toBeUndefined();
    await expect(
      given([reply(1, { requestId: "m2" })])
    ).resolves.toBeUndefined();
    await expect(given([reply(1)], { deletedAt: AT })).resolves.toBeUndefined();
  });

  it("says that nothing was sent when the file changed before it went", async () => {
    await answers(
      [reply(2, { documentsChanged: true, status: "refused" })],
      <AgentReplyStatus conversationId="dm1" />
    );
    expect(document.querySelector(".agent-status")?.textContent).toContain(
      L("ui.chosenDocuments.changed", { name: "Lia" })
    );
  });
});
