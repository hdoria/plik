// Who may ask the panel, and what (docs/installations-panel.md). A server with
// its key only tells: it is answered with a number and nothing else, so the key
// reads nothing, its own summary included. A person with a session only looks.
// Neither opens the other's side, and without one of them there is nothing to
// see but the way in.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { inLang, langOf } from "../../shared/lang";
import { accessIn, isOf } from "./access";
import type { Access, Person, Server as Known } from "./access";
import { KeptError } from "./kept";
import { CONTENT_POLICY, doorPage, historyPage, panelPage } from "./page";
import { heard } from "./record";
import { keepRecord, recordOf } from "./records";
import { enter, leave, personOf, SESSION_DAYS } from "./sessions";
import { LARGEST, summaryIn, SummaryError } from "./summary";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// Of each server. Its timer tells once in 5 minutes.
const MOST_A_MINUTE = 10;
const FORM = 1000;
const CONNECTIONS = 500;

export interface Logged {
  at: string;
  // The server or the person, by the name whoever runs the panel gave.
  name?: string;
  what: string;
}

export interface DoorOptions {
  folder: string;
  log: (line: Logged) => void;
  now: () => number;
  // The address people open, like https://panel.example.com.
  origin: string;
  timeZone: string;
}

type Headers = Record<string, string>;
const BASE: Headers = {
  "cache-control": "no-store",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  // A form of this page says where it is from, and nobody else hears it.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

// The body, or nothing once it is too long. What is left of it then goes
// unread, for as long as a request may take, so whoever sent it is answered.
async function bodyOf(
  req: IncomingMessage,
  most: number
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  const all: AsyncIterable<Buffer> = req.iterator({ destroyOnReturn: false });
  for await (const chunk of all) {
    size += chunk.length;
    if (size > most) {
      req.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const loopback = (address = ""): boolean =>
  ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);

const BEARER = /^Bearer (?<key>[\w-]{20,100})$/u;
const serverOf = (
  req: IncomingMessage,
  { servers }: Access
): Known | undefined => {
  const key = BEARER.exec(req.headers.authorization ?? "")?.groups?.key;
  return key === undefined
    ? undefined
    : servers.find((one) => isOf(key, one.key));
};

// "ENOSPC", and never the whole error: it has the path, and could have more.
function codeOf(error: unknown): string {
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  return /^[A-Z][A-Z0-9_]{1,60}$/u.test(code) ? code : "it failed";
}

// The page in the language of whoever's browser asks.
const pageFor = (req: IncomingMessage, make: () => string): string => {
  const first = req.headers["accept-language"]?.split(/[,;]/u, 1)[0]?.trim();
  return inLang(langOf(first), make);
};

export function panelDoor(o: DoorOptions): Server {
  const { folder, origin } = o;
  const isSecure = origin.startsWith("https:");
  // With this prefix a browser takes it only from this very address.
  const cookieName = isSecure ? "__Host-plik-panel" : "plik-panel";
  const told = new Map<string, number[]>();

  const say = (what: string, name?: string): void => {
    o.log({
      at: new Date(o.now()).toISOString(),
      what,
      ...(name === undefined ? {} : { name }),
    });
  };
  const end = (
    res: ServerResponse,
    status: number,
    more: Headers = {}
  ): void => {
    res.writeHead(status, {
      ...BASE,
      ...(isSecure ? { "strict-transport-security": "max-age=31536000" } : {}),
      ...more,
    });
    res.end();
  };
  const show = (res: ServerResponse, status: number, page: string): void => {
    res.writeHead(status, {
      ...BASE,
      ...(isSecure ? { "strict-transport-security": "max-age=31536000" } : {}),
      "content-security-policy": CONTENT_POLICY,
      "content-type": "text/html; charset=utf-8",
    });
    res.end(page);
  };
  const cookieOf = (req: IncomingMessage): string | undefined =>
    (req.headers.cookie ?? "")
      .split(/; */u)
      .find((one) => one.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
  const cookie = (value: string, seconds: number): Headers => ({
    "set-cookie": `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${isSecure ? "; Secure" : ""}`,
  });

  const isTooMany = ({ id }: Known): boolean => {
    const now = o.now();
    const last = (told.get(id) ?? []).filter(
      (at) => Math.abs(now - at) < MINUTE
    );
    const isFull = last.length >= MOST_A_MINUTE;
    told.set(id, isFull ? last : [...last, now]);
    return isFull;
  };

  // Everything from the second look at the key to the file is one step, with
  // nothing in between that another request could change.
  const take = (req: IncomingMessage, id: string, body: string): number => {
    const server = serverOf(req, accessIn(folder));
    if (server?.id !== id) {
      return 401;
    }
    let summary;
    try {
      summary = summaryIn(parsed(body));
    } catch (error) {
      if (!(error instanceof SummaryError)) {
        throw error;
      }
      say(`refused a summary: ${error.message}`, server.name);
      return 400;
    }
    const before = recordOf(folder, id, (line) => {
      say(line, server.name);
    });
    const after = heard(before, summary, o.now());
    if (!after) {
      return 409;
    }
    keepRecord(folder, id, after);
    return 204;
  };

  const report = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const server = serverOf(req, accessIn(folder));
    if (!server) {
      req.resume();
      end(res, 401, { "www-authenticate": "Bearer" });
      return;
    }
    if (isTooMany(server)) {
      req.resume();
      end(res, 429, { "retry-after": "60" });
      return;
    }
    const body = await bodyOf(req, LARGEST);
    end(res, body === undefined ? 413 : take(req, server.id, body));
  };

  const come = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const body = await bodyOf(req, FORM);
    const code = new URLSearchParams(body ?? "").get("code")?.trim() ?? "";
    const came = enter(folder, code, o.now());
    if (!came) {
      show(
        res,
        403,
        pageFor(req, () => doorPage(true))
      );
      return;
    }
    say("came in", came.person.name);
    end(res, 303, {
      ...cookie(came.cookie, (SESSION_DAYS * 24 * 60 * MINUTE) / SECOND),
      location: "/",
    });
  };

  const look = (
    req: IncomingMessage,
    res: ServerResponse,
    { pathname, person }: { pathname: string; person: Person }
  ): void => {
    const clock = { now: o.now(), timeZone: o.timeZone };
    const rows = accessIn(folder).servers.map((server) => ({
      record: recordOf(folder, server.id, (line) => {
        say(line, server.name);
      }),
      server,
    }));
    if (pathname === "/") {
      show(
        res,
        200,
        pageFor(req, () => panelPage(rows, person, clock))
      );
      return;
    }
    const row = rows.find(
      ({ server }) => pathname === `/servers/${server.name}`
    );
    if (row) {
      show(
        res,
        200,
        pageFor(req, () => historyPage(row, person, clock))
      );
    } else {
      end(res, 404);
    }
  };

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const { method } = req;
    const [pathname = "/"] = (req.url ?? "/").split("?");
    // The container's own check, from inside it.
    if (pathname === "/readyz" && loopback(req.socket.remoteAddress)) {
      accessIn(folder);
      end(res, 204);
      return;
    }
    if (pathname === "/report") {
      if (method === "POST") {
        await report(req, res);
      } else {
        end(res, 405, { allow: "POST" });
      }
      return;
    }
    if (method === "POST") {
      // Another site can send a form here, but not say that it is this one.
      if (req.headers.origin !== origin) {
        end(res, 403);
      } else if (pathname === "/enter") {
        await come(req, res);
      } else if (pathname === "/leave") {
        leave(folder, cookieOf(req) ?? "");
        end(res, 303, { ...cookie("", 0), location: "/" });
      } else {
        end(res, 404);
      }
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      end(res, 405, { allow: "GET, HEAD, POST" });
      return;
    }
    const isDoor = pathname === "/enter";
    const person = personOf(folder, cookieOf(req), o.now());
    if (!person || isDoor) {
      show(
        res,
        isDoor ? 200 : 401,
        pageFor(req, () => doorPage())
      );
      return;
    }
    look(req, res, { pathname, person });
  };

  const answer = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    try {
      await handle(req, res);
    } catch (error) {
      // Whoever asked went away in the middle.
      if (req.destroyed && !req.complete) {
        res.destroy();
        return;
      }
      say(
        `could not answer: ${error instanceof KeptError ? error.message : codeOf(error)}`
      );
      if (res.headersSent) {
        res.destroy();
      } else {
        end(res, 503);
      }
    }
  };
  const server = createServer(
    {
      // How often it looks for the ones that took longer than that.
      connectionsCheckingInterval: 5 * SECOND,
      headersTimeout: 10 * SECOND,
      requestTimeout: 15 * SECOND,
    },
    (req, res) => {
      void answer(req, res);
    }
  );
  server.maxConnections = CONNECTIONS;
  server.setTimeout(30 * SECOND);
  return server;
}
