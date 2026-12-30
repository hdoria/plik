// Which proposals someone closed or decided (src/renderer/src/proposal-cards.ts),
// through a reload of the page, and for nobody else who uses the same browser.
// What the cards make of it is test/proposal-cards-ui.test.tsx.
import { beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "tucano-proposal-cards";
// What each tab keeps, and the one this page is in.
const tabs = {
  first: new Map<string, string>(),
  other: new Map<string, string>(),
};
let kept = tabs.first;
Object.assign(globalThis, {
  sessionStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    removeItem: (key: string) => kept.delete(key),
    setItem: (key: string, value: string) => kept.set(key, value),
  },
});

let you = "ana";
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return { ...real, getState: () => ({ ...real.getState(), you }) };
});

type Page = typeof import("../src/renderer/src/proposal-cards");
let page: Page;
// Another page in the same tab: only its storage is left.
const start = async (): Promise<Page> => {
  vi.resetModules();
  page = await import("../src/renderer/src/proposal-cards");
  return page;
};
const reload = async (): Promise<void> => {
  page.stashProposalCards();
  await start();
};
const close = (conversationId: string, ...ids: string[]): void => {
  page.keepCards(conversationId, { past: new Set(ids) });
};
const pastIn = (conversationId: string): string[] => [
  ...page.cardsIn(conversationId).past,
];
const nothing = {
  decided: new Map<string, undefined>(),
  past: new Set<string>(),
};

describe("which proposals someone closed or decided", () => {
  beforeEach(async () => {
    tabs.first.clear();
    tabs.other.clear();
    kept = tabs.first;
    you = "ana";
    await start();
  });

  it("come back after every reload, by conversation", async () => {
    close("dm", "p1", "p2");
    page.keepCards("dm", {
      decided: new Map([
        ["p3", undefined],
        ["p4", { createdAt: 5, id: "p5" }],
      ]),
    });
    close("ops", "p6");
    await reload();
    // Out of the tab as soon as the page knows who it is.
    page.restoreProposalCards();
    expect(kept.size).toBe(0);
    // Again, before anything on the page asked for them.
    await reload();
    await reload();
    expect(page.cardsIn("dm")).toStrictEqual({
      decided: new Map([
        ["p3", undefined],
        ["p4", { id: "p5" }],
      ]),
      past: new Set(["p1", "p2"]),
    });
    expect(pastIn("ops")).toStrictEqual(["p6"]);
    expect(page.cardsIn("hr")).toStrictEqual(nothing);
  });

  it("leave only ids in the tab, and nothing once there is none", () => {
    page.keepCards("dm", {
      decided: new Map([["p1", { createdAt: 1_767_000_000_000, id: "p2" }]]),
      past: new Set(["p3"]),
    });
    page.stashProposalCards();
    expect(JSON.parse(kept.get(KEY) ?? "")).toStrictEqual({
      account: JSON.stringify(["", "ana"]),
      cards: { dm: { decided: { p1: "p2" }, past: ["p3"] } },
    });
    page.keepCards("dm", nothing);
    page.stashProposalCards();
    expect(kept.size).toBe(0);
  });

  it("are never read by another account in the same browser", async () => {
    close("dm", "p1");
    page.stashProposalCards();
    await start();
    // Before the page knows who it is, nothing is read and nothing is lost.
    you = "";
    page.restoreProposalCards();
    page.stashProposalCards();
    expect(kept.size).toBe(1);
    you = "bia";
    page.restoreProposalCards();
    expect(kept.size).toBe(0);
    expect(page.cardsIn("dm")).toStrictEqual(nothing);
    page.stashProposalCards();
    expect(kept.size).toBe(0);
  });

  it("stay with their account in a window that goes to another and back", async () => {
    close("dm", "p1");
    you = "bia";
    expect(pastIn("dm")).toStrictEqual([]);
    close("dm", "p2");
    page.stashProposalCards();
    expect(kept.get(KEY)).not.toContain("p1");
    you = "ana";
    await reload();
    expect(pastIn("dm")).toStrictEqual(["p1"]);
  });

  // Each tab has a storage of its own.
  it("are each tab's, and one never drops the other's", async () => {
    close("dm", "p1");
    page.stashProposalCards();
    kept = tabs.other;
    await start();
    expect(pastIn("dm")).toStrictEqual([]);
    close("dm", "p2");
    page.stashProposalCards();
    page.keepCards("dm", nothing);
    page.stashProposalCards();
    kept = tabs.first;
    await start();
    expect(pastIn("dm")).toStrictEqual(["p1"]);
  });

  it("take a limited room: the last conversations, and in each the first cards", async () => {
    const many = Array.from({ length: 60 }, (_none, at) => `${at}`);
    for (const at of many) {
      close(`c${at}`, `p${at}`);
    }
    // They are back in the first one.
    page.keepCards("c0", {
      decided: new Map(many.map((at) => [`d${at}`, undefined])),
      past: new Set(many.map((at) => `p${at}`)),
    });
    await reload();
    const held = many.filter((at) => pastIn(`c${at}`).length > 0);
    expect(held).toStrictEqual(["0", ...many.slice(21)]);
    expect(pastIn("c0")).toStrictEqual(many.slice(0, 20).map((at) => `p${at}`));
    expect([...page.cardsIn("c0").decided.keys()]).toStrictEqual(
      many.slice(0, 20).map((at) => `d${at}`)
    );
  });

  it("go when this device is signed out, also from the reload that was coming", () => {
    close("dm", "p1");
    page.stashProposalCards();
    page.forgetProposalCards();
    expect(kept.size).toBe(0);
    expect(page.cardsIn("dm")).toStrictEqual(nothing);
    // The page still goes for a moment after it hears.
    close("dm", "p1");
    expect(page.cardsIn("dm")).toStrictEqual(nothing);
    page.stashProposalCards();
    expect(kept.size).toBe(0);
  });

  it("are kept again once they sign in again in the same tab", async () => {
    close("dm", "p1");
    page.forgetProposalCards();
    await reload();
    expect(pastIn("dm")).toStrictEqual([]);
    close("dm", "p2");
    await reload();
    expect(pastIn("dm")).toStrictEqual(["p2"]);
  });

  it.each(["getItem", "removeItem", "setItem"] as const)(
    "stay on the page when the tab refuses to keep them: %s",
    async (name) => {
      const refused = vi.spyOn(sessionStorage, name).mockImplementation(() => {
        throw new DOMException("No room, or it is off", "QuotaExceededError");
      });
      await start();
      page.restoreProposalCards();
      close("dm", "p1");
      page.stashProposalCards();
      expect(pastIn("dm")).toStrictEqual(["p1"]);
      page.keepCards("dm", nothing);
      page.stashProposalCards();
      expect(refused.mock.calls.at(0)?.at(0)).toBe(KEY);
      page.forgetProposalCards();
      refused.mockRestore();
    }
  );

  it("read only what they can use of what an earlier version kept", async () => {
    const account = JSON.stringify(["", "ana"]);
    const cards = {
      dm: { decided: { p1: 3, p2: "p4", p3: null }, past: ["p5", 6, null] },
      hr: "p7",
      ops: { decided: ["p8"], past: { p9: true } },
    };
    kept.set(KEY, JSON.stringify({ account, cards }));
    expect(page.cardsIn("dm")).toStrictEqual({
      decided: new Map([
        ["p1", undefined],
        ["p2", { id: "p4" }],
        ["p3", undefined],
      ]),
      past: new Set(["p5"]),
    });
    expect(page.cardsIn("hr")).toStrictEqual(nothing);
    expect(page.cardsIn("ops")).toStrictEqual(nothing);
    for (const other of ["not JSON", "null", JSON.stringify({ account })]) {
      kept.set(KEY, other);
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await start();
      expect(page.cardsIn("dm")).toStrictEqual(nothing);
      expect(kept.size).toBe(0);
    }
  });
});
