// Tells the team's panel what `npm run installations` finds on this server
// (docs/installations-panel.md). It only sends: the panel has no way in here,
// and its answer is a number. Where it goes and the key are in
// <root>/_alerts/panel.env, which no installation gets.
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { homedir } from "node:os";
import path from "node:path";

import {
  FORMAT,
  LARGEST,
  lineOf,
  NAME,
  summaryIn,
  TEXT,
  WORD,
} from "../src/server/panel/summary";
import type { Problem, Summary } from "../src/server/panel/summary";
import { closeFolder, folderIn } from "./alerts";
import { checkRoot, readEnv } from "./installation";
import type { HostStatus } from "./installations";

// Whatever the panel does, this is how long it may hold a run.
const WHOLE_MS = 20_000;

export interface Deps {
  // For an authority that this server doesn't know, in tests.
  ca?: string;
  // How long the panel may take: 20 seconds unless a test says less.
  limitMs?: number;
  say: (line: string) => void;
  signal: AbortSignal;
}

const cut = (text: string, most: number): string => lineOf(text).slice(0, most);

// Where the files of this server are can have the name of a person in it, as
// /home/ana does, and the panel has no use for it. What is found has the real
// folder, also when `root` is a link to it.
function withoutFolders(text: string, root: string): string {
  const home = homedir();
  const given = path.isAbsolute(root) ? root : path.resolve(root);
  const real = existsSync(given) ? realpathSync(given) : given;
  let said = text;
  for (const folder of [given, real].toSorted((a, b) => b.length - a.length)) {
    said = said.replaceAll(folder, "<root>");
  }
  return cut(home.length > 1 ? said.replaceAll(home, "~") : said, TEXT);
}

// All that leaves this server, field by field. What `installations` comes to
// know one day stays here until someone writes it in this list.
export function summaryFrom(
  host: HostStatus,
  { root, versionOf }: { root: string; versionOf: (image: string) => string }
): Summary {
  const problemsOf = (one: {
    kinds: string[];
    problems: string[];
  }): Problem[] =>
    one.problems.map((text, i) => ({
      kind: one.kinds[i] ?? "other",
      text: withoutFolders(text, root),
    }));
  return {
    checkedAt: host.checkedAt,
    disk: host.disk && {
      freeBytes: host.disk.freeBytes,
      totalBytes: host.disk.totalBytes,
    },
    format: FORMAT,
    installations: host.installations.map((one) => ({
      backupAt: one.backupAt,
      database: cut(one.database, WORD),
      databaseBytes: one.databaseBytes,
      problems: problemsOf(one),
      replies: one.replies && {
        oldestMs: one.replies.oldestMs,
        running: one.replies.running,
        waiting: one.replies.waiting,
      },
      server: cut(one.server, WORD),
      slug: cut(one.slug, NAME),
      unchecked: one.unchecked,
      url: one.url === null ? null : cut(one.url, WORD),
      version: one.image === null ? null : cut(versionOf(one.image), WORD),
    })),
    problems: problemsOf(host),
    unchecked: host.unchecked,
  };
}

// A run that could measure nothing is told too, or the panel would only see a
// server that went quiet. Any other error says nothing of the installations.
export function summaryOfFailure(
  error: unknown,
  { now, root }: { now: number; root: string }
): Summary | undefined {
  return error instanceof Error &&
    "kind" in error &&
    "slugs" in error &&
    Array.isArray(error.slugs)
    ? {
        checkedAt: now,
        format: FORMAT,
        slugs: error.slugs.map((slug) => cut(String(slug), NAME)),
        unmeasured: {
          kind: String(error.kind),
          text: withoutFolders(error.message, root),
        },
      }
    : undefined;
}

class NotToldError extends Error {
  override name = "NotToldError";
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

interface Settings {
  key: string;
  url: URL;
}

function settingsIn(root: string): Settings {
  const file = path.join(folderIn(root), "panel.env");
  if (!existsSync(file)) {
    throw new NotToldError(
      `${file} is missing. docs/installations-panel.md says what goes in it`
    );
  }
  closeFolder(root);
  const env = readEnv(file);
  const url = URL.parse(env.PLIK_PANEL_URL ?? "");
  // The key goes with every summary, so never where anyone on the way reads it.
  if (
    !url ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) ||
    url.href !== `${url.origin}/`
  ) {
    throw new NotToldError(
      `${file}: PLIK_PANEL_URL must be the panel's address, like https://panel.example.com`
    );
  }
  const key = env.PLIK_PANEL_KEY ?? "";
  if (!/^[\w-]{20,100}$/u.test(key)) {
    throw new NotToldError(
      `${file}: PLIK_PANEL_KEY must be the key that the panel gave for this server`
    );
  }
  return { key, url };
}

const ANSWERS: Record<number, string> = {
  400: "it doesn't take this summary. The panel and this server may be of versions too far apart",
  401: "it refused the key. Another one may have taken its place",
  409: "it already has a newer one. If this server's clock went back, it takes them again within 10 minutes",
  413: "the summary is too large",
  429: "too many in a minute",
};

// Its number, and nothing it says: whatever answers there may not be the panel.
async function post(
  { key, url }: Settings,
  body: string,
  { ca, signal }: { ca: string | undefined; signal: AbortSignal }
): Promise<number> {
  const request = url.protocol === "https:" ? requestHttps : requestHttp;
  const sent = request(new URL("/report", url), {
    agent: false,
    headers: {
      authorization: `Bearer ${key}`,
      "content-length": Buffer.byteLength(body),
      "content-type": "application/json",
    },
    method: "POST",
    signal,
    ...(ca === undefined ? {} : { ca }),
  });
  let status = 0;
  sent.on("response", (response) => {
    status = response.statusCode ?? 0;
    response.destroy();
  });
  // It can fail again after it was answered, which changes nothing.
  sent.on("error", () => {
    sent.destroy();
  });
  sent.end(body);
  await once(sent, "response");
  return status;
}

// The code alone: what a server or a certificate says can have anything in it.
function whyOf(error: unknown): string {
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  return /^[A-Z][A-Z0-9_]{1,60}$/u.test(code) ? code : "it failed";
}

async function send(
  settings: Settings,
  summary: Summary,
  { ca, limitMs = WHOLE_MS, signal }: Deps
): Promise<void> {
  const body = JSON.stringify(summary);
  // What the panel would refuse is said here, where its reason can be read.
  summaryIn(summary);
  if (Buffer.byteLength(body) > LARGEST) {
    throw new NotToldError("the summary is too large");
  }
  const late = AbortSignal.timeout(limitMs);
  let answer: number;
  try {
    answer = await post(settings, body, {
      ca,
      signal: AbortSignal.any([signal, late]),
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new NotToldError(
      late.aborted ? `no answer in ${limitMs / 1000} seconds` : whyOf(error),
      { cause: error }
    );
  }
  if (answer !== 204) {
    throw new NotToldError(ANSWERS[answer] ?? `it answered ${answer}`);
  }
}

// Whether the panel has it. What goes wrong here is said and stops nothing
// else: the next run tells it again, with how everything is by then.
export async function tellPanel(
  given: string,
  summary: Summary | undefined,
  d: Deps
): Promise<boolean> {
  try {
    const settings = settingsIn(checkRoot(given));
    if (summary === undefined) {
      throw new NotToldError("nothing could be measured");
    }
    await send(settings, summary, d);
    d.say(`Told the panel ${settings.url.origin}`);
    return true;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    d.say(`The panel was not told: ${why}`);
    return false;
  }
}
