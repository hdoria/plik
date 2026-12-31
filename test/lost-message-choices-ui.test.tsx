// What a page's reload takes of the choices that hold for one message alone, on PostgreSQL
// (src/renderer/src/message-choices.ts): files of the conversation, the web search and the person's own Documents. None
// comes back, so the field says which ones to tick again, and only of those that were ticked as the page went. In a
// browser that reloads: test/lost-attachments-browser.test.ts.
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KeptDraft } from "../src/renderer/src/components/Attachments";
import { draftFor } from "../src/renderer/src/composer-drafts";
import { setAgentAccess } from "../src/renderer/src/postgres-agents";
import { setServed } from "../src/renderer/src/served";
import type { sendMessage, State } from "../src/renderer/src/store";
import { toAgent } from "../src/shared/agents";
import { setLang } from "../src/shared/lang";
import type { Agent, Conversation, Message } from "../src/shared/types";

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
Object.assign(window, { tucano: {} });

let fake: State;
type Sent = Parameters<typeof sendMessage>;
const { server } = vi.hoisted(() => ({
  server: { goes: true, sent: [] as Sent[] },
}));
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    getState: () => fake,
    sendMessage: async (...args: Sent) => {
      server.sent.push(args);
      return await Promise.resolve(server.goes);
    },
    useStore: <T,>(select: (s: State) => T): T => select(fake),
    voiceStatus: async () => await new Promise<never>(() => {}),
  };
});
const { createRoot } = await import("react-dom/client");
const { Composer } =
  await import("../src/renderer/src/components/Conversation");
const { getState } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");

const agent = (id: string, name: string): Agent =>
  toAgent(
    {
      createdAt: 1,
      handle: name.toLowerCase(),
      id,
      instructions: "",
      name,
      updatedAt: 1,
      web: true,
      webSearch: true,
      wiki: "none",
    },
    false
  );
const lia = agent("a1", "Lia");
const rex = agent("a2", "Rex");
const conversation = (
  id: string,
  kind: Conversation["kind"],
  members: string[]
): Conversation => ({ createdAt: 1, id, kind, members, name: id, unread: 0 });
const CONTRACT = "contract-of-the-shop.pdf";
const withFile = (conversationId: string): Message => ({
  at: 1,
  attachments: [
    {
      agentId: "",
      conversationId,
      createdAt: 1,
      id: `file-${conversationId}`,
      kind: "pdf",
      messageId: `m-${conversationId}`,
      name: CONTRACT,
      size: 10,
      source: "",
      title: CONTRACT,
    },
  ],
  author: { id: "bia", kind: "person" },
  conversationId,
  id: `m-${conversationId}`,
  text: "",
});
const PDF = { data: "JVBERi0=", mime: "", name: "invoice.pdf", url: "" };

let root: Root;
const fieldOf = (conversationId: string, threadId?: string): ReactNode => (
  <Composer
    conversationId={conversationId}
    members={conversationId === "ch1" ? [] : [lia]}
    placeholder="Message"
    {...(threadId === undefined ? {} : { threadId })}
  />
);
const render = async (
  conversationId = "dm1",
  threadId?: string
): Promise<void> => {
  await act(async () => {
    root.render(fieldOf(conversationId, threadId));
    await Promise.resolve();
  });
};
const start = (): void => {
  const at = document.querySelector("#root");
  if (at === null) {
    throw new Error("No root");
  }
  root = createRoot(at);
};
const leave = async (): Promise<void> => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
};
const write = async (
  text: string,
  key = "dm1",
  items: (typeof PDF)[] = []
): Promise<void> => {
  await act(async () => {
    draftFor(key).setText(text);
    if (items.length > 0) {
      draftFor(key).setItems(items);
    }
    await Promise.resolve();
  });
};
const press = async (selector: string): Promise<void> => {
  await act(async () => {
    const at = document.querySelector(selector);
    if (at === null) {
      throw new Error(`Nothing to press: ${selector}`);
    }
    at.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const tick = async (name: string, on = true): Promise<void> => {
  const list = ".composer__files > button";
  if (name === "chosenFiles") {
    await press(list);
  }
  await act(async () => {
    const box = document.querySelector<HTMLInputElement>(`[name="${name}"]`);
    if (box === null) {
      throw new Error(`Not offered: ${name}`);
    }
    box.checked = on;
    box.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  if (name === "chosenFiles") {
    await press(list);
  }
};
const send = async (): Promise<void> => {
  await press(".composer__send");
  await act(async () => {
    await expect.poll(() => draftFor("dm1").read().sending).toBe(false);
  });
};
// What is ticked now, the files of the conversation too, which it says closed.
const ticked = (): (string | null)[] => [
  ...[...document.querySelectorAll<HTMLInputElement>(".composer__bar input")]
    .filter((box) => box.checked)
    .map((box) => box.getAttribute("name")),
  ...[...document.querySelectorAll('[data-hint="chosen-files"]')].map(
    () => "chosenFiles"
  ),
];
// What the page keeps of the field as it goes, given back to it in a page that starts over.
const reload = async (): Promise<KeptDraft> => {
  const kept = draftFor("dm1").kept();
  await leave();
  draftFor("dm1").setItems([]);
  draftFor("dm1").restore(kept);
  start();
  await render();
  return kept;
};
const notice = (): string | undefined =>
  document.querySelector(".composer__lost [role=status]")?.textContent ??
  undefined;
// The words come a moment after the place they are in.
const said = async (): Promise<string | undefined> => {
  await act(async () => {
    await delay(150);
  });
  return notice();
};

const FILES = "Files of this conversation";
const DOCS = "Read text from my personal documents for this request only";
const SEARCH = "Search the web";
const named = (...options: string[]): string =>
  options.map((option) => `“${option}”`).join(" and ");
const lost = (...options: string[]): string =>
  `The page reloaded and what you had ticked for this message wasn't kept: ${named(...options)}. It only counts if you tick it again.`;
const ATTACHMENT =
  "The page reloaded and your attachment wasn't kept. Attach it again to send it.";
const lostToo = (option: string): string =>
  `${ATTACHMENT} What you had ticked for this message wasn't kept either: ${named(option)}. It only counts if you tick it again.`;
const EACH = [
  { box: "chosenFiles", kind: "files", option: FILES },
  { box: "sharePersonalDocs", kind: "personalDocs", option: DOCS },
  { box: "searchWeb", kind: "searchWeb", option: SEARCH },
];
const TEXT = "Compare the contracts";
// sendMessage(conversationId, text, images, threadId, files, mode, steerTo, clientId, shareFiles, docs, searchWeb, chosen)
const idIn = (args: Sent): unknown => args[7];
const choicesIn = (args: Sent): string[] => [
  ...(args[11] === undefined ? [] : ["files"]),
  ...(args[9] === true ? ["personalDocs"] : []),
  ...(args[10] === true ? ["searchWeb"] : []),
];

beforeEach(async () => {
  setLang("en");
  fake = {
    ...getState(),
    agents: [lia, rex],
    conversations: [
      conversation("dm1", "dm", ["a1"]),
      conversation("dm2", "dm", ["a1"]),
      conversation("ch1", "channel", []),
    ],
    messages: { ch1: [withFile("ch1")], dm1: [withFile("dm1")] },
    people: [
      { about: "", id: "ana", name: "Ana", role: "member" },
      { about: "", id: "bia", name: "Bia", role: "member" },
    ],
    ready: true,
    you: "ana",
  };
  Object.assign(server, { goes: true, sent: [] });
  setServed({ postgres: { methods: ["snapshot", "sendMessage", "docs"] } });
  setAgentAccess({ manage: false, service: "available" });
  start();
  await write(TEXT);
  await render();
});
afterEach(async () => {
  await leave();
  for (const id of ["dm1", "dm2", "ch1", "t1", "t2"]) {
    draftFor(id).setItems([]);
    draftFor(id).restore({ text: "" });
  }
  setServed({});
  setAgentAccess(undefined);
});

describe("a choice for one message that a reload took", () => {
  it.each(EACH)(
    "is told, and isn't ticked again: $option",
    async ({ box, option }) => {
      await tick(box);
      expect(ticked()).toStrictEqual([box]);
      await reload();
      await expect(said()).resolves.toBe(lost(option));
      expect(ticked()).toStrictEqual([]);
      expect(draftFor("dm1").read().text).toBe(TEXT);
    }
  );

  it.each(EACH)("is kept as its kind alone: $kind", async ({ box, kind }) => {
    await tick(box);
    const kept = draftFor("dm1").kept();
    expect(kept).toStrictEqual({ lostChoices: [kind], text: TEXT });
    expect(JSON.stringify(kept)).not.toContain(CONTRACT);
  });

  it("is told where nothing was written", async () => {
    await write("");
    await tick("searchWeb");
    await reload();
    await expect(said()).resolves.toBe(lost(SEARCH));
  });

  it("is told with another one, in one sentence", async () => {
    await tick("chosenFiles");
    await tick("sharePersonalDocs");
    await reload();
    await expect(said()).resolves.toBe(lost(FILES, DOCS));
  });

  it("is told with the attachments, in the same place", async () => {
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await reload();
    await expect(said()).resolves.toBe(lostToo(DOCS));
    expect(document.querySelectorAll(".composer__lost")).toHaveLength(1);
  });

  it("is still told after another reload, until something is done", async () => {
    await tick("searchWeb");
    await reload();
    await reload();
    await expect(said()).resolves.toBe(lost(SEARCH));
    await press(".composer__lost button");
    await expect(said()).resolves.toBeUndefined();
    await reload();
    await expect(said()).resolves.toBeUndefined();
  });

  it.each(EACH)(
    "is told of a send that got no answer, and goes with no other until ticked again: $option",
    async ({ box, kind, option }) => {
      server.goes = false;
      await tick(box);
      await send();
      await reload();
      await expect(said()).resolves.toBe(lost(option));
      await send();
      await tick(box);
      await send();
      expect(server.sent.map(choicesIn)).toStrictEqual([[kind], [], [kind]]);
      expect(new Set(server.sent.map(idIn)).size).toBe(3);
    }
  );

  it.each(EACH)(
    "makes no other send of the same one asked again: $option",
    async ({ box, kind, option }) => {
      server.goes = false;
      await tick(box);
      await send();
      await reload();
      await expect(said()).resolves.toBe(lost(option));
      expect(ticked()).toStrictEqual([]);
      await tick(box);
      await send();
      expect(server.sent.map(choicesIn)).toStrictEqual([[kind], [kind]]);
      expect(new Set(server.sent.map(idIn)).size).toBe(1);
    }
  );
});

// Whatever took the leave back, the box is off by now, and nothing goes with it but what is ticked again.
const askWithDocs = async (): Promise<void> => {
  expect(ticked()).toStrictEqual([]);
  await tick("sharePersonalDocs");
  await send();
  expect(server.sent.map(choicesIn)).toStrictEqual(
    server.sent.map(() => ["personalDocs"])
  );
};

// A send whose files are still being read as something else is done in the field: it hasn't gone by then.
const sendMeanwhile = async (doing: () => Promise<void>): Promise<void> => {
  const gone = server.sent.length;
  const files = new EventTarget();
  const { subtle } = crypto;
  const digest = subtle.digest.bind(subtle);
  const reading = vi
    .spyOn(subtle, "digest")
    .mockImplementationOnce(async (...args) => {
      await once(files, "read");
      return await digest(...args);
    });
  await press(".composer__send");
  expect(reading).toHaveBeenCalledOnce();
  await doing();
  expect(server.sent).toHaveLength(gone);
  files.dispatchEvent(new Event("read"));
  await act(async () => {
    await expect.poll(() => draftFor("dm1").read().sending).toBe(false);
  });
  reading.mockRestore();
};

// The leave to read them goes away by itself when the page, the place, the words or the attachments change. Given
// again to the request that got no answer, it is that same request. Taken back by hand, it is another one.
describe("a send with the personal Documents that got no answer", () => {
  beforeEach(async () => {
    server.goes = false;
    await tick("sharePersonalDocs");
    await send();
  });

  it("is another one once unticked and ticked again after a reload", async () => {
    await reload();
    await tick("sharePersonalDocs");
    await tick("sharePersonalDocs", false);
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(2);
  });

  it("is the same one after going to another conversation and back", async () => {
    await render("dm2");
    expect(ticked()).toStrictEqual([]);
    await render();
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
  });

  it("is the same one after leaving the conversations and coming back", async () => {
    await leave();
    start();
    await render();
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
  });

  it("is the same one with the words as they were, and another with others", async () => {
    await write("Compare the contracts of May");
    await write(TEXT);
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
    await write("Compare the contracts of May");
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(2);
  });

  it("is another one once it went, with the same words and the same choice", async () => {
    await reload();
    server.goes = true;
    await askWithDocs();
    expect(draftFor("dm1").read().text).toBe("");
    await write(TEXT);
    await askWithDocs();
    const [lostOne, went, next] = server.sent.map(idIn);
    expect(went).toBe(lostOne);
    expect(next).not.toBe(went);
  });
});

describe("a send with the personal Documents and files that got no answer", () => {
  it("is the same one with the same files attached after the tick, and another with others", async () => {
    server.goes = false;
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await send();
    await reload();
    await tick("sharePersonalDocs");
    // Attaching takes the leave back: it was for the message without the file.
    await write(TEXT, "dm1", [{ ...PDF }]);
    await askWithDocs();
    await write(TEXT, "dm1", [{ ...PDF, data: "JVBERi0x" }]);
    await askWithDocs();
    const [lostOne, same, other] = server.sent.map(idIn);
    expect(same).toBe(lostOne);
    expect(other).not.toBe(same);
  });

  it("is another one when it was unticked as its files were still being read", async () => {
    server.goes = false;
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await sendMeanwhile(async () => {
      await tick("sharePersonalDocs", false);
    });
    await askWithDocs();
    expect(new Set(server.sent.map(idIn)).size).toBe(2);
  });

  describe("unticked that way after a plain send that got no answer", () => {
    beforeEach(async () => {
      server.goes = false;
      await write(TEXT, "dm1", [PDF]);
      await send();
      await tick("sharePersonalDocs");
      await sendMeanwhile(async () => {
        await tick("sharePersonalDocs", false);
      });
    });

    it("is another one ticked again", async () => {
      expect(ticked()).toStrictEqual([]);
      await tick("sharePersonalDocs");
      await send();
      expect(server.sent.map(choicesIn)).toStrictEqual([
        [],
        ["personalDocs"],
        ["personalDocs"],
      ]);
      expect(new Set(server.sent.map(idIn)).size).toBe(3);
    });

    it("is another one without them", async () => {
      expect(ticked()).toStrictEqual([]);
      await send();
      expect(server.sent.map(choicesIn)).toStrictEqual([
        [],
        ["personalDocs"],
        [],
      ]);
      expect(new Set(server.sent.map(idIn)).size).toBe(3);
    });
  });
});

const thinkBetter = async (): Promise<void> => {
  await tick("sharePersonalDocs");
  expect(ticked()).toStrictEqual(["sharePersonalDocs"]);
  await tick("sharePersonalDocs", false);
  expect(ticked()).toStrictEqual([]);
};

// It carried no leave, so there was nothing to take back: ticking the personal Documents and thinking better of it
// leaves the same request.
describe("a plain send that got no answer", () => {
  beforeEach(() => {
    server.goes = false;
  });

  it("is the same one once the personal Documents were ticked and unticked", async () => {
    await send();
    await thinkBetter();
    await send();
    expect(server.sent.map(choicesIn)).toStrictEqual([[], []]);
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
  });

  it("is the same one that way after a reload", async () => {
    await send();
    await reload();
    await thinkBetter();
    await send();
    expect(server.sent.map(choicesIn)).toStrictEqual([[], []]);
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
  });

  it("is the same one that way as its files were still being read", async () => {
    await write(TEXT, "dm1", [PDF]);
    await sendMeanwhile(thinkBetter);
    await send();
    expect(server.sent.map(choicesIn)).toStrictEqual([[], []]);
    expect(new Set(server.sent.map(idIn)).size).toBe(1);
  });

  it("is the same one that way after another that went with them", async () => {
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await send();
    // Other words, and the first ones again: the box is off, and nobody unticked it.
    await write("Compare the contracts of May");
    await write(TEXT);
    await sendMeanwhile(thinkBetter);
    await send();
    expect(server.sent.map(choicesIn)).toStrictEqual([
      ["personalDocs"],
      [],
      [],
    ]);
    const [withThem, plain, again] = server.sent.map(idIn);
    expect(plain).not.toBe(withThem);
    expect(again).toBe(plain);
  });

  it("is another one with the personal Documents, and another without them after that", async () => {
    await send();
    await tick("sharePersonalDocs");
    await send();
    await tick("sharePersonalDocs", false);
    await send();
    expect(server.sent.map(choicesIn)).toStrictEqual([
      [],
      ["personalDocs"],
      [],
    ]);
    expect(new Set(server.sent.map(idIn)).size).toBe(3);
  });
});

describe("a choice that wasn't there as the page went", () => {
  it("isn't told when nobody made one", async () => {
    await expect(reload()).resolves.toStrictEqual({ text: TEXT });
    expect(document.querySelector(".composer__lost")).toBeNull();
  });

  it.each(EACH)("isn't told once unticked: $option", async ({ box }) => {
    await tick(box);
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    await tick(box, false);
    await expect(reload()).resolves.toStrictEqual({ text: TEXT });
    expect(document.querySelector(".composer__lost")).toBeNull();
  });

  it.each(EACH)("isn't told once it went by itself: $option", async (one) => {
    await tick(one.box);
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    setAgentAccess({ manage: false, service: "unavailable" });
    await render();
    expect(draftFor("dm1").kept()).toStrictEqual({ text: TEXT });
  });

  it("isn't told of a file that was deleted", async () => {
    await tick("chosenFiles");
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    fake = { ...fake, messages: {} };
    await render();
    expect(draftFor("dm1").kept()).toStrictEqual({ text: TEXT });
  });

  it("isn't told of the Documents once other words were written", async () => {
    await tick("sharePersonalDocs");
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    await write("Compare the contracts of May");
    expect(draftFor("dm1").kept()).toStrictEqual({
      text: "Compare the contracts of May",
    });
  });

  it("isn't told of a search that files took the place of", async () => {
    await tick("searchWeb");
    await tick("chosenFiles");
    expect(draftFor("dm1").kept()).toMatchObject({ lostChoices: ["files"] });
  });

  it("isn't told once the message calls another agent", async () => {
    await write("@lia compare the contracts", "ch1");
    await render("ch1");
    await tick("chosenFiles");
    expect(draftFor("ch1").kept()).toMatchObject({ lostChoices: ["files"] });
    await write("@rex compare the contracts", "ch1");
    expect(draftFor("ch1").kept()).toStrictEqual({
      text: "@rex compare the contracts",
    });
  });

  it("isn't told of a search once the message went, not even as the answer comes", async () => {
    await tick("searchWeb");
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    const kept: KeptDraft[] = [];
    const stop = draftFor("dm1").subscribe(() => {
      if (draftFor("dm1").read().text === "") {
        kept.push(draftFor("dm1").kept());
      }
    });
    await send();
    stop();
    kept.push(draftFor("dm1").kept());
    expect(kept.length).toBeGreaterThan(1);
    expect(new Set(kept.map((one) => JSON.stringify(one)))).toStrictEqual(
      new Set(['{"text":""}'])
    );
  });

  it("isn't told in the next conversation or thread they open, nor once they left", async () => {
    await tick("searchWeb");
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    await render("dm2");
    expect(draftFor("dm1").kept()).toStrictEqual({ text: TEXT });
    expect(draftFor("dm2").kept()).toStrictEqual({ text: "" });
    await render("dm1", "t1");
    await tick("searchWeb");
    await render("dm1", "t2");
    expect(draftFor("t1").kept()).toStrictEqual({ text: "" });
    expect(draftFor("t2").kept()).toStrictEqual({ text: "" });
    await tick("searchWeb");
    await leave();
    start();
    expect(draftFor("t2").kept()).toStrictEqual({ text: "" });
  });

  it("isn't told in a thread open beside its conversation", async () => {
    await act(async () => {
      root.render(
        <>
          <div>{fieldOf("dm1")}</div>
          <div>{fieldOf("dm1", "t1")}</div>
        </>
      );
      await Promise.resolve();
    });
    await tick("searchWeb");
    expect(draftFor("dm1").kept()).toHaveProperty("lostChoices");
    expect(draftFor("t1").kept()).toStrictEqual({ text: "" });
  });
});

describe("the notice of a choice that a reload took", () => {
  it.each(EACH)("goes once it is ticked again: $option", async (one) => {
    await tick(one.box);
    await reload();
    await expect(said()).resolves.toBe(lost(one.option));
    await tick(one.box);
    await expect(said()).resolves.toBeUndefined();
    await tick(one.box, false);
    await expect(said()).resolves.toBeUndefined();
  });

  it("goes on with the one that wasn't ticked again", async () => {
    await tick("chosenFiles");
    await tick("sharePersonalDocs");
    await reload();
    await tick("chosenFiles");
    await expect(said()).resolves.toBe(lost(DOCS));
    await tick("sharePersonalDocs");
    await expect(said()).resolves.toBeUndefined();
  });

  it("goes with files in place of the search, which never go together", async () => {
    await tick("searchWeb");
    await reload();
    await expect(said()).resolves.toBe(lost(SEARCH));
    await tick("chosenFiles");
    await expect(said()).resolves.toBeUndefined();
  });

  it("stays while the person writes, and goes with the words", async () => {
    await tick("searchWeb");
    await reload();
    await write("Compare the contracts of May");
    await expect(said()).resolves.toBe(lost(SEARCH));
    await write("");
    await expect(said()).resolves.toBeUndefined();
  });

  it("stays when only the files are attached again", async () => {
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await reload();
    await write(TEXT, "dm1", [PDF]);
    await expect(said()).resolves.toBe(lost(DOCS));
  });

  it("leaves the attachments' own when only the choice is made again", async () => {
    await write(TEXT, "dm1", [PDF]);
    await tick("sharePersonalDocs");
    await reload();
    await expect(said()).resolves.toBe(lostToo(DOCS));
    await tick("sharePersonalDocs");
    await expect(said()).resolves.toBe(ATTACHMENT);
  });

  it("goes with the message sent, and stays when it didn't go", async () => {
    await tick("searchWeb");
    await reload();
    server.goes = false;
    await send();
    await expect(said()).resolves.toBe(lost(SEARCH));
    server.goes = true;
    await send();
    await expect(said()).resolves.toBeUndefined();
  });
});
