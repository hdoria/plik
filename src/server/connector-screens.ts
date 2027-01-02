// The card where a connected service's own interface opens (docs/adr/0011), as
// a signed-in page asks for it: open it, ask for what its page wants, and the
// page itself, once, for the frame it was opened for. Who may is the domain's
// to say (src/core/postgres/connector-screens.ts). No log line here carries
// what was asked, what came back or the page.
import type { Pool } from "pg";

import { ConnectorScreens } from "../core/postgres/connector-screens";
import type { PostgresConnectors } from "../core/postgres/connectors";
import { Refusal } from "../core/postgres/refusal";
import { screenIdOf, SCREEN_HEADERS } from "../shared/connector-screen";
import type { Method, Params, Result } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import { BASE_HEADERS } from "./guard";
import type { PostgresChatPages } from "./postgres-chat";

export function serveConnectorScreens(
  pages: Pick<PostgresChatPages, "register" | "route">,
  pool: Pool,
  agents: { connectors?: PostgresConnectors } | undefined,
  changed: (personId: string, conversationId: string) => void
): ConnectorScreens | undefined {
  const connectors = agents?.connectors;
  if (connectors === undefined) {
    return undefined;
  }
  const screens = new ConnectorScreens(pool, connectors, { changed });
  const on = <M extends "callConnectorScreen" | "openConnectorScreen">(
    method: M & Method,
    answer: (personId: string, params: Params<M>) => Promise<Result<M>>
  ): void => {
    pages.register(method, async ({ params, person }) => {
      const wrong = paramsError(method, params) ?? limitError(method, params);
      if (wrong !== undefined) {
        throw new Refusal(wrong);
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its shape was just checked
      return await answer(person.id, params as Params<M>);
    });
  };
  on(
    "openConnectorScreen",
    async (personId, { replyId }) => await screens.open(personId, replyId)
  );
  on(
    "callConnectorScreen",
    async (personId, { arguments: args, clientId, replyId, tool }) =>
      await screens.call(personId, replyId, { arguments: args, clientId, tool })
  );
  pages.route(
    (path) => screenIdOf(path) !== undefined,
    ({ person, req, res, still, url }) => {
      const id = screenIdOf(url.pathname);
      const page =
        id === undefined || req.method !== "GET" || !still()
          ? undefined
          : screens.take(person.id, id);
      if (page === undefined) {
        res
          .writeHead(404, { ...BASE_HEADERS, "cache-control": "no-store" })
          .end();
        return;
      }
      res.writeHead(200, { ...SCREEN_HEADERS }).end(page);
    }
  );
  return screens;
}
