// Where each agent's desktop keeps its files, and which copy counts, as written
// down (docs/adr/0021, "Em qual executor ela mora"). What follows from it is
// decided in ../desk-files.ts. Every change is made under the home's lock.
import {
  and,
  asc,
  eq,
  exists,
  getTableColumns,
  gt,
  isNotNull,
  isNull,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";

import type { Copy } from "../../runner/wire.ts";
import { NONE } from "../desk-files.ts";
import type { Known } from "../desk-files.ts";
import { drizzleOn } from "./drizzle";
import type { Tx } from "./drizzle";
import {
  activity,
  agents,
  deskErasures,
  deskHomes,
  deskMarks,
  runners,
} from "./schema";

export interface Home {
  known: Known;
  runnerId: string;
}

// A copy that is on a runner. Without one: it no longer says which it is.
export interface Found {
  copy?: Copy;
  runnerId: string;
}

export type Erasure = typeof deskErasures.$inferSelect;

// Undefined: this agent's desktop never opened with files. Nobody else changes it
// until the transaction ends.
export async function deskHome(
  c: PoolClient,
  agentId: string
): Promise<Home | undefined> {
  const db = drizzleOn(c);
  const [row] = await db
    .select()
    .from(deskHomes)
    .where(eq(deskHomes.agentId, agentId))
    .for("update");
  if (row === undefined) {
    return undefined;
  }
  const given = await db
    .select({ id: deskMarks.id, n: deskMarks.n })
    .from(deskMarks)
    .where(eq(deskMarks.agentId, agentId))
    .orderBy(asc(deskMarks.n));
  const { countsId: id, countsN: n, lastN: last, runnerId, unsure } = row;
  const valid = id === null || n === null ? undefined : { id, n };
  return { known: { given, last, unsure, valid }, runnerId };
}

export async function settleDesk(
  c: PoolClient,
  agentId: string,
  { known, runnerId }: Home
): Promise<void> {
  const db = drizzleOn(c);
  const { given, last, unsure, valid } = known;
  const home = {
    countsId: valid?.id ?? null,
    countsN: valid?.n ?? null,
    lastN: last,
    runnerId,
    unsure,
  };
  await db
    .insert(deskHomes)
    .values({ agentId, ...home })
    .onConflictDoUpdate({ set: home, target: deskHomes.agentId });
  await db.delete(deskMarks).where(eq(deskMarks.agentId, agentId));
  if (given.length > 0) {
    await db
      .insert(deskMarks)
      .values(given.map(({ id, n }) => ({ agentId, id, n })));
  }
}

// Copies to be erased once their runner is there. One that was still waiting
// isn't forgotten.
async function queue(
  c: PoolClient,
  { agentId, askedAt, ids, runnerId }: Erasure
): Promise<void> {
  await drizzleOn(c)
    .insert(deskErasures)
    .values({ agentId, askedAt, ids, runnerId })
    .onConflictDoUpdate({
      set: {
        askedAt,
        ids: sql`${deskErasures.ids} || excluded.ids`,
      },
      target: [deskErasures.runnerId, deskErasures.agentId],
    });
}

// Has the copies of a desktop erased. found: one seen on a runner that isn't of
// here, too. Its next copy is a new one, and is never taken for these.
export async function eraseDesk(
  c: PoolClient,
  agentId: string,
  { at, found }: { at: number; found?: Found | undefined }
): Promise<void> {
  const home = await deskHome(c, agentId);
  const runnerId = home?.runnerId ?? found?.runnerId;
  if (runnerId === undefined) {
    return;
  }
  const { given, last, valid } = home?.known ?? NONE;
  await settleDesk(c, agentId, {
    known: { ...NONE, last: Math.max(last, found?.copy?.n ?? 0) },
    runnerId,
  });
  const ids = [...given, ...(valid === undefined ? [] : [valid])].map(
    ({ id }) => id
  );
  if (ids.length > 0) {
    await queue(c, { agentId, askedAt: at, ids, runnerId });
  }
  if (found !== undefined) {
    const { copy, runnerId: where } = found;
    await queue(c, {
      agentId,
      askedAt: at,
      ids: copy === undefined ? [] : [copy.id],
      runnerId: where,
    });
  }
}

// In the place of a runner's id, which it never is: whichever runner has them.
const ANYWHERE = "";

// Every copy of a deleted agent's, on every runner there is or will be. Nobody
// can say that there is none left, so this one stays.
export async function eraseForGood(
  c: PoolClient,
  agentId: string,
  at: number
): Promise<void> {
  await queue(c, { agentId, askedAt: at, ids: [], runnerId: ANYWHERE });
}

// isForGood: its agent was deleted, so nobody wants any other copy either.
export type Order = Erasure & { isForGood: boolean };

// What to erase on a runner: its own, and what was of one that is no longer
// here. The same machine may be back with another key, and an id is of one copy
// alone, wherever that is.
export const erasuresOn = async (
  c: PoolClient,
  runnerId: string
): Promise<Order[]> => {
  const db = drizzleOn(c);
  return await db
    .select({
      ...getTableColumns(deskErasures),
      isForGood: sql<boolean>`${agents.id} IS NULL OR ${agents.deletedAt} IS NOT NULL`,
    })
    .from(deskErasures)
    .leftJoin(agents, eq(agents.id, deskErasures.agentId))
    .where(
      or(
        eq(deskErasures.runnerId, runnerId),
        notInArray(
          deskErasures.runnerId,
          db.select({ id: runners.id }).from(runners)
        )
      )
    )
    .orderBy(asc(deskErasures.askedAt), asc(deskErasures.agentId));
};

export const erasuresOf = async (
  c: PoolClient,
  agentId: string
): Promise<Erasure[]> =>
  await drizzleOn(c)
    .select()
    .from(deskErasures)
    .where(eq(deskErasures.agentId, agentId));

// Its runner did it. What was asked for meanwhile stays. wasThere: one of them
// was, so they are nowhere else either.
export async function erasedOn(
  c: PoolClient,
  { agentId, ids, runnerId }: Erasure,
  wasThere: boolean
): Promise<void> {
  const db = drizzleOn(c);
  const rows = await db
    .select()
    .from(deskErasures)
    .where(eq(deskErasures.agentId, agentId))
    .orderBy(asc(deskErasures.runnerId))
    .for("update");
  for (const row of rows) {
    const isIt = and(
      eq(deskErasures.runnerId, row.runnerId),
      eq(deskErasures.agentId, agentId)
    );
    const left = row.ids.filter((id) => !ids.includes(id));
    const isDone =
      row.runnerId === runnerId || (wasThere && left.length < row.ids.length);
    if (isDone && row.runnerId !== ANYWHERE) {
      // oxlint-disable-next-line no-await-in-loop -- few, on one connection
      await (left.length === 0
        ? db.delete(deskErasures).where(isIt)
        : db.update(deskErasures).set({ ids: left }).where(isIt));
    }
  }
}

// Of a home: a copy that counts, or one that its runner may be making.
const hasFiles = (db: Tx): SQL | undefined =>
  or(
    isNotNull(deskHomes.countsId),
    exists(
      db
        .select({ id: deskMarks.id })
        .from(deskMarks)
        .where(eq(deskMarks.agentId, deskHomes.agentId))
    )
  );

// A desktop with files on a runner here, or with some it was asked to erase and
// hasn't yet, as far as is known. Not a deleted agent's: nobody waits for those.
export interface DeskOn {
  agentId: string;
  // Only what is to be erased is there.
  isLeaving: boolean;
  name: string;
  runnerId: string;
}

export async function desksOnRunners(c: PoolClient): Promise<DeskOn[]> {
  const db = drizzleOn(c);
  const lives = await db
    .select({
      agentId: agents.id,
      name: agents.name,
      runnerId: deskHomes.runnerId,
    })
    .from(deskHomes)
    .innerJoin(agents, eq(agents.id, deskHomes.agentId))
    .where(and(isNull(agents.deletedAt), hasFiles(db)));
  const leaves = await db
    .select({
      agentId: agents.id,
      name: agents.name,
      runnerId: deskErasures.runnerId,
    })
    .from(deskErasures)
    .innerJoin(agents, eq(agents.id, deskErasures.agentId))
    .where(isNull(agents.deletedAt));
  const all = new Map(
    [
      ...leaves.map((one) => ({ ...one, isLeaving: true })),
      ...lives.map((one) => ({ ...one, isLeaving: false })),
    ].map((one) => [`${one.runnerId} ${one.agentId}`, one])
  );
  return [...all.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

// The agents whose desktops this person was in control of, with what was there
// since still kept. Whether they opened an account there, nobody here knows.
export async function desksTakenBy(
  c: PoolClient,
  personId: string
): Promise<{ id: string; name: string }[]> {
  const db = drizzleOn(c);
  const taken = alias(activity, "taken");
  const erased = alias(activity, "erased");
  const since = db
    .select({ id: erased.id })
    .from(erased)
    .where(
      and(
        eq(erased.kind, "desk.erased"),
        eq(erased.target, agents.id),
        gt(erased.at, taken.at)
      )
    );
  const took = db
    .select({ id: taken.id })
    .from(taken)
    .where(
      and(
        eq(taken.kind, "desk.taken"),
        eq(taken.personId, personId),
        eq(taken.target, agents.id),
        notExists(since)
      )
    );
  const found = await db
    .select({ id: agents.id, name: agents.name })
    .from(deskHomes)
    .innerJoin(agents, eq(agents.id, deskHomes.agentId))
    .where(and(isNull(agents.deletedAt), hasFiles(db), exists(took)));
  return found.toSorted((a, b) => a.name.localeCompare(b.name));
}

// erasing: somebody had them erased, and their runner hasn't done it yet. One
// that was removed may never be back, and isn't waited for. kept: there are some,
// as far as is known here.
export async function deskFiles(
  c: PoolClient,
  agentId: string
): Promise<"erasing" | "kept" | undefined> {
  const db = drizzleOn(c);
  const [home] = await db
    .select({ countsId: deskHomes.countsId })
    .from(deskHomes)
    .where(eq(deskHomes.agentId, agentId));
  const given = await db
    .select({ id: deskMarks.id })
    .from(deskMarks)
    .where(eq(deskMarks.agentId, agentId))
    .limit(1);
  if (given.length > 0 || typeof home?.countsId === "string") {
    return "kept";
  }
  const waits = await db
    .select({ id: runners.id })
    .from(deskErasures)
    .innerJoin(runners, eq(runners.id, deskErasures.runnerId))
    .where(eq(deskErasures.agentId, agentId))
    .limit(1);
  return waits.length > 0 ? "erasing" : undefined;
}
