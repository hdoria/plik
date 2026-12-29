// What the runner's link and a PopOS server say to each other
// (docs/adr/0016). The link always asks, over HTTPS, and holds each question
// open until there is something to do, so nothing has to reach the machine it
// runs on. The server uses this file too, and checks what a link says as it
// would anyone's.
//   POST /runner/next           what it has; answered with what to do
//   POST /runner/file?job=…     the bytes to put in a box
//   POST /runner/answer?job=…   how a job went: JSON, or a file's bytes
//   GET  /runner/live?job=…     a WebSocket: a line to something in a box (live.ts)
//   POST /runner/reach?env=…    where a box's code wants to go; whether it may
import type { BoxProblem } from "./box-error.ts";
import {
  BOX_LIMITS,
  boxRequest,
  isBoxKind,
  isBoxRefusal,
  isRecord,
} from "./protocol.ts";
import type { BoxKind, BoxRequest } from "./protocol.ts";

export const WIRE = {
  // For the link to have a line both to the box and to the server.
  attachMs: 30_000,
  boxes: 64,
  // In one answer. The rest wait for the next one.
  jobs: 200,
  // Without a word for this long, each side takes the other for gone, and
  // every environment between them ends.
  lostMs: 60_000,
  name: 64,
  // As many as a link with every box busy has under way, and room to spare.
  requests: 200,
  // Which link is asking. A key opens one at a time.
  who: "x-popos-link",
  // How long the server holds a question with nothing to answer.
  waitMs: 25_000,
} as const;

// What a server gives a runner, once. Nothing else is even looked up.
export const RUNNER_KEY = /^popos-runner-[\w-]{43}$/u;

// Undefined: not an address a key may be sent to. Without https anyone on the
// way could read it, so only this machine and names that never leave a private
// network go without.
export function serverUrl(text: string): URL | undefined {
  if (!URL.canParse(text)) {
    return undefined;
  }
  const url = new URL(text);
  const near = /^(?:[^.:[\]]+|.+\.internal|127\.[\d.]+|\[::1\])$/u;
  const plain = url.protocol === "http:" && near.test(url.hostname);
  if (url.username !== "" || (url.protocol !== "https:" && !plain)) {
    return undefined;
  }
  // It may be in a folder of an address.
  return new URL(`${url.origin}${url.pathname.replace(/\/*$/u, "/")}`);
}

// How a box did in its last check. closed: it may be used. open: it reaches
// something it shouldn't. silent: it didn't answer, or not in time.
export const BOX_STANDINGS = ["closed", "open", "silent"] as const;
export type BoxStanding = (typeof BOX_STANDINGS)[number];

export interface BoxState {
  // A desktop whose files can be kept on that machine. Only one that says so is
  // opened with `files`: any other would open empty.
  keeps?: true;
  kind: BoxKind;
  name: string;
  // It has a way out (out.ts). A link from before it said so has none.
  network?: true;
  standing: BoxStanding;
}

// What only the link asks of a box, by itself.
const OWN = ["bring", "close", "keep", "out", "probe"] as const;
type OwnRequest = Extract<BoxRequest, { op: (typeof OWN)[number] }>;
const isOwn = (request: BoxRequest): request is OwnRequest =>
  OWN.some((op) => op === request.op);

// Which copy of a desktop's files it is (docs/adr/0021, "Em qual executor ela
// mora"). The server chooses both and writes them down before it says them. The
// id tells whether a copy is the one it means, and n only which one is newer.
export interface Mark {
  id: string;
  n: number;
}

// One that is kept, and when it was made, by that machine's clock.
export interface Copy extends Mark {
  at: number;
  size: number;
}

export interface Owner {
  agent: string;
  installation: string;
}

// opens: the copy the desktop begins with. Unset, it begins empty, and only if
// nothing is kept there. spare: of the copy the link makes by itself, when the
// environment ends without the server having asked for the last one.
export interface Files extends Owner {
  opens?: string;
  spare: Mark;
}

// Keeps a desktop's files in the place of the copy before. ends: for the last
// time, as in `keep`. spare: takes the place of the one said before.
export interface SaveRequest {
  op: "save";
  ends: boolean;
  env: string;
  mark: Mark;
  spare: Mark;
}

// Of what is kept there, and of no environment. find: which copy there is.
// erase: that copy, if it is one of these, so one that nobody asked to erase
// stays. spoiled: also one that no longer says which it is.
export type StoreRequest = Owner & { env?: undefined } & (
    | { op: "erase"; ids: string[]; spoiled: boolean }
    | { op: "find" }
  );

type OpenRequest = Extract<BoxRequest, { op: "open" }> & { files?: Files };
export type JobRequest =
  | Exclude<BoxRequest, OwnRequest | { op: "open" }>
  | OpenRequest
  | SaveRequest;
export type Job = (JobRequest | StoreRequest) & { id: string; kind: BoxKind };

// hold: every environment that should still be open. The link ends any other,
// so an order that got lost is made good by the next one.
export interface Next {
  hold: string[];
  jobs: Job[];
}

// What a link says each time it asks. hold: as it last heard it. An answer lost
// on its way leaves it with an old one, and nobody else can tell.
export interface Question {
  boxes: BoxState[];
  // Undefined: a link from before it said so.
  got?: Got | undefined;
  hold: string[];
}

// jobs: the ids of those in the last answer it heard, so what else was sent is
// lost. nth: which of its questions this is, from 1, since one that took long on
// its way can be read after another it asked later.
export interface Got {
  jobs: string[];
  nth: number;
}

// another: what is kept of a desktop's files isn't the copy it was to begin with,
// or there is none. offline: it asked for a network, and no way out that was
// there answers any more. spoiled: that copy is no longer as it was written.
// unkept: the files couldn't be written there, and the copy before still is.
// unsafe: every box it could use reaches something it shouldn't.
export type JobProblem =
  | BoxProblem
  | "another"
  | "offline"
  | "spoiled"
  | "unkept"
  | "unsafe";

export class JobError extends Error {
  override name = "JobError";
  readonly code: JobProblem;
  // The copy that is there, when that is what is wrong.
  readonly kept: Copy | undefined;

  constructor(code: JobProblem, kept?: Copy) {
    super(`The computer answered: ${code}`);
    this.code = code;
    this.kept = kept;
  }
}

const PROBLEMS: ReadonlySet<unknown> = new Set<JobProblem>([
  "another",
  "away",
  "broken",
  "offline",
  "spoiled",
  "unkept",
  "unsafe",
]);

export const isJobProblem = (v: unknown): v is JobProblem =>
  isBoxRefusal(v) || PROBLEMS.has(v);

const ID = /^[\w-]{1,64}$/u;

export const isWireId = (v: unknown): v is string =>
  typeof v === "string" && ID.test(v);

const listOf = <T>(
  v: unknown,
  one: (item: unknown) => T | undefined
): T[] | undefined => {
  if (!Array.isArray(v)) {
    return undefined;
  }
  const found = v.map(one);
  return found.every((item) => item !== undefined) ? found : undefined;
};

const stateOf = (v: unknown): BoxState | undefined => {
  if (!isRecord(v) || typeof v.name !== "string") {
    return undefined;
  }
  const { kind, name } = v;
  const standing = BOX_STANDINGS.find((s) => s === v.standing);
  return isBoxKind(kind) && name.length <= WIRE.name && standing !== undefined
    ? {
        kind,
        name,
        standing,
        ...(v.keeps === true ? { keeps: true } : {}),
        ...(v.network === true ? { network: true } : {}),
      }
    : undefined;
};

const wireId = (v: unknown): string | undefined =>
  isWireId(v) ? v : undefined;

const gotOf = (v: unknown): Got | undefined => {
  if (!isRecord(v)) {
    return undefined;
  }
  const jobs = listOf(v.jobs, wireId);
  const nth = Number.isSafeInteger(v.nth) ? Number(v.nth) : 0;
  return jobs !== undefined && jobs.length <= WIRE.jobs && nth > 0
    ? { jobs, nth }
    : undefined;
};

// Undefined: not a question of a link.
export function questionOf(v: unknown): Question | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const boxes = listOf(v.boxes, stateOf);
  const hold = listOf(v.hold, wireId);
  const got = gotOf(v.got);
  return boxes !== undefined &&
    hold !== undefined &&
    boxes.length <= WIRE.boxes &&
    (got !== undefined || v.got === undefined)
    ? { boxes, got, hold }
    : undefined;
}

const isCount = (v: unknown, most: number): v is number =>
  Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= most;

const markOf = (v: unknown): Mark | undefined =>
  isRecord(v) && isWireId(v.id) && isCount(v.n, Number.MAX_SAFE_INTEGER)
    ? { id: v.id, n: v.n }
    : undefined;

// Undefined: not a copy, whoever says it.
export function copyOf(v: unknown): Copy | undefined {
  const mark = markOf(v);
  return mark !== undefined &&
    isRecord(v) &&
    isCount(v.at, Number.MAX_SAFE_INTEGER) &&
    isCount(v.size, BOX_LIMITS.kept)
    ? { ...mark, at: v.at, size: v.size }
    : undefined;
}

const filesOf = (v: unknown): Files | undefined => {
  if (!isRecord(v)) {
    return undefined;
  }
  const { agent, installation, opens } = v;
  const spare = markOf(v.spare);
  return isWireId(agent) &&
    isWireId(installation) &&
    (opens === undefined || isWireId(opens)) &&
    spare !== undefined
    ? {
        agent,
        installation,
        spare,
        ...(opens === undefined ? {} : { opens }),
      }
    : undefined;
};

const saveOf = (v: Record<string, unknown>): SaveRequest | undefined => {
  const { ends, env, op } = v;
  const mark = markOf(v.mark);
  const spare = markOf(v.spare);
  return op === "save" &&
    isWireId(env) &&
    typeof ends === "boolean" &&
    mark !== undefined &&
    spare !== undefined &&
    spare.n > mark.n
    ? { ends, env, mark, op, spare }
    : undefined;
};

const storeOf = (v: Record<string, unknown>): StoreRequest | undefined => {
  const { agent, installation, op } = v;
  if (!isWireId(agent) || !isWireId(installation)) {
    return undefined;
  }
  if (op === "find") {
    return { agent, installation, op };
  }
  const ids = op === "erase" ? listOf(v.ids, wireId) : undefined;
  return typeof v.spoiled === "boolean"
    ? ids && { agent, ids, installation, op: "erase", spoiled: v.spoiled }
    : undefined;
};

// Undefined: not something a link is asked of that kind of box. Only a desktop
// has files to keep.
export function jobRequest(
  v: unknown,
  kind: BoxKind
): JobRequest | StoreRequest | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const request = boxRequest(v);
  if (request === undefined) {
    return kind === "desk" ? (saveOf(v) ?? storeOf(v)) : undefined;
  }
  if (isOwn(request)) {
    return undefined;
  }
  if (request.op !== "open") {
    return request;
  }
  if (request.lifeMs > BOX_LIMITS.deskMs) {
    return undefined;
  }
  // Left out, the desktop would open empty in the place of the files.
  if (v.files !== undefined) {
    const files = kind === "desk" ? filesOf(v.files) : undefined;
    return files && { ...request, files };
  }
  return request;
}

const jobOf = (v: unknown): Job | undefined => {
  if (!isRecord(v) || !isWireId(v.id) || !isBoxKind(v.kind)) {
    return undefined;
  }
  const { id, kind } = v;
  const request = jobRequest(v, kind);
  return request && { ...request, id, kind };
};

// Undefined: not an answer of a server this link knows how to talk to. A job it
// doesn't know is left out: it says so with its next question, and the server
// gives up on that one alone.
export function nextOf(v: unknown): Next | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const hold = listOf(v.hold, wireId);
  return hold !== undefined && Array.isArray(v.jobs)
    ? { hold, jobs: v.jobs.flatMap((job) => jobOf(job) ?? []) }
    : undefined;
}

// Why a box's code was not let out to a place. inside: it is of the runner's
// own network, or the server itself. list: not among the installation's allowed
// destinations. much: the environment has sent and received all it may. port:
// not a web address's, and no list names it.
export const REFUSED_FOR = ["inside", "list", "much", "port"] as const;
export type RefusedFor = (typeof REFUSED_FOR)[number];

export interface Refused {
  place: string;
  why: RefusedFor;
}

// Of the ones a script was refused, the most that are told.
export const REFUSED_TOLD = 10;
const PLACE = /^[\w.:[\]-]{1,262}$/u;

const refusedOne = (v: unknown): Refused | undefined => {
  const why = isRecord(v) && REFUSED_FOR.find((r) => r === v.why);
  return isRecord(v) &&
    typeof v.place === "string" &&
    PLACE.test(v.place) &&
    typeof why === "string"
    ? { place: v.place, why }
    : undefined;
};

// What a link says was refused while a script ran. A place is a name the code
// chose, so only what a name may have is taken.
export const refusedOf = (v: unknown): Refused[] =>
  Array.isArray(v)
    ? v.slice(0, REFUSED_TOLD).flatMap((one) => refusedOne(one) ?? [])
    : [];

// The name in an address, an IPv6 one without its brackets.
export const bareName = (url: URL | string): string =>
  new URL(url).hostname.replaceAll(/^\[|\]$/gu, "");

// The address of a place, as both sides write it: https, but for port 80.
// Undefined: not one.
export function placeUrl(host: string, port: number): URL | undefined {
  const text = `${port === 80 ? "http" : "https"}://${host}:${port}/`;
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url?.href === `${url?.origin}/` ? url : undefined;
}

// What a server says of a place. server: what people call it, whose address the
// code is kept from too.
export interface Verdict {
  may: RefusedFor | "yes";
  server?: string;
}

// Undefined: not an answer.
export function verdictOf(v: unknown): Verdict | undefined {
  const may =
    isRecord(v) &&
    (["yes", ...REFUSED_FOR] as const).find((said) => said === v.may);
  if (!isRecord(v) || typeof may !== "string") {
    return undefined;
  }
  const { server } = v;
  if (server === undefined) {
    return { may };
  }
  // Not a no: a server that names itself badly would leave a hole.
  return typeof server === "string" && PLACE.test(server)
    ? { may, server }
    : undefined;
}
