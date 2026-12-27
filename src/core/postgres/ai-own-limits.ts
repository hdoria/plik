// The month's limit of one agent or of one person (docs/postgres-reports.md):
// who may set it and who may read it. What a call takes from it is in
// ai-limit.ts.
//
// Only the owner and administrators set one, read again from the database under
// the administration lock, and only they read an agent's or someone else's.
// Everyone reads their own.
import { and, eq, isNull } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { isAiLimit, isLimitOf } from "../../shared/ai-limit";
import type { LimitOf, MonthlyLimit } from "../../shared/ai-limit";
import { audit, lockAdministration, refuse } from "./administration";
import { presentPerson } from "./agents";
import { administrator } from "./ai-administration";
import { monthlyLimitOf, putLimitOf } from "./ai-limit";
import { drizzleOn } from "./drizzle";
import { agents, people } from "./schema";
import { transaction } from "./transaction";

const READ = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

interface Whose {
  id: string;
  of: LimitOf;
}

function whose({ id, of }: { id: unknown; of: unknown }): Whose {
  return typeof id === "string" && id !== "" && isLimitOf(of)
    ? { id, of }
    : refuse("invalid");
}

// The name it goes by now. Someone who left has no limit to set. Someone only
// suspended has: they may come back, with the one they had.
async function named(c: PoolClient, { id, of }: Whose): Promise<string> {
  const db = drizzleOn(c);
  const [found] =
    of === "agent"
      ? await db
          .select({ name: agents.name })
          .from(agents)
          .where(and(eq(agents.id, id), isNull(agents.deletedAt)))
      : await db
          .select({ name: people.name })
          .from(people)
          .where(and(eq(people.id, id), isNull(people.removedAt)));
  return found?.name ?? refuse("not-found");
}

export class OwnAiLimits {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  // Refused before it says whether there is any such agent or person.
  async read(
    actorId: string,
    asked: { id: unknown; of: unknown },
    now = Date.now()
  ): Promise<MonthlyLimit> {
    const which = whose(asked);
    return await transaction(
      this.pool,
      async (c) => {
        if (which.of === "person" && which.id === actorId) {
          if ((await presentPerson(c, actorId)) === undefined) {
            refuse("not-allowed");
          }
        } else {
          await administrator(c, actorId);
          await named(c, which);
        }
        return await monthlyLimitOf(drizzleOn(c), which, now);
      },
      READ
    );
  }

  // In tokens a month; null takes it away. A call already sent goes on; the next
  // one meets the new limit.
  async set(
    actorId: string,
    asked: { id: unknown; of: unknown; tokens: unknown },
    now = Date.now()
  ): Promise<void> {
    const which = whose(asked);
    const tokens =
      asked.tokens === null || isAiLimit(asked.tokens)
        ? asked.tokens
        : refuse("invalid");
    await transaction(this.pool, async (c) => {
      await lockAdministration(c);
      await administrator(c, actorId);
      const name = await named(c, which);
      const was = await putLimitOf(drizzleOn(c), which, tokens);
      if (was !== tokens) {
        await audit(c, {
          actor: actorId,
          at: now,
          detail: {
            ...(which.of === "agent" ? { agent: name } : {}),
            tokens,
            was,
          },
          kind: which.of === "agent" ? "ai.agent_limit" : "person.ai_limit",
          target: which.id,
        });
      }
    });
  }
}
