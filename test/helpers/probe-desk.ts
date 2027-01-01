/* oxlint-disable max-classes-per-file -- the two halves of one probe */
// Never to merge: the fake desktop, saying what is asked of it and when, whose
// last try to keep its files can be late, or go well when it shouldn't.
import { setTimeout } from "node:timers/promises";

import { Store } from "../../src/runner/store.ts";
import { FakeDesk } from "./fake-desk";

// The machine's folder, slow to erase or to say that it did.
export class ProbeStore extends Store {
  private readonly slow: { after?: number; before?: number };

  constructor(folder: string, slow: { after?: number; before?: number }) {
    super(folder, 0);
    this.slow = slow;
  }

  override async erase(
    ...asked: Parameters<Store["erase"]>
  ): ReturnType<Store["erase"]> {
    await setTimeout(this.slow.before ?? 0);
    const done = await super.erase(...asked);
    await setTimeout(this.slow.after ?? 0);
    return done;
  }
}

export class ProbeDesk extends FakeDesk {
  private readonly began = Date.now();
  private readonly how: { kept?: boolean; late?: boolean; name: string };

  constructor(how: { kept?: boolean; late?: boolean; name: string }) {
    super("1");
    this.how = how;
  }

  notes(what: string): void {
    const at = String(Date.now() - this.began).padStart(6);
    // oxlint-disable-next-line no-console -- it is what the probe is for
    console.log(`PROBE ${this.how.name} ${at} ms ${what}`);
  }

  override async keep(...asked: Parameters<FakeDesk["keep"]>): Promise<number> {
    const ends = asked.some(
      (one) => typeof one === "object" && "ends" in one && one.ends
    );
    const what = `"${this.desktop}"${ends ? ", for the last time" : ""}`;
    this.notes(`asked to keep ${what}`);
    if (ends && this.how.late === true) {
      await setTimeout(5000);
    }
    if (ends && this.how.kept === true) {
      this.unkept = undefined;
    }
    try {
      const size = await super.keep(...asked);
      this.notes(`KEPT ${what}`);
      return size;
    } catch (error) {
      this.notes(`did not keep ${what}`);
      throw error;
    }
  }

  override async close(env: string): Promise<void> {
    this.notes("its machine is done with it");
    await super.close(env);
  }
}
