// The installation's default: what answers for an agent with no choice of its
// own. Apart from ai-administration.ts, so that what only reads it doesn't bring
// along who may change it.
import type { AiChoice } from "../../shared/ai-providers";
import type { Tx } from "./drizzle";
import { aiDefault } from "./schema";

export async function defaultIn(db: Tx): Promise<AiChoice | null> {
  const [row] = await db
    .select({
      account: aiDefault.account,
      model: aiDefault.model,
      provider: aiDefault.provider,
    })
    .from(aiDefault);
  if (row === undefined) {
    return null;
  }
  const { account, ...choice } = row;
  return account === null ? choice : { ...choice, account };
}
