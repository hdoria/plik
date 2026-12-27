// Whether the internet of each runner is out (docs/agent-computers.md): it was
// seen with a way out once, and has none for a while. Nothing is said of one
// that wasn't: it may only have been started without. That it was seen is kept
// with the runner, because what stops a way out is often the machine starting
// again, and the server with it.
import { and, eq, isNull } from "drizzle-orm";
import type { Pool } from "pg";

import type { Runners } from "../runners/runners.ts";
import { drizzleOn } from "./drizzle";
import { CODE } from "./open-computer";
import { runners as runnersTable } from "./schema";
import { transaction } from "./transaction";

// A runner that has just started may say that it has none before it finds it,
// and says so again at its second look, half a minute later at most.
const SETTLE_MS = 60_000;

export interface RunnerInternetOptions {
  // Told when one goes out or comes back.
  changed?: (() => void) | undefined;
  runners: Runners;
  // One line for whoever runs the server, once for each change.
  say?: ((line: string) => void) | undefined;
  settleMs?: number | undefined;
}

export class RunnerInternet {
  // Those the database is known to have as seen.
  private readonly kept = new Set<string>();
  private readonly o: RunnerInternetOptions;
  // The names of those that are out.
  private readonly out = new Map<string, string>();
  private readonly pool: Pool;
  private readonly waits = new Map<string, NodeJS.Timeout>();

  constructor(pool: Pool, o: RunnerInternetOptions) {
    this.pool = pool;
    this.o = o;
  }

  // Undefined of a runner that isn't connected: it stays as it was.
  isOut(id: string): boolean {
    return this.out.has(id) && this.hasOne(id) === false;
  }

  anyOut(): boolean {
    return [...this.out.keys()].some((id) => this.isOut(id));
  }

  // Called each time a runner says something new.
  look(): void {
    const lines = new Map(this.o.runners.all());
    for (const id of new Set([...this.out.keys(), ...this.waits.keys()])) {
      if (!lines.has(id)) {
        this.out.delete(id);
        this.settled(id);
      }
    }
    for (const id of lines.keys()) {
      const has = this.hasOne(id);
      if (has !== false) {
        this.settled(id);
      }
      if (has === true) {
        void this.came(id);
      } else if (has === false && !this.out.has(id) && !this.waits.has(id)) {
        const { settleMs = SETTLE_MS } = this.o;
        const wait = setTimeout(() => {
          void this.went(id);
        }, settleMs);
        this.waits.set(id, wait.unref());
      }
    }
  }

  // Without making a line for one that was removed.
  private hasOne(id: string): boolean | undefined {
    const found = this.o.runners.all().find(([one]) => one === id);
    return found?.[1].hasOut(CODE);
  }

  private settled(id: string): void {
    clearTimeout(this.waits.get(id));
    this.waits.delete(id);
  }

  private async came(id: string): Promise<void> {
    const name = this.out.get(id);
    if (name !== undefined) {
      this.out.delete(id);
      this.o.say?.(
        `The agents' computer ${JSON.stringify(name)} has its internet back`
      );
      this.o.changed?.();
    }
    if (this.kept.has(id)) {
      return;
    }
    this.kept.add(id);
    try {
      await transaction(
        this.pool,
        async (c) =>
          await drizzleOn(c)
            .update(runnersTable)
            .set({ networkSeenAt: Date.now() })
            .where(
              and(eq(runnersTable.id, id), isNull(runnersTable.networkSeenAt))
            )
      );
    } catch {
      // With the next thing it says.
      this.kept.delete(id);
    }
  }

  private async went(id: string): Promise<void> {
    this.waits.delete(id);
    let name: string | undefined;
    try {
      const [row] = await transaction(
        this.pool,
        async (c) =>
          await drizzleOn(c)
            .select({
              name: runnersTable.name,
              seen: runnersTable.networkSeenAt,
            })
            .from(runnersTable)
            .where(eq(runnersTable.id, id))
      );
      name = typeof row?.seen === "number" ? row.name : undefined;
    } catch {
      // The database may be back by the next time.
      this.look();
      return;
    }
    // It may have come back meanwhile, or another may have told.
    if (name === undefined || this.out.has(id) || this.hasOne(id) !== false) {
      return;
    }
    this.out.set(id, name);
    this.o.say?.(
      `The agents' computer ${JSON.stringify(name)} lost its internet. Start its program again (docs/agent-computers.md)`
    );
    this.o.changed?.();
  }
}
