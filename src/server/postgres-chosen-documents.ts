// The page's call for the files of Documents a person may give to the agents of
// their next message (src/core/postgres/document-offers.ts), on a server with
// PostgreSQL. Who it is comes from their session, never from what they say.
import type { Pool } from "pg";

import { documentsForAgents } from "../core/postgres/document-offers";
import { Refusal } from "../core/postgres/refusal";
import type { Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

export const serveChosenDocuments = (
  pages: Pick<PostgresChatPages, "register">,
  pool: Pool
): void => {
  pages.register("documentsForAgents", async ({ params, person }) => {
    const wrong =
      paramsError("documentsForAgents", params) ??
      limitError("documentsForAgents", params);
    if (wrong !== undefined) {
      throw new Refusal(wrong);
    }
    const given: unknown = params;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its shape was just checked
    const asked = given as Params<"documentsForAgents">;
    return await documentsForAgents(pool, person.id, asked);
  });
};
