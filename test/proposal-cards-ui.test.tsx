// The cards of an agent's proposals over the field, once the page starts over
// (src/renderer/src/components/PostgresToolApprovals.tsx): one they closed stays
// closed, and one they decided goes on saying how it ended, as on the page
// before. When the page keeps them is test/proposal-drafts-ui.test.tsx, and what
// it keeps is test/proposal-cards.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentReplyView } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import type { ToolProposalView } from "../src/shared/tool-approvals";

const tab = new Map<string, string>();
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
window.HTMLElement.prototype.focus = (): void => {};
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  sessionStorage: {
    getItem: (key: string) => tab.get(key) ?? null,
    removeItem: (key: string) => tab.delete(key),
    setItem: (key: string, value: string) => tab.set(key, value),
  },
  window,
});
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    decideApproval: async () => await Promise.resolve(true),
    getState: () => ({ ...real.getState(), you: "ana" }),
  };
});

const { createRoot } = await import("react-dom/client");

type Status = ToolProposalView["status"];
const asked = (
  id: string,
  status: Status,
  createdAt: number
): AgentReplyView => ({
  agentId: "a1",
  conversationId: "dm",
  createdAt,
  id: `r-${id}`,
  proposal: {
    channelName: "launch-plan",
    createdAt,
    expiresAt: 100,
    id,
    state: status === "pending" ? "pending" : "approved",
    status,
    tool: "create_channel",
  },
  requestId: `m-${id}`,
  status: "done",
});

// More than go through a reload, newest first, as the list comes.
const older = (status: Status): AgentReplyView[] =>
  Array.from({ length: 25 }, (_, at) => asked(`p${25 - at}`, status, 25 - at));

let root: Root;
let hear: (...replies: AgentReplyView[]) => void;
let stash: () => void;
// A page of its own: only what the tab keeps is left of the one before.
const opens = async (...replies: AgentReplyView[]): Promise<void> => {
  vi.resetModules();
  const { setServed } = await import("../src/renderer/src/served");
  const { ToolProposals } =
    await import("../src/renderer/src/components/PostgresToolApprovals");
  const { stashProposalCards } =
    await import("../src/renderer/src/proposal-cards");
  setServed({ postgres: { methods: ["decideApproval"] } });
  const holder = document.querySelector("#root");
  if (holder === null) {
    throw new Error("no place for the page");
  }
  root = createRoot(holder);
  stash = stashProposalCards;
  hear = (...list) => {
    act(() => {
      root.render(<ToolProposals replies={list} />);
    });
  };
  // Not read yet.
  hear();
  hear(...replies);
};
const reload = async (...replies: AgentReplyView[]): Promise<void> => {
  stash();
  act(() => {
    root.unmount();
  });
  await opens(...replies);
};

const cards = (): (string | undefined)[] =>
  [...document.querySelectorAll<HTMLElement>("[data-proposal]")].map(
    (card) => card.dataset.proposal
  );
const press = async (at: string): Promise<void> => {
  const button = document.querySelector(at);
  expect(button).not.toBeNull();
  await act(async () => {
    button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const close = async (id: string): Promise<void> => {
  await press(`[data-proposal="${id}"] + .tool-proposals__close`);
  expect(cards()).not.toContain(id);
};
const approve = async (id: string): Promise<void> => {
  await press(`[data-proposal="${id}"] .approval__approve`);
};
const outcome = (id: string): string | null | undefined =>
  document.querySelector(`[data-proposal="${id}"] .approval__decided`)
    ?.textContent;

describe("the cards of proposals after a reload", { timeout: 30_000 }, () => {
  beforeEach(async () => {
    tab.clear();
    await opens();
  });
  afterEach(() => {
    act(() => {
      root.unmount();
    });
  });

  it("don't bring back the one they closed, nor the ones before it", async () => {
    const [first, second] = [asked("p1", "refused", 1), asked("p2", "done", 2)];
    hear(first);
    await close("p1");
    await reload(first);
    expect(cards()).toStrictEqual([]);
    await reload(first);
    expect(cards()).toStrictEqual([]);
    // Another one is news, as ever.
    hear(second, first);
    expect(cards()).toStrictEqual(["p2"]);
    await close("p2");
    // The message that asked for it was deleted meanwhile.
    await reload(first);
    expect(cards()).toStrictEqual([]);
  });

  it("don't bring back one that gave way to a newer one that is gone", async () => {
    const first = asked("p1", "refused", 1);
    hear(asked("p2", "pending", 2), first);
    expect(cards()).toStrictEqual(["p2"]);
    await reload(first);
    expect(cards()).toStrictEqual([]);
  });

  // Only so many go through a reload: the one just closed is always among them.
  it("don't bring back the one they closed over many that are over", async () => {
    const all = Array.from({ length: 25 }, (_, at) =>
      asked(`p${25 - at}`, "done", 25 - at)
    );
    hear(...all);
    await close("p25");
    await reload(...all);
    expect(cards()).toStrictEqual([]);
  });

  it("say how the one they decided ended, until they close it", async () => {
    const newest = asked("p2", "pending", 2);
    hear(newest, asked("p1", "pending", 1));
    await approve("p1");
    // It was running as the line dropped.
    await reload(newest, asked("p1", "running", 1));
    expect(cards()).toStrictEqual(["p1", "p2"]);
    expect(document.querySelector(".tool-proposals__close")).toBeNull();
    hear(newest, asked("p1", "failed", 1));
    expect(cards()).toStrictEqual(["p1", "p2"]);
    expect(outcome("p1")).toBe(L("ui.toolApprovals.failed"));
    await reload(newest, asked("p1", "failed", 1));
    expect(outcome("p1")).toBe(L("ui.toolApprovals.failed"));
    await close("p1");
    await reload(newest, asked("p1", "failed", 1));
    expect(cards()).toStrictEqual(["p2"]);
  });

  // Only so many of these go through a reload too. The one just decided, with no
  // news since, is among them, even the oldest on the list.
  it("say how the one they just decided ended, over many they decided", async () => {
    const newest = asked("p26", "pending", 26);
    const all = (status: Status): AgentReplyView[] =>
      Array.from({ length: 25 }, (_, at) =>
        asked(`p${25 - at}`, status, 25 - at)
      );
    hear(newest, ...all("pending"));
    for (let at = 25; at > 0; at -= 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await approve(`p${at}`);
    }
    await reload(newest, ...all("failed"));
    expect(cards()).toContain("p1");
    expect(outcome("p1")).toBe(L("ui.toolApprovals.failed"));
    // There were more than go through: the first they decided is not told.
    expect(cards()).not.toContain("p25");
  });

  // The news of their ends has mostly come by then, on a list that is newest
  // first: the last they decided are still the ones that go through, each time.
  it("say it too once the news of it came, over many they decided", async () => {
    const failed = L("ui.toolApprovals.failed");
    const newest = asked("p26", "pending", 26);
    const oldest = asked("p0", "pending", 0);
    hear(newest, ...older("pending"), oldest);
    for (let at = 25; at > 0; at -= 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await approve(`p${at}`);
    }
    hear(newest, ...older("failed"), oldest);
    await reload(newest, ...older("failed"), oldest);
    expect(outcome("p1")).toBe(failed);
    expect(cards()).not.toContain("p25");
    // One more, on the page that started over.
    await approve("p0");
    const all = [newest, ...older("failed"), asked("p0", "failed", 0)];
    hear(...all);
    await reload(...all);
    expect(outcome("p0")).toBe(failed);
    expect(outcome("p1")).toBe(failed);
    expect(cards()).not.toContain("p20");
  });

  // With no news in between. One they closed is no longer one they decided, and
  // the newest on the list is always among those kept, whenever it was closed.
  it.each(["oldest", "newest"])(
    "don't bring back any of many they closed, from the %s",
    async (from) => {
      hear(...older("pending"));
      for (let at = 25; at > 0; at -= 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await approve(`p${at}`);
      }
      hear(...older("failed"));
      expect(cards()).toHaveLength(25);
      for (let at = 1; at <= 25; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await close(`p${from === "oldest" ? at : 26 - at}`);
      }
      await reload(...older("failed"));
      expect(cards()).toStrictEqual([]);
    }
  );

  // Of those that are over the newest go through, and an old one may not. It
  // isn't one they decided any more, so nothing brings its card back.
  it("don't bring back an old one they closed, over many that are over", async () => {
    const newest = asked("p26", "pending", 26);
    const over = older("failed").slice(0, -1);
    hear(newest, ...over, asked("p1", "pending", 1));
    await approve("p1");
    hear(newest, ...over, asked("p1", "failed", 1));
    await close("p1");
    hear(newest, ...over, asked("p1", "failed", 1));
    await reload(newest, ...over, asked("p1", "failed", 1));
    expect(cards()).toStrictEqual(["p26"]);
  });

  it("say it also of one that ended while the page was away", async () => {
    const newest = asked("p2", "pending", 2);
    hear(newest, asked("p1", "pending", 1));
    await approve("p1");
    await reload(newest, asked("p1", "refused", 1));
    expect(cards()).toStrictEqual(["p1", "p2"]);
    expect(outcome("p1")).toBe(L("ui.toolApprovals.refused"));
  });

  // As on a page that never started over: the one that was there as theirs ended
  // doesn't take its place, and the next one does.
  it("give way to one asked for after theirs ended, once it ends too", async () => {
    const theirs = asked("p1", "done", 1);
    const [second, third] = [
      asked("p2", "pending", 2),
      asked("p3", "pending", 3),
    ];
    hear(second, asked("p1", "pending", 1));
    await approve("p1");
    hear(second, theirs);
    await reload(third, second, theirs);
    expect(cards()).toStrictEqual(["p1", "p2", "p3"]);
    hear(third, asked("p2", "refused", 2), theirs);
    expect(cards()).toStrictEqual(["p1", "p3"]);
    await reload(asked("p3", "refused", 3), asked("p2", "refused", 2), theirs);
    expect(cards()).toStrictEqual(["p3"]);
    await reload(asked("p2", "refused", 2), theirs);
    expect(cards()).toStrictEqual([]);
  });

  it("give way too when what was there as theirs ended is gone", async () => {
    const theirs = asked("p1", "done", 1);
    hear(asked("p2", "pending", 2), asked("p1", "pending", 1));
    await approve("p1");
    hear(asked("p2", "pending", 2), theirs);
    await reload(theirs);
    expect(cards()).toStrictEqual(["p1"]);
    hear(asked("p3", "pending", 3), theirs);
    expect(cards()).toStrictEqual(["p1", "p3"]);
    await reload(asked("p3", "refused", 3), theirs);
    expect(cards()).toStrictEqual(["p3"]);
  });

  it("don't pile up for whoever decides one after the other", async () => {
    const done: AgentReplyView[] = [];
    for (const at of [1, 2, 3, 4]) {
      const id = `p${at}`;
      hear(asked(id, "pending", at), ...done);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await approve(id);
      done.unshift(asked(id, "done", at));
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await reload(...done);
      expect(cards()).toStrictEqual([id]);
    }
    await reload(asked("p5", "pending", 5), ...done);
    expect(cards()).toStrictEqual(["p4", "p5"]);
  });
});
