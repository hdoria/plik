// An agent's desktop, as a signed-in page asks for it (docs/adr/0021): how it is
// and its changes by RPC, its picture and what a hand does there by paths of
// their own. PostgresDesks decides who may do what, at each request.
//
//   GET  /desk/<agent>/picture?id=&turn=&after=   the next picture, or 204
//   POST /desk/<agent>/hands  {id, turn, acts}    204 once all was done
//
// The picture is made in a box that nobody trusts, so it is only ever served as
// a picture. What a hand does may be a password being typed: it is in the body
// alone, and no answer or log says anything of it.
import type { IncomingMessage, ServerResponse } from "node:http";

import { DeskChangedError } from "../core/postgres/desk-changed-error";
import type { PostgresDesks } from "../core/postgres/desks";
import { Refusal } from "../core/postgres/refusal";
import { isRecord } from "../runner/protocol.ts";
import { AdministrationRefusal } from "../shared/administration";
import type { Method, Params, Result } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import { BASE_HEADERS, body } from "./guard";
import type { PostgresChatPages, PostgresRoute } from "./postgres-chat";
import { REFUSED } from "./postgres-people";
import { refuseTooLarge } from "./too-large";

const PATH = /^\/desk\/(?<agentId>[\w-]{1,100})\/(?<what>hands|picture)$/u;
const ID = /^[\w-]{1,64}$/u;
const NUMBER = /^\d{1,15}$/u;
// Some of the longest texts, however they are written.
const BODY = 64 * 1024;

const HEADERS = {
  ...BASE_HEADERS,
  "cache-control": "private, no-store",
  "content-security-policy": "sandbox; default-src 'none'",
  "cross-origin-resource-policy": "same-origin",
};

const numberOf = (v: string | null): number | undefined =>
  v !== null && NUMBER.test(v) ? Number(v) : undefined;

// What a request got wrong, by what the page does about it: 409, it reads how
// the desktop is again.
function statusOf(error: unknown): number {
  if (error instanceof DeskChangedError) {
    return 409;
  }
  if (error instanceof AdministrationRefusal) {
    return error.code === "invalid" ? 400 : 403;
  }
  return 503;
}

async function picture(
  desks: PostgresDesks,
  agentId: string,
  { person, res, still, url }: Parameters<PostgresRoute>[0]
): Promise<void> {
  const id = url.searchParams.get("id") ?? "";
  const turn = numberOf(url.searchParams.get("turn"));
  const after = numberOf(url.searchParams.get("after"));
  if (!ID.test(id) || turn === undefined || after === undefined) {
    res.writeHead(400, HEADERS).end();
    return;
  }
  const next = await desks.picture(person.id, { after, agentId, id, turn });
  if (!still()) {
    res.writeHead(401, HEADERS).end();
  } else if (next === undefined) {
    res.writeHead(204, HEADERS).end();
  } else {
    res
      .writeHead(200, {
        ...HEADERS,
        "content-length": next.jpeg.length,
        "content-type": "image/jpeg",
        "x-desk-picture": next.seq,
      })
      .end(next.jpeg);
  }
}

interface Hands {
  acts: unknown[];
  id: string;
  turn: number;
}

const handsOf = (text: string): Hands | undefined => {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    // Its words would say what was in it.
    return undefined;
  }
  const { acts, id, turn } = isRecord(v) ? v : {};
  return Array.isArray(acts) &&
    typeof id === "string" &&
    typeof turn === "number"
    ? { acts, id, turn }
    : undefined;
};

async function bodyOf(
  req: IncomingMessage,
  res: ServerResponse
): Promise<string | undefined> {
  try {
    return await body(req, BODY);
  } catch {
    refuseTooLarge(req, res, HEADERS);
    return undefined;
  }
}

async function hands(
  desks: PostgresDesks,
  agentId: string,
  { person, req, res, still }: Parameters<PostgresRoute>[0]
): Promise<void> {
  const text = await bodyOf(req, res);
  if (text === undefined) {
    return;
  }
  const asked = handsOf(text);
  if (asked === undefined || !still()) {
    res.writeHead(asked === undefined ? 400 : 401, HEADERS).end();
    return;
  }
  const { acts: all, id, turn } = asked;
  await desks.act(person.id, { agentId, all, id, turn });
  res.writeHead(204, HEADERS).end();
}

export function serveDesks(
  pages: Pick<PostgresChatPages, "onAccess" | "register" | "route" | "tell">,
  desks: PostgresDesks
): void {
  desks.changed = () => {
    pages.tell({ type: "agent_desks" });
  };
  pages.onAccess(() => {
    desks.recheck();
  });

  const answer = async (call: Parameters<PostgresRoute>[0]): Promise<void> => {
    const { req, res, url } = call;
    const { agentId = "", what } = PATH.exec(url.pathname)?.groups ?? {};
    // Asked from another site: nothing, whatever the cookie says.
    if (req.headers["sec-fetch-site"] === "cross-site") {
      res.writeHead(403, HEADERS).end();
      return;
    }
    if (req.method !== (what === "picture" ? "GET" : "POST")) {
      res.writeHead(405, HEADERS).end();
      return;
    }
    try {
      await (what === "picture" ? picture : hands)(desks, agentId, call);
    } catch (error) {
      if (!(
        error instanceof Refusal || error instanceof AdministrationRefusal
      )) {
        call.failed(error);
      }
      if (!res.headersSent) {
        res.writeHead(statusOf(error), HEADERS).end();
      }
    }
  };
  pages.route(
    (path) => PATH.test(path),
    (call) => {
      void answer(call);
    }
  );

  const on = <M extends Method>(
    method: M,
    say: (personId: string, params: Params<M>) => Promise<Result<M>>
  ): void => {
    pages.register(method, async ({ params, person }) => {
      const wrong = paramsError(method, params) ?? limitError(method, params);
      if (wrong !== undefined) {
        throw new Refusal(wrong);
      }
      try {
        return await say(person.id, params ?? {});
      } catch (error) {
        throw error instanceof AdministrationRefusal
          ? new Refusal(REFUSED[error.code](), error.code)
          : error;
      }
    });
  };
  on("agentDesk", async (personId, p) => await desks.view(personId, p.agentId));
  on("openDesk", async (personId, p) => {
    await desks.open(personId, p.agentId, p.files);
    return await desks.view(personId, p.agentId);
  });
  on("changeDesk", async (personId, p) => {
    await desks.change(personId, p);
    return await desks.view(personId, p.agentId);
  });
  on("eraseDesk", async (personId, p) => {
    await desks.erase(personId, p.agentId);
    return await desks.view(personId, p.agentId);
  });
  on("desksTaken", async (personId, p) => await desks.takenBy(personId, p.id));
}
