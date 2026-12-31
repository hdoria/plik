// The thread of an embedded database, seen from the server: one question at a time, each with its answer. PGlite can't
// stop a query that takes too long, so the thread ends instead and another starts on the same folder. What was
// confirmed is there, as after a crash of any PostgreSQL.
import { once } from "node:events";
import path from "node:path";
import { setFlagsFromString } from "node:v8";
import { Worker } from "node:worker_threads";

import type { Answer, Ask, ThreadData } from "./thread";
import { coded, statusOf } from "./wire";
import type { Status } from "./wire";

// Beside this file in the tests, and beside the server in a build (electron.vite.config.ts).
const THREAD = import.meta.filename.endsWith(".ts")
  ? path.join(import.meta.dirname, "thread.ts")
  : path.join(import.meta.dirname, "database-thread.js");

// Now and then Node 24 ends the whole process when a thread takes the place of one that ended. All threads share the
// compiled code that calls JavaScript from WebAssembly, and V8 may free some of it twice (nodejs/node, issue 66366).
// So V8 frees none: a module's code still goes with the module, and what a thread leaves of the shared code stays.
// It is asked for here because NODE_OPTIONS and a thread's `execArgv` refuse it. It can go once the Node that runs this
// has V8's fix: Node 22 and 26 don't have the fault.
const KEEP_COMPILED_CODE = "--no-wasm-code-gc";

// Making the database, or taking up what a crash left.
const START_MS = 120_000;

// Putting it away. Past it the thread ends as it is, and the next start recovers.
const CLOSE_MS = 30_000;

const QUERY_CANCELED = "57014";
const CANCELED = "canceling statement due to statement timeout";
export const CRASHED = "57P02";

const closed = (): Error => coded(CRASHED, "the embedded database is closed");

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
  // Closed: the folder may be someone else's by now, so no other thread goes in.
  private ended = false;
  private running: Promise<Worker> | undefined;
  // Whoever asked went away before the thread was there to be asked.
  private unwanted = false;
  // The one of `running`, once it is open.
  private thread: Worker | undefined;

  constructor(data: ThreadData) {
    this.data = data;
  }

  async start(): Promise<void> {
    await this.ready();
  }

  // `limitMs`: 0 is no limit, as in PostgreSQL.
  async raw(
    bytes: Buffer,
    limitMs = 0
  ): Promise<{ answer: Buffer; status: Status }> {
    const said = await this.ask({ bytes, kind: "raw" }, limitMs);
    if (said.kind !== "raw") {
      throw new Error(`the database answered ${said.kind}`);
    }
    const { buffer, byteLength, byteOffset } = said.bytes;
    const answer = Buffer.from(buffer, byteOffset, byteLength);
    const status = statusOf(answer);
    if (status === undefined) {
      // PGlite says nothing of its own of what broke it, and PostgreSQL stops there: what it was doing may be kept or not.
      const error = coded(CRASHED, "the embedded database stopped answering");
      if (this.thread !== undefined) {
        await this.lose(this.thread, error);
      }
      throw error;
    }
    return { answer, status };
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

  // Puts everything away, so the next start has nothing to recover. However it ends, no thread is in the folder after it.
  async close(): Promise<void> {
    const { running } = this;
    try {
      if (running !== undefined) {
        await this.ask({ kind: "close" }, CLOSE_MS);
      }
    } finally {
      await this.stop();
    }
  }

  // Ends the thread as it is. What was confirmed is on the disk, and nobody knows what became of what was running.
  async stop(): Promise<void> {
    this.ended = true;
    try {
      await this.running;
    } catch {
      // It didn't open, and whoever asked it to was told.
    }
    if (this.thread !== undefined) {
      await this.lose(this.thread, closed());
    }
    await this.gone;
  }

  // Nobody waits for what is running any more: it may take this long, and no longer.
  abandon(ms: number): void {
    const { asked, thread } = this;
    if (asked === undefined || thread === undefined) {
      this.unwanted = true;
      return;
    }
    this.cancelIn(ms, asked, thread).unref();
  }

  private cancelIn(ms: number, asked: Asked, thread: Worker): NodeJS.Timeout {
    return setTimeout(() => {
      // After a pause of the whole process, Node looks at the clock before it looks at an answer that is already here.
      setImmediate(() => {
        if (this.asked === asked) {
          void this.lose(thread, coded(QUERY_CANCELED, CANCELED));
        }
      });
    }, ms);
  }

  private async ready(): Promise<Worker> {
    if (this.ended) {
      throw closed();
    }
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
    setFlagsFromString(KEEP_COMPILED_CODE);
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
    this.thread = thread;
    return thread;
  }

  // The next question starts another.
  private async lose(thread: Worker, error: Error): Promise<void> {
    if (this.over.has(thread)) {
      return;
    }
    this.losses += 1;
    this.running = undefined;
    this.thread = undefined;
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
    this.unwanted = false;
    const thread = await this.ready();
    if (this.over.has(thread)) {
      throw closed();
    }
    if (this.unwanted) {
      throw coded(QUERY_CANCELED, CANCELED);
    }
    if (this.asked !== undefined) {
      throw new Error("the embedded database takes one question at a time");
    }
    let late: NodeJS.Timeout | undefined;
    try {
      // oxlint-disable-next-line promise/avoid-new -- a thread answers with an event
      return await new Promise<Answer>((resolve, reject) => {
        const asked = { fail: reject, settle: resolve };
        this.asked = asked;
        if (limitMs > 0) {
          late = this.cancelIn(limitMs, asked, thread);
        }
        thread.ref();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
        thread.postMessage(question);
      });
    } finally {
      clearTimeout(late);
    }
  }
}
