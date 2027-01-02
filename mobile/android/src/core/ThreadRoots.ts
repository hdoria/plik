import type { Message } from "./Models";

/**
 * Where the first message of a thread is. `here`: on this phone. `gone`: the server said that it is no longer there.
 * `looking`: the server is still to say. `unsure`: it couldn't be asked, and nobody knows.
 */
export type ThreadStanding = "gone" | "here" | "looking" | "unsure";

/** What one question to the server brought. `stale`: a whole state came meanwhile, and the answer is from before it. */
export type ThreadLook = "gone" | "here" | "stale" | "unsure";

/** How many times one look asks, when a whole state keeps coming first. */
const MOST_ASKED = 3;

/**
 * Where a reply that waited may go. `sure`: the first message is here as the server has it (History.sure). One from an
 * older page may have been deleted since: the server is asked, and until it answers the reply stays, even with the
 * thread on the screen.
 */
export const threadForReply = async (
  sure: () => boolean,
  look: () => Promise<ThreadStanding>
): Promise<ThreadStanding> => {
  if (sure()) {
    return "here";
  }
  const found = await look();
  return found === "here" && !sure() ? "unsure" : found;
};

/**
 * The first messages of threads that are not on this phone, and what the server said of them. A thread without its first
 * message shows nothing in its place, and takes no reply: an older server would write it in the channel. Only the server
 * says that one is gone. The Store asks, and the screens show it.
 */
export class ThreadRoots {
  private readonly told = new Map<string, "gone" | "unsure">();
  private readonly looks = new Map<string, Promise<void>>();
  private times = 0;

  /**
   * How many times what was said stopped holding (opened). With each, a screen still looking asks again: what the last
   * question brought may have gone before it was ever drawn.
   */
  get round(): number {
    return this.times;
  }

  /** `root`: the message with this id, if it is here. `online`: there is a line to ask through, or one is opening. */
  standing(
    rootId: string,
    conversationId: string,
    root: Message | null,
    online: boolean
  ): ThreadStanding {
    if (root !== null) {
      return root.conversationId === conversationId ? "here" : "gone";
    }
    const told = this.told.get(rootId);
    if (told === "gone") {
      return "gone";
    }
    return online && told === undefined ? "looking" : "unsure";
  }

  /** Deleted for good, the server said. */
  removed(ids: readonly string[]): void {
    for (const id of ids) {
      this.told.set(id, "gone");
    }
  }

  /** A whole state came, or this person left: what was said before may not hold any more. */
  opened(): void {
    this.told.clear();
    this.times += 1;
  }

  /** Asks for one, a single time for whoever waits for it. A question that fails leaves it in doubt. */
  async look(rootId: string, ask: () => Promise<ThreadLook>): Promise<void> {
    let look = this.looks.get(rootId);
    if (look === undefined) {
      if (this.told.get(rootId) === "unsure") {
        this.told.delete(rootId);
      }
      look = this.asked(rootId, ask);
      this.looks.set(rootId, look);
    }
    await look;
  }

  private async asked(
    rootId: string,
    ask: () => Promise<ThreadLook>
  ): Promise<void> {
    let found: ThreadLook = "stale";
    try {
      for (let left = MOST_ASKED; found === "stale" && left > 0; left -= 1) {
        // oxlint-disable-next-line no-await-in-loop -- each one is only asked for once the last came too late
        found = await ask();
      }
    } catch {
      found = "unsure";
    }
    this.looks.delete(rootId);
    if (found === "here") {
      this.told.delete(rootId);
    } else if (found === "gone" || this.told.get(rootId) !== "gone") {
      this.told.set(rootId, found === "gone" ? "gone" : "unsure");
    }
  }
}
