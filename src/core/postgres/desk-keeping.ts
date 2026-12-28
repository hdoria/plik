// The files of agents' desktops, which are on runners and never pass through
// here (docs/adr/0021, "Em qual executor ela mora"): on which runner a desktop
// opens and with which copy, the marks of the next ones, and what is to be
// erased. What is written down is in desk-homes.ts, and what follows from it in
// ../desk-files.ts.
//
// Whoever calls this opens one desktop of an agent at a time.
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import type { Pool } from "pg";

import { JobError } from "../../runner/wire.ts";
import type { Copy, Files, Mark } from "../../runner/wire.ts";
import { L } from "../../shared/lang";
import { counted, isLivedIn, nextMarks, NONE, opening } from "../desk-files.ts";
import type { RunnerLine } from "../runners/line.ts";
import type { Runners } from "../runners/runners.ts";
import {
  deskHome,
  erasedOn,
  erasuresOf,
  erasuresOn,
  settleDesk,
} from "./desk-homes";
import type { Erasure, Found } from "./desk-homes";
import { drizzleOn } from "./drizzle";
import { SaidRefusal } from "./said-refusal";
import { runners as runnersTable } from "./schema";
import { transaction } from "./transaction";

const FIND_MS = 30_000;
// Its runner waits for the desktop that had them to be over (OPEN_MS in
// ../../runner/serve.ts).
const ERASE_MS = 60_000;

// It doesn't open before somebody chooses (Opening, in ../desk-files.ts). found:
// the copy they may choose. Unset, it can only begin empty.
export interface Asking {
  asks: "gone" | "other";
  found?: Found | undefined;
}

export interface Place {
  line: RunnerLine;
  runnerId: string;
}

export class DeskKeeping {
  // Of this server, so that a runner never gives its files to another one's.
  private readonly installation: string;
  private readonly pool: Pool;
  private readonly runners: Runners;

  constructor(pool: Pool, o: { installation: string; runners: Runners }) {
    this.pool = pool;
    this.installation = o.installation;
    this.runners = o.runners;
  }

  // Whether any runner connected now can keep files.
  get isThere(): boolean {
    return this.places().length > 0;
  }

  // The runners it may open on. The one that has its files, or any, when it has
  // none anywhere.
  async where(agentId: string): Promise<Asking | Place[]> {
    const { home, isRunnerHere } = await transaction(this.pool, async (c) => {
      const lives = await deskHome(c, agentId);
      const rows = await drizzleOn(c)
        .select({ id: runnersTable.id })
        .from(runnersTable)
        .where(eq(runnersTable.id, lives?.runnerId ?? ""));
      return { home: lives, isRunnerHere: rows.length > 0 };
    });
    const known = home?.known ?? NONE;
    const isSettled = isRunnerHere && !known.unsure && isLivedIn(known);
    if (home === undefined || !isSettled) {
      return await this.anywhere(agentId, known);
    }
    const { runnerId } = home;
    const line = this.runners.line(runnerId);
    if (!line.keeps) {
      throw new JobError(line.connected ? "unkept" : "away");
    }
    return [{ line, runnerId }];
  }

  // The files it opens with, on that runner. kept: what that runner said it has,
  // when it isn't what was written down. The marks are written down before
  // anybody is told of them.
  async ready(
    agentId: string,
    runnerId: string,
    said?: { kept: Copy | undefined }
  ): Promise<Asking | Files> {
    return await transaction(this.pool, async (c): Promise<Asking | Files> => {
      const home = await deskHome(c, agentId);
      let known = home?.known ?? NONE;
      if (said !== undefined) {
        const { kept } = said;
        const next = opening(known, kept);
        if ("asks" in next) {
          return {
            asks: next.asks,
            found: kept && { copy: kept, runnerId },
          };
        }
        known = next.notes === undefined ? known : counted(known, next.notes);
      }
      const { known: marks, spare } = nextMarks(known, randomUUID);
      await settleDesk(c, agentId, {
        known: { ...known, ...marks },
        runnerId,
      });
      const { valid } = known;
      return {
        agent: agentId,
        installation: this.installation,
        spare,
        ...(valid === undefined ? {} : { opens: valid.id }),
      };
    });
  }

  // For the next copy, and for the one the runner makes by itself.
  async marks(agentId: string): Promise<{ mark: Mark; spare: Mark }> {
    return await transaction(this.pool, async (c) => {
      const home = await deskHome(c, agentId);
      if (home === undefined) {
        throw new JobError("not-open");
      }
      const { known, runnerId } = home;
      const { known: given, mark, spare } = nextMarks(known, randomUUID);
      await settleDesk(c, agentId, { known: { ...known, ...given }, runnerId });
      return { mark, spare };
    });
  }

  // That copy was made, and is the one that counts, unless somebody had it
  // erased meanwhile.
  async note(agentId: string, copy: Copy): Promise<void> {
    await transaction(this.pool, async (c) => {
      const home = await deskHome(c, agentId);
      if (home?.known.given.some(({ id }) => id === copy.id) === true) {
        const { known, runnerId } = home;
        await settleDesk(c, agentId, {
          known: counted(known, copy),
          runnerId,
        });
      }
    });
  }

  // Has the runners that are here erase what they were asked to: of one agent,
  // or of all. What one doesn't do now waits for the next time. Asked twice at
  // once, it is done once.
  async sweep(agentId?: string): Promise<void> {
    await Promise.all(
      this.places().map(async (place) => {
        const all = await transaction(
          this.pool,
          async (c) => await erasuresOn(c, place.runnerId)
        );
        for (const one of all) {
          if (agentId === undefined || one.agentId === agentId) {
            // oxlint-disable-next-line no-await-in-loop -- its runner does one at a time
            await this.erased(place, one);
          }
        }
      })
    );
  }

  private places(): Place[] {
    return this.runners
      .all()
      .filter(([, line]) => line.keeps)
      .map(([runnerId, line]) => ({ line, runnerId }));
  }

  // Of a desktop that has files nowhere, or nobody knows where. Every runner here
  // is asked first: none opens empty in the place of files that another has.
  private async anywhere(
    agentId: string,
    known: { unsure: boolean } & Parameters<typeof isLivedIn>[0]
  ): Promise<Asking | Place[]> {
    const places = this.places();
    if (places.length === 0) {
      const why = this.runners.without("desk");
      throw new JobError(why === "taken" ? "unkept" : why);
    }
    await this.sweep(agentId);
    const found = await Promise.all(
      places.map(async ({ line, runnerId }) => {
        const { kept: copy } = await line.askStore(
          { agent: agentId, installation: this.installation, op: "find" },
          FIND_MS
        );
        return copy === undefined ? [] : [{ copy, runnerId }];
      })
    );
    const copies = found.flat().toSorted((a, b) => b.copy.at - a.copy.at);
    const gone = await this.waiting(agentId);
    const newest = copies.find(({ copy }) => !gone.has(copy.id));
    if (newest !== undefined) {
      return { asks: "other", found: newest };
    }
    if (known.unsure || isLivedIn(known)) {
      return { asks: "gone" };
    }
    const free = places.filter(
      ({ runnerId }) => !copies.some((one) => one.runnerId === runnerId)
    );
    if (free.length === 0) {
      throw new SaidRefusal(() => L("core.desks.erasing"));
    }
    return free;
  }

  // The copies of an agent's that are still to be erased, wherever they are.
  private async waiting(agentId: string): Promise<ReadonlySet<string>> {
    const rows = await transaction(
      this.pool,
      async (c) => await erasuresOf(c, agentId)
    );
    return new Set(rows.flatMap(({ ids }) => ids));
  }

  private async erased(
    { line, runnerId }: Place,
    erasure: Erasure
  ): Promise<void> {
    const { agentId, ids } = erasure;
    const { installation } = this;
    try {
      const { erased } = await line.askStore(
        { agent: agentId, ids, installation, op: "erase" },
        ERASE_MS
      );
      // Not being on one runner says nothing of another.
      if (erased === true || erasure.runnerId === runnerId) {
        await transaction(this.pool, async (c) => {
          await erasedOn(c, erasure);
        });
      }
    } catch (error) {
      if (!(error instanceof JobError)) {
        throw error;
      }
    }
  }
}
