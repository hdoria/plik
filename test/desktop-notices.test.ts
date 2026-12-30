// The notices of the desktop app between the server and its page
// (docs/postgres-push.md): what went nowhere is kept, asked about again once
// that device is back, and never comes all at once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DesktopNotices } from "../src/core/desktop-notices";
import type { DesktopNotice } from "../src/core/desktop-notices";
import type { PushWhy } from "../src/shared/push";

const HOUR = 60 * 60_000;

const notice = (name: string, why: PushWhy = "message"): DesktopNotice => ({
  note: {
    again: why !== "message",
    body: why,
    conversationId: name,
    tag: `${why}:${name}`,
    title: "Pomar",
  },
  why,
});

let notices: DesktopNotices;
// The devices with a line open, and what went down each.
let lines: Set<string>;
let went: { device: string; id: string; tag: string }[];

const tags = (device = "bia"): string[] =>
  went.filter((one) => one.device === device).map(({ tag }) => tag);
const takeAll = (): void => {
  for (const { device, id } of went) {
    notices.taken(device, id);
  }
};
const tell = (
  name: string,
  why?: PushWhy,
  again?: () => Promise<DesktopNotice | undefined>
): void => {
  const one = notice(name, why);
  notices.tell("bia", one, again ?? (async () => await Promise.resolve(one)));
};
const comesBack = async (device = "bia"): Promise<void> => {
  lines.add(device);
  notices.back(device);
  await notices.idle();
};

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  lines = new Set(["bia"]);
  went = [];
  notices = new DesktopNotices();
  notices.through((device, id, { tag }) => {
    if (!lines.has(device)) {
      return false;
    }
    went.push({ device, id, tag });
    return true;
  });
});
afterEach(async () => {
  await notices.stop();
  vi.useRealTimers();
});

// No longer to be told.
const nothingNow = async (): Promise<undefined> => {
  await Promise.resolve();
};

describe("a notice for the desktop app", () => {
  it("goes at once down the line of that device, and not again once taken", async () => {
    lines.add("caio");
    tell("a");
    expect(tags()).toStrictEqual(["message:a"]);
    expect(tags("caio")).toStrictEqual([]);
    takeAll();
    await vi.advanceTimersByTimeAsync(HOUR);
    await comesBack();
    expect(tags()).toStrictEqual(["message:a"]);
  });

  it("waits for a device that is away, and goes once it is back", async () => {
    lines.clear();
    tell("a");
    expect(tags()).toStrictEqual([]);
    // Another one's return is none of its business.
    await comesBack("caio");
    expect(went).toStrictEqual([]);
    await comesBack();
    expect(tags()).toStrictEqual(["message:a"]);
  });

  it("goes again when nobody took it, as a computer asleep doesn't", async () => {
    tell("a");
    await vi.advanceTimersByTimeAsync(10_000);
    // What comes meanwhile isn't thrown down that line too.
    tell("b");
    expect(tags()).toStrictEqual(["message:a"]);
    await comesBack();
    expect(tags().toSorted()).toStrictEqual([
      "message:a",
      "message:a",
      "message:b",
    ]);
  });

  it("goes again when its line gave its place to another before it was taken", async () => {
    tell("a");
    await comesBack();
    expect(tags()).toStrictEqual(["message:a", "message:a"]);
  });

  it("isn't told twice to a page that took it late, which gets what waited", async () => {
    tell("a");
    await vi.advanceTimersByTimeAsync(10_000);
    tell("b");
    takeAll();
    await notices.idle();
    expect(tags()).toStrictEqual(["message:a", "message:b"]);
  });

  it("goes on to a page that took it only once a newer had its place", async () => {
    tell("a");
    await vi.advanceTimersByTimeAsync(10_000);
    tell("a");
    expect(tags()).toStrictEqual(["message:a"]);
    // The first, by now of no use here. That page listens all the same.
    takeAll();
    await notices.idle();
    expect(tags()).toStrictEqual(["message:a", "message:a"]);
    takeAll();
    tell("b");
    expect(tags()).toHaveLength(3);
  });

  it("isn't lost to a page that loads again while what waited is asked about", async () => {
    lines.clear();
    const gate: { open?: () => void } = {};
    const asked = new Promise<DesktopNotice | undefined>((resolve) => {
      gate.open = () => {
        resolve(undefined);
      };
    });
    tell("gone", "approval", async () => await asked);
    tell("a", "mention");
    tell("b");
    lines.add("bia");
    notices.back("bia");
    notices.back("bia");
    gate.open?.();
    await notices.idle();
    expect(tags()).toStrictEqual(["mention:a", "message:b"]);
    takeAll();
    expect(notices.waiting("bia")).toBe(0);
  });

  it("goes again when its page loads again in the middle of a return", async () => {
    lines.clear();
    const gate: { open?: () => void } = {};
    const asked = new Promise<DesktopNotice | undefined>((resolve) => {
      gate.open = () => {
        resolve(undefined);
      };
    });
    tell("a", "approval");
    tell("gone", "mention", async () => await asked);
    tell("b");
    lines.add("bia");
    notices.back("bia");
    await vi.advanceTimersByTimeAsync(0);
    // Down the line that ends now.
    expect(tags()).toStrictEqual(["approval:a"]);
    notices.back("bia");
    gate.open?.();
    await notices.idle();
    expect(tags()).toStrictEqual(["approval:a", "approval:a", "message:b"]);
  });

  it("isn't taken by another device", async () => {
    tell("a");
    const [first] = went;
    notices.taken("caio", first?.id ?? "");
    await vi.advanceTimersByTimeAsync(10_000);
    await comesBack();
    expect(tags()).toStrictEqual(["message:a", "message:a"]);
  });

  it("is asked about again before it goes late, and stays when it no longer holds", async () => {
    lines.clear();
    tell("read", "direct", nothingNow);
    tell("away", "direct", async () => {
      await Promise.resolve();
      throw new Error("the database is away");
    });
    tell(
      "decided",
      "approval",
      async () => await Promise.resolve(notice("decided"))
    );
    await comesBack();
    expect(tags()).toStrictEqual(["message:decided"]);
  });

  it("comes with no more than three on a return, the most pressing first and then the newest", async () => {
    lines.clear();
    tell("e", "mention");
    tell("d", "approval");
    for (const name of ["a", "b", "c"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await vi.advanceTimersByTimeAsync(1000);
      tell(name);
    }
    await comesBack();
    expect(tags()).toStrictEqual(["approval:d", "mention:e", "message:c"]);
    // The rest is in the app, still unread, and no later return brings it.
    takeAll();
    went = [];
    await comesBack();
    expect(tags()).toStrictEqual([]);
  });

  it("counts only what still holds among the three", async () => {
    lines.clear();
    for (const name of ["a", "b", "c", "d"]) {
      tell(name, "approval", nothingNow);
    }
    tell("e");
    await comesBack();
    expect(tags()).toStrictEqual(["message:e"]);
  });

  it("keeps the newest of those with one place on the screen", async () => {
    lines.clear();
    tell("a", "message", async () => await Promise.resolve(notice("old")));
    tell("a", "message", async () => await Promise.resolve(notice("new")));
    await comesBack();
    expect(tags()).toStrictEqual(["message:new"]);
  });

  it("does not replace a newer notice with an older one in flight", async () => {
    tell("first");
    await vi.advanceTimersByTimeAsync(1);
    tell("a", "message", async () => await Promise.resolve(notice("old")));
    await vi.advanceTimersByTimeAsync(9999);
    tell("a", "message", async () => await Promise.resolve(notice("new")));
    await comesBack();
    expect(tags()).toContain("message:new");
    expect(tags()).not.toContain("message:old");
  });

  it("expires from the first send even after a reconnect", async () => {
    lines.clear();
    tell("old");
    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    await comesBack();
    await vi.advanceTimersByTimeAsync(2);
    await comesBack();
    expect(tags()).toStrictEqual(["message:old"]);
  });

  it("is let go after a day, and beyond fifty for one device", async () => {
    lines.clear();
    tell("old");
    await vi.advanceTimersByTimeAsync(24 * HOUR + 1);
    await comesBack();
    expect(tags()).toStrictEqual([]);
    lines.clear();
    tell("first", "approval");
    for (let n = 0; n < 50; n += 1) {
      tell(`n${n}`);
    }
    await comesBack();
    expect(tags()).not.toContain("approval:first");
    expect(tags()).toHaveLength(3);
  });

  it("leaves nothing here of a device that never comes back", async () => {
    lines.clear();
    tell("old");
    expect(notices.waiting("bia")).toBe(1);
    await vi.advanceTimersByTimeAsync(24 * HOUR + 1);
    const other = notice("new");
    notices.tell("caio", other, async () => await Promise.resolve(other));
    expect(notices.waiting("bia")).toBe(0);
    expect(notices.waiting("caio")).toBe(1);
  });

  it("says nothing more once the server stops", async () => {
    lines.clear();
    tell("a");
    await notices.stop();
    lines.add("bia");
    tell("b");
    await comesBack();
    expect(went).toStrictEqual([]);
  });
});
