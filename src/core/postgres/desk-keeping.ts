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
import type { DeskAsking } from "../../shared/desks";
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
import type { Found, Order } from "./desk-homes";
import { drizzleOn } from "./drizzle";
import { SaidRefusal } from "./said-refusal";
import { runners as runnersTable } from "./schema";
import { transaction } from "./transaction";

const FIND_MS = 30_000;
// Its runner waits for the desktop that had them to be over (OPEN_MS in
// ../../runner/serve.ts).
const ERASE_MS = 60_000;

// It doesn't open before somebody chooses (DeskAsking, in ../../shared/desks.ts).
// found: the copy they may choose. Without one, it can only begin empty.
export interface Asking {
  asks: DeskAsking["why"];
  found?: Found | undefined;
}

export interface Place {
  line: RunnerLine;
  runnerId: string;
}

// isFirst: nothing of it is anywhere yet, so any of them will do.
export interface Places {
  isFirst: boolean;
  places: Place[];
}

const keyOf = ({ agentId, ids, runnerId }: Order): string =>
  [runnerId, agentId, ...ids].join(" ");

export class DeskKeeping {
  // Of this server, so that a runner never gives its files to another one's.
  private readonly installation: string;
  private readonly pool: Pool;
  private readonly runners: Runners;
  // What each line said it hasn't, of runners that are no longer here.
  private readonly without = new WeakMap<RunnerLine, Set<string>>();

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
  async where(agentId: string): Promise<Asking | Places> {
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
    return { isFirst: false, places: [{ line, runnerId }] };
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

  // It didn't open there after all, the first time it opened anywhere. Nobody had
  // it, so no copy came of those marks, and it isn't of that runner.
  async withdraw(agentId: string, { spare }: Files): Promise<void> {
    await transaction(this.pool, async (c) => {
      const home = await deskHome(c, agentId);
      if (home?.known.given.some(({ id }) => id === spare.id) === true) {
        const { known, runnerId } = home;
        await settleDesk(c, agentId, {
          known: { ...known, given: [] },
          runnerId,
        });
      }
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

  // Has one runner erase all that it was asked to, now. Says whether nothing of
  // that is left there.
  async clears(runnerId: string): Promise<boolean> {
    const place = this.places().find((one) => one.runnerId === runnerId);
    const own = async (): Promise<Order[]> => {
      const all = await transaction(
        this.pool,
        async (c) => await erasuresOn(c, runnerId)
      );
      return all.filter((one) => one.runnerId === runnerId);
    };
    if (place !== undefined) {
      for (const one of await own()) {
        // oxlint-disable-next-line no-await-in-loop -- its runner does one at a time
        await this.erased(place, one);
      }
    }
    const left = await own();
    return left.length === 0;
  }

  // Has the runners that are here erase what they were asked to: of one agent,
  // or of all. What one doesn't do now waits for the next time. Asked twice at
  // once, it is done once. A copy that was on a runner removed since is looked for
  // once on each one, and again whenever its agent is meant.
  // Says whether anything changed.
  async sweep(agentId?: string): Promise<boolean> {
    const done = await Promise.all(
      this.places().map(async (place) => {
        const all = await transaction(
          this.pool,
          async (c) => await erasuresOn(c, place.runnerId)
        );
        const without = this.without.get(place.line);
        let isDone = false;
        for (const one of all) {
          const isMeant =
            agentId === undefined
              ? without?.has(keyOf(one)) !== true
              : one.agentId === agentId;
          if (isMeant) {
            // oxlint-disable-next-line no-await-in-loop -- its runner does one at a time
            isDone = (await this.erased(place, one)) || isDone;
          }
        }
        return isDone;
      })
    );
    return done.includes(true);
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
  ): Promise<Asking | Places> {
    const places = this.places();
    if (places.length === 0) {
      const why = this.runners.without("desk");
      throw new JobError(why === "taken" ? "unkept" : why);
    }
    await this.sweep(agentId);
    const all = await Promise.all(
      places.map(async (place) => await this.found(agentId, place))
    );
    const found = all.flat();
    const orders = await transaction(
      this.pool,
      async (c) => await erasuresOf(c, agentId)
    );
    const wanted = found.filter(
      ({ copy, runnerId }) =>
        !orders.some((one) =>
          copy === undefined
            ? one.runnerId === runnerId
            : one.ids.includes(copy.id)
        )
    );
    const [newest] = wanted.toSorted(
      (a, b) => (b.copy?.at ?? 0) - (a.copy?.at ?? 0)
    );
    if (newest !== undefined) {
      const isSpoiled = newest.copy === undefined;
      return { asks: isSpoiled ? "spoiled" : "other", found: newest };
    }
    // The runner that had them may be one that isn't here now.
    if (known.unsure || isLivedIn(known)) {
      return { asks: "unseen" };
    }
    const free = places.filter(
      ({ runnerId }) => !found.some((one) => one.runnerId === runnerId)
    );
    if (free.length === 0) {
      throw new SaidRefusal(() => L("core.desks.erasing"));
    }
    return { isFirst: true, places: free };
  }

  // Whether that copy is one made since they were erased.
  private async knows(agentId: string, { id }: Copy): Promise<boolean> {
    const home = await transaction(
      this.pool,
      async (c) => await deskHome(c, agentId)
    );
    const { given, valid } = home?.known ?? NONE;
    return valid?.id === id || given.some((mark) => mark.id === id);
  }

  // What one runner has of an agent's.
  private async found(
    agentId: string,
    { line, runnerId }: Place
  ): Promise<Found[]> {
    try {
      const { kept: copy } = await line.askStore(
        { agent: agentId, installation: this.installation, op: "find" },
        FIND_MS
      );
      return copy === undefined ? [] : [{ copy, runnerId }];
    } catch (error) {
      if (error instanceof JobError && error.code === "spoiled") {
        return [{ runnerId }];
      }
      throw error;
    }
  }

  // Whether it is done with there.
  private async erased(
    { line, runnerId }: Place,
    order: Order
  ): Promise<boolean> {
    const { agentId, ids, isForGood } = order;
    const owner = { agent: agentId, installation: this.installation };
    const isOwn = order.runnerId === runnerId;
    try {
      const { erased, kept } = await line.askStore(
        { ...owner, ids, op: "erase", spoiled: isOwn || isForGood },
        ERASE_MS
      );
      // One that nobody had written down, as from an older disk, is of what was
      // to be erased too.
      if (
        kept !== undefined &&
        (isForGood || (isOwn && !(await this.knows(agentId, kept))))
      ) {
        await line.askStore(
          { ...owner, ids: [kept.id], op: "erase", spoiled: false },
          ERASE_MS
        );
      }
      if (erased === true || isOwn) {
        await transaction(this.pool, async (c) => {
          await erasedOn(c, order, erased === true);
        });
      }
      // Not being on one runner says nothing of another.
      if (!isOwn) {
        const without = this.without.get(line) ?? new Set();
        this.without.set(line, without.add(keyOf(order)));
      }
      return erased === true || isOwn;
    } catch (error) {
      if (!(error instanceof JobError)) {
        throw error;
      }
      return false;
    }
  }
}
