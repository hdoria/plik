// What someone changed on an agent's page and has not saved
// (components/PostgresAgentPage.tsx): only the fields that differ from what the
// server says, so a save leaves the others as another manager may have left
// them. Kept while they go to another screen, and in this tab through a reload,
// for the account that typed them. With each field goes what this person knows of
// it, so that what someone else made of it meanwhile is shown before it is lost.
import { useLayoutEffect, useSyncExternalStore } from "react";

import { AGENT_COLORS } from "../../shared/agents";
import type { AgentLook, AgentWas } from "../../shared/agents";
import { aiChoice } from "../../shared/ai-providers";
import type { AiChoice } from "../../shared/ai-providers";
import { AGENT_EFFORTS } from "../../shared/effort";
import type { AgentEffort } from "../../shared/effort";
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { Agent } from "../../shared/types";
import { asPicks, isPick, isService, picksNow, picksOf } from "./agent-picks";
import type { AnyRow, PickKey, Picks } from "./agent-picks";
import { lookOf } from "./components/AgentIdentityFields";
import { sessionScope } from "./session";
import { agentById, getState, subscribe as onStore } from "./store";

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
const serverHas = (agent: Agent): AgentEdits => ({
  ...fieldsOf(agent),
  ...picksNow(agent),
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

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isLook = (v: unknown): v is AgentLook =>
  isObject(v) && AGENT_COLORS.some((c) => c === v.color);

// A value as the server writes it, to know one that this person sent when it
// comes back.
const written = (field: AgentField, value: unknown): unknown => {
  if (typeof value === "string") {
    const text = value.trim();
    if (field === "handle") {
      return text.replace(/^@/u, "").toLowerCase();
    }
    return field === "instructions" ? text : text.replaceAll(/\s+/gu, " ");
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
// The picks whose save got no answer, as they were sent, by agent: the server may
// have them.
const unanswered = new Map<string, Picks>();
// Why the last save was refused, by agent, in the words shown: until something
// changes there, or is saved or discarded. Only while this page is open.
export interface Refusal {
  // The save that went over something this page hadn't heard of.
  changed?: Sent;
  why: string;
}
interface Sent {
  sent: AgentEdits;
  was: AgentWas;
}
const refusals = new Map<string, Refusal>();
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

function restore(): Map<string, AgentEdits> {
  known = new Map();
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (!isObject(kept) || kept.account !== account) {
      // Someone else's in this tab are not left for the next person to find.
      sessionStorage.removeItem(KEY);
    } else if (isObject(kept.edits)) {
      const found = new Map(
        Object.entries(kept.edits).map(([id, e]) => [id, readEdits(e)])
      );
      const knew = isObject(kept.known) ? kept.known : {};
      known = new Map(
        [...found].map(([id, e]) => [id, readKnown(knew[id], e)])
      );
      return found;
    }
  } catch {
    // Nothing kept, or storage is off: the page starts from what the server says.
  }
  return new Map();
}

const knownOf = (id: string): Known => known.get(id) ?? NOTHING;

const keepInTab = (all: Map<string, AgentEdits>): void => {
  try {
    if (all.size === 0) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          account,
          edits: Object.fromEntries(all),
          known: Object.fromEntries(known),
        })
      );
    }
  } catch {
    // Storage is off or full: they last while the page is open.
  }
};

// Once this page shows a value it knows, the ones before it are in the past: back
// again, they are someone else's. After a reload too, which may be how it heard.
function forgetPassed(): void {
  if (signedOut || account !== accountNow()) {
    return;
  }
  let shorter = false;
  for (const [id, knows] of known) {
    const agent = agentById(getState(), id);
    const fields = agent && fieldsOf(agent);
    for (const field of FIELDS) {
      const values = knows[field] ?? [];
      const at = values.findIndex(
        (value) =>
          fields !== undefined && isAmong(field, fields[field], [value])
      );
      if (at > 0) {
        known.set(id, { ...knownOf(id), [field]: values.slice(at) });
        shorter = true;
      }
    }
  }
  if (shorter) {
    keepInTab(edits);
  }
}

// Another account in this window starts with none of these.
function mine(): Map<string, AgentEdits> {
  const now = accountNow();
  if (account !== now) {
    account = now;
    edits = restore();
    sending.clear();
    unanswered.clear();
    refusals.clear();
    answers.clear();
    forgetPassed();
  }
  return edits;
}

// As soon as the page knows who it is (App.tsx).
export const dropOthersEdits = (): void => {
  if (getState().you !== "") {
    mine();
  }
};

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

// Every change goes through here, so a page that was signed out keeps no more.
// `knows`: of the fields in `next`, and nothing of any other is kept.
function put(id: string, next: AgentEdits, knows: Known = knownOf(id)): void {
  if (signedOut) {
    return;
  }
  const all = mine();
  refusals.delete(id);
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
  keepInTab(all);
  tell();
}

// This device was signed out: nothing they changed stays in it.
export const forgetAgentEdits = (): void => {
  signedOut = true;
  edits.clear();
  known.clear();
  sending.clear();
  unanswered.clear();
  refusals.clear();
  answers.clear();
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
  [sending.get(id) ?? NONE, unansweredPicks(id)].some((sent) =>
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

export const editAgent = (agent: Agent, change: AgentEdits): void => {
  const typed = editsOf(agent.id);
  const next = { ...typed, ...change };
  const fields = fieldsOf(agent);
  const last = answers.get(agent.id);
  const unheard =
    last?.shown === agentById(getState(), agent.id) ? last?.fields : undefined;
  const knows: Known = { ...knownOf(agent.id) };
  for (const field of FIELDS) {
    if (Object.hasOwn(change, field) && !Object.hasOwn(typed, field)) {
      knows[field] =
        unheard && Object.hasOwn(unheard, field)
          ? [fields[field], unheard[field]]
          : [fields[field]];
    }
  }
  put(agent.id, standing(agent.id, next, serverHas(agent)), knows);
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

// Theirs goes, and the page shows what is there.
export const dropEdit = (id: string, field: AgentField): void => {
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
// removed, and it goes too, unless its refusal is still there to be read.
export const dropSettled = (id: string, rows: AnyRow[], all = false): void => {
  const gone = (field: string): boolean =>
    all &&
    isService(field) &&
    !refusals.has(id) &&
    !rows.some((row) => row.key === field);
  const shows = (field: string, on: unknown): boolean =>
    gone(field) || rows.some((row) => row.key === field && row.on === on);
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
  const all = mine();
  refusals.delete(id);
  sending.set(id, sent);
  answers.set(id, { shown: agentById(getState(), id) });
  if (!signedOut) {
    known.set(id, withSent(knownOf(id), sent));
    keepInTab(all);
  }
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

// Refused, it was never written.
const withoutSent = (knows: Known, sent: AgentEdits): Known => {
  const next: Known = { ...knows };
  for (const field of FIELDS) {
    const values = next[field] ?? [];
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
  put(id, NONE);
};

// Only a pick that is `done` stops being in doubt: one that was refused, or that
// never left, may still have been saved by the save before.
const settleDoubt = (id: string, done: AgentEdits): void => {
  unanswered.set(
    id,
    editsWhere(unansweredPicks(id), (key) => !Object.hasOwn(done, key))
  );
};

// The three ways a save ends say whether it was of who is here now: if not,
// nobody is told how.

// What was sent is saved, as the server wrote it, or only `done` of it. What was
// typed while it was on its way stays.
export const editsSaved = (
  saved: Agent,
  sent: AgentEdits,
  done: AgentEdits = sent
): boolean => {
  const ours = answered(saved.id, sent);
  const isDone = (field: string): boolean => Object.hasOwn(done, field);
  if (ours) {
    const { webSearch, ...fields } = fieldsOf(saved);
    answers.set(saved.id, {
      ...answers.get(saved.id),
      fields: {
        ...editsWhere(fields, isDone),
        // The web takes the search away with it.
        ...(isDone("webSearch") || done.web === false ? { webSearch } : {}),
      },
    });
    settleDoubt(saved.id, done);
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
    put(
      agent.id,
      standing(agent.id, editsOf(agent.id), serverHas(now)),
      stopped ? knownOf(agent.id) : withoutSent(knownOf(agent.id), sent)
    );
  }
  return ours;
};

// It may have been saved or not, so every edit stays but the `done` ones, which
// were answered before the network went. Of the picks only the `lost` one left,
// so another that was put back changes nothing.
export const editsUnanswered = (
  agent: Agent,
  sent: AgentEdits,
  done: AgentEdits = NONE,
  lost?: PickKey
): boolean => {
  const ours = answered(agent.id, sent);
  if (ours) {
    settleDoubt(agent.id, done);
    const now = picksNow(agentById(getState(), agent.id) ?? agent);
    if (lost !== undefined) {
      const doubt = unansweredPicks(agent.id);
      // One lost twice keeps the last that the page doesn't show: only what it
      // starts to show says which of them the server had.
      if (!Object.hasOwn(doubt, lost) || !same(sent[lost], now[lost])) {
        unanswered.set(agent.id, { ...doubt, [lost]: sent[lost] });
      }
    }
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
  changed?: Sent
): boolean => {
  if (why !== undefined) {
    mine();
    refusals.set(id, { changed, why });
    tell();
  }
  return watched.has(id);
};

onStore(forgetPassed);

// An agent that left this person takes its reason, which may name it. So does a
// change that turns out to be their own.
onStore(() => {
  for (const [id, { changed }] of refusals) {
    const agent = agentById(getState(), id);
    if (
      agent === undefined ||
      agent.deleted === true ||
      (changed !== undefined && heardOwn(id, changed) !== undefined)
    ) {
      refusals.delete(id);
      tell();
    }
  }
});

// Its page is about to open for it, or is open already. An archived agent's has
// no bar, and brought back later it would take the focus from whoever is there.
export const seekRefusal = (id: string): void => {
  const archived = agentById(getState(), id)?.archived === true;
  sought = archived ? undefined : refusals.get(id);
  tell();
};

export const refusalFound = (): void => {
  sought = undefined;
  tell();
};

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

// For the bar that says why, while it is on screen.
export const useRefusal = (
  id: string
): { refusal: Refusal | undefined; wanted: boolean } => {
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
  return { refusal, wanted: refusal !== undefined && refusal === asked };
};
