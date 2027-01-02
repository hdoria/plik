// Something a person asks to have made, asked again: the page or the app names
// each request with an id of its own (clientId) and, having lost the answer, asks
// again with the same one. The second hears what the first made, by the receipt
// that one left in its transaction, and makes nothing. Messages have their own
// receipts (message-receipts.ts), by conversation, with the same rules.
import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { L } from "../../shared/lang";
import type { Method } from "../../shared/rpc";
import { drizzleOn } from "./drizzle";
import { checkFormSave } from "./form-save-window";
import { isClientId, RECEIPT_RETENTION_MS } from "./message-receipts";
import { Refusal } from "./refusal";
import { madeReceipts } from "./schema";

// Whose request it is. The id is that person's own, for that method: from anyone
// else, or for another method, the same one is another request.
export interface MadeRequest {
  clientId: string;
  method: Method;
  personId: string;
}

// One asked for with an id of its own, and what was sent, to know it again.
export interface Asked {
  content: string;
  request: MadeRequest;
}

// Undefined: it came with no id, and each one makes something.
export const askedBy = (
  personId: string,
  method: Method,
  clientId: string | undefined,
  content: string
): Asked | undefined =>
  clientId === undefined
    ? undefined
    : { content, request: { clientId, method, personId } };

const checkId = (clientId: string): void => {
  if (!isClientId(clientId)) {
    throw new Refusal(
      L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
    );
  }
};

const receiptOf = ({ clientId, method, personId }: MadeRequest) =>
  and(
    eq(madeReceipts.personId, personId),
    eq(madeReceipts.method, method),
    eq(madeReceipts.clientId, clientId)
  );

// A read after a lost answer can check the receipt without sending the input
// again. The caller checks access and validates the request id first.
export async function wasMade(
  c: PoolClient,
  request: MadeRequest
): Promise<boolean> {
  const [before] = await drizzleOn(c)
    .select({ at: madeReceipts.at })
    .from(madeReceipts)
    .where(receiptOf(request));
  return before !== undefined;
}

const digestOf = ({ clientId }: MadeRequest, content: string): string => {
  checkId(clientId);
  return createHash("sha256").update(content).digest("hex");
};

// What this request made before, if it is done, writing nothing and waiting for
// no one: for whoever has long work to do before `madeBefore`, which still has
// the last word. The caller has checked that the person may ask.
export async function alreadyMade(
  c: PoolClient,
  request: MadeRequest,
  content: string
): Promise<string[] | undefined> {
  const contentHash = digestOf(request, content);
  const [before] = await drizzleOn(c)
    .select({ contentHash: madeReceipts.contentHash, made: madeReceipts.made })
    .from(madeReceipts)
    .where(receiptOf(request));
  if (before !== undefined && before.contentHash !== contentHash) {
    throw new Refusal(L("core.madeOnce.conflict"));
  }
  return before?.made;
}

// What this request made, for a page that lost the answer and only asks, by the
// id alone: nothing is made, and one still being written isn't waited for. The
// caller has checked that the person may ask, and says only what they still see.
export async function madeBy(
  c: PoolClient,
  request: MadeRequest
): Promise<string[]> {
  checkId(request.clientId);
  const [receipt] = await drizzleOn(c)
    .select({ made: madeReceipts.made })
    .from(madeReceipts)
    .where(receiptOf(request));
  return receipt?.made ?? [];
}

// The ids of what this request made before, or nothing when it is the first, and
// then `recordMade` says in the same transaction what it made. One being written
// is waited for: its receipt holds the place until it commits, or fails and gives
// the place back. The caller has checked that the person may ask. `content` is
// what was sent, and only its digest stays.
export async function madeBefore(
  c: PoolClient,
  request: MadeRequest,
  content: string,
  now: number
): Promise<string[] | undefined> {
  const contentHash = digestOf(request, content);
  const { clientId, method, personId } = request;
  const taken = await drizzleOn(c)
    .insert(madeReceipts)
    .values({ at: now, clientId, contentHash, method, personId })
    .onConflictDoNothing()
    .returning({ at: madeReceipts.at });
  // Reserving the key can wait for another transaction or the daily cleanup.
  // Reject a stale reservation inside this transaction so it rolls back.
  if (method === "saveRoutine" || method === "saveSkill") {
    checkFormSave(clientId, Date.now());
  }
  if (taken.length > 0) {
    return undefined;
  }
  const before = await alreadyMade(c, request, content);
  if (before === undefined) {
    throw new Error("The receipt went away while it was read");
  }
  return before;
}

export async function recordMade(
  c: PoolClient,
  request: MadeRequest,
  made: string[]
): Promise<void> {
  await drizzleOn(c)
    .update(madeReceipts)
    .set({ made })
    .where(receiptOf(request));
}

// The receipts nobody will ask for again go.
export async function pruneMade(pool: Pool, now: number): Promise<void> {
  await pool.query("DELETE FROM made_receipts WHERE at < $1", [
    now - RECEIPT_RETENTION_MS,
  ]);
}
