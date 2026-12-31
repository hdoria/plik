// Telling a person's devices of what arrived while the app is closed
// (docs/postgres-push.md). It hears of a message once it is written, of a file
// once it waits for approval, of a change once it is proposed to the wiki, and of
// a month's limit on AI use and of the room for files once they are near, finds in
// the database who is told and why, and sends each device one generic line. It
// never holds the chat, Documentos, the wiki or an answer, and a failure here
// changes nothing there.
import type { LimitWarning } from "../../shared/ai-limit";
import type { Lang } from "../../shared/lang";
import { inLang, L } from "../../shared/lang";
import type { PushNote, PushOpens, PushWhy } from "../../shared/push";
import type { DesktopNotices } from "../desktop-notices";
import type { NewMessage } from "../message-routing";
import { PushQueue } from "../web-push/queue";
import type { Attempt } from "../web-push/queue";
import { pushService } from "../web-push/send";
import type { PushSend } from "../web-push/send";
import { deviceIdFromHash } from "./devices";
import type { Waiting } from "./document-approvals";
import { isDesktop } from "./push-devices";
import type { PostgresPushDevices, PushTarget } from "./push-devices";
import type { NewWikiChange } from "./wiki-changes";

// A message just written. `viewing`: who has its conversation open now, which
// those with something to decide may have too.
export interface Arrival {
  message: Pick<NewMessage, "conversationId" | "id" | "threadId">;
  viewing: (personId: string) => boolean;
}

// One thing to tell of: what a touch opens, which devices it is for and, asked
// about each before it leaves, whether it still is.
interface News {
  opens: PushOpens;
  still: (target: PushTarget) => Promise<PushTarget | undefined>;
  targets: () => Promise<PushTarget[]>;
}

interface Options {
  // The name the person knows this installation by.
  brand: string;
  // The desktop app's, which no push service reaches.
  desktop: Pick<DesktopNotices, "idle" | "stop" | "tell">;
  log: (line: string) => void;
  send: PushSend;
}

const SAYS: Record<PushWhy, () => string> = {
  approval: () => L("core.push.approval"),
  direct: () => L("core.push.direct"),
  document: () => L("core.push.document"),
  limit: () => L("core.push.limit"),
  mention: () => L("core.push.mention"),
  message: () => L("core.push.message"),
  question: () => L("core.push.question"),
  reply: () => L("core.push.reply"),
  room: () => L("core.push.room"),
  wiki: () => L("core.push.wiki"),
};

// Files have one place for all of them, and there a newer one is quiet: someone
// may send twenty at once. So have the changes proposed to the wiki.
const QUIET: ReadonlySet<PushWhy> = new Set(["message", "document", "wiki"]);
export function noteOf(
  opens: PushOpens,
  why: PushWhy,
  { brand, lang }: { brand: string; lang: Lang }
): PushNote {
  return {
    ...opens,
    again: !QUIET.has(why),
    body: inLang(lang, SAYS[why]),
    tag: "conversationId" in opens ? `${why}:${opens.conversationId}` : why,
    title: brand,
  };
}

export class PostgresPush {
  readonly #devices: PostgresPushDevices;
  readonly #options: Options;
  readonly #queue: PushQueue;
  #reading: Promise<void> = Promise.resolve();
  #stopping = false;

  constructor(devices: PostgresPushDevices, options: Options) {
    this.#devices = devices;
    this.#options = options;
    const { log } = options;
    this.#queue = new PushQueue({
      gaveUp: (code) => {
        log(`push: a service refused a notice (${code ?? "no answer"})`);
      },
    });
  }

  arrived({ message, viewing }: Arrival): void {
    const { conversationId, id, threadId } = message;
    this.#tell({
      opens: {
        conversationId,
        ...(threadId === undefined ? {} : { threadId }),
      },
      still: async (target) =>
        viewing(target.personId)
          ? undefined
          : await this.#devices.still(message, target),
      targets: async () => await this.#devices.targets(id),
    });
  }

  waits(file: Waiting): void {
    this.#tell({
      opens: { documentId: file.id, folderId: file.folderId },
      still: async (target) => await this.#devices.stillDecides(file, target),
      targets: async () => await this.#devices.deciding(file),
    });
  }

  // A change just proposed to the wiki.
  proposed(change: NewWikiChange): void {
    this.#tell({
      opens: { changeId: change.id },
      still: async (target) =>
        await this.#devices.stillProposed(change, target),
      targets: async () => await this.#devices.proposed(change),
    });
  }

  // The ones one call left near: they are read together, "For you".
  limits(warnings: LimitWarning[]): void {
    this.#tell({
      opens: { page: "approvals" },
      still: async (target) => await this.#devices.stillNear(warnings, target),
      targets: async () => await this.#devices.administering("limit"),
    });
  }

  // The team's room for files is nearly full.
  room(): void {
    this.#tell({
      opens: { page: "approvals" },
      still: async (target) => await this.#devices.stillNearRoom(target),
      targets: async () => await this.#devices.administering("room"),
    });
  }

  // What was on its way ends before the database is closed.
  async stop(): Promise<void> {
    this.#stopping = true;
    await Promise.all([
      this.#reading,
      this.#queue.stop(),
      this.#options.desktop.stop(),
    ]);
  }

  // Everything that arrived until now has left, or waits to be tried again.
  async idle(): Promise<void> {
    await this.#reading;
    await this.#queue.idle();
    await this.#options.desktop.idle();
  }

  // One thing at a time is looked up, so a burst never takes the database's
  // connections from the chat.
  #tell(news: News): void {
    this.#reading = this.#after(this.#reading, news);
  }

  async #after(before: Promise<void>, news: News): Promise<void> {
    await before;
    if (!this.#stopping) {
      await this.#send(news);
    }
  }

  async #send(news: News): Promise<void> {
    let targets: PushTarget[] = [];
    try {
      targets = await news.targets();
    } catch {
      this.#options.log("push: could not read whom a notice is for");
    }
    for (const target of targets) {
      this.#queue.add(
        {
          key: this.#key(news, target),
          service: pushService(target.to.endpoint) ?? "",
        },
        async (signal, key) =>
          await this.#attempt(news, target, { key, signal })
      );
    }
  }

  // By its address, as the service knows it: a wait asked for one address is no
  // reason to hold what goes to the next one of the same device.
  #key(news: News, target: PushTarget): string {
    return `${target.to.endpoint} ${this.#note(news, target).tag}`;
  }

  #note({ opens }: News, { lang, why }: PushTarget): PushNote {
    return noteOf(opens, why, { brand: this.#options.brand, lang });
  }

  // Asked about each time: much can change while a notice waits.
  async #attempt(
    news: News,
    target: PushTarget,
    { key, signal }: { key: string; signal: AbortSignal }
  ): ReturnType<Attempt> {
    const now = await news.still(target);
    if (now === undefined) {
      return undefined;
    }
    // Another reason meanwhile: what the service asked for the others with that
    // one holds for it too, and it gives way to a newer one still to leave.
    const its = this.#key(news, now);
    if (its !== key) {
      return { key: its, status: "moved" };
    }
    const { keyHash, to, why } = now;
    const note = this.#note(news, now);
    if (isDesktop(to)) {
      this.#options.desktop.tell(
        deviceIdFromHash(keyHash),
        { note, why },
        async () => {
          const then = await news.still(now);
          return then && { note: this.#note(news, then), why: then.why };
        }
      );
      return { status: "sent" };
    }
    const sent = await this.#options.send(
      to,
      {
        tag: note.tag,
        text: JSON.stringify(note),
        urgent: why !== "message",
      },
      signal
    );
    if (sent.status === "gone") {
      await this.#devices.forget(keyHash, to.endpoint);
    }
    return sent;
  }
}
