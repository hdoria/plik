// The search's page of results on PostgreSQL (searchResults in src/shared/rpc.ts): each kind answered by the store that
// has it, with that store's rules on who sees what. Whoever asks is the signed-in person, never one the page names.
import type { Pool } from "pg";

import type { PostgresDocuments } from "../core/postgres/documents";
import { messageResults } from "../core/postgres/message-results";
import { Refusal } from "../core/postgres/refusal";
import { searchAsk } from "../core/postgres/search-request";
import type { PostgresWiki } from "../core/postgres/wiki";
import type { Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

export const serveSearchResults = (
  pages: Pick<PostgresChatPages, "register">,
  pool: Pool,
  stores: {
    documents: Pick<PostgresDocuments, "results">;
    wiki: Pick<PostgresWiki, "results">;
  }
): void => {
  pages.register("searchResults", async ({ params, person }) => {
    const wrong =
      paramsError("searchResults", params) ??
      limitError("searchResults", params);
    if (wrong !== undefined) {
      throw new Refusal(wrong);
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its fields were checked just above
    const ask = searchAsk(params as Params<"searchResults">);
    if (ask.kind === "messages") {
      return await messageResults(pool, person, ask);
    }
    return ask.kind === "wiki"
      ? await stores.wiki.results(person.id, ask)
      : await stores.documents.results(person.id, ask);
  });
};
