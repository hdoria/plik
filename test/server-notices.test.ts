// What the desktop app shows of a server's notices (src/main/server-notices.ts):
// one at a time for each thing, a sound only for news, a click that leads to the
// latest, and what the system did with it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServerNote } from "../src/shared/servers";

interface Shown {
  body: string;
  silent: boolean;
  title: string;
}

const system = vi.hoisted(() => ({
  made: [] as {
    closed: boolean;
    emit: (event: string, ...said: unknown[]) => boolean;
    shown: { body: string; silent: boolean; title: string };
  }[],
  says: "show" as string | undefined,
  supported: true,
}));
vi.mock(import("electron"), async () => {
  const { EventEmitter } = await import("node:events");
  // oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own is
  class Notification extends EventEmitter {
    static readonly isSupported = (): boolean => system.supported;
    closed = false;
    readonly shown: Shown;
    constructor(shown: Shown) {
      super();
      this.shown = shown;
      system.made.push(this);
    }
    close(): void {
      this.closed = true;
    }
    show(): void {
      if (system.says !== undefined) {
        this.emit(system.says, {});
      }
    }
  }
  const electron: unknown = { Notification };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what it uses
  return electron as typeof import("electron");
});
const { ServerNotices } = await import("../src/main/server-notices");

const open = vi.fn<(server: string, note: ServerNote) => Promise<void>>();
const chirp = vi.fn<(note: ServerNote) => void>();
let notices: InstanceType<typeof ServerNotices>;
const note = (more: Partial<ServerNote> = {}): ServerNote => ({
  again: false,
  body: "Você tem novas mensagens.",
  tag: "message:c1",
  title: "Pomar",
  ...more,
});
const silent = (): boolean[] => system.made.map(({ shown }) => shown.silent);

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  system.made.length = 0;
  system.says = "show";
  system.supported = true;
  open.mockReset().mockResolvedValue(undefined);
  chirp.mockReset();
  notices = new ServerNotices({
    chirp,
    icon: () => ({}),
    open,
    title: (server, title) => `${title} · ${server}`,
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a server's notice in the desktop app", () => {
  it("takes the place of the one before with its name, on the same server alone", async () => {
    await notices.show("ana", note());
    await notices.show("kobi", note());
    await notices.show("ana", note({ tag: "mention:c1" }));
    await notices.show("ana", note());
    expect(system.made.map(({ closed }) => closed)).toStrictEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(system.made.map(({ shown }) => shown.title)).toStrictEqual([
      "Pomar · ana",
      "Pomar · kobi",
      "Pomar · ana",
      "Pomar · ana",
    ]);
  });

  it("sounds for news, and again only when it asks or the person was there since", async () => {
    await notices.show("ana", note());
    await notices.show("ana", note());
    await notices.show("ana", note({ again: true }));
    notices.seen("kobi");
    await notices.show("ana", note());
    notices.seen("ana");
    await notices.show("ana", note());
    expect(silent()).toStrictEqual([false, true, false, true, false]);
    // The system's sound alone: the app's own would come with every one.
    expect(chirp).not.toHaveBeenCalled();
  });

  it("leaves the sound of one with no name to the app, as before", async () => {
    const plain = { body: "", kind: "done", title: "Pomar" } as const;
    await notices.show("ana", plain);
    await notices.show("ana", plain);
    expect(silent()).toStrictEqual([true, true]);
    expect(chirp).toHaveBeenCalledTimes(2);
    expect(system.made.some(({ closed }) => closed)).toBeFalsy();
  });

  it("opens the server it came from, on the latest", async () => {
    await notices.show("ana", note({ documentId: "d1", tag: "document" }));
    await notices.show("ana", note({ documentId: "d2", tag: "document" }));
    system.made[1]?.emit("click", {});
    expect(open).toHaveBeenCalledExactlyOnceWith(
      "ana",
      expect.objectContaining({ documentId: "d2" })
    );
    // Touched, the next is news.
    await notices.show("ana", note({ documentId: "d3", tag: "document" }));
    expect(silent()).toStrictEqual([false, true, false]);
  });

  it("is news again once dismissed, and not when Windows put it in its list", async () => {
    await notices.show("ana", note());
    system.made[0]?.emit("close", { reason: "timedOut" });
    await notices.show("ana", note());
    system.made[1]?.emit("close", { reason: "userCanceled" });
    await notices.show("ana", note());
    expect(silent()).toStrictEqual([false, true, false]);
    expect(system.made[0]?.closed).toBeTruthy();
  });

  it("says whether the system showed it, refused it or didn't say", async () => {
    await expect(notices.show("ana", note())).resolves.toBe("shown");
    system.says = "failed";
    await expect(notices.show("ana", note())).resolves.toBe("refused");
    system.says = undefined;
    const waits = notices.show("ana", note());
    await vi.advanceTimersByTimeAsync(3000);
    await expect(waits).resolves.toBe("unknown");
    system.supported = false;
    await expect(notices.show("ana", note())).resolves.toBe("refused");
  });

  it("shows no more than twenty a minute from one server", async () => {
    for (let n = 0; n < 25; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await notices.show("ana", note({ tag: `message:${n}` }));
    }
    expect(system.made).toHaveLength(20);
    await notices.show("kobi", note());
    expect(system.made).toHaveLength(21);
    vi.setSystemTime(60_000);
    await notices.show("ana", note());
    expect(system.made).toHaveLength(22);
  });
});
