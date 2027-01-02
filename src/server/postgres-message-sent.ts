// Whether a send got here, for a page that lost its answer and asks by the id it gave it (src/core/postgres/history.ts).
// The params are checked at the door; whose send it is and what they read is decided in the database, from the signed-in
// person's id alone.
import type { Pool } from "pg";

import { messageSent } from "../core/postgres/history";
import { isClientId } from "../core/postgres/message-receipts";
import { Refusal } from "../core/postgres/refusal";
import { L } from "../shared/lang";
import type { Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

// The params as the method takes them, or the refusal to say why not.
function check(params: unknown): asserts params is Params<"messageSent"> {
  const wrong =
    paramsError("messageSent", params) ?? limitError("messageSent", params);
  if (wrong !== undefined) {
    throw new Refusal(wrong);
  }
}
// As a send is refused with one of these (PostgresChat.sendMessage).
function checkId(clientId: string): void {
  if (!isClientId(clientId)) {
    throw new Refusal(
      L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
    );
  }
}

export function serveMessageSent(
  pages: Pick<PostgresChatPages, "register">,
  pool: Pool
): void {
  pages.register("messageSent", async ({ person, params }) => {
    check(params);
    checkId(params.clientId);
    return await messageSent(pool, person, params);
  });
}
