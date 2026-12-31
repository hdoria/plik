// The thread of an embedded database, seen from the server: one question at a time, each with its answer. PGlite can't
// stop a query that takes too long, so the thread ends instead and another starts on the same folder. What was
// confirmed is there, as after a crash of any PostgreSQL.
import { once } from "node:events";
import path from "node:path";
import { Worker } from "node:worker_threads";

import type { Answer, Ask, ThreadData } from "./thread";
import { coded } from "./wire";

// Beside this file in the tests, and beside the server in a build (electron.vite.config.ts).
const THREAD = import.meta.filename.endsWith(".ts")
  ? path.join(import.meta.dirname, "thread.ts")
  : path.join(import.meta.dirname, "database-thread.js");

// Making the database, or taking up what a crash left.
const START_MS = 120_000;

// Putting it away. Past it the thread ends as it is, and the next start recovers.
const CLOSE_MS = 30_000;

const QUERY_CANCELED = "57014";
export const CRASHED = "57P02";

interface Asked {
  settle: (answer: Answer) => void;
  fail: (error: Error) => void;
}

export class Engine {
  // How many times the thread was lost, with whatever transaction was open.
  losses = 0;
  private readonly data: ThreadData;
  // Of the thread before, which must be out of the folder before another goes in.
  private gone: Promise<unknown> = Promise.resolve();
  private readonly over = new WeakSet<Worker>();
  private asked: Asked | undefined;
  private running: Promise<Worker> | undefined;

  constructor(data: ThreadData) {
    this.data = data;
  }

  async start(): Promise<void> {
    await this.thread();
  }

  // `limitMs`: 0 is no limit, as in PostgreSQL.
  async raw(bytes: Buffer, limitMs = 0): Promise<Buffer> {
    const answer = await this.ask({ bytes, kind: "raw" }, limitMs);
    if (answer.kind !== "raw") {
      throw new Error(`the database answered ${answer.kind}`);
    }
    const { buffer, byteLength, byteOffset } = answer.bytes;
    return Buffer.from(buffer, byteOffset, byteLength);
  }

  async rows(sql: string): Promise<Record<string, unknown>[]> {
    const answer = await this.ask({ kind: "sql", sql });
    if (answer.kind === "refused") {
      throw coded(answer.code, answer.message);
    }
    if (answer.kind !== "sql") {
      throw new Error(`the database answered ${answer.kind}`);
    }
    return answer.rows;
  }

  // Puts everything away, so the next start has nothing to recover.
  async close(): Promise<void> {
    const { running } = this;
    if (running === undefined) {
      return;
    }
    await this.ask({ kind: "close" }, CLOSE_MS);
    this.running = undefined;
    await this.retire(await running);
  }

  private async thread(): Promise<Worker> {
    this.running ??= this.boot();
    try {
      return await this.running;
    } catch (error) {
      this.running = undefined;
      throw error;
    }
  }

  private async boot(): Promise<Worker> {
    await this.gone;
    const thread = new Worker(THREAD, { workerData: this.data });
    const late = AbortSignal.timeout(START_MS);
    try {
      await once(thread, "message", { signal: late });
    } catch (error) {
      await this.retire(thread);
      throw late.aborted
        ? new Error(`the database took more than ${START_MS} ms to open`, {
            cause: error,
          })
        : error;
    }
    thread.on("message", (answer: Answer) => {
      if (answer.kind === "failed") {
        // PostgreSQL's own refusals come inside an answer. This is PGlite's, and says nothing of what state it is in.
        void this.lose(thread, coded(CRASHED, answer.message));
        return;
      }
      const { asked } = this;
      this.asked = undefined;
      thread.unref();
      asked?.settle(answer);
    });
    const stopped = (cause: unknown): void => {
      const error = coded(CRASHED, "the embedded database stopped", cause);
      void this.lose(thread, error);
    };
    thread.on("error", stopped);
    thread.on("exit", stopped);
    // Alone, an open database doesn't keep the process up.
    thread.unref();
    return thread;
  }

  // The next question starts another.
  private async lose(thread: Worker, error: Error): Promise<void> {
    if (this.over.has(thread)) {
      return;
    }
    this.losses += 1;
    this.running = undefined;
    const { asked } = this;
    this.asked = undefined;
    await this.retire(thread);
    asked?.fail(error);
  }

  private async retire(thread: Worker): Promise<void> {
    this.over.add(thread);
    this.gone = thread.terminate();
    await this.gone;
  }

  private async ask(question: Ask, limitMs = 0): Promise<Answer> {
    const thread = await this.thread();
    if (this.asked !== undefined) {
      throw new Error("the embedded database takes one question at a time");
    }
    let late: NodeJS.Timeout | undefined;
    if (limitMs > 0) {
      const error = coded(
        QUERY_CANCELED,
        "canceling statement due to statement timeout"
      );
      late = setTimeout(() => {
        void this.lose(thread, error);
      }, limitMs);
    }
    try {
      // oxlint-disable-next-line promise/avoid-new -- a thread answers with an event
      return await new Promise<Answer>((resolve, reject) => {
        this.asked = { fail: reject, settle: resolve };
        thread.ref();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
        thread.postMessage(question);
      });
    } finally {
      clearTimeout(late);
    }
  }
}
