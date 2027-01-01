// What someone wrote and did not send, when they close the page and come back (src/renderer/src/composer-drafts.ts over
// kept-drafts.ts): for whom, in which field and until when, with two windows, and with a send that got no answer. In a
// real browser, closed and opened again: test/kept-drafts-browser.test.ts. A page that only reloads:
// test/message-retry-identity.test.ts and test/lost-attachments.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MessageDraft } from "../src/renderer/src/components/Attachments";
import type { State } from "../src/renderer/src/store";
import { RECEIPT_RETENTION_MS } from "../src/shared/receipt-time";
import type { Message } from "../src/shared/types";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

// What the page's store says: who it is, what they read and what was said there.
const store = vi.hoisted(() => ({
  conversations: [] as { id: string }[],
  messages: {} as Record<string, Message[]>,
  ready: true,
  you: "ana",
}));
vi.mock(import("../src/renderer/src/store"), () => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what these modules read of it
  getState: () => store as unknown as State,
  messagesIn: (_state, id) => store.messages[id] ?? [],
}));
vi.mock(import("../src/renderer/src/components/ui"), () => ({
  Icon: () => null,
}));

// As the browser's: what is kept is a property of it, and what it does is not.
const newStorage = (): Record<string, string> => {
  const kept: Record<string, string> = {};
  const does = {
    getItem: (key: string) => kept[key] ?? null,
    removeItem: (key: string) => {
      Reflect.deleteProperty(kept, key);
    },
    setItem: (key: string, value: string) => {
      kept[key] = value;
    },
  };
  for (const [name, value] of Object.entries(does)) {
    Object.defineProperty(kept, name, { configurable: true, value });
  }
  return kept;
};
let browser = newStorage();
const inBrowser = (): string => JSON.stringify(browser);

interface Page {
  close: () => void;
  drafts: typeof import("../src/renderer/src/composer-drafts");
  field: (conversationId: string, threadId?: string) => MessageDraft;
  // What another window did reaches this one.
  hear: () => void;
  kept: typeof import("../src/renderer/src/kept-drafts");
  tab: Record<string, string>;
  text: (conversationId: string, threadId?: string) => string;
}

// The server's clock as the pages open, whatever this device's own says.
let serverNow: number | undefined;
// In the desktop app, the server that is open there: every one of them is at the same address.
let workspace: string | undefined;

// A page that opens: in a new tab, or in the one of a page that reloads.
const open = async (tab = newStorage()): Promise<Page> => {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", tab);
  const here = window;
  const [drafts, kept, clock, session] = await Promise.all([
    import("../src/renderer/src/composer-drafts"),
    import("../src/renderer/src/kept-drafts"),
    import("../src/renderer/src/server-clock"),
    import("../src/renderer/src/session"),
  ]);
  clock.setServerClock(serverNow);
  session.scopeSession(workspace, store.you);
  kept.openDrafts(store.you, store.conversations);
  drafts.shareDrafts();
  const field = (id: string, threadId = id): MessageDraft =>
    drafts.draftFor(threadId, id);
  return {
    close: () => {
      vi.stubGlobal("sessionStorage", tab);
      drafts.keepForReload();
    },
    drafts,
    field,
    hear: () => {
      here.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
    },
    kept,
    tab,
    text: (id, threadId) => field(id, threadId).read().text,
  };
};

// What a page that opens now has in a field, and the words of a send there that nobody can tell about.
const later = async (id: string, threadId?: string): Promise<string> => {
  const page = await open();
  return page.text(id, threadId);
};
const laterUnsure = async (): Promise<string | undefined> => {
  const page = await open();
  return page.field("general").read().unsure;
};

// Sends whose answers come as told, and the ids they went with.
const sends = (
  ...answers: ("gone" | "lost" | "refused")[]
): {
  deliver: Parameters<MessageDraft["send"]>[0];
  ids: string[];
} => {
  const ids: string[] = [];
  return {
    deliver: async (_text, _uploads, id, refused) => {
      ids.push(id);
      const answer = answers.shift() ?? "gone";
      if (answer === "refused") {
        refused();
      }
      return await Promise.resolve(answer === "gone");
    },
    ids,
  };
};

// A message sent from the channel of everyone, and the same pressed again: the ids they went with.
const asked = async (
  page: Page,
  ...answers: Parameters<typeof sends>
): Promise<string[]> => {
  page.field("general").setText("Fechamos amanhã");
  const { deliver, ids } = sends(...answers);
  await page.field("general").send(deliver);
  return ids;
};
const again = async (page: Page): Promise<string[]> => {
  const { deliver, ids } = sends();
  await page.field("general").send(deliver);
  return ids;
};

const picture = {
  data: "cGljdHVyZQ==",
  mime: "image/png",
  name: "receipt-of-may.png",
  url: "data:image/png;base64,cGljdHVyZQ==",
};

const no = (): never => {
  throw new DOMException("no", "SecurityError");
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  vi.setSystemTime(Date.UTC(2026, 0, 5, 12));
  serverNow = Date.now();
  workspace = undefined;
  browser = newStorage();
  vi.stubGlobal("localStorage", browser);
  vi.stubGlobal("location", { pathname: "/" });
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { hidden: false })
  );
  Object.assign(store, {
    conversations: [{ id: "general" }, { id: "lia" }],
    messages: {},
    ready: true,
    you: "ana",
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a message not sent, as its page is closed", () => {
  it("comes back in the conversation and the thread it was written in, and in no other", async () => {
    const page = await open();
    page.field("general").setText("for everyone");
    page.field("general", "root").setText("in the thread");
    page.close();

    const back = await open();
    expect(back.text("general")).toBe("for everyone");
    expect(back.text("general", "root")).toBe("in the thread");
    expect(back.text("general", "other")).toBe("");
    expect(back.text("lia")).toBe("");
  });

  it("comes back from a browser that was killed in the middle of it", async () => {
    const page = await open();
    page.field("general").setText("half a");
    page.field("general").setText("half a sentence");
    vi.advanceTimersByTime(400);
    await expect(later("general")).resolves.toBe("half a sentence");
  });

  it("is there though the browser goes at once, pasted or with files just chosen", async () => {
    const page = await open();
    page.field("general").setText("a page of it");
    page.field("general").setItems([picture]);
    page.field("lia").setText("to Lia");
    const back = await open();
    expect(back.text("general")).toBe("a page of it");
    expect(back.field("general").read().lost).toBe(1);
    expect(back.text("lia")).toBe("to Lia");
  });

  it("is written in the browser in pauses, and not with each letter", async () => {
    const page = await open();
    const write = vi.fn<(key: string, value: string) => void>();
    Object.defineProperty(browser, "setItem", { value: write });
    // Ten letters a second, for three seconds, and a last one.
    for (let n = 1; n <= 31; n += 1) {
      page.field("general").setText("a".repeat(n));
      vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(400);
    expect(write.mock.calls.length).toBeLessThanOrEqual(9);
    expect(write.mock.lastCall?.[1]).toContain(`"${"a".repeat(31)}"`);
  });

  it("is kept at once as its page is put away", async () => {
    const page = await open();
    page.field("general").setText("h");
    page.field("general").setText("half");
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await expect(later("general")).resolves.toBe("half");
  });

  it("goes at once when the person erases it, and doesn't come back", async () => {
    const page = await open();
    page.field("general").setText("never mind");
    expect(inBrowser()).toContain("never mind");
    page.field("general").setText("");
    expect(browser).toStrictEqual({});
    page.close();
    await expect(later("general")).resolves.toBe("");
  });

  it("says how many files and which choices went with it, and keeps nothing else of them", async () => {
    const page = await open();
    page.field("general").setText("the receipts");
    page.field("general").setItems([picture, { ...picture, name: "b.png" }]);
    page.field("general").setTicked(["searchWeb"]);
    page.close();
    expect(inBrowser()).not.toContain("receipt-of-may");
    expect(inBrowser()).not.toContain(picture.data);

    const back = await open();
    const { items, lost, lostChoices } = back.field("general").read();
    expect({ items, lost, lostChoices }).toStrictEqual({
      items: [],
      lost: 2,
      lostChoices: ["searchWeb"],
    });
  });

  it("goes after 30 days that nobody came back to it", async () => {
    const page = await open();
    page.field("general").setText("old");
    page.close();
    vi.advanceTimersByTime(29 * DAY);
    await expect(later("general")).resolves.toBe("old");
    vi.advanceTimersByTime(DAY);
    await expect(later("general")).resolves.toBe("");
    expect(browser).toStrictEqual({});
  });

  it("gives its place to the newer ones past a hundred", async () => {
    store.conversations = Array.from({ length: 101 }, (_, n) => ({
      id: `c${n}`,
    }));
    const page = await open();
    for (const { id } of store.conversations) {
      vi.advanceTimersByTime(1000);
      page.field(id).setText(`in ${id}`);
    }
    page.close();
    const back = await open();
    expect(back.text("c0")).toBe("");
    expect(back.text("c1")).toBe("in c1");
    expect(back.text("c100")).toBe("in c100");
    // The window that shows it doesn't take it for sent.
    page.hear();
    expect(page.text("c0")).toBe("in c0");
  });

  it("is nothing when something else is written there", async () => {
    const page = await open();
    const at = page.kept.keyOf("ana", { conversationId: "general" });
    for (const junk of [
      "",
      "{",
      "null",
      "7",
      '{"at":1}',
      '{"text":"no time"}',
    ]) {
      browser[at] = junk;
      expect(
        page.kept.readDraft("ana", { conversationId: "general" })
      ).toBeUndefined();
    }
    browser["popos.drafts.junk.draft"] = "{}";
    await expect(later("general")).resolves.toBe("");
    expect(browser).toStrictEqual({});
  });
});

describe("whose it is", () => {
  it("never shows it to another person who signs in, and takes it out", async () => {
    const page = await open();
    page.field("general").setText("Ana's words");
    page.close();
    store.you = "bia";
    const other = await open(page.tab);
    expect(browser).toStrictEqual({});
    expect(other.text("general")).toBe("");
    other.close();
    store.you = "ana";
    await expect(later("general")).resolves.toBe("");
  });

  it("is apart for another server in a folder of the same address", async () => {
    const page = await open();
    page.field("general").setText("for the first");
    page.close();
    vi.stubGlobal("location", { pathname: "/os/" });
    store.you = "bia";
    await expect(later("general")).resolves.toBe("");
    vi.stubGlobal("location", { pathname: "/" });
    store.you = "ana";
    await expect(later("general")).resolves.toBe("for the first");
    // Nobody opens that one again: the other takes it out in its time.
    vi.stubGlobal("location", { pathname: "/os/" });
    store.you = "bia";
    vi.advanceTimersByTime(30 * DAY);
    await open();
    expect(browser).toStrictEqual({});
  });

  it("is apart for each server that the desktop app opens", async () => {
    workspace = "first";
    const page = await open();
    page.field("general").setText("for the first");
    page.close();
    workspace = "second";
    const other = await open(page.tab);
    expect(other.text("general")).toBe("");
    other.field("general").setText("for the second");
    other.close();
    workspace = "first";
    await expect(later("general")).resolves.toBe("for the first");
    workspace = "second";
    await expect(later("general")).resolves.toBe("for the second");
  });

  it("goes with a conversation that the person lost while the page was closed", async () => {
    const page = await open();
    page.field("general").setText("in the channel");
    page.field("general", "root").setText("in its thread");
    page.field("lia").setText("to Lia");
    page.close();
    store.conversations = [{ id: "lia" }];
    const back = await open(page.tab);
    expect(Object.keys(browser)).toHaveLength(1);
    expect(back.text("lia")).toBe("to Lia");
    back.close();
    expect(inBrowser() + JSON.stringify(back.tab)).not.toContain("channel");
    expect(inBrowser() + JSON.stringify(back.tab)).not.toContain("thread");
  });

  it("goes with a conversation that they lose with the page open, and nothing writes it again", async () => {
    const page = await open();
    page.field("general").setText("in the channel");
    page.field("general", "root").setText("in its thread");
    page.field("lia").setText("to Lia");
    vi.advanceTimersByTime(400);
    page.field("general").setText("in the channel, still writing");
    // As store.ts does, and then says that it isn't there.
    page.kept.forgetDraftsOf("ana", "general");
    store.conversations = [{ id: "lia" }];
    vi.advanceTimersByTime(400);
    page.close();
    expect(Object.keys(browser)).toHaveLength(1);
    expect(inBrowser() + JSON.stringify(page.tab)).not.toContain("channel");

    // They are let in again.
    store.conversations = [{ id: "general" }, { id: "lia" }];
    expect(page.text("general")).toBe("");
    await expect(later("general", "root")).resolves.toBe("");
  });

  it("stays in nothing once the device is signed out, whatever is typed until the page goes", async () => {
    const page = await open();
    const other = await open();
    page.field("general").setText("Ana's words");
    vi.advanceTimersByTime(400);
    const field = page.field("lia");
    field.setText("still writing");
    page.drafts.forgetComposerDrafts();
    expect(browser).toStrictEqual({});
    field.setText("and more");
    page.field("general").setText("and more");
    vi.advanceTimersByTime(400);
    page.close();
    expect(browser).toStrictEqual({});
    expect(page.tab).toStrictEqual({});
    other.hear();
    expect(other.text("general")).toBe("");
  });

  it("is not read, nor kept, before the page knows who it is", async () => {
    store.ready = false;
    const page = await open();
    page.field("general").setText("too soon");
    vi.advanceTimersByTime(400);
    expect(browser).toStrictEqual({});
  });
});

describe("with two windows", () => {
  it("shows in each what the last one wrote, and closing them in any order leaves that", async () => {
    const old = await open();
    old.field("general").setText("first");
    vi.advanceTimersByTime(400);
    const other = await open();
    expect(other.text("general")).toBe("first");
    other.field("general").setText("first, and more");
    vi.advanceTimersByTime(400);
    old.hear();
    expect(old.text("general")).toBe("first, and more");
    other.close();
    old.close();
    await expect(later("general")).resolves.toBe("first, and more");
  });

  // Asleep, it hears nothing of the other until it is on the screen again.
  it("doesn't let one that was asleep undo or erase what the other wrote", async () => {
    const asleep = await open();
    asleep.field("general").setText("old");
    vi.advanceTimersByTime(400);
    const other = await open();
    other.field("general").setText("new");
    vi.advanceTimersByTime(400);
    asleep.close();
    await expect(later("general")).resolves.toBe("new");

    other.field("general").setText("");
    asleep.close();
    await expect(later("general")).resolves.toBe("");
  });

  it("leaves what was written last when both write before they hear of each other", async () => {
    const one = await open();
    const other = await open();
    one.field("general").setText("o");
    one.field("general").setText("one");
    vi.advanceTimersByTime(100);
    other.field("general").setText("other");
    other.close();
    vi.advanceTimersByTime(400);
    // The first one's pause ended later, and what it has is older.
    await expect(later("general")).resolves.toBe("other");
    one.hear();
    expect(one.text("general")).toBe("one");
  });

  it("takes a sent message out of both, and only that message", async () => {
    const one = await open();
    serverNow = (serverNow ?? 0) - 300;
    const other = await open();
    one.field("general").setText("hello");
    vi.advanceTimersByTime(400);
    other.hear();
    expect(other.text("general")).toBe("hello");
    // Its page took longer to open, and it has the server's time a little behind.
    const { deliver } = sends();
    await one.field("general").send(async (...sent) => {
      other.hear();
      expect(other.field("general").read().unsure).toBeUndefined();
      return await deliver(...sent);
    });
    other.hear();
    expect(other.text("general")).toBe("");

    // Written on in the other while it goes.
    one.field("general").setText("hello");
    vi.advanceTimersByTime(400);
    other.hear();
    await one.field("general").send(async () => {
      vi.advanceTimersByTime(10);
      other.field("general").setText("hello again");
      other.close();
      return await Promise.resolve(true);
    });
    expect(one.text("general")).toBe("");
    await expect(later("general")).resolves.toBe("hello again");
  });
});

describe("a send that got no answer, as its page is closed", () => {
  it("is asked again with the same id, for the server to write it once", async () => {
    const ids = await asked(await open(), "lost");
    const back = await open();
    expect(back.field("general").read().unsure).toBeUndefined();
    await expect(again(back)).resolves.toStrictEqual(ids);
    expect(back.text("general")).toBe("");
    expect(browser).toStrictEqual({});
  });

  it.each(["lost", "refused"] as const)(
    "stays when it was sent as it came back, with nothing typed, and was %s",
    async (answer) => {
      const first = await open();
      first.field("general").setText("hello");
      first.close();
      const page = await open();
      expect(page.text("general")).toBe("hello");
      const { deliver, ids } = sends(answer);
      await page.field("general").send(deliver);
      // They look at another tab, and come back to this one.
      page.hear();
      expect(page.text("general")).toBe("hello");
      const back = await open();
      expect(back.text("general")).toBe("hello");
      const next = await again(back);
      expect(next[0] === ids[0]).toBe(answer === "lost");
    }
  );

  it("has its id kept before it goes, and leaves what was typed meanwhile", async () => {
    const page = await open();
    page.field("general").setText("hello");
    let kept = "";
    await page.field("general").send(async (_text, _uploads, id) => {
      kept = JSON.stringify(browser).includes(id) ? id : "";
      page.field("general").setText("hello, and more");
      return await Promise.resolve(true);
    });
    expect(kept).not.toBe("");
    page.close();
    const back = await open();
    expect(back.text("general")).toBe("hello, and more");
    await expect(again(back)).resolves.not.toContain(kept);
  });

  it("doesn't come back when its message is already in the conversation", async () => {
    await asked(await open(), "lost");
    const start = serverNow ?? 0;
    const said = (more: Partial<Message>): Message => ({
      at: start + 5000,
      author: { id: "ana", kind: "person" },
      conversationId: "general",
      id: crypto.randomUUID(),
      text: "Fechamos amanhã",
      ...more,
    });
    const file = {
      agentId: "",
      conversationId: "general",
      createdAt: start,
      id: "file",
      kind: "pdf" as const,
      messageId: "m",
      name: "contract.pdf",
      size: 1,
      source: "",
      title: "contract.pdf",
    };
    // Said before, by someone else, in a thread, with a file, or in other words.
    const others = [
      said({ at: start - 1 }),
      said({ author: { id: "bia", kind: "person" } }),
      said({ threadId: "root" }),
      said({ attachments: [file] }),
      said({ text: "Fechamos" }),
    ];
    store.messages = { general: others };
    await expect(later("general")).resolves.toBe("Fechamos amanhã");

    store.messages = {
      general: [...others, said({ text: "Fechamos amanhã " })],
    };
    await expect(later("general")).resolves.toBe("");
    expect(browser).toStrictEqual({});
  });

  it("comes back when the same words there are from before, and the computer slept since", async () => {
    const start = serverNow ?? 0;
    const page = await open();
    // Only the device's clock went on, for three hours.
    vi.setSystemTime(start + 3 * HOUR);
    await asked(page, "lost");
    store.messages = {
      general: [
        {
          at: start + 2 * HOUR,
          author: { id: "ana", kind: "person" },
          conversationId: "general",
          id: "before",
          text: "Fechamos amanhã",
        },
      ],
    };
    serverNow = start + 3 * HOUR;
    await expect(later("general")).resolves.toBe("Fechamos amanhã");
  });

  it("is never asked again once the server may not know it, until the person decides", async () => {
    const ids = await asked(await open(), "lost");
    serverNow = (serverNow ?? 0) + RECEIPT_RETENTION_MS - HOUR;
    const back = await open();
    expect(back.text("general")).toBe("Fechamos amanhã");
    expect(back.field("general").read().unsure).toBe("Fechamos amanhã");
    await expect(again(back)).resolves.toStrictEqual([]);
    expect(back.text("general")).toBe("Fechamos amanhã");

    // They looked, it isn't there, and they close the notice.
    back.field("general").forgetAttempt();
    const [id] = await again(back);
    expect(id).toBeDefined();
    expect(ids).not.toContain(id);
  });

  it("has no more to say of it once something else went from that field", async () => {
    await asked(await open(), "lost");
    serverNow = (serverNow ?? 0) + 8 * DAY;
    const back = await open();
    expect(back.field("general").read().unsure).toBeDefined();
    back.field("general").setText("another thing");
    await expect(again(back)).resolves.toHaveLength(1);
    expect(back.field("general").read().unsure).toBeUndefined();
  });

  it("goes by the server's clock, whatever this device's own says", async () => {
    const ids = await asked(await open(), "lost");
    const start = serverNow ?? 0;
    // Ten days went by, and this device's clock went back to the day before.
    vi.setSystemTime(start - DAY);
    serverNow = start + 10 * DAY;
    await expect(laterUnsure()).resolves.toBeDefined();
    // A minute went by, and this device says that it was ten days.
    vi.setSystemTime(start + 10 * DAY);
    serverNow = start + 60_000;
    await expect(again(await open())).resolves.toStrictEqual(ids);
  });

  it("is one that nobody can tell about when the server's time isn't known, or went back", async () => {
    const start = serverNow ?? 0;
    await asked(await open(), "lost");
    serverNow = start - HOUR;
    await expect(laterUnsure()).resolves.toBeDefined();
    serverNow = undefined;
    await expect(laterUnsure()).resolves.toBeDefined();
    browser = newStorage();
    vi.stubGlobal("localStorage", browser);
    await asked(await open(), "lost");
    const back = await open();
    expect(back.field("general").read().unsure).toBe("Fechamos amanhã");
    // Nor does it go from there, until the person decides.
    await expect(again(back)).resolves.toStrictEqual([]);
    back.field("general").forgetAttempt();
    await expect(again(back)).resolves.toHaveLength(1);
  });

  it("is not asked again either by a page that stayed open all that time", async () => {
    const page = await open();
    const ids = await asked(page, "lost");
    vi.advanceTimersByTime(6 * DAY);
    await expect(again(page)).resolves.toStrictEqual(ids);
    const other = await asked(page, "lost");
    expect(other).not.toStrictEqual(ids);
    // The computer slept: only the device's clock went on.
    vi.setSystemTime(Date.now() + 7 * DAY);
    await expect(again(page)).resolves.toStrictEqual([]);
    expect(page.field("general").read().unsure).toBe("Fechamos amanhã");
  });

  it("isn't one that the server refused: that was never written", async () => {
    await asked(await open(), "refused");
    serverNow = (serverNow ?? 0) + 10 * DAY;
    const back = await open();
    expect(back.text("general")).toBe("Fechamos amanhã");
    expect(back.field("general").read().unsure).toBeUndefined();
    await expect(again(back)).resolves.toHaveLength(1);
  });

  it("is still one when it is refused only the second time", async () => {
    const page = await open();
    await asked(page, "lost");
    await page.field("general").send(sends("refused").deliver);
    page.close();
    serverNow = (serverNow ?? 0) + 10 * DAY;
    await expect(laterUnsure()).resolves.toBeDefined();
  });
});

describe("with a browser that keeps nothing", () => {
  it("writes and sends as ever with storage off", async () => {
    vi.stubGlobal("localStorage", new Proxy({}, { get: no, ownKeys: no }));
    const page = await open();
    page.field("general").setText("hello");
    vi.advanceTimersByTime(400);
    page.close();
    expect(page.text("general")).toBe("hello");
    const { deliver, ids } = sends("lost", "gone");
    await page.field("general").send(deliver);
    await page.field("general").send(deliver);
    expect(ids[1]).toBe(ids[0]);
    expect(page.text("general")).toBe("");
    page.kept.forgetDraftsOf("ana", "general");
    page.drafts.forgetComposerDrafts();
  });

  it("writes and sends as ever with it full, and brings back no older words", async () => {
    const page = await open();
    page.field("general").setText("older");
    vi.advanceTimersByTime(400);
    Object.defineProperty(browser, "setItem", { value: no });
    page.field("general").setText("newer");
    page.close();
    expect(browser).toStrictEqual({});
    // The tab has it, for a page that only reloads.
    const back = await open(page.tab);
    expect(back.text("general")).toBe("newer");
    await page.field("general").send(sends().deliver);
    expect(page.text("general")).toBe("");
  });
});

describe("a page that reloads", () => {
  it("doesn't bring back what another window sent, or changed, meanwhile", async () => {
    const page = await open();
    page.field("general").setText("hello");
    page.field("lia").setText("to Lia");
    page.close();
    const other = await open();
    await other.field("general").send(sends().deliver);
    other.field("lia").setText("to Lia, and more");
    other.close();
    const back = await open(page.tab);
    expect(back.text("general")).toBe("");
    expect(back.text("lia")).toBe("to Lia, and more");
  });

  it("keeps what only it has, when another window wrote something else", async () => {
    const page = await open();
    const other = await open();
    page.field("general").setText("m");
    page.field("general").setText("mine");
    vi.advanceTimersByTime(100);
    other.field("general").setText("the other's");
    other.close();
    page.close();
    const back = await open(page.tab);
    expect(back.text("general")).toBe("mine");
    vi.advanceTimersByTime(400);
    await expect(later("general")).resolves.toBe("the other's");
  });

  it("brings back what a page of before this left, in a thread too, and keeps it", async () => {
    const tab = newStorage();
    tab["tucano-drafts"] = JSON.stringify({
      account: JSON.stringify(["", "ana"]),
      drafts: { general: { text: "here" }, root: { text: "in its thread" } },
    });
    const back = await open(tab);
    expect(back.text("general")).toBe("here");
    expect(back.text("general", "root")).toBe("in its thread");
    vi.advanceTimersByTime(400);
    await expect(later("general", "root")).resolves.toBe("in its thread");
    await expect(later("general")).resolves.toBe("here");
  });

  it("goes on waiting for the answer where the server doesn't say its time", async () => {
    serverNow = undefined;
    const page = await open();
    page.field("general").setText("hello");
    const first = sends("lost");
    await page.field("general").send(first.deliver);
    page.close();
    const back = await open(page.tab);
    expect(back.field("general").read().unsure).toBeUndefined();
    const second = sends();
    await back.field("general").send(second.deliver);
    expect(second.ids).toStrictEqual(first.ids);
  });
});
