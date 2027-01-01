// A computer open for an agent (computers.ts, docs/adr/0016). Every step asks
// again, in the transaction that hands it to the runner and under the lock a
// change of who may do what waits for, whether it may go on. While it is open
// that is asked again every few seconds, between steps too, and a no ends it.
// What is run and what comes back is never kept or logged here.
import type { Duplex } from "node:stream";
import { setTimeout } from "node:timers/promises";

import { eq } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { BOX_LIMITS } from "../../runner/protocol.ts";
import type { BoxKind, Ran } from "../../runner/protocol.ts";
import { JobError, WIRE } from "../../runner/wire.ts";
import type {
  Copy,
  Files,
  JobRequest,
  Mark,
  Refused,
  RefusedFor,
} from "../../runner/wire.ts";
import type { Done, RunnerLine } from "../runners/line.ts";
import { refuse, shareAdministration } from "./administration";
import { drizzleOn } from "./drizzle";
import { runners as runnersTable } from "./schema";
import { still, transaction } from "./transaction";

// The kind of box agents run code in.
export const CODE = "code";
// What each step may take past the time it was given: finding a box that is
// back, or a file going both ways.
const OPEN_MS = 75_000;
const FILE_MS = 130_000;
const GRACE_MS = 30_000;
// A desktop's files come after all that OPEN_MS is for: its runner reads the
// whole copy, to see that it is as it was written, and then gives it to the box.
const READ_MS = 60_000;
const BRING_MS = READ_MS + BOX_LIMITS.keepMs + GRACE_MS;
// To pass a desktop on, and to keep its files. Its runner does one at a time, so
// each may wait for one of the other.
const PASS_MS = BOX_LIMITS.passMs + GRACE_MS;
const KEEP_MS = PASS_MS + BOX_LIMITS.keepMs + GRACE_MS;
const BOTH_MS = PASS_MS + KEEP_MS;
const WATCH_MS = 5000;

// May this go on? Asked in the transaction of each step.
export type Permit = (c: PoolClient, op?: JobRequest["op"]) => Promise<boolean>;
// Why what runs there may not go to a place. Asked in the transaction that
// answers, after whether it may go on. kept: once that one ends, whether what it
// wrote stayed.
export type Network = (
  c: PoolClient,
  url: URL,
  kept: () => Promise<boolean>
) => Promise<RefusedFor | undefined>;

export class Computer {
  private readonly env: string;
  private readonly kind: BoxKind;
  // The one it was opened on: a removed runner's is never asked for again.
  private readonly line: RunnerLine;
  private readonly network: Network | undefined;
  private readonly permit: Permit;
  private readonly pool: Pool;
  private readonly runner: string;
  private readonly signal: AbortSignal | undefined;
  private readonly closed: ((computer: Computer) => void) | undefined;
  // The checks above, from the first step on.
  private asking: Promise<void> | undefined;
  private refused = false;
  private readonly end = (): void => {
    this.close();
  };

  // kind: of a box, one for code unless it says. signal: ends it. closed: told
  // each time close is called. network: unset, it has none.
  constructor(o: {
    env: string;
    kind?: BoxKind;
    line: RunnerLine;
    network?: Network | undefined;
    permit: Permit;
    pool: Pool;
    runner: string;
    signal?: AbortSignal | undefined;
    closed?: ((computer: Computer) => void) | undefined;
  }) {
    this.env = o.env;
    this.kind = o.kind ?? CODE;
    this.line = o.line;
    this.network = o.network;
    this.permit = o.permit;
    this.pool = o.pool;
    this.runner = o.runner;
    this.signal = o.signal;
    this.closed = o.closed;
    this.signal?.addEventListener("abort", this.end, { once: true });
  }

  get isOpen(): boolean {
    return this.line.holds(this.env);
  }

  // files: of a desktop, the ones it begins with and keeps.
  async start(lifeMs: number, files?: Files): Promise<void> {
    const request = { env: this.env, lifeMs, op: "open" } as const;
    const { network } = this;
    if (files !== undefined) {
      await this.step({ ...request, files }, { ms: OPEN_MS + BRING_MS });
      return;
    }
    await (network === undefined
      ? this.step(request, { ms: OPEN_MS })
      : this.step(
          { ...request, network: true },
          {
            ms: OPEN_MS,
            reach: async (url) => await this.mayReach(network, url),
          }
        ));
  }

  async run(o: {
    command: string;
    output: number;
    timeoutMs: number;
  }): Promise<Ran & { refused?: Refused[] }> {
    const { ran, refused = [] } = await this.step(
      { ...o, env: this.env, op: "run" },
      { ms: o.timeoutMs + GRACE_MS }
    );
    if (ran === undefined) {
      throw new JobError("broken");
    }
    return { ...ran, refused };
  }

  async put(path: string, data: Uint8Array): Promise<void> {
    await this.step(
      { env: this.env, op: "put", path, size: data.length },
      { data, ms: FILE_MS }
    );
  }

  async get(path: string, most: number): Promise<Uint8Array> {
    const { file } = await this.step(
      { env: this.env, most, op: "get", path },
      { ms: FILE_MS }
    );
    if (file === undefined) {
      throw new JobError("broken");
    }
    return file;
  }

  // A desktop goes to another turn, and with `fresh` everything on it is closed
  // first. One that isn't passed on ends, so ask for one at a time.
  async pass(turn: number, fresh: boolean): Promise<void> {
    await this.step(
      { env: this.env, fresh, op: "pass", turn },
      { ms: BOTH_MS }
    );
  }

  // Its files, in the place of the copy before. ends: for the last time, and
  // nothing goes on in it after. When it fails, the copy before is still there,
  // and unless it was the last time the desktop goes on.
  async save(o: { ends: boolean; mark: Mark; spare: Mark }): Promise<Copy> {
    const { kept } = await this.step(
      { ...o, env: this.env, op: "save" },
      { ms: BOTH_MS }
    );
    if (kept === undefined) {
      throw new JobError("broken");
    }
    return kept;
  }

  // A line to something that goes on there. The checks above cut it with the
  // computer. Whoever may see or do less than that is the caller's to know.
  async attach(to: string): Promise<Duplex> {
    const { live } = await this.step(
      { env: this.env, op: "attach", to },
      { ms: WIRE.attachMs }
    );
    if (live === undefined) {
      throw new JobError("broken");
    }
    return live;
  }

  // With whatever is running there and every file in it. Nothing may hold on to
  // this one after: permit reaches the whole answer, files included, and Node
  // keeps a signal made of others for as long as someone listens to it.
  close(): void {
    this.signal?.removeEventListener("abort", this.end);
    this.line.close(this.env);
    this.closed?.(this);
  }

  private async allowed(
    c: PoolClient,
    op?: JobRequest["op"]
  ): Promise<boolean> {
    await shareAdministration(c);
    const there = await drizzleOn(c)
      .select({ id: runnersTable.id })
      .from(runnersTable)
      .where(eq(runnersTable.id, this.runner));
    const may = there.length > 0 && (await this.permit(c, op));
    // Ended before there was anything to close: nothing opens after it.
    return may && this.signal?.aborted !== true;
  }

  // Each connection asks, as each step does. A no to the whole of it ends it.
  private async mayReach(
    network: Network,
    url: URL
  ): Promise<RefusedFor | "yes"> {
    // In an object: transaction undoes what answers with words, and a refusal
    // may be in the history by then.
    const answer: Promise<{ said: RefusedFor | "yes" | undefined }> =
      transaction(this.pool, async (c) => ({
        said: (await this.allowed(c))
          ? ((await network(c, url, kept)) ?? "yes")
          : undefined,
      }));
    const kept = async (): Promise<boolean> => {
      try {
        await answer;
        return true;
      } catch {
        return false;
      }
    };
    const { said } = await answer;
    if (said === undefined) {
      this.refused = true;
      this.close();
      refuse("not-allowed");
    }
    return said;
  }

  // The order leaves in the transaction that allowed it. Its answer is waited
  // for outside.
  private async step(
    request: JobRequest,
    o: Parameters<RunnerLine["ask"]>[2]
  ): Promise<Done> {
    const { answer } = await transaction(this.pool, async (c) => {
      if (!(await this.allowed(c, request.op))) {
        refuse("not-allowed");
      }
      const asked = this.line.ask(request, this.kind, o);
      // Told by whoever waits for it below, also if the commit fails first.
      asked.catch(() => null);
      return { answer: asked };
    }).catch((error: unknown) => {
      this.close();
      throw error;
    });
    this.asking ??= this.keepAsking();
    try {
      return await answer;
    } catch (error) {
      if (this.refused) {
        refuse("not-allowed");
      }
      throw error;
    }
  }

  // Until it is closed, here, by its runner or at its time.
  private async keepAsking(): Promise<void> {
    const check = still(this.pool, async (c) => await this.allowed(c));
    await setTimeout(WATCH_MS, undefined, { ref: false });
    while (this.line.holds(this.env)) {
      // oxlint-disable-next-line no-await-in-loop -- one check after the other
      if (!(await check())) {
        this.refused = true;
        this.close();
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await setTimeout(WATCH_MS, undefined, { ref: false });
    }
  }
}
