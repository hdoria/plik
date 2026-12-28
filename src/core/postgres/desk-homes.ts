// Where each agent's desktop keeps its files, and which copy counts, as written
// down (docs/adr/0021, "Em qual executor ela mora"). What follows from it is
// decided in ../desk-files.ts. Every change is made under the home's lock.
import { and, asc, eq, notInArray, or, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { Copy } from "../../runner/wire.ts";
import { NONE } from "../desk-files.ts";
import type { Known } from "../desk-files.ts";
import { drizzleOn } from "./drizzle";
import { deskErasures, deskHomes, deskMarks, runners } from "./schema";

export interface Home {
  known: Known;
  runnerId: string;
}

// A copy that is on a runner.
export interface Found {
  copy: Copy;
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
  if (ids.length > 0) {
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
    known: { ...NONE, last: Math.max(last, found?.copy.n ?? 0) },
    runnerId,
  });
  const ids = [...given, ...(valid === undefined ? [] : [valid])].map(
    ({ id }) => id
  );
  await queue(c, { agentId, askedAt: at, ids, runnerId });
  if (found !== undefined) {
    const { copy, runnerId: where } = found;
    await queue(c, {
      agentId,
      askedAt: at,
      ids: [copy.id],
      runnerId: where,
    });
  }
}

// What to erase on a runner: its own, and what was of one that is no longer
// here. The same machine may be back with another key, and an id is of one copy
// alone, wherever that is.
export const erasuresOn = async (
  c: PoolClient,
  runnerId: string
): Promise<Erasure[]> => {
  const db = drizzleOn(c);
  return await db
    .select()
    .from(deskErasures)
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

// Its runner did it. What was asked for meanwhile stays.
export async function erasedOn(
  c: PoolClient,
  { agentId, ids, runnerId }: Erasure
): Promise<void> {
  await drizzleOn(c)
    .delete(deskErasures)
    .where(
      and(
        eq(deskErasures.runnerId, runnerId),
        eq(deskErasures.agentId, agentId),
        eq(deskErasures.ids, ids)
      )
    );
}

// erasing: somebody had them erased, and their runner hasn't done it yet. kept:
// there are some, as far as is known here.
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
  const waits = await erasuresOf(c, agentId);
  return waits.length > 0 ? "erasing" : undefined;
}
