import { eq } from "drizzle-orm";

import {
  aiChoice,
  MAX_AI_FALLBACKS,
  sameChoice,
} from "../../shared/ai-providers";
import type { AiFallback } from "../../shared/ai-providers";
import { isRecord } from "../ai/service";
import type { ReplyOutcome } from "../ai/service";
import { refuse } from "./administration";
import { aiAccounts, aiConnections, aiFallbacks } from "./ai-schema";
import type { Tx } from "./drizzle";

// A key's row id must come from the same settings screen as its last four
// characters. A later key for the same provider is a different authorization.
export function fallbackOrder(raw: unknown): AiFallback[] {
  if (!Array.isArray(raw) || raw.length > MAX_AI_FALLBACKS) {
    return refuse("invalid");
  }
  const order: AiFallback[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) {
      return refuse("invalid");
    }
    const { connection, ...fields } = entry;
    const choice = aiChoice(fields);
    if (choice === undefined || order.some((c) => sameChoice(c, choice))) {
      return refuse("invalid");
    }
    if (choice.account === undefined) {
      if (
        typeof connection !== "string" ||
        !/^[0-9a-f-]{36}$/u.test(connection)
      ) {
        return refuse("invalid");
      }
      order.push({ ...choice, connection });
    } else if (connection === undefined) {
      order.push(choice);
    } else {
      return refuse("invalid");
    }
  }
  return order;
}

export async function savedFallbacks(db: Tx): Promise<AiFallback[]> {
  const rows = await db
    .select({
      account: aiFallbacks.account,
      connection: aiFallbacks.connection,
      keyProvider: aiConnections.provider,
      model: aiFallbacks.model,
      planProvider: aiAccounts.provider,
    })
    .from(aiFallbacks)
    .leftJoin(aiConnections, eq(aiConnections.id, aiFallbacks.connection))
    .leftJoin(aiAccounts, eq(aiAccounts.id, aiFallbacks.account))
    .orderBy(aiFallbacks.slot);
  return rows.flatMap(
    ({ account, connection, keyProvider, model, planProvider }) => {
      const choice = aiChoice({
        account: account ?? undefined,
        model,
        provider: planProvider ?? keyProvider,
      });
      return choice
        ? [{ ...choice, ...(connection === null ? {} : { connection }) }]
        : [];
    }
  );
}

// A disconnect after delivery or a timeout may have cost a full answer.
// A local refusal (including the monthly limit) never opens another route.
export function canSwitch(result: ReplyOutcome): boolean {
  if (result.ok || (result.tokens ?? 0) > 0) {
    return false;
  }
  return (
    result.reason === "plan-limit" ||
    result.reason === "rate-limited" ||
    (result.reason === "network" && result.unsent === true) ||
    (result.reason === "unavailable" && result.unbilled === true)
  );
}
