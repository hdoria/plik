// PGlite is one session of PostgreSQL. Every connection of the server shares it, one at a time: for one batch, or for
// as long as its transaction lasts.
import type { Engine } from "./engine";
import { coded, endsIt, statusOf } from "./wire";
import type { Status } from "./wire";

// Someone who waits longer than this waits for whoever is waiting for them.
const TURN_MS = 60_000;
// For what was running when its connection went away. PostgreSQL would let it run to its end, beside the others.
const ABANDONED_MS = 5000;
export const NO_TURN = "55P03";

interface Waiting {
  who: object;
  go: () => void;
  refuse: (error: Error) => void;
}
const closed = (): Error => new Error("the embedded database is closed");

export class Session {
  // After each batch that leaves no transaction open.
  used: (() => void) | undefined;
  private readonly engine: Engine;
  private readonly turnMs: number;
  private holder: object | undefined;
  private ended = false;
  private limitMs = 0;
  private queue: Waiting[] = [];

  constructor(engine: Engine, turnMs = TURN_MS) {
    this.engine = engine;
    this.turnMs = turnMs;
  }

  // Changes when the database had to start again: a transaction from before is no more.
  get epoch(): number {
    return this.engine.losses;
  }

  async take(who: object): Promise<void> {
    if (this.ended) {
      throw closed();
    }
    if (this.holder === who) {
      return;
    }
    if (this.holder === undefined) {
      this.holder = who;
      return;
    }
    // oxlint-disable-next-line promise/avoid-new -- someone else's end is what it waits for
    await new Promise<void>((resolve, reject) => {
      const waiting: Waiting = {
        go: () => {
          clearTimeout(late);
          resolve();
        },
        refuse: (error) => {
          clearTimeout(late);
          reject(error);
        },
        who,
      };
      const late = setTimeout(() => {
        this.queue = this.queue.filter((one) => one !== waiting);
        reject(
          coded(
            NO_TURN,
            `another transaction held the database for more than ${this.turnMs} ms`
          )
        );
      }, this.turnMs);
      this.queue.push(waiting);
    });
  }

  give(who: object): void {
    if (this.holder !== who) {
      return;
    }
    const next = this.queue.shift();
    this.holder = next?.who;
    next?.go();
  }

  // One batch of whoever has the turn.
  async run(batch: Buffer): Promise<{ answer: Buffer; status: Status }> {
    let answer: Buffer;
    try {
      // As in PostgreSQL, the end of a transaction is never cut in the middle: nobody would know if it was kept.
      answer = await this.engine.raw(batch, endsIt(batch) ? 0 : this.limitMs);
    } catch (error) {
      // The transaction ended with it, and its limit too.
      this.limitMs = 0;
      throw error;
    }
    const status = statusOf(answer);
    // PGlite never looks at `statement_timeout`, so the server keeps it (engine.ts).
    const maySet = batch.includes("statement_timeout");
    if (status !== "E" && (maySet || (this.limitMs > 0 && status === "I"))) {
      const [set] = await this.engine.rows(
        "SELECT setting FROM pg_settings WHERE name = 'statement_timeout'"
      );
      this.limitMs = Number(set?.setting ?? 0);
    }
    if (status === "I") {
      this.used?.();
    }
    return { answer, status };
  }

  // The end of a transaction whose connection left it open.
  async undo(): Promise<void> {
    this.limitMs = 0;
    await this.engine.rows("ROLLBACK");
  }

  // The connection of what is running went away.
  abandon(): void {
    this.engine.abandon(ABANDONED_MS);
  }

  // Once whoever has the turn is done. Whoever keeps it past the limit loses it, with what they didn't confirm.
  async end(): Promise<void> {
    const me = {};
    let mine = true;
    try {
      await this.take(me);
    } catch {
      mine = false;
    }
    this.ended = true;
    for (const { refuse } of this.queue.splice(0)) {
      refuse(closed());
    }
    await (mine ? this.engine.close() : this.engine.stop());
  }

  // The session for one statement that is no connection's.
  async alone(sql: string): Promise<Record<string, unknown>[]> {
    const me = {};
    await this.take(me);
    try {
      return await this.engine.rows(sql);
    } finally {
      this.give(me);
    }
  }
}
