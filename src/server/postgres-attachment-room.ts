// The room the files of messages take, as a signed-in page asks for it on PostgreSQL (docs/server.md, "The room for
// files"). The params are checked at the door; who may read or take away what is decided in the database, from the id the
// sign-in found (src/core/postgres/attachment-release.ts).
import type { Pool } from "pg";

import { PostgresAttachmentRoom } from "../core/postgres/attachment-release";
import { Refusal } from "../core/postgres/refusal";
import { AdministrationRefusal } from "../shared/administration";
import type { Method, Params, Result } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";
import { REFUSED } from "./postgres-people";

export function serveAttachmentRoom(
  pages: Pick<PostgresChatPages, "chat" | "register">,
  pool: Pool
): void {
  const room = new PostgresAttachmentRoom(pool, pages.chat);
  const on = <M extends Method>(
    method: M,
    answer: (
      personId: string,
      params: Params<M>,
      now: number
    ) => Promise<Result<M>>
  ): void => {
    pages.register(method, async ({ now, params, person }) => {
      const wrong = paramsError(method, params) ?? limitError(method, params);
      if (wrong !== undefined) {
        throw new Refusal(wrong);
      }
      try {
        return await answer(person.id, params ?? {}, now);
      } catch (error) {
        if (error instanceof AdministrationRefusal) {
          throw new Refusal(REFUSED[error.code](), error.code);
        }
        throw error;
      }
    });
  };
  on("attachmentRoom", async (id, _p, now) => await room.report(id, now));
  on(
    "releaseAttachmentRoom",
    async (id, p, now) => await room.release(id, p, now)
  );
  on("myAttachmentRoom", async (id) => await room.mine(id));
}
