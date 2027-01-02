// The composer's choice to let the agents a message calls open files already in
// the conversation, on PostgreSQL (src/renderer/src/conversation-files.ts):
// offered where the message calls an agent that answers, none chosen until the
// person does, for that message and those agents alone. The server decides what
// goes; this checks only what the page offers and sends.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { draftFor } from "../src/renderer/src/composer-drafts";
import { setAgentAccess } from "../src/renderer/src/postgres-agents";
import { setServed } from "../src/renderer/src/served";
import type { sendMessage, State } from "../src/renderer/src/store";
import { FILES_CHOSEN, FILES_OTHER_AGENTS } from "../src/shared/agent-files";
import { toAgent } from "../src/shared/agents";
import { L, locale } from "../src/shared/lang";
import type {
  Agent,
  Artifact,
  Conversation,
  Message,
} from "../src/shared/types";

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

// What the server answers here: who has a computer, and what it says of a
// message, once it is let to.
const server: { computers: string[]; says: object } = {
  computers: [],
  says: { result: null },
};
const port = {
  onmessage: (_message: { data: object }): void => {},
  postMessage: ({ id, method }: { id: number; method: string }): void => {
    const said: Record<string, object> = {
      agentsWithComputer: { result: server.computers },
      sendMessage: server.says,
    };
    queueMicrotask(() => {
      port.onmessage({ data: { id, ...(said[method] ?? { error: "None" }) } });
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

const kindOf = (name: string): Artifact["kind"] => {
  if (name.endsWith(".png")) {
    return "image";
  }
  return name.endsWith(".pdf") ? "pdf" : "file";
};
let serial = 0;
const message = (
  author: Message["author"],
  names: string[],
  more: Partial<Message> = {}
): Message => {
  serial += 1;
  const id = `m${serial}`;
  return {
    at: AT + serial,
    attachments: names.map((name) => ({
      agentId: "",
      conversationId: "dm1",
      createdAt: AT,
      id: `${id}-${name}`,
      kind: kindOf(name),
      messageId: id,
      name,
      size: 10,
      source: "",
      title: name,
    })),
    author,
    conversationId: "dm1",
    id,
    text: "",
    ...more,
  };
};
const ana = { id: "ana", kind: "person" } as const;
const bia = { id: "bia", kind: "person" } as const;

let root: Root;
const render = async (
  conversationId: string,
  threadId?: string
): Promise<void> => {
  const members = conversationId === "dm1" ? [lia] : [];
  await act(async () => {
    root.render(
      <Composer
        conversationId={conversationId}
        members={members}
        placeholder="Message"
        {...(threadId === undefined ? {} : { threadId })}
      />
    );
    await Promise.resolve();
  });
};
const shows = (messages: Message[], conversationId = "dm1"): void => {
  fake = { ...fake, messages: { [conversationId]: messages } };
};

beforeEach(() => {
  fake = {
    ...getState(),
    agents: [lia, rex],
    conversations: [
      conversation("dm1", "dm", ["a1"]),
      conversation("ch1", "channel", []),
    ],
    messages: {},
    people: [
      { about: "", id: "ana", name: "Ana", role: "member" },
      { about: "", id: "bia", name: "Bia", role: "member" },
    ],
    ready: true,
    you: "ana",
  };
  sent.length = 0;
  Object.assign(server, { computers: [], says: { result: null } });
  setServed({
    postgres: { methods: ["snapshot", "sendMessage", "agentsWithComputer"] },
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
  for (const id of ["dm1", "ch1", "t1"]) {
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
  ...document.querySelectorAll<HTMLInputElement>('[name="chosenFiles"]'),
];
const lines = (): (string | null)[] =>
  [...document.querySelectorAll(".composer__pick")].map(
    (line) => line.textContent
  );
// What it says while it is closed.
const picked = (): string | undefined =>
  document.querySelector('[data-hint="chosen-files"]')?.textContent ??
  undefined;
const spoken = (): string | undefined =>
  document.querySelector('.composer__bar [role="status"]')?.textContent ??
  undefined;
const refused = (): string | undefined =>
  document.querySelector(".composer__refusal")?.textContent ?? undefined;
const search = (): HTMLInputElement | null =>
  document.querySelector('[name="searchWeb"]');
// One line of the list: the file, who sent it and when.
const line = (name: string, who: string): unknown =>
  expect.stringMatching(new RegExp(`^${name}.*${who}.*:32`, "u"));
const press = async (at: Element | null): Promise<void> => {
  await act(async () => {
    at?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const ticks = async (i: number, on = true): Promise<void> => {
  const box = boxes()[i];
  if (box === undefined) {
    throw new Error("No such file");
  }
  box.checked = on;
  await press(box);
};
const chooses = async (...at: number[]): Promise<void> => {
  await press(button());
  for (const i of at) {
    // oxlint-disable-next-line no-await-in-loop -- one click after the other
    await ticks(i);
  }
  await press(button());
};
const types = async (id: string, text: string): Promise<void> => {
  await act(async () => {
    draftFor(id).setText(text);
    await Promise.resolve();
  });
};
const submits = async (id: string): Promise<void> => {
  const before = sent.length;
  await press(document.querySelector(".composer__send"));
  await act(async () => {
    await expect.poll(() => sent.length).toBe(before + 1);
    await expect.poll(() => draftFor(id).read().sending).toBeFalsy();
  });
};
// The files that went, and to whom.
const went = (i = 0): { files?: readonly string[]; to?: readonly string[] } => {
  const { files, to } = sent[i]?.[11] ?? {};
  return { ...(files && { files }), ...(to && { to }) };
};

describe("letting an agent open files of the conversation", () => {
  it("offers an earlier ZIP only from a person and explains the content before selection", async () => {
    shows([
      message(ana, ["bundle.zip"]),
      message({ id: "a1", kind: "agent" }, ["reply.zip"]),
    ]);
    await render("dm1");
    await types("dm1", "Read it");
    await press(button());
    expect(lines()).toHaveLength(1);
    await ticks(0);
    expect(list()?.textContent).toContain(L("ui.postgresAgents.shareZipHint"));
    await submits("dm1");
    expect(sent[0]?.[11]?.zip).toBeTruthy();
  });

  it("lists those anyone sent there, newest first, and chooses none", async () => {
    shows([
      message(ana, ["old.pdf"]),
      message(bia, ["plan.png", "notes.docx"]),
      message({ id: "a1", kind: "agent" }, ["made.csv"]),
      message(ana, ["bundle.bin"]),
      message(bia, ["inside.pdf"], { threadId: "m1" }),
      message(ana, []),
    ]);
    await render("dm1");
    expect(button()?.getAttribute("aria-expanded")).toBe("false");
    expect(button()?.textContent).toContain(L("ui.conversationFiles.open"));
    expect(list()).toBeNull();
    expect(picked()).toBeUndefined();

    await press(button());
    expect(button()?.getAttribute("aria-expanded")).toBe("true");
    expect(button()?.getAttribute("aria-controls")).toBe(list()?.id);
    expect(lines()).toStrictEqual([
      line("made.csv", "Lia"),
      line("plan.png", "Bia"),
      line("notes.docx", "Bia"),
      line("old.pdf", L("ui.conversationFiles.mine", { time: "" })),
    ]);
    expect(boxes().map((box) => box.checked)).not.toContain(true);
    // It says who gets them, and what the AI service does.
    expect(list()?.querySelector("legend")?.textContent).toBe(
      L("ui.conversationFiles.legend", { name: "Lia" })
    );
    const described = list()?.getAttribute("aria-describedby") ?? "";
    expect(
      document.querySelector(`[id="${described}"]`)?.textContent
    ).toContain(L("ui.postgresAgents.shareReadFilesHint"));
  });

  it("isn't there without a file, an agent that answers or a call", async () => {
    await render("dm1");
    expect(button()).toBeNull();
    shows([message(ana, ["bundle.bin"])]);
    await render("dm1");
    expect(button()).toBeNull();

    shows([message(ana, ["old.pdf"])], "ch1");
    await render("ch1");
    expect(button()).toBeNull();
    await types("ch1", "@lia look");
    expect(button()).not.toBeNull();
    await types("ch1", "@nobody look");
    expect(button()).toBeNull();

    setAgentAccess({ manage: false, service: "unavailable" });
    shows([message(ana, ["old.pdf"])]);
    await render("dm1");
    expect(button()).toBeNull();
  });

  it("offers any file while every agent it calls has a computer", async () => {
    server.computers = ["a1"];
    shows([message(ana, ["bundle.bin"])], "ch1");
    await render("ch1");
    await types("ch1", "@lia look");
    await press(button());
    expect(lines()).toHaveLength(1);
    expect(list()?.textContent).toContain(
      L("ui.postgresAgents.shareAllFilesHint")
    );
    await types("ch1", "@lia @rex look");
    expect(button()).toBeNull();
  });

  it("sends the ones chosen, for that message alone", async () => {
    shows([message(ana, ["old.pdf"]), message(bia, ["plan.png"])]);
    await render("dm1");
    await types("dm1", "Compare them");
    await submits("dm1");
    expect(went()).toStrictEqual({});

    await types("dm1", "And now?");
    await chooses(0, 1);
    const both = new Intl.ListFormat(locale(), { type: "conjunction" }).format([
      "plan.png",
      "old.pdf",
    ]);
    expect(picked()).toBe(
      `${L("ui.conversationFiles.picked", { files: both, name: "Lia" })} ${L("ui.postgresAgents.shareReadFilesHint")}`
    );
    // Unticked again, it stays.
    await press(button());
    await ticks(1, false);
    await submits("dm1");
    expect(went(1)).toStrictEqual({
      files: [expect.stringContaining("plan.png")],
      to: ["a1"],
    });
    expect(sent[1]?.[11]?.there).toStrictEqual([]);
    expect(boxes().map((box) => box.checked)).toStrictEqual([false, false]);
    await types("dm1", "And this?");
    await submits("dm1");
    expect(went(2)).toStrictEqual({});
  });

  it("shows only the files of the thread and of the message that started it, in a thread", async () => {
    shows([
      message(ana, ["start.pdf"], { id: "t1" }),
      message(ana, ["beside.pdf"]),
      message(bia, ["inside.pdf"], { threadId: "t1" }),
    ]);
    await render("dm1", "t1");
    await press(button());
    expect(lines()).toStrictEqual([
      expect.stringMatching(/^inside\.pdf/u),
      expect.stringMatching(/^start\.pdf/u),
    ]);
  });

  it("says that older messages have more only while there are some", async () => {
    const all = [message(ana, ["old.pdf"])];
    shows(all);
    await render("dm1");
    await press(button());
    expect(list()?.textContent).not.toContain(L("ui.conversationFiles.older"));
    fake = { ...fake, history: { dm1: AT } };
    await render("dm1");
    expect(list()?.textContent).toContain(L("ui.conversationFiles.older"));
  });

  it("goes once the message calls another agent", async () => {
    shows([message(ana, ["old.pdf"])], "ch1");
    await render("ch1");
    await types("ch1", "@lia look");
    await chooses(0);
    await types("ch1", "@lia look at this");
    expect(picked()).toContain("old.pdf");
    await types("ch1", "@lia @rex look at this");
    expect(picked()).toBeUndefined();
    await types("ch1", "@lia look at this");
    expect(picked()).toBeUndefined();
    await submits("ch1");
    expect(went()).toStrictEqual({});
  });

  it("goes in another conversation", async () => {
    const both = {
      ch1: [message(ana, ["old.pdf"])],
      dm1: [message(ana, ["old.pdf"])],
    };
    fake = { ...fake, messages: both };
    await render("dm1");
    await chooses(0);
    await render("ch1");
    await types("ch1", "@lia look");
    expect(picked()).toBeUndefined();
    await render("dm1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe("");
  });

  it("goes, and says so, once a chosen file is gone or an agent got a computer", async () => {
    const [first, second] = [message(ana, ["a.pdf"]), message(bia, ["b.pdf"])];
    shows([first, second]);
    await render("dm1");
    expect(spoken()).toBe("");
    await chooses(0, 1);
    // Its message was deleted.
    shows([first]);
    await render("dm1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe(L("ui.conversationFiles.cleared"));
    await chooses(0);
    expect(spoken()).toBe("");
    // One nobody chose may go.
    shows([first]);
    await render("dm1");
    expect(picked()).toContain("a.pdf");

    server.computers = ["a1"];
    fake = { ...fake, computersRev: 1 };
    await render("dm1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe(L("ui.conversationFiles.cleared"));
  });

  it("goes once only one of the agents it calls got a computer", async () => {
    shows([message(ana, ["a.pdf"])], "ch1");
    await render("ch1");
    await types("ch1", "@lia @rex look");
    await chooses(0);
    expect(picked()).toContain("a.pdf");
    server.computers = ["a1"];
    fake = { ...fake, computersRev: 1 };
    await render("ch1");
    expect(picked()).toBeUndefined();
    expect(spoken()).toBe(L("ui.conversationFiles.cleared"));
    // Then the other one instead: as many of them, and not the same.
    await chooses(0);
    server.computers = ["a2"];
    fake = { ...fake, computersRev: 2 };
    await render("ch1");
    expect(picked()).toBeUndefined();
    await chooses(0);
    await submits("ch1");
    expect(sent[0]?.[11]).toMatchObject({ there: ["a2"], to: ["a1", "a2"] });
  });

  it("goes as the list has it, whatever the order of the clicks", async () => {
    shows([message(ana, ["a.pdf"]), message(bia, ["b.pdf"])]);
    await render("dm1");
    await types("dm1", "Compare them");
    await chooses(1, 0);
    await submits("dm1");
    await types("dm1", "Compare them");
    await chooses(0, 1);
    await submits("dm1");
    expect(went(0).files).toHaveLength(2);
    expect(went(1).files).toStrictEqual(went(0).files);
  });

  it("says by the choice why the server refused it, and keeps the words and the choice", async () => {
    server.says = { code: FILES_CHOSEN, error: "Someone can't open it." };
    shows([message(ana, ["old.pdf"])]);
    await render("dm1");
    await types("dm1", "What does it say?");
    await chooses(0);
    await submits("dm1");
    expect(refused()).toBe("Someone can't open it.");
    expect(spoken()).toBe("Someone can't open it.");
    expect(getState().toasts.map((t) => t.text)).not.toContain(
      "Someone can't open it."
    );
    expect(draftFor("dm1").read().text).toBe("What does it say?");
    expect(picked()).toContain("old.pdf");
    // The same, asked again, is the same send.
    await submits("dm1");
    expect(sent[1]?.[7]).toBe(sent[0]?.[7]);
    // Without it, it is another.
    await press(button());
    await ticks(0, false);
    expect(refused()).toBeUndefined();
    server.says = { result: null };
    await submits("dm1");
    expect(went(2)).toStrictEqual({});
    expect(sent[2]?.[7]).not.toBe(sent[0]?.[7]);
  });

  it("asks for a new choice when the server says it calls another agent", async () => {
    server.says = { code: FILES_OTHER_AGENTS, error: "It calls others." };
    shows([message(ana, ["old.pdf"])]);
    await render("dm1");
    await types("dm1", "What does it say?");
    await chooses(0);
    await submits("dm1");
    expect(refused()).toBe("It calls others.");
    expect(picked()).toBeUndefined();
    expect(draftFor("dm1").read().text).toBe("What does it say?");
  });

  it("closes with Escape, and gives the focus back", async () => {
    shows([message(ana, ["old.pdf"])]);
    await render("dm1");
    await press(button());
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
    // What is open behind it stays.
    expect(stopped).toHaveBeenCalledOnce();
  });

  it("can't be sent with a web search", async () => {
    const searches = agent("a1", "Lia", { web: true, webSearch: true });
    fake = { ...fake, agents: [searches, rex] };
    shows([message(ana, ["old.pdf"])], "ch1");
    await render("ch1");
    await types("ch1", "@lia look");
    const box = search();
    if (box === null) {
      throw new Error("No search");
    }
    box.checked = true;
    await press(box);
    expect(search()?.checked).toBeTruthy();
    await chooses(0);
    expect(search()?.disabled).toBeTruthy();
    expect(search()?.checked).toBeFalsy();
    await submits("ch1");
    expect(sent[0]?.[10]).toBeFalsy();
    expect(went().files).toHaveLength(1);
  });
});
