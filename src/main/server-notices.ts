// The notifications a server's page hands the app (src/preload/server.ts), shown
// as the app's own: no more than a few a minute from each server, one at a time
// for what it calls by the same name, and a click leads to the latest.
import { Notification } from "electron";

import type { ServerNote } from "../shared/servers";

const MOST_A_MINUTE = 20;
const MINUTE_MS = 60_000;
// Neither shown nor refused by then: the system doesn't say.
const SAID_MS = 3000;

// What the system did with one. Linux never says that it refused.
export type Told = "refused" | "shown" | "unknown";

interface Options {
  chirp: (note: ServerNote) => void;
  icon: () => { icon?: string };
  open: (server: string, note: ServerNote) => Promise<void>;
  // As the person tells one server from the others.
  title: (server: string, title: string) => string;
}

export class ServerNotices {
  readonly #options: Options;
  readonly #recent = new Map<string, number[]>();
  // By server and name. `seen`: the person was on that server since.
  readonly #shown = new Map<
    string,
    { notification: Notification; seen: boolean; server: string }
  >();

  constructor(options: Options) {
    this.#options = options;
  }

  // The person is on that server's page: what comes next is news again.
  seen(server: string): void {
    for (const one of this.#shown.values()) {
      if (one.server === server) {
        one.seen = true;
      }
    }
  }

  async show(server: string, note: ServerNote): Promise<Told> {
    if (!Notification.isSupported()) {
      return "refused";
    }
    const now = Date.now();
    const recent = (this.#recent.get(server) ?? []).filter(
      (at) => now - at < MINUTE_MS
    );
    if (recent.length >= MOST_A_MINUTE) {
      return "unknown";
    }
    this.#recent.set(server, [...recent, now]);
    // The app's own sound, for one its page would have it make. The others have
    // the system's, which keeps to what the person set there.
    if (note.tag === undefined) {
      this.#options.chirp(note);
    }
    const key = note.tag === undefined ? undefined : `${server} ${note.tag}`;
    const before = key === undefined ? undefined : this.#shown.get(key);
    // One that takes the place of another nobody saw yet is quiet, unless it asks.
    const quiet =
      note.tag === undefined || (before?.seen === false && note.again !== true);
    const notification = new Notification({
      body: note.body,
      silent: quiet,
      title: this.#options.title(server, note.title),
      ...this.#options.icon(),
    });
    if (key !== undefined) {
      before?.notification.close();
      this.#shown.set(key, { notification, seen: false, server });
    }
    const gone = (): void => {
      if (
        key !== undefined &&
        this.#shown.get(key)?.notification === notification
      ) {
        this.#shown.delete(key);
      }
    };
    notification.on("click", () => {
      gone();
      void this.#open(server, note);
    });
    // Windows takes it off the screen by itself, and keeps it in its list.
    notification.on("close", ({ reason }) => {
      if (reason !== "timedOut") {
        gone();
      }
    });
    // oxlint-disable-next-line promise/avoid-new -- its events have callbacks, not promises
    return await new Promise<Told>((resolve) => {
      const late = setTimeout(() => {
        resolve("unknown");
      }, SAID_MS);
      const says = (told: Told): void => {
        clearTimeout(late);
        resolve(told);
      };
      notification.on("show", () => {
        says("shown");
      });
      notification.on("failed", () => {
        gone();
        says("refused");
      });
      notification.show();
    });
  }

  async #open(server: string, note: ServerNote): Promise<void> {
    try {
      await this.#options.open(server, note);
    } catch (error) {
      // oxlint-disable-next-line no-console -- the app's log is its output
      console.error(
        "[main] a notification",
        error instanceof Error ? error.message : error
      );
    }
  }
}
