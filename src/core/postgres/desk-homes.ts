// Where each agent's desktop keeps its files, and which copy counts, as written
// down (docs/adr/0021, "Em qual executor ela mora"). What follows from it is
// decided in ../desk-files.ts. Every change is made under the home's lock.
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { Mark } from "../../runner/wire.ts";
import type { Known } from "../desk-files.ts";
import { drizzleOn } from "./drizzle";
import { deskErasures, deskHomes, deskMarks } from "./schema";

export interface Home {
  known: Known;
  runnerId: string;
}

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

// Has the copies of a desktop erased, whenever their runner is there. also: the
// ones seen on that runner that weren't of here. Its next copy is a new one, and
// is never taken for these.
export async function eraseDesk(
  c: PoolClient,
  agentId: string,
  { also = [], at }: { also?: readonly Mark[]; at: number }
): Promise<void> {
  const home = await deskHome(c, agentId);
  if (home === undefined) {
    return;
  }
  const { known, runnerId } = home;
  const gone = [...known.given, ...also];
  if (known.valid !== undefined) {
    gone.push(known.valid);
  }
  const last = Math.max(known.last, ...also.map(({ n }) => n));
  const empty = { given: [], last, unsure: false, valid: undefined };
  await settleDesk(c, agentId, { known: empty, runnerId });
  if (gone.length === 0) {
    return;
  }
  const ids = gone.map(({ id }) => id);
  // One that was still waiting isn't forgotten.
  await drizzleOn(c)
    .insert(deskErasures)
    .values({ agentId, askedAt: at, ids, runnerId })
    .onConflictDoUpdate({
      set: {
        askedAt: at,
        ids: sql`${deskErasures.ids} || excluded.ids`,
      },
      target: [deskErasures.runnerId, deskErasures.agentId],
    });
}

export interface Erasure {
  agentId: string;
  askedAt: number;
  ids: string[];
}

export const erasuresOn = async (
  c: PoolClient,
  runnerId: string
): Promise<Erasure[]> =>
  await drizzleOn(c)
    .select({
      agentId: deskErasures.agentId,
      askedAt: deskErasures.askedAt,
      ids: deskErasures.ids,
    })
    .from(deskErasures)
    .where(eq(deskErasures.runnerId, runnerId))
    .orderBy(asc(deskErasures.askedAt), asc(deskErasures.agentId));

// Its runner did it. One asked for meanwhile stays.
export async function erasedOn(
  c: PoolClient,
  runnerId: string,
  { agentId, askedAt, ids }: Erasure
): Promise<void> {
  await drizzleOn(c)
    .delete(deskErasures)
    .where(
      and(
        eq(deskErasures.runnerId, runnerId),
        eq(deskErasures.agentId, agentId),
        lte(deskErasures.askedAt, askedAt),
        eq(deskErasures.ids, ids)
      )
    );
}
