import type { IncomingMessage, ServerResponse } from "node:http";

import type {
  GithubHookOutcome,
  GithubHookRequest,
} from "../core/postgres/routine-webhook-deliveries";
import { deferred } from "../runner/browser/deferred";
import { BASE_HEADERS } from "./guard";

const PREFIX = "/routine-webhook/";
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const SIGNATURE = /^sha256=[0-9a-f]{64}$/iu;
const MAX_BODY = 64 * 1024;
const BODY_MS = 3000;
const ANSWER_MS = 8000;
const MAX_IN_FLIGHT = 16;

const statuses: Record<GithubHookOutcome, number> = {
  accepted: 202,
  duplicate: 202,
  gone: 404,
  ignored: 202,
  limited: 429,
  unavailable: 503,
};

type Body = Buffer | 408 | 413 | undefined;

async function readBody(req: IncomingMessage): Promise<Body> {
  if (Number(req.headers["content-length"]) > MAX_BODY) {
    return 413;
  }
  const { promise, resolve } = deferred<Body>();
  const pieces: Buffer[] = [];
  let bytes = 0;
  const done = (result: Body): void => {
    clearTimeout(timer);
    req.off("data", take);
    req.off("end", end);
    req.off("close", close);
    req.pause();
    resolve(result);
  };
  const take = (piece: Buffer): void => {
    bytes += piece.length;
    if (bytes > MAX_BODY) {
      done(413);
      return;
    }
    pieces.push(piece);
  };
  const end = (): void => {
    done(Buffer.concat(pieces, bytes));
  };
  const close = (): void => {
    done(undefined);
  };
  const timer = setTimeout(() => {
    done(408);
  }, BODY_MS);
  req.once("end", end);
  req.once("close", close);
  req.on("data", take);
  return await promise;
}

// The signature is over the original bytes. No browser session, redirect or
// request detail participates in an answer.
export function routineWebhookDoor(
  receive: (delivery: GithubHookRequest) => Promise<GithubHookOutcome>,
  base = ""
) {
  let inFlight = 0;
  const doors = base ? [PREFIX, `${base}${PREFIX}`] : [PREFIX];
  return (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    const prefix = doors.find((path) => url.pathname.startsWith(path));
    if (prefix === undefined) {
      return false;
    }
    const answer = (status: number, outcome?: GithubHookOutcome): void => {
      if (!res.destroyed && !res.headersSent) {
        const result =
          status === 202 ? { "x-popos-webhook-result": outcome } : {};
        const headers = status === 405 ? { allow: "POST" } : {};
        res
          .writeHead(status, {
            ...BASE_HEADERS,
            ...headers,
            ...result,
            "cache-control": "no-store",
          })
          .end();
      }
    };
    const id = url.pathname.slice(prefix.length);
    const delivery = req.headers["x-github-delivery"];
    const event = req.headers["x-github-event"];
    const signature = req.headers["x-hub-signature-256"];
    if (!ID.test(id)) {
      answer(404);
    } else if (req.method !== "POST") {
      answer(405);
    } else if (
      typeof signature !== "string" ||
      !SIGNATURE.test(signature) ||
      typeof delivery !== "string" ||
      !ID.test(delivery) ||
      typeof event !== "string" ||
      !/^[a-z_]{1,50}$/u.test(event)
    ) {
      answer(404);
    } else if (inFlight >= MAX_IN_FLIGHT) {
      answer(429);
    } else {
      inFlight += 1;
      const deadline = setTimeout(() => {
        answer(503);
      }, ANSWER_MS);
      const handle = async (): Promise<void> => {
        const body = await readBody(req);
        if (typeof body === "number") {
          answer(body);
        } else if (body) {
          const outcome = await receive({
            body,
            delivery: delivery.toLowerCase(),
            event,
            id: id.toLowerCase(),
            signature,
          });
          answer(statuses[outcome], outcome);
        }
      };
      void handle()
        .finally(() => {
          inFlight -= 1;
          clearTimeout(deadline);
        })
        .catch(() => {
          answer(503);
        });
    }
    return true;
  };
}
