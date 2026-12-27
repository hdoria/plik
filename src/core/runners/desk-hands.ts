// What a person does on one turn of a desktop, as the server passes it on.
import type { Act } from "../../runner/desk/acts.ts";
import { JobError } from "../../runner/wire.ts";
import { DeskLine } from "./desk-line";
import type { Attach } from "./desk-line";

// More than the longest text takes to be typed.
const ACT_MS = 60_000;

// In the order they came, and never twice. What waited behind one that failed
// isn't done: a password goes where the click before it would have put it.
export class DeskHands {
  private last: Promise<unknown> = Promise.resolve();
  // Those that came since the last one that failed.
  private together = { isLost: false };
  private readonly line: DeskLine;
  private readonly most: number;
  private readonly turn: number;
  private waiting = 0;

  constructor(attach: Attach, o: { most: number; turn: number }) {
    this.line = new DeskLine(attach);
    this.most = o.most;
    this.turn = o.turn;
  }

  end(): void {
    this.line.end();
  }

  // may: asked when it is their turn to be done. It throws when they may not.
  async do(all: readonly Act[], may: () => Promise<void>): Promise<void> {
    if (this.waiting >= this.most) {
      throw new JobError("crowded");
    }
    this.waiting += 1;
    const mine = this.after(this.last, all, may);
    this.last = mine.catch(() => null);
    try {
      await mine;
    } finally {
      this.waiting -= 1;
    }
  }

  private async after(
    last: Promise<unknown>,
    all: readonly Act[],
    may: () => Promise<void>
  ): Promise<void> {
    const { together } = this;
    await last;
    if (together.isLost) {
      throw new JobError("broken");
    }
    try {
      await may();
      await this.each(all);
    } catch (error) {
      together.isLost = true;
      this.together = { isLost: false };
      throw error;
    }
  }

  private async each(all: readonly Act[]): Promise<void> {
    for (const act of all) {
      // oxlint-disable-next-line no-await-in-loop -- in their order
      await this.line.ask(
        { ...act, turn: this.turn },
        ACT_MS,
        async ({ ok }) => {
          if (ok !== true) {
            throw new Error("Not done");
          }
          await Promise.resolve();
        }
      );
    }
  }
}
