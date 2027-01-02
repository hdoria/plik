// A person's day, for "For you", as a signed-in page calls it on PostgreSQL
// (src/core/postgres/day-work.ts). Only a page that shows it asks: nothing of it
// goes with the opening or with an event.
import type { Pool } from "pg";

import { dayWork } from "../core/postgres/day-work";
import { Refusal } from "../core/postgres/refusal";
import { paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

export const serveDayWork = (
  pages: Pick<PostgresChatPages, "register">,
  pool: Pool,
  log: (what: string, error: unknown) => void
): void => {
  pages.register("dayWork", async ({ now, params, person }) => {
    const wrong = paramsError("dayWork", params);
    if (wrong !== undefined) {
      throw new Refusal(wrong);
    }
    return await dayWork(pool, person.id, now, (part, error) => {
      log(`day-work-${part}`, error);
    });
  });
};
