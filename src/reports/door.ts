// Who may ask this service, and what: MCP over HTTP (docs/adr/0011), with the
// catalog's reports as its only tools. Without the token nothing answers, the
// list of reports included. What goes wrong is said by kind, never in the
// database's words, and the log has one line for each reading: the source, the
// report, when, how long and how it ended.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import {
  CallToolRequestSchema,
  InitializeRequestSchema,
  JSONRPCNotificationSchema,
  JSONRPCRequestSchema,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import type { JSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";

import { answerOf } from "./answer";
import type { ReadOutcome } from "./answer";
import { toolOf } from "./catalog";
import type { Catalog, Report } from "./catalog";
import type { ReportDatabase } from "./database";
import { ReadError } from "./read-error";
import type { ReadProblem } from "./read-error";
import { givenOf } from "./statement";

export interface Logged {
  at: string;
  // PostgreSQL's five characters for an error.
  code?: string;
  ms: number;
  outcome: ReadOutcome | ReadProblem | "invalid";
  report: string;
  source: string;
}

export interface DoorOptions {
  catalog: Catalog;
  database: Pick<ReportDatabase, "read">;
  log: (line: Logged) => void;
  token: string;
}

const MAX_BODY = 64_000;
const BODY_MS = 10_000;
// JSON-RPC's own numbers.
const NOT_JSON = -32_700;
const NOT_A_REQUEST = -32_600;
const NO_METHOD = -32_601;
const WRONG_PARAMS = -32_602;

const SAYS: Record<ReadProblem, string> = {
  account:
    "The reports can't be read now: the service's account has to be checked by whoever runs it.",
  busy: "Too many reports are being read at once. Try again in a moment.",
  too_slow:
    "The report took longer than it may, and was stopped. Ask for a shorter period or for less.",
  unavailable: "The reports can't be reached now. Try again later.",
};

const digest = (text: string): Buffer =>
  createHash("sha256").update(text).digest();

const loopback = (address = ""): boolean =>
  ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);

// The body, or nothing once it is too long.
async function bodyOf(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) {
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

type Answer =
  | { error: { code: number; message: string } }
  | { result: Record<string, unknown> };
const failed = (code: number, message: string): Answer => ({
  error: { code, message },
});
const told = (said: string, isError = false): Answer => ({
  result: {
    content: [{ text: said, type: "text" }],
    ...(isError ? { isError } : {}),
  },
});

export function reportsDoor(o: DoorOptions): Server {
  const { catalog, database, log } = o;
  const reports = new Map(catalog.reports.map((r) => [r.name, r]));
  const tools = catalog.reports.map(toolOf);
  const key = digest(`Bearer ${o.token}`);

  const read = async (
    report: Report,
    sent: Record<string, unknown>
  ): Promise<Answer> => {
    const at = new Date();
    const began = performance.now();
    const ended = (outcome: Logged["outcome"], code?: string): void => {
      log({
        at: at.toISOString(),
        source: catalog.source,
        report: report.name,
        outcome,
        ms: Math.round(performance.now() - began),
        ...(code === undefined ? {} : { code }),
      });
    };
    const asked = givenOf(report, sent);
    if ("problems" in asked) {
      ended("invalid");
      return told(
        JSON.stringify({
          error: "invalid_arguments",
          filters: asked.problems,
        }),
        true
      );
    }
    try {
      const found = await database.read(report, asked.given);
      const { outcome, text } = answerOf(
        { at, report, source: catalog.source },
        found
      );
      ended(outcome);
      return told(text);
    } catch (error) {
      const { code, problem } =
        error instanceof ReadError ? error : new ReadError("unavailable");
      ended(problem, code);
      return told(
        JSON.stringify({
          error: problem === "account" ? "unavailable" : problem,
          meaning: SAYS[problem],
        }),
        true
      );
    }
  };

  const answer = async (message: JSONRPCRequest): Promise<Answer> => {
    switch (message.method) {
      case "initialize": {
        const { data } = InitializeRequestSchema.safeParse(message);
        const wanted = data?.params.protocolVersion ?? "";
        return {
          result: {
            capabilities: { tools: {} },
            protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(wanted)
              ? wanted
              : LATEST_PROTOCOL_VERSION,
            serverInfo: { name: "plik-reports", version: "1" },
          },
        };
      }
      case "ping": {
        return { result: {} };
      }
      case "tools/list": {
        return { result: { tools } };
      }
      case "tools/call": {
        const { data } = CallToolRequestSchema.safeParse(message);
        const report = reports.get(data?.params.name ?? "");
        return data === undefined || report === undefined
          ? failed(WRONG_PARAMS, "There is no such report")
          : await read(report, data.params.arguments ?? {});
      }
      default: {
        return failed(NO_METHOD, "This service only answers with reports");
      }
    }
  };

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const end = (status: number, body?: unknown): void => {
      res.writeHead(status, {
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(status === 401 ? { "www-authenticate": "Bearer" } : {}),
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const [path] = (req.url ?? "/").split("?");
    // The container's own check, from inside it.
    if (path === "/readyz" && loopback(req.socket.remoteAddress)) {
      end(204);
      return;
    }
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), key)) {
      end(401);
      return;
    }
    if (path !== "/mcp") {
      end(404);
      return;
    }
    if (req.method !== "POST") {
      end(405);
      return;
    }
    const body = await bodyOf(req);
    if (body === undefined) {
      end(413);
      return;
    }
    const input = parsed(body);
    const { data: message } = JSONRPCRequestSchema.safeParse(input);
    if (message === undefined) {
      if (JSONRPCNotificationSchema.safeParse(input).success) {
        end(202);
        return;
      }
      const said =
        input === undefined
          ? failed(NOT_JSON, "That is not JSON")
          : failed(NOT_A_REQUEST, "That is not one request");
      end(400, { id: null, jsonrpc: "2.0", ...said });
      return;
    }
    end(200, {
      id: message.id,
      jsonrpc: "2.0",
      ...(await answer(message)),
    });
  };

  return createServer(
    { headersTimeout: BODY_MS, requestTimeout: BODY_MS },
    (req, res) => {
      handle(req, res).catch(() => {
        // Whoever asked went away, or the answer could not be written.
        res.destroy();
      });
    }
  );
}
