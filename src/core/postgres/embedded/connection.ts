// What `pg` takes for a socket to a PostgreSQL server. What it writes goes to the embedded database, and the answers
// come back, with no port open for anyone else on the computer.
import { Duplex } from "node:stream";

import { codeOf } from "../installation";
import { CRASHED } from "./engine";
import type { Session } from "./session";
import { done, endsIt, Messages, ready, refusal, welcome } from "./wire";
import type { Status } from "./wire";

const FAILED = "25P02";
const INTERNAL = "XX000";
let connections = 0;

export class DatabaseConnection extends Duplex {
  // What the database is running for this connection.
  private asking: Buffer | undefined;
  private batch: Buffer[] = [];
  private readonly messages = new Messages();
  private session: Session | undefined;
  private status: Status = "I";
  // Of the session, when the transaction began.
  private epoch = 0;
  // The transaction ended with the thread, and the connection doesn't know it yet.
  private gone = false;
  private turn: Promise<void> = Promise.resolve();

  constructor(session: Session) {
    // `pg` looks for the close, and a stream open only one way never closes.
    super({ allowHalfOpen: false });
    this.session = session;
  }

  // As `net.Socket` does, for `pg`.
  connect(): this {
    process.nextTick(() => {
      this.emit("connect");
    });
    return this;
  }
  setNoDelay(): this {
    return this;
  }
  setKeepAlive(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- a stream has to have it
  override _read(): void {
    // Answers are pushed as they come.
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    written: () => void
  ): void {
    for (const { bytes, letter } of this.messages.take(chunk)) {
      if (letter === "") {
        connections += 1;
        this.push(welcome(connections));
      } else if (letter === "X") {
        this.next(async () => {
          await this.leave();
        });
      } else {
        this.batch.push(bytes);
        // A whole one ends with a Sync, or is a simple query.
        if (letter === "S" || letter === "Q") {
          const batch = Buffer.concat(this.batch);
          this.batch = [];
          this.next(async () => {
            await this.ask(batch);
          });
        }
      }
    }
    written();
  }

  override _final(ended: (error?: Error) => void): void {
    this.next(async () => {
      await this.leave();
      ended();
    });
  }

  override _destroy(
    error: Error | null,
    destroyed: (error: Error | null) => void
  ): void {
    if (this.asking !== undefined && !endsIt(this.asking)) {
      this.session?.abandon();
    }
    this.next(async () => {
      await this.leave();
    });
    destroyed(error);
  }

  // One after the other, as they were written.
  private next(work: () => Promise<void>): void {
    const before = this.turn;
    this.turn = (async () => {
      await before;
      try {
        await work();
      } catch (error) {
        this.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  }

  private async ask(batch: Buffer): Promise<void> {
    const { session } = this;
    if (session === undefined || this.destroyed) {
      return;
    }
    if (this.status !== "I" && this.epoch !== session.epoch) {
      this.crash(session, "the embedded database stopped in the transaction");
      return;
    }
    if (this.gone) {
      this.push(this.afterGone(batch));
      return;
    }
    try {
      await session.take(this);
      if (this.destroyed) {
        // It went away while it waited. What it does next is leave.
        return;
      }
      this.asking = batch;
      const { answer, status } = await session.run(batch);
      this.asking = undefined;
      if (this.status === "I") {
        this.epoch = session.epoch;
      }
      this.status = status;
      this.push(answer);
    } catch (error) {
      this.asking = undefined;
      if (this.status !== "I") {
        this.lose(session);
      }
      const said = error instanceof Error ? error.message : String(error);
      if (codeOf(error) === CRASHED) {
        this.crash(session, said);
        return;
      }
      this.push(
        Buffer.concat([
          refusal(codeOf(error) ?? INTERNAL, said),
          ready(this.gone ? "E" : "I"),
        ])
      );
    }
    if (this.status === "I") {
      session.give(this);
    }
  }

  // As when PostgreSQL crashes: nobody knows what became of what was running, so the connection ends too. Never a
  // plain ROLLBACK to a COMMIT, which nobody reads: whoever asked for it would take the transaction for kept.
  private crash(session: Session, said: string): void {
    this.status = "I";
    session.give(this);
    this.session = undefined;
    this.push(refusal(CRASHED, said));
    this.push(null);
  }

  // The rest of the transaction must not run outside it.
  private lose(session: Session): void {
    this.gone = true;
    this.status = "I";
    session.give(this);
  }

  // As PostgreSQL does with a transaction that failed.
  private afterGone(batch: Buffer): Buffer {
    if (endsIt(batch)) {
      this.gone = false;
      return Buffer.concat([done("ROLLBACK"), ready("I")]);
    }
    return Buffer.concat([
      refusal(
        FAILED,
        "current transaction is aborted, commands ignored until end of transaction block"
      ),
      ready("E"),
    ]);
  }

  private async leave(): Promise<void> {
    const { session } = this;
    if (session === undefined) {
      return;
    }
    this.session = undefined;
    try {
      if (this.status !== "I") {
        await session.undo();
      }
    } finally {
      session.give(this);
      if (!this.destroyed) {
        this.push(null);
      }
    }
  }
}
