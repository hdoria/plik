// What someone changed on an agent's page and has not saved
// (components/PostgresAgentPage.tsx): only the fields that differ from what the
// server says, so a save leaves the others as another manager may have left
// them. Kept while they go to another screen, and in this tab through a reload,
// for the account that typed them. With each field goes what this person knows of
// it, so that what someone else made of it meanwhile is shown before it is lost.
//
// The page also starts over by itself, once its line to the server comes back
// (src/server/index.ts), and the answer to a save is lost with that line. So what
// was on its way is kept too, and why a save was refused: once the page is back,
// what the server has is settled, and of the rest they are told. Nothing is sent
// again by itself.
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";

import { AGENT_COLORS } from "../../shared/agents";
import type { AgentLook, AgentWas } from "../../shared/agents";
import { aiChoice } from "../../shared/ai-providers";
import type { AiChoice } from "../../shared/ai-providers";
import { AGENT_EFFORTS } from "../../shared/effort";
import type { AgentEffort } from "../../shared/effort";
import { L } from "../../shared/lang";
import { cleanName } from "../../shared/names";
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { Agent } from "../../shared/types";
import {
  asPicks,
  hasPick,
  isPick,
  isService,
  picksNow,
  picksOf,
  picksSeen,
  seesServices,
} from "./agent-picks";
import type { AnyRow, PickKey, Picks, Seen } from "./agent-picks";
import { lookOf } from "./components/AgentIdentityFields";
import { opensAgent, readAccess } from "./postgres-agents";
import { sessionScope } from "./session";
import {
  agentById,
  getState,
  loadServices,
  navigate,
  subscribe as onStore,
  toast,
  whileServicesReadable,
} from "./store";

export interface AgentFields {
  // Null is the installation's default.
  ai: AiChoice | null;
  effort: AgentEffort;
  handle: string;
  instructions: string;
  look: AgentLook;
  name: string;
  role: string;
  web: boolean;
  webSearch: boolean;
  wiki: "none" | "read";
}
// With the channels and skills it gets or loses, and what it may do with each
// connected service, one key each (agent-picks.ts).
export type AgentEdits = Partial<AgentFields> & Picks;

export type AgentField = keyof AgentFields;
// What this person knows of each field they are changing, the latest last: what
// it said when they began, or when they were shown it again, and what they sent,
// which the server may have. Anything else there is someone else's.
type Known = Partial<Record<AgentField, unknown[]>>;

const KEY = TAB_TEXTS.agentEdits;
const NONE: AgentEdits = {};
const NOTHING: Known = {};

export const fieldsOf = (agent: Agent): AgentFields => ({
  ai: agent.ai ?? null,
  effort: AGENT_EFFORTS.find((e) => e === agent.effort) ?? "low",
  handle: agent.handle,
  instructions: agent.instructions,
  look: lookOf(agent),
  name: agent.name,
  role: agent.role,
  web: agent.web === true,
  webSearch: agent.webSearch === true,
  wiki: agent.wiki === "read" ? "read" : "none",
});

// What the server has, field by field and pick by pick.
const serverHas = (agent: Agent, s?: Seen): AgentEdits => ({
  ...fieldsOf(agent),
  ...picksNow(agent, s),
});

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const FIELDS: readonly AgentField[] = [
  "name",
  "role",
  "handle",
  "look",
  "instructions",
  "ai",
  "effort",
  "wiki",
  "web",
  "webSearch",
];

export const editsWhere = (
  edits: AgentEdits,
  keeps: (field: string, value: unknown) => boolean
): AgentEdits => {
  const left = { ...edits };
  for (const [field, value] of Object.entries(edits)) {
    if (!keeps(field, value)) {
      Reflect.deleteProperty(left, field);
    }
  }
  return left;
};

// The edits that still change something.
const differing = (edits: AgentEdits, from: AgentEdits): AgentEdits =>
  editsWhere(edits, (field, value) => !same(value, Reflect.get(from, field)));

// All that a save changes: the server takes the search away with the web.
const reachOf = (sent: AgentEdits): AgentEdits =>
  sent.web === false ? { webSearch: false, ...sent } : sent;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isLook = (v: unknown): v is AgentLook =>
  isObject(v) && AGENT_COLORS.some((c) => c === v.color);

// A value as the server writes it, to know one that this person sent when it
// comes back.
const written = (field: AgentField, value: unknown): unknown => {
  if (typeof value === "string") {
    if (field === "handle") {
      return value.trim().replace(/^@/u, "").toLowerCase();
    }
    if (field === "instructions") {
      return value.trim();
    }
    return cleanName(field === "role" ? value.replaceAll(/\s+/gu, " ") : value);
  }
  if (field === "look" && isLook(value)) {
    const { avatar, avatarFinish, color, customColor } = value;
    return [color, customColor, avatar?.id, avatarFinish];
  }
  return field === "ai" && isObject(value)
    ? [value.provider, value.model, value.account]
    : value;
};

const isAmong = (
  field: AgentField,
  value: unknown,
  values: readonly unknown[]
): boolean =>
  values.some((v) => same(written(field, v), written(field, value)));

// An earlier version of the page may have written what this one reads.
function readEdits(v: unknown): AgentEdits {
  if (!isObject(v)) {
    return NONE;
  }
  const text = (field: "handle" | "instructions" | "name" | "role") => {
    const value = v[field];
    return typeof value === "string" ? { [field]: value } : {};
  };
  const effort = AGENT_EFFORTS.find((e) => e === v.effort);
  const ai = v.ai === null ? null : aiChoice(v.ai);
  return {
    ...text("handle"),
    ...text("instructions"),
    ...text("name"),
    ...text("role"),
    ...(effort === undefined ? {} : { effort }),
    ...(ai === undefined ? {} : { ai }),
    ...(isLook(v.look) ? { look: lookOf(v.look) } : {}),
    ...(typeof v.web === "boolean" ? { web: v.web } : {}),
    ...(typeof v.webSearch === "boolean" ? { webSearch: v.webSearch } : {}),
    ...(v.wiki === "read" || v.wiki === "none" ? { wiki: v.wiki } : {}),
    ...asPicks(picksOf(v)),
  };
}

// Only of what is still an edit, each value as it was read: the server is the
// one to say whether it is a value, and a model may have left the list since.
function readKnown(v: unknown, of: AgentEdits): Known {
  const found: Known = {};
  for (const field of FIELDS) {
    const values = isObject(v) ? v[field] : undefined;
    if (
      Array.isArray(values) &&
      values.length > 0 &&
      Object.hasOwn(of, field)
    ) {
      found[field] = values;
    }
  }
  return found;
}

const accountNow = (): string =>
  JSON.stringify([sessionScope(), getState().you]);

let account: string | undefined;
let edits = new Map<string, AgentEdits>();
let known = new Map<string, Known>();
// What is on its way to the server, by agent.
const sending = new Map<string, AgentEdits>();
// What was known of a field before the value on its way, by what is left now that
// the page shows that value: until the answer, it may be someone else's. What is
// known of the field since then is another list, without these.
const passed = new WeakMap<unknown[], unknown[]>();
// The picks whose save got no answer, as they were sent, by agent: the server may
// have them.
const unanswered = new Map<string, Picks>();
// Why the last save was refused, by agent, in the words shown: until something
// changes there, or is saved or discarded.
export interface Refusal {
  // The save that went over something this page hadn't heard of.
  changed?: Sent;
  // Its words by channel, skill or connector, when they came one by one.
  each?: Record<string, string>;
  // The save that nobody said no to: the server may have it.
  lost?: AgentEdits;
  why: string;
}
interface Sent {
  sent: AgentEdits;
  was: AgentWas;
}
const refusals = new Map<string, Refusal>();
// What was on its way, or lost, as the last page went, until this one knows what
// the server has of it.
const back = new Map<string, AgentEdits>();
// The old page still had these calls in flight, as distinct from saved refusal notices.
const sentAtReload = new Set<string>();
let cameBack = false;
// What this page said that the server didn't confirm: it may only have been late.
const missed = new Map<string, AgentEdits>();
// The fields and picks of a save that nobody confirmed, as they were `sent`, with
// what the server had instead: it may still write them, over what this person put
// back.
interface Awaited {
  sent: AgentEdits;
  // When its answer was lost, or when the next page was back: the line may have
  // been down for long.
  since: number;
  // Without a pick that this page didn't see yet.
  was: AgentEdits;
}
const awaited = new Map<string, Awaited>();
// The agents that searched as this person sent the web off, which takes the search
// too, though they didn't choose that. Until it is known what came of the save.
interface Searched {
  // As in Awaited.
  since: number;
  // The server did it, with the web still off among what is to save.
  took: boolean;
}
const searched = new Map<string, Searched>();
// As long as a page waits for an answer (src/server/index.ts). The same value
// after that is someone else's.
const AWAITED_MS = 120_000;
const mayCome = ({ since }: { since: number }): boolean =>
  Date.now() - since < AWAITED_MS;
let expiry: ReturnType<typeof setTimeout> | undefined;
let reconnecting = false;
// The agents whose save stopped with nobody told yet, and the notes on screen
// that say so: one is told once its note was there long enough to be read.
const untold = new Set<string>();
const notes = new Map<string, number>();
// The agent this page had as it sent the last save, by id, and what the server
// answered of the fields it saved: until it hears of anything newer, it may still
// hear of that save. Any other field of the answer may be someone else's.
const answers = new Map<
  string,
  { fields?: Partial<AgentFields>; shown?: Agent }
>();
// The agents whose bar is on screen, and says why by itself.
const watched = new Set<string>();
// The one asked for from elsewhere, until its page shows it.
let sought: Refusal | undefined;
const listeners = new Set<() => void>();
// Until this page goes, which is a moment after it hears that this device was
// signed out. Signing in again opens another page, which starts without this.
let signedOut = false;

const entriesOf = (v: unknown): [string, unknown][] =>
  isObject(v) ? Object.entries(v) : [];

const readEach = (v: unknown): Record<string, string> =>
  Object.fromEntries(
    entriesOf(v).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );

function readRefusal(v: unknown): Refusal | undefined {
  if (!isObject(v) || typeof v.why !== "string") {
    return undefined;
  }
  const { changed, each, lost, why } = v;
  const was = isObject(changed) ? changed.was : undefined;
  return {
    ...(isObject(changed) && isObject(was)
      ? { changed: { sent: readEdits(changed.sent), was } }
      : {}),
    ...(isObject(each) ? { each: readEach(each) } : {}),
    ...(isObject(lost) ? { lost: readEdits(lost) } : {}),
    why,
  };
}

function restoreSearched(kept: Record<string, unknown>): void {
  for (const [id, v] of entriesOf(kept.searched)) {
    if (isObject(v) && typeof v.since === "number") {
      const since = kept.reconnecting === true ? Date.now() : v.since;
      searched.set(id, { since, took: v.took === true });
    }
  }
}

// The saves of the page before this one. An older page left none of this.
function restoreSaves(kept: Record<string, unknown>): void {
  for (const [id, v] of entriesOf(kept.refusals)) {
    const refusal = readRefusal(v);
    const lost = refusal?.lost ?? refusal?.changed?.sent;
    if (refusal !== undefined) {
      refusals.set(id, refusal);
    }
    if (lost !== undefined) {
      back.set(id, lost);
    }
  }
  for (const [id, sent] of entriesOf(kept.sent)) {
    if (isObject(sent)) {
      back.set(id, readEdits(sent));
      sentAtReload.add(id);
    }
  }
  for (const [id, v] of entriesOf(kept.awaited)) {
    if (
      !isObject(v) ||
      typeof v.since !== "number" ||
      !Number.isFinite(v.since)
    ) {
      continue;
    }
    const late = {
      sent: readEdits(v.sent),
      since: kept.reconnecting === true ? Date.now() : v.since,
      was: readEdits(v.was),
    };
    if (mayCome(late)) {
      awaited.set(id, late);
    }
  }
  restoreSearched(kept);
  const ids: unknown[] = Array.isArray(kept.untold) ? kept.untold : [];
  for (const id of ids) {
    if (typeof id === "string") {
      untold.add(id);
    }
  }
  cameBack = true;
}

function restore(): Map<string, AgentEdits> {
  known = new Map();
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (!isObject(kept) || kept.account !== account) {
      // Someone else's in this tab are not left for the next person to find.
      sessionStorage.removeItem(KEY);
    } else {
      const found = new Map(
        entriesOf(kept.edits).map(([id, e]) => [id, readEdits(e)])
      );
      const knew = isObject(kept.known) ? kept.known : {};
      known = new Map(
        [...found].map(([id, e]) => [id, readKnown(knew[id], e)])
      );
      restoreSaves(kept);
      return found;
    }
  } catch {
    // Nothing kept, or storage is off: the page starts from what the server says.
  }
  return new Map();
}

const knownOf = (id: string): Known => known.get(id) ?? NOTHING;

const keepInTab = (): void => {
  // A page that was signed out keeps no more, though its bar is there for a moment
  // yet, and may be asked to save.
  if (signedOut) {
    return;
  }
  const sent = new Map([...back, ...sending]);
  try {
    if (
      [awaited, edits, refusals, sent, untold].every(({ size }) => size === 0)
    ) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          account,
          awaited: Object.fromEntries(awaited),
          edits: Object.fromEntries(edits),
          known: Object.fromEntries(known),
          ...(reconnecting ? { reconnecting: true } : {}),
          refusals: Object.fromEntries(refusals),
          searched: Object.fromEntries(searched),
          sent: Object.fromEntries(sent),
          untold: [...untold],
        })
      );
    }
  } catch {
    // Storage is off or full: they last while the page is open.
  }
};

// Once this page shows a value it knows, the ones before it are in the past: back
// again, they are someone else's. After a reload too, which may be how it heard.
// Unless the save with that value is refused (withoutSent).
function forgetPassed(): void {
  if (signedOut || account !== accountNow()) {
    return;
  }
  let shorter = false;
  for (const [id, knows] of known) {
    const agent = agentById(getState(), id);
    const fields = agent && fieldsOf(agent);
    const own = sending.get(id) ?? NONE;
    // Of a search that an earlier save took, this one says nothing.
    const sent = searched.get(id)?.took === true ? own : reachOf(own);
    for (const field of FIELDS) {
      const values = knows[field] ?? [];
      const at = values.findIndex(
        (value) =>
          fields !== undefined && isAmong(field, fields[field], [value])
      );
      if (at > 0) {
        const left = values.slice(at);
        if (left.length === 1 && same(left[0], sent[field])) {
          passed.set(left, values.slice(0, at));
        }
        known.set(id, { ...knownOf(id), [field]: left });
        shorter = true;
      }
    }
  }
  if (shorter) {
    keepInTab();
  }
}

function forgetSaves(): void {
  sending.clear();
  unanswered.clear();
  refusals.clear();
  answers.clear();
  back.clear();
  sentAtReload.clear();
  missed.clear();
  awaited.clear();
  searched.clear();
  clearTimeout(expiry);
  reconnecting = false;
  untold.clear();
  notes.clear();
  cameBack = false;
}

// Another account in this window starts with none of these.
function mine(): Map<string, AgentEdits> {
  const now = accountNow();
  if (account !== now) {
    account = now;
    forgetSaves();
    edits = restore();
    forgetPassed();
  }
  return edits;
}

const only = (some: Known, keeps: (field: AgentField) => boolean): Known =>
  Object.fromEntries(
    FIELDS.flatMap((field) =>
      some[field] !== undefined && keeps(field) ? [[field, some[field]]] : []
    )
  );

const tell = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

// Something was done about it.
const dropReason = (id: string): void => {
  refusals.delete(id);
  missed.delete(id);
  untold.delete(id);
  notes.delete(id);
};

// `knows`: of the fields in `next`, and nothing of any other is kept.
function keepEdits(id: string, next: AgentEdits, knows: Known): void {
  const all = mine();
  // Nothing is left to put back: the web on again is another change.
  if (!Object.hasOwn(next, "web") && searched.get(id)?.took === true) {
    searched.delete(id);
  }
  if (Object.keys(next).length === 0) {
    all.delete(id);
    known.delete(id);
  } else {
    all.set(id, next);
    known.set(
      id,
      only(knows, (field) => Object.hasOwn(next, field))
    );
  }
  keepInTab();
  tell();
}

// What this person changes goes through here, so a page that was signed out keeps
// no more.
function put(id: string, next: AgentEdits, knows: Known = knownOf(id)): void {
  if (signedOut) {
    return;
  }
  mine();
  dropReason(id);
  keepEdits(id, next, knows);
}

// This device was signed out: nothing they changed stays in it.
export const forgetAgentEdits = (): void => {
  signedOut = true;
  if (typeof window !== "undefined") {
    window.removeEventListener("tucano:reloading", keepWhileOffline);
  }
  edits.clear();
  known.clear();
  forgetSaves();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
};

export const editsOf = (id: string): AgentEdits => mine().get(id) ?? NONE;

// To send again even when the page already shows them so: it may not have heard
// yet of the save that got no answer.
export const unansweredPicks = (id: string): Picks => unanswered.get(id) ?? {};

// Whether a save is about to change the field on the server, or may have.
const unsure = (id: string, field: string): boolean =>
  [reachOf(sending.get(id) ?? NONE), unansweredPicks(id)].some((sent) =>
    Object.hasOwn(sent, field)
  );

// The edits that still change something, or may: one put back as the server had
// it, after it was sent, undoes that save.
const standing = (id: string, some: AgentEdits, from: AgentEdits): AgentEdits =>
  editsWhere(
    some,
    (field, value) =>
      unsure(id, field) || !same(value, Reflect.get(from, field))
  );

// What the server answered of the last save, until the page hears of anything
// newer.
const answeredOf = (id: string): Partial<AgentFields> => {
  const last = answers.get(id);
  return last?.shown === agentById(getState(), id) ? (last?.fields ?? {}) : {};
};

// Whoever wants the web back has the search that went with it to save again too,
// unless they chose about it meanwhile.
const searchBack = (id: string): void => {
  const typed = editsOf(id);
  if (
    searched.has(id) &&
    typed.web === true &&
    !Object.hasOwn(typed, "webSearch")
  ) {
    keepEdits(
      id,
      { ...typed, webSearch: true },
      { ...knownOf(id), webSearch: [true, false] }
    );
  }
};

// The server turned the web off by this person's save. While it is still off among
// what is to save, they may yet put it back.
const searchTaken = (id: string): void => {
  const typed = editsOf(id);
  const mark = searched.get(id);
  if (mark === undefined) {
    return;
  }
  if (typed.web === false && !Object.hasOwn(typed, "webSearch")) {
    searched.set(id, { ...mark, took: true });
  } else {
    searchBack(id);
    searched.delete(id);
  }
  keepInTab();
};

export const editAgent = (agent: Agent, change: AgentEdits): void => {
  const typed = editsOf(agent.id);
  const next = { ...typed, ...change };
  const fields = fieldsOf(agent);
  const late = awaited.get(agent.id);
  const sent = sending.get(agent.id) ?? NONE;
  // Off again, as it was sent: the search is still the one that save takes.
  if (sent.web === false && change.web === false && typed.webSearch === true) {
    Reflect.deleteProperty(next, "webSearch");
  }
  // What this person sent, and the page may still hear of.
  const unheard: AgentEdits = {
    ...(late !== undefined && mayCome(late) ? reachOf(late.sent) : {}),
    ...answeredOf(agent.id),
    ...reachOf(sent),
  };
  const knows: Known = { ...knownOf(agent.id) };
  for (const field of FIELDS) {
    if (Object.hasOwn(change, field) && !Object.hasOwn(typed, field)) {
      knows[field] = Object.hasOwn(unheard, field)
        ? [fields[field], unheard[field]]
        : [fields[field]];
    }
  }
  put(agent.id, standing(agent.id, next, serverHas(agent)), knows);
  if (sent.web === false && !fields.web) {
    searchBack(agent.id);
  } else if (typed.web === false && searched.get(agent.id)?.took === true) {
    searchTaken(agent.id);
  }
};

// A field this person is changing that is no longer as they know it.
export interface ChangedField {
  field: AgentField;
  now: unknown;
}

// Nothing of one whose edit came from a page before this: what it had read is
// not known. Nor of one that someone else left as this person wants it.
const changedIn = (
  agent: Agent,
  some: AgentEdits,
  knows: Known
): ChangedField[] => {
  const fields = fieldsOf(agent);
  return FIELDS.flatMap((field) => {
    const now = fields[field];
    const values = knows[field];
    return Object.hasOwn(some, field) &&
      values !== undefined &&
      !isAmong(field, now, [...values, some[field]])
      ? [{ field, now }]
      : [];
  });
};

// This person was shown them, and goes over them.
export const goOver = (id: string, changed: readonly ChangedField[]): void => {
  const knows: Known = { ...knownOf(id) };
  for (const { field, now } of changed) {
    knows[field] = [now];
  }
  put(id, editsOf(id), knows);
};

const stopAwaiting = (id: string, done: (field: string) => boolean): void => {
  const late = awaited.get(id);
  if (late === undefined) {
    return;
  }
  const isLeft = (field: string): boolean => !done(field);
  const sent = editsWhere(late.sent, isLeft);
  if (Object.keys(sent).length === 0) {
    awaited.delete(id);
  } else {
    awaited.set(id, { ...late, sent, was: editsWhere(late.was, isLeft) });
  }
};

// Theirs goes, and the page shows what is there.
export const dropEdit = (id: string, field: AgentField): void => {
  stopAwaiting(id, (f) => f === field);
  put(
    id,
    editsWhere(editsOf(id), (f) => f !== field)
  );
};

// What this person had read of the fields they are about to send. One that this
// page hears of only now goes as they knew it, and the server refuses it.
export const wasOf = (agent: Agent, sent: AgentEdits): AgentWas => {
  const now = fieldsOf(agentById(getState(), agent.id) ?? agent);
  const knows = knownOf(agent.id);
  const was = FIELDS.flatMap((field): [string, unknown][] => {
    const values = knows[field];
    if (!Object.hasOwn(sent, field) || values === undefined) {
      return [];
    }
    return [
      [field, isAmong(field, now[field], values) ? now[field] : values.at(-1)],
    ];
  });
  // The web takes the search away with it.
  if (sent.web === false && sent.webSearch === undefined) {
    was.push(["webSearch", fieldsOf(agent).webSearch]);
  }
  return Object.fromEntries(was);
};

// For a save refused as going over a change: what the page shows now of what was
// said then, if all it has heard since is this person's own, or what they want
// too. Not the search, which goes with the web and which they didn't choose.
export const heardOwn = (
  id: string,
  { sent, was }: Sent
): AgentWas | undefined => {
  const agent = agentById(getState(), id);
  if (agent === undefined) {
    return undefined;
  }
  const now = fieldsOf(agent);
  const knows = knownOf(id);
  const said = FIELDS.filter((field) => Object.hasOwn(was, field));
  const moved = said.filter(
    (field) => !isAmong(field, now[field], [Reflect.get(was, field)])
  );
  return moved.length > 0 &&
    moved.every(
      (field) =>
        Object.hasOwn(sent, field) &&
        isAmong(field, now[field], [...(knows[field] ?? []), sent[field]])
    )
    ? Object.fromEntries(said.map((field) => [field, now[field]]))
    : undefined;
};

// Without the picks that change nothing any more, by the `rows` on the page: a
// channel, a skill or a service that went away, or that someone else settled. One
// on its way stays, whatever its row says before the answer, and so does every
// service while `waits`: what is connected didn't come yet.
export const editsStanding = (
  id: string,
  some: AgentEdits,
  rows: AnyRow[],
  waits = false
): AgentEdits =>
  editsWhere(
    some,
    (field, on) =>
      !isPick(field) ||
      (waits && isService(field)) ||
      rows.some(
        (row) =>
          row.key === field && row.may && (row.on !== on || unsure(id, field))
      )
  );

// A pick someone else settled is done with: it doesn't come back if they undo
// it later. One whose row is only missing stays, as its list may be on its way
// again. Not a service once `all` that are connected are in `rows`: it was
// removed, and it goes too, unless its refusal is still there to be read. The
// `rows` may be of a moment ago, before the save that a pick undoes was heard of.
export const dropSettled = (id: string, rows: AnyRow[], all = false): void => {
  const gone = (field: string): boolean =>
    all &&
    isService(field) &&
    !refusals.has(id) &&
    !rows.some((row) => row.key === field);
  const agent = agentById(getState(), id);
  const now = agent === undefined ? NONE : seenIn(agent);
  const shows = (field: string, on: unknown): boolean =>
    gone(field) ||
    (rows.some((row) => row.key === field && row.on === on) &&
      (!Object.hasOwn(now, field) || same(on, Reflect.get(now, field))));
  // The server had it after all.
  unanswered.set(
    id,
    editsWhere(unansweredPicks(id), (key, on) => !shows(key, on))
  );
  const typed = editsOf(id);
  const left = editsWhere(
    typed,
    (field, on) => unsure(id, field) || !shows(field, on)
  );
  if (Object.keys(left).length < Object.keys(typed).length) {
    put(id, left);
  }
};

// What is sent is this person's from now on, whatever comes of the answer: the
// page may be gone by then, with only this tab's storage left.
export const savingEdits = (id: string, sent: AgentEdits): void => {
  mine();
  dropReason(id);
  back.delete(id);
  const late = awaited.get(id)?.sent;
  // Off with the web, the search may have been turned off by the lost save too.
  const isSearchOff = sent.web === false && late?.webSearch === false;
  // A pick is awaited until this save is done: refused, or never sent, it leaves
  // the one before in doubt.
  stopAwaiting(
    id,
    (field) =>
      (!isPick(field) && Object.hasOwn(sent, field)) ||
      (isSearchOff && field === "webSearch")
  );
  const shown = agentById(getState(), id);
  if (Object.hasOwn(sent, "webSearch")) {
    searched.delete(id);
  } else if (
    sent.web === false &&
    (answeredOf(id).webSearch ?? shown?.webSearch) === true
  ) {
    searched.set(id, { since: Date.now(), took: false });
  }
  sending.set(id, sent);
  answers.set(id, { shown });
  known.set(id, withSent(knownOf(id), sent));
  keepInTab();
  tell();
};

const withSent = (knows: Known, sent: AgentEdits): Known => {
  const next: Known = { ...knows };
  for (const field of FIELDS) {
    if (next[field] !== undefined && Object.hasOwn(sent, field)) {
      next[field] = [...next[field], sent[field]];
    }
  }
  return next;
};

// What the server has, as far as this page can tell.
const seenIn = (agent: Agent, s?: Seen): AgentEdits => ({
  ...fieldsOf(agent),
  ...picksSeen(agent, s),
});

// What was there instead of a pick is only known once the page sees it, which for a
// connector is after the rest.
const learnWas = (id: string, seen: AgentEdits): Awaited | undefined => {
  const late = awaited.get(id);
  if (late === undefined) {
    return undefined;
  }
  const isNew = (key: string): boolean =>
    isPick(key) && Object.hasOwn(late.sent, key);
  const learnt = { ...late, was: { ...editsWhere(seen, isNew), ...late.was } };
  awaited.set(id, learnt);
  return learnt;
};

const startAwaiting = (id: string, late: AgentEdits, agent: Agent): void => {
  if (Object.keys(late).length === 0) {
    return;
  }
  const previous = awaited.get(id);
  const before =
    previous !== undefined && mayCome(previous) ? previous : undefined;
  const was = editsWhere(seenIn(agent), (key) => Object.hasOwn(late, key));
  awaited.set(id, {
    sent: { ...before?.sent, ...late },
    since: Date.now(),
    was: { ...before?.was, ...was },
  });
  expireAwaited();
};

// Of the picks that left with no yes or no, the ones still to save. One sent as the
// server has it says nothing of the one sent before it.
const awaitPicks = (id: string, picks: Picks, agent: Agent): void => {
  const typed = editsOf(id);
  const now = { ...awaited.get(id)?.was, ...seenIn(agent) };
  startAwaiting(
    id,
    editsWhere(
      picks,
      (key, on) => Object.hasOwn(typed, key) && !same(Reflect.get(now, key), on)
    ),
    agent
  );
};

const picksIn = (sent: AgentEdits, keys: readonly PickKey[]): Picks =>
  asPicks(picksOf(sent).filter(([key]) => keys.includes(key)));

// Of the fields of `sent` that are still to save: one given up meanwhile stays so.
const awaitSave = (id: string, sent: AgentEdits, agent: Agent): void => {
  const mark = searched.get(id);
  if (sent.web === false && !fieldsOf(agent).web) {
    searchTaken(id);
  } else if (
    mark !== undefined &&
    (sent.web === false || (sent.web === undefined && mayCome(mark)))
  ) {
    searched.set(id, { ...mark, since: Date.now() });
  }
  const typed = editsOf(id);
  const isOpen = (key: string): boolean =>
    !isPick(key) && Object.hasOwn(sent, key) && Object.hasOwn(typed, key);
  stopAwaiting(id, isOpen);
  startAwaiting(
    id,
    editsWhere(
      sent,
      (key, value) => isOpen(key) && !hasField(agent, key, value)
    ),
    agent
  );
};

// Refused, it was never written: if the page shows it, it is someone else's.
const withoutSent = (knows: Known, sent: AgentEdits): Known => {
  const next: Known = { ...knows };
  for (const field of FIELDS) {
    const left = next[field] ?? [];
    const values = [...(passed.get(left) ?? []), ...left];
    if (values.length > 1 && same(values.at(-1), sent[field])) {
      next[field] = values.slice(0, -1);
    }
  }
  return next;
};

// Whether the answer is to that save, and not to one of who was here before.
const answered = (id: string, sent: AgentEdits): boolean => {
  mine();
  return sending.get(id) === sent && sending.delete(id);
};

export const discardEdits = (id: string): void => {
  unanswered.delete(id);
  back.delete(id);
  awaited.delete(id);
  put(id, NONE);
};

// Only a pick that is `done` stops being in doubt: one that was refused, or that
// never left, may still have been saved by the save before.
const settleDoubt = (id: string, done: AgentEdits): void => {
  const isDone = (key: string): boolean => Object.hasOwn(done, key);
  unanswered.set(
    id,
    editsWhere(unansweredPicks(id), (key) => !isDone(key))
  );
  stopAwaiting(id, (key) => isPick(key) && isDone(key));
};

// The web was saved, off or on.
const settleSearch = (id: string, done: AgentEdits): void => {
  if (done.web === false) {
    searchBack(id);
  }
  if (Object.hasOwn(done, "web")) {
    searched.delete(id);
  }
};

// The three ways a save ends say whether it was of who is here now: if not,
// nobody is told how.

// What was sent is saved, as the server wrote it, or only `done` of it. What was
// typed while it was on its way stays. `stopped`: as below.
export const editsSaved = (
  saved: Agent,
  sent: AgentEdits,
  done: AgentEdits = sent,
  stopped: readonly PickKey[] = []
): boolean => {
  const ours = answered(saved.id, sent);
  const all = reachOf(done);
  const isDone = (field: string): boolean => Object.hasOwn(all, field);
  if (ours) {
    answers.set(saved.id, {
      ...answers.get(saved.id),
      fields: editsWhere({ ...fieldsOf(saved) }, isDone),
    });
    settleDoubt(saved.id, done);
    settleSearch(saved.id, done);
    awaitPicks(saved.id, picksIn(sent, stopped), saved);
    const typed = differing(editsOf(saved.id), done);
    const now = { ...serverHas(saved), ...asPicks(picksOf(done)) };
    // The page may hear of it only after this, and shows what was there till then.
    const knows = withSent(knownOf(saved.id), editsWhere(now, isDone));
    put(saved.id, standing(saved.id, typed, now), knows);
  }
  return ours;
};

// `stopped`: nobody said no, and it may have been written before the server
// stopped.
export const editsRefused = (
  agent: Agent,
  sent: AgentEdits,
  stopped = false
): boolean => {
  const ours = answered(agent.id, sent);
  if (ours) {
    const now = agentById(getState(), agent.id) ?? agent;
    if (stopped) {
      awaitSave(agent.id, sent, now);
    }
    // Never written, it took no search away: one that is on again changes nothing,
    // and one that is off by now was turned off by someone else.
    const isUndone =
      !stopped && sent.web === false && searched.get(agent.id)?.took === false;
    if (isUndone) {
      searched.delete(agent.id);
    }
    const typed = editsWhere(
      editsOf(agent.id),
      (field, value) => !(isUndone && field === "webSearch" && value === true)
    );
    put(
      agent.id,
      standing(agent.id, typed, serverHas(now)),
      stopped
        ? knownOf(agent.id)
        : withoutSent(knownOf(agent.id), reachOf(sent))
    );
  }
  return ours;
};

// It may have been saved or not, so every edit stays but the `done` ones, which
// were answered before the network went. Of the picks only the `lost` one left,
// so another that was put back changes nothing. But the server `stopped` at some
// before it, and may have written them.
export const editsUnanswered = (
  agent: Agent,
  sent: AgentEdits,
  done: AgentEdits = NONE,
  lost?: PickKey,
  stopped: readonly PickKey[] = []
): boolean => {
  const ours = answered(agent.id, sent);
  if (ours) {
    settleDoubt(agent.id, done);
    settleSearch(agent.id, done);
    const shown = agentById(getState(), agent.id) ?? agent;
    awaitSave(agent.id, differing(sent, done), shown);
    const now = picksNow(shown);
    if (lost !== undefined) {
      const doubt = unansweredPicks(agent.id);
      // One lost twice keeps the last that the page doesn't show: only what it
      // starts to show says which of them the server had.
      if (!Object.hasOwn(doubt, lost) || !same(sent[lost], now[lost])) {
        unanswered.set(agent.id, { ...doubt, [lost]: sent[lost] });
      }
    }
    awaitPicks(
      agent.id,
      {
        ...picksIn(sent, stopped),
        ...picksIn(unansweredPicks(agent.id), lost === undefined ? [] : [lost]),
      },
      shown
    );
    const typed = differing(editsOf(agent.id), done);
    put(agent.id, standing(agent.id, typed, now));
  }
  return ours;
};

// Once the edits are as the refusal left them. Without `why` the page only says
// that they are not saved. False when nobody is there to read it: they left.
export const keepRefusal = (
  id: string,
  why?: string,
  about: Omit<Refusal, "why"> = {}
): boolean => {
  if (why !== undefined) {
    mine();
    refusals.set(id, { ...about, why });
    keepInTab();
    tell();
  }
  return watched.has(id);
};

// Its page is about to open for it, or is open already. An archived agent's has
// no bar, and brought back later it would take the focus from whoever is there.
const seekRefusal = (id: string): void => {
  const archived = agentById(getState(), id)?.archived === true;
  sought = archived ? undefined : refusals.get(id);
  tell();
};

export const refusalFound = (): void => {
  sought = undefined;
  tell();
};

// To whoever the page is closed to by now: neither the agent's name nor the
// server's words, which may say it.
export const noteClosed = (): void => {
  toast(`${L("ui.agentPage.saveStoppedUnnamed")} ${L("ui.agentPage.goneWhy")}`);
};

// On the screen they are at, unless it is the agent's page, whose bar says it.
const note = (id: string): void => {
  const agent = agentById(getState(), id);
  if (!opensAgent(readAccess(), agent)) {
    dropReason(id);
    noteClosed();
    return;
  }
  const { view } = getState();
  if (view?.kind === "agent" && view.id === id && !agent.archived) {
    return;
  }
  const what = L("ui.agentPage.saveStopped", { name: agent.name });
  const why = refusals.get(id)?.why;
  toast(why === undefined ? what : `${what} ${why}`, {
    label: L("ui.agentPage.backToAgent"),
    run: () => {
      seekRefusal(id);
      navigate({ id, kind: "agent" });
    },
  });
  const shown = getState().toasts.at(-1);
  if (shown !== undefined) {
    notes.set(id, shown.id);
  }
};

// A note goes by itself after a moment, and the page also starts over with nobody
// at it: it waits for them.
const sayUntold = (): void => {
  mine();
  if (untold.size === 0) {
    return;
  }
  if (document.visibilityState === "hidden") {
    document.addEventListener("visibilitychange", sayUntold);
  } else {
    for (const id of untold) {
      if (!notes.has(id) && !back.has(id)) {
        note(id);
      }
    }
  }
  keepInTab();
};

// A save stopped, and its person isn't on the agent's page to read why.
export const noteStopped = (id: string): void => {
  notes.delete(id);
  untold.add(id);
  sayUntold();
};

// Whether the server has it as it was sent. An empty @handle was never sent.
const hasIt = (s: Seen, agent: Agent, key: string, value: unknown): boolean => {
  const [pick] = picksOf({ [key]: value });
  if (pick !== undefined) {
    return hasPick(s, agent, pick);
  }
  const field = FIELDS.find((f) => f === key);
  return (
    field === undefined ||
    (field === "handle" && written(field, value) === "") ||
    isAmong(field, fieldsOf(agent)[field], [value])
  );
};

// Of a save in parts, only the words of what is still missing: the server has the
// rest after all.
const whyMissing = (
  before: Refusal | undefined,
  sent: AgentEdits,
  left: AgentEdits
): Refusal => {
  if (before !== undefined && before.each === undefined) {
    return before;
  }
  const each = Object.fromEntries(
    Object.entries(before?.each ?? {}).filter(
      ([key]) => Object.hasOwn(left, key) && Object.hasOwn(sent, key)
    )
  );
  const words = Object.values(each);
  return {
    each,
    lost: sent,
    why: words.length > 0 ? words.join(" ") : L("ui.rpc.changeNotConfirmed"),
  };
};

// What came of a save whose answer the last page didn't hear. What the server
// `has` is no edit any more. What it doesn't have may still have been saved, and
// gone over since: the words say only that nobody confirmed it. The `services` may
// not be in the page yet.
const settle = (
  id: string,
  sent: AgentEdits,
  has: (agent: Agent, key: string, value: unknown) => boolean,
  services = getState().services
): void => {
  const agent = agentById(getState(), id);
  const before = refusals.get(id);
  const isTold = before !== undefined && !untold.has(id);
  const shown = notes.get(id);
  back.delete(id);
  if (!opensAgent(readAccess(), agent)) {
    dropReason(id);
    if (!isTold) {
      untold.add(id);
    }
    return;
  }
  const s = { ...getState(), services };
  const now = serverHas(agent, s);
  learnWas(id, seenIn(agent, s));
  const isSent = (key: string): boolean => Object.hasOwn(sent, key);
  const typed = editsOf(id);
  const left = editsWhere(typed, (key, value) =>
    isSent(key) && same(value, Reflect.get(sent, key))
      ? !has(agent, key, value)
      : !same(value, Reflect.get(now, key))
  );
  stopAwaiting(
    id,
    (key) =>
      isSent(key) &&
      Object.hasOwn(typed, key) &&
      has(agent, key, Reflect.get(sent, key)) &&
      same(
        Reflect.get(awaited.get(id)?.sent ?? NONE, key),
        Reflect.get(sent, key)
      )
  );
  put(id, left);
  const isMissing = Object.keys(left).some(
    (key) => isSent(key) && !has(agent, key, Reflect.get(sent, key))
  );
  if (isMissing) {
    refusals.set(id, whyMissing(before, sent, left));
    missed.set(id, sent);
    if (!isTold) {
      untold.add(id);
    }
    if (shown !== undefined) {
      notes.set(id, shown);
    }
  }
};

type Saves = readonly [string, AgentEdits][];

const settleAll = (saves: Saves, s: Seen): void => {
  for (const [id, sent] of saves) {
    // Not one that was discarded or saved again meanwhile, nor of who was here
    // before.
    if (back.get(id) === sent) {
      settle(
        id,
        sent,
        (agent, key, value) => hasIt(s, agent, key, value),
        s.services
      );
    }
  }
  sayUntold();
  keepInTab();
  tell();
};

// What is connected doesn't come with the first state of the page. The `skills`
// did, and may be out of the page by then, while they are read again.
const settleServices = async (
  saves: Saves,
  skills: Seen["skills"]
): Promise<void> => {
  const current = whileServicesReadable();
  let services: Seen["services"] = null;
  try {
    services = await loadServices();
  } catch {
    // Nobody can tell whether the server has them.
  }
  if (!current()) {
    return;
  }
  // Asked for again meanwhile, what the page has by now is the newer.
  const now = getState();
  settleAll(saves, { ...now, services: now.services ?? services, skills });
};

const asksServices = ([, sent]: Saves[number]): boolean =>
  Object.keys(sent).some(isService);

// What is connected is only read where someone asks for it. The agent's page does,
// and a connector may still be awaited on another screen.
const askServices = async (): Promise<void> => {
  const s = getState();
  const isAwaited = [...awaited.values()].some(
    (late) => mayCome(late) && Object.keys(late.sent).some(isService)
  );
  if (!isAwaited || s.view?.kind === "agent" || !seesServices(s)) {
    return;
  }
  try {
    await loadServices();
  } catch {
    // Nobody can tell, and the next change asks again.
  }
};

const expireAwaited = (): void => {
  clearTimeout(expiry);
  if (reconnecting || awaited.size === 0) {
    return;
  }
  const first = Math.min(...[...awaited.values()].map(({ since }) => since));
  expiry = setTimeout(
    () => {
      // The first deadline elapsed even if the clock was set back meanwhile.
      const through = Math.max(first, Date.now() - AWAITED_MS);
      for (const [id, { since }] of awaited) {
        if (since <= through) {
          awaited.delete(id);
        }
      }
      keepInTab();
      expireAwaited();
    },
    Math.max(0, first + AWAITED_MS - Date.now())
  );
};

// The bridge may spend longer than a save's window waiting for the server.
const keepWhileOffline = (): void => {
  if (signedOut || account !== accountNow()) {
    return;
  }
  for (const [id, late] of awaited) {
    if (!mayCome(late)) {
      awaited.delete(id);
    }
  }
  for (const [id, mark] of searched) {
    if (!mark.took && !mayCome(mark) && sending.get(id)?.web !== false) {
      searched.delete(id);
    }
  }
  reconnecting = true;
  clearTimeout(expiry);
  keepInTab();
};

if (typeof window !== "undefined") {
  window.addEventListener("tucano:reloading", keepWhileOffline);
}

// Once, with the first state this page gets.
const comeBack = (): void => {
  if (!cameBack) {
    return;
  }
  cameBack = false;
  if (!seesServices(getState())) {
    for (const [id, sent] of back) {
      back.set(
        id,
        editsWhere(sent, (key) => !isService(key))
      );
    }
  }
  const saves = [...back];
  // Before what is connected comes: they may put a field back meanwhile. One that
  // went over someone else's change was refused, and isn't written any more.
  for (const [id, sent] of saves) {
    const agent = agentById(getState(), id);
    const isRefused = refusals.get(id)?.changed !== undefined;
    if (sentAtReload.has(id) && !isRefused && opensAgent(readAccess(), agent)) {
      awaitSave(id, sent, agent);
      // Which of them had left by then isn't known.
      awaitPicks(id, asPicks(picksOf(sent)), agent);
    }
  }
  sentAtReload.clear();
  expireAwaited();
  const waiting = saves.filter(asksServices);
  if (waiting.length === 0) {
    void askServices();
  }
  if (saves.length === 0 && untold.size === 0) {
    keepInTab();
    return;
  }
  const first = getState();
  settleAll(
    saves.filter((save) => !asksServices(save)),
    first
  );
  if (waiting.length > 0) {
    void settleServices(waiting, first.skills);
  }
};

// As soon as the page knows who it is (App.tsx).
export const dropOthersEdits = (): void => {
  if (!signedOut && getState().you !== "") {
    mine();
    comeBack();
  }
};

onStore(forgetPassed);
onStore(dropOthersEdits);

// An agent that left this person takes its reason, which may name it. So does a
// change that turns out to be their own.
onStore(() => {
  let fewer = false;
  for (const [id, { changed }] of refusals) {
    if (
      !opensAgent(readAccess(), agentById(getState(), id)) ||
      (changed !== undefined && heardOwn(id, changed) !== undefined)
    ) {
      dropReason(id);
      fewer = true;
    }
  }
  if (fewer) {
    keepInTab();
    tell();
  }
});

const hasField = (agent: Agent, key: string, value: unknown): boolean =>
  !isPick(key) && hasIt(getState(), agent, key, value);

// The server was still writing it as the page came back. Of the fields only: the
// page settles the rest as it shows them (dropSettled).
onStore(() => {
  for (const [id, sent] of missed) {
    const agent = agentById(getState(), id);
    if (
      agent !== undefined &&
      Object.entries(editsOf(id)).some(
        ([key, value]) =>
          same(value, Reflect.get(sent, key)) && hasField(agent, key, value)
      )
    ) {
      settle(id, sent, hasField);
      keepInTab();
      tell();
    }
  }
});

// The server wrote a save after all. What this person had put back in its place is
// to save again, and what they sent is not shown as someone else's.
onStore(() => {
  if (signedOut || account !== accountNow()) {
    return;
  }
  for (const id of awaited.keys()) {
    const agent = agentById(getState(), id);
    if (!opensAgent(readAccess(), agent)) {
      awaited.delete(id);
      keepInTab();
      continue;
    }
    const now = seenIn(agent);
    const late = learnWas(id, now);
    if (late === undefined) {
      continue;
    }
    const typed = editsOf(id);
    const isNow = (key: string, value: unknown): boolean =>
      isPick(key)
        ? same(value, Reflect.get(now, key))
        : hasField(agent, key, value);
    const moved = editsWhere(
      late.was,
      (key, value) => Object.hasOwn(now, key) && !isNow(key, value)
    );
    const undone = editsWhere(
      moved,
      (key) =>
        mayCome(late) &&
        !Object.hasOwn(typed, key) &&
        isNow(key, Reflect.get(late.sent, key))
    );
    if (Object.keys(moved).length > 0) {
      stopAwaiting(id, (field) => Object.hasOwn(moved, field));
      const knows: Known = { ...knownOf(id) };
      for (const field of FIELDS) {
        if (Object.hasOwn(undone, field)) {
          knows[field] = [now[field]];
        }
      }
      keepEdits(id, { ...typed, ...undone }, knows);
    }
  }
});

// From 0, as the store counts, and not read as this file loads: there may be no
// state to read yet, and the first change after that is still told apart.
let servicesHeard = 0;
onStore(() => {
  const { connectionsRev } = getState();
  if (servicesHeard !== connectionsRev) {
    servicesHeard = connectionsRev;
    void askServices();
  }
});

// Once the web that was put back is to save again (above), so is the search that went
// with it. Not one that someone else turned off, nor with a web that they did.
onStore(() => {
  if (signedOut || account !== accountNow()) {
    return;
  }
  for (const [id, mark] of searched) {
    const agent = agentById(getState(), id);
    if (agent === undefined) {
      continue;
    }
    const { web, webSearch } = fieldsOf(agent);
    if (!web && sending.get(id)?.web === false) {
      searchBack(id);
    } else if (!web && !mark.took && mayCome(mark)) {
      searchTaken(id);
    } else if (web ? mark.took || !webSearch : !mark.took) {
      searched.delete(id);
      keepInTab();
    }
  }
});

const wasTold = (id: string): void => {
  notes.delete(id);
  if (untold.delete(id)) {
    keepInTab();
  }
};

// Its note is going: it was there its time, or was closed. One that others pushed
// out before is still to be told.
onStore(() => {
  const { toasts } = getState();
  for (const [id, shown] of notes) {
    const its = toasts.find((t) => t.id === shown);
    if (its === undefined) {
      notes.delete(id);
    } else if (its.leaving === true) {
      wasTold(id);
    }
  }
});

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useAgentEdits = (id: string): AgentEdits =>
  useSyncExternalStore(subscribe, () => editsOf(id));

export const useChangedFields = (
  agent: Agent,
  some: AgentEdits
): ChangedField[] => {
  const knows = useSyncExternalStore(subscribe, () => knownOf(agent.id));
  return changedIn(agent, some, knows);
};

// Known here, for who leaves the page and comes back before the answer.
export const useSavingEdits = (id: string): boolean =>
  useSyncExternalStore(subscribe, () => sending.has(id));

// For the bar that says why, while it is on screen. `isNews`: nothing said it
// before, neither a note nor the page before this one.
export const useRefusal = (
  id: string
): { isNews: boolean; refusal: Refusal | undefined; wanted: boolean } => {
  useLayoutEffect(() => {
    watched.add(id);
    return () => {
      watched.delete(id);
    };
  }, [id]);
  const refusal = useSyncExternalStore(subscribe, () => {
    mine();
    return refusals.get(id);
  });
  const asked = useSyncExternalStore(subscribe, () => sought);
  const isNews = untold.has(id) && !notes.has(id);
  useEffect(() => {
    if (refusal !== undefined) {
      wasTold(id);
    }
  }, [id, refusal]);
  return {
    isNews,
    refusal,
    wanted: refusal !== undefined && refusal === asked,
  };
};
