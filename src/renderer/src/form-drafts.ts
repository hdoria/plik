// What someone is writing in the window of a skill or of a routine
// (components/Skills.tsx, components/Routines.tsx) and has not saved: one of
// each while its window is open, for the account that wrote it.
//
// On a server the page reloads by itself to reconnect (src/server's bridge).
// For that moment they are kept in this tab, as what was written over a
// proposal is (proposal-drafts.ts), and the window opens again with them, for
// the same account only. The answer to a save may have been lost with the line,
// so what comes back is compared first with what the server has by then
// (`settledSkill`, `settledRoutine`). What the save of a new one made is asked
// by the id it went with, since one just like it may be someone else's or of
// another tab. Nothing is sent again by itself.
import { useLayoutEffect, useState } from "react";

import { folderOf } from "../../shared/base-path";
import { L } from "../../shared/lang";
import { RECEIPT_RETENTION_MS as WEEK } from "../../shared/receipt-time";
import { skillName } from "../../shared/skill-import";
import { TAB_TEXTS } from "../../shared/tab-texts";
import { cleanTimes, pollRevision, timesOf } from "../../shared/types";
import type {
  Conversation,
  Routine,
  RoutineInput,
  Schedule,
  Skill,
  SkillInput,
  Trigger,
} from "../../shared/types";
import { DESKTOP_FORMS } from "./kept-drafts";
import { callWithTimeout } from "./rpc";
import { FailedError, NotSent, Refused, RpcRejection } from "./rpc-errors";
import { onPostgres, serves } from "./served";
import { serverNow } from "./server-clock";
import { sessionScope } from "./session";
import {
  adminAnswerScope,
  answerScope,
  getState,
  navigate,
  readFormList,
  toast,
  reportAdmin,
  subscribe,
  useStore,
  watchRoutine,
} from "./store";
import type { State } from "./store";

// The words of each save asked from the window, with the id that a new one went
// with. The same one sent again, after an answer that got lost, has the same id,
// while the server still protects it. A second creation needs explicit consent.
type Sent = Map<string, string | undefined> & {
  // A positive receipt outlives an incomplete list or a subsequent null lookup.
  original?: { id: string; words: string };
  expired?: boolean;
  // Opening an agent DM can finish before it is announced in the list.
  unlistedDm?: string;
};

let windows = 0;
const nextKey = (): number => {
  windows += 1;
  return windows;
};
interface Draft<Input> {
  // Someone changed it on the server since the window opened: the form says so,
  // as saving goes over that.
  changed?: boolean;
  input: Input;
  // Of this opening of the window, whatever is typed or saved in it: its form is
  // one for as long, and the answer to a save finds the window it came from.
  key: number;
  sent: Sent;
  // Its words as the window opened.
  was: string;
}
export interface SkillDraft extends Draft<SkillInput> {
  // The revision they read. A live update must not move it underneath an open
  // window.
  expectedAt?: number | undefined;
}
// An empty conversationId means the agent's DM, opened on save.
// `wasModel`: the model it had as the window opened, so that only a change of it
// is asked for. Null, as in `model`: its agent's.
export type RoutineAsked = RoutineInput & {
  copiedFrom?: string;
  wasModel?: string | null;
};
type RoutineOrigin = Pick<RoutineInput, "agentId" | "conversationId">;
export interface RoutineDraft extends Draft<RoutineAsked> {
  // Incomplete JSON is still an edit. Connector arguments stay in memory only.
  invalidArgs?: boolean;
  // A restored poll whose connector and tool must be chosen again.
  needsPollSetup?: boolean;
  // The source of an edit or a copy, even after the form is pointed elsewhere.
  origin?: RoutineOrigin;
  // Of the words in `sent`, the ones that may have been saved: each goes in as
  // it is sent, and only an answer from the server takes it out.
  unanswered: Set<string>;
  // Whether they want to be told of the runs of a new one.
  watch?: boolean;
}
interface FormDrafts {
  routine: RoutineDraft | null;
  skill: SkillDraft | null;
}
// What came back and has no window yet: the page is asking what its saves made,
// and `open` comes with the answer, or another window was opened meanwhile.
interface Late {
  // As the tab had it, for a reload that comes first.
  kept: unknown;
  routine?: RoutineDraft;
  open?: () => void;
}
interface Held extends FormDrafts {
  detached: Reference[];
  late: Record<keyof FormDrafts, Late[]>;
}
// What the saves of a new one made: the words of each, and the id.
type Made = ReadonlyMap<string, string>;

const KEY = TAB_TEXTS.formDrafts;

// The words of each as the server keeps them, so that what was typed, what was
// sent and what it has can be compared. Cut at its longest, a name may end in a
// hyphen, which a second pass takes out.
export const wordsOfSkill = ({
  agents,
  body,
  description,
  name,
}: SkillInput): string =>
  JSON.stringify([
    skillName(skillName(name)),
    description.trim(),
    body.trim(),
    [...new Set(agents)],
  ]);

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const scheduleWords = (schedule: Schedule): string => {
  const { date, days, monthDay, once } = schedule;
  return JSON.stringify([
    days.toSorted((a, b) => a - b),
    cleanTimes(timesOf(schedule)),
    once === true,
    date,
    monthDay,
  ]);
};
type Poll = Extract<Trigger, { kind: "poll" }>;
const pollFields = ({ connectorId, tool, everyMinutes, args }: Poll) => [
  connectorId,
  tool,
  everyMinutes,
  args,
];

function triggerWords(trigger: Trigger): unknown {
  if (trigger.kind === "quiet") {
    return trigger.minutes;
  }
  if (trigger.kind === "poll") {
    return [...pollFields(trigger), trigger.revision];
  }
  return null;
}

// Not whether it is on: no one says that in the window, and the clock turns off
// one that runs only once.
export const wordsOfRoutine = ({
  agentId,
  conversationId,
  model = null,
  name,
  prompt,
  schedule,
  scope = "me",
  trigger,
}: RoutineInput): string =>
  JSON.stringify([
    name.trim(),
    prompt.trim(),
    agentId,
    conversationId,
    scope,
    scheduleWords(schedule),
    // One that follows its agent reads as it did before there was any other.
    ...(model === null ? [] : [model]),
    ...(trigger ? [trigger.kind, triggerWords(trigger)] : []),
  ]);

function fieldsOf(words: string): unknown[] {
  try {
    return listOf(JSON.parse(words));
  } catch {
    return [];
  }
}

// Undoing an edit should also restore the identity of the configuration.
export function revisedPoll(draft: RoutineDraft, next: Poll): Poll {
  const fields = JSON.stringify(pollFields(next));
  for (const words of [draft.was, ...draft.sent.keys()]) {
    const parts = fieldsOf(words);
    const poll = parts.at(-1);
    if (
      parts.at(-2) === "poll" &&
      Array.isArray(poll) &&
      JSON.stringify(poll.slice(0, 4)) === fields
    ) {
      return { ...next, revision: pollRevision(poll[4]) ?? undefined };
    }
  }
  return { ...next, revision: crypto.randomUUID() };
}

// Whether one of these saves, of the words of the whole form, went with another
// model than this one.
export const wentWithOther = (
  saves: Iterable<string>,
  model: string | null
): boolean =>
  [...saves].some((words) => (fieldsOf(words)[6] ?? null) !== model);
// The window opens with this written in it.
export const openedSkill = (
  input: SkillInput,
  expectedAt?: number
): SkillDraft => ({
  expectedAt,
  input,
  key: nextKey(),
  sent: new Map(),
  was: wordsOfSkill(input),
});
const originOf = ({
  agentId,
  conversationId,
}: RoutineOrigin): RoutineOrigin => ({
  agentId,
  conversationId,
});
export const openedRoutine = (input: RoutineAsked): RoutineDraft => ({
  input,
  key: nextKey(),
  ...(input.id !== undefined || input.copiedFrom !== undefined
    ? { origin: originOf(input) }
    : {}),
  sent: new Map(),
  unanswered: new Set(),
  was: wordsOfRoutine(input),
});

// This person's own conversation with an agent.
export const dmWithAgent = (
  conversations: readonly Conversation[],
  agentId: string,
  you: string
): Conversation | undefined =>
  conversations.find(
    (c) =>
      c.kind === "dm" &&
      c.name === agentId &&
      c.archived !== true &&
      c.pair !== true &&
      (!onPostgres() || (c.owner ?? you) === you)
  );

export function formAction(
  result: string,
  changed: boolean,
  protectedWindow: boolean
) {
  switch (result) {
    case "denied": {
      return "clear";
    }
    case "refused": {
      return "fresh";
    }
    case "found": {
      return changed ? "edit" : "done";
    }
    case "detached": {
      return "notify";
    }
    default: {
      return !changed && protectedWindow ? "retry" : "confirm";
    }
  }
}

// What is left to save of a draft that says `now`, with what the server `has`
// where it would be saved: nothing, once the server has it all, or when nothing
// was typed or sent since the window opened. Nor when a save of these words made
// one, whatever was changed in it since.
const leftOf = <T extends Draft<unknown>>(
  draft: T,
  now: string,
  has: string | undefined,
  made: Made
): T | null => {
  if (
    (has === now &&
      (draft.sent.size === 0 || draft.sent.has(now) || made.size > 0)) ||
    (made.size > 0 && formAction("found", !made.has(now), false) === "done") ||
    (draft.sent.size === 0 && now === draft.was)
  ) {
    return null;
  }
  const confirmed = made.size > 0 || (has !== undefined && draft.sent.has(has));
  const isTheirs =
    has !== undefined && has !== draft.was && !draft.sent.has(has);
  if (!confirmed) {
    return { ...draft, changed: isTheirs || draft.changed === true };
  }
  return {
    ...draft,
    changed: isTheirs,
    sent: new Map(),
    was: has ?? draft.was,
  };
};

// Where a draft would be saved: the one it changes or, for a new one, the last
// that its own saves made (`made`), as what was typed since is a change to it.
const placeOf = <T extends { id: string }>(
  { id }: { id?: string },
  made: Made,
  all: readonly T[]
): T | undefined =>
  (id === undefined ? [...made.values()] : [id])
    .map((one) => all.find((there) => there.id === one))
    .findLast((there) => there !== undefined);

// One that was archived, or that is gone, keeps the revision they read, if any,
// and the server refuses the save, as in an open window. Whoever can't write
// skills any more has none.
export function settledSkill(draft: SkillDraft, made: Made): SkillDraft | null {
  const { skills } = getState();
  if (!reportAdmin(getState())) {
    return null;
  }
  const { expectedAt = 0, input } = draft;
  const there = placeOf(input, made, skills);
  const active = there?.state === "active" ? there : undefined;
  const has = active && wordsOfSkill(active);
  const left = leftOf(
    draft,
    wordsOfSkill(input),
    has,
    there ? made : new Map()
  );
  return left && there
    ? {
        ...left,
        expectedAt: active?.updatedAt ?? expectedAt,
        input: {
          ...input,
          id: there.id,
          ...(!onPostgres() && there.source !== undefined
            ? { source: there.source }
            : {}),
        },
      }
    : left;
}

// The words of a routine, to run in the conversation that saving it would pick.
export const routineNow = ({
  input,
  sent,
  was,
  invalidArgs,
}: RoutineDraft): string => {
  if (invalidArgs === true && input.trigger?.kind === "poll") {
    return "";
  }
  const { conversations, you } = getState();
  const typed = wordsOfRoutine(input);
  if (input.conversationId !== "" || (sent.size === 0 && typed === was)) {
    return typed;
  }
  const dm = dmWithAgent(conversations, input.agentId, you);
  const previous = fieldsOf([...sent.keys()].at(-1) ?? "");
  const resolved =
    previous[2] === input.agentId &&
    typeof previous[3] === "string" &&
    !getState().conversations.some((c) => c.id === previous[3])
      ? previous[3]
      : "";
  return wordsOfRoutine({ ...input, conversationId: dm?.id ?? resolved });
};
// The form knows by this one being the same object that nobody touched it.
const scheduleOver = (typed: Schedule, saved: Schedule): Schedule =>
  scheduleWords(typed) === scheduleWords(saved) ? saved : typed;

function followRecovered(
  draft: RoutineDraft,
  there: Routine | undefined
): void {
  if (
    draft.input.id === undefined &&
    draft.watch === true &&
    there?.scope === "channel" &&
    there.watchers?.includes(getState().you) !== true
  ) {
    watchRoutine(there.id, true);
  }
}

// Only an authoritative row can supply the secret address of an existing
// webhook. A local change of trigger must survive that same read.
function recoverTrigger(
  input: RoutineInput,
  there: Routine
): Pick<RoutineInput, "trigger"> {
  const { trigger } = there;
  if (
    onPostgres() ||
    trigger?.kind !== "webhook" ||
    input.trigger?.kind !== "webhook"
  ) {
    return {};
  }
  return { trigger };
}

export function settledRoutine(
  draft: RoutineDraft,
  made: Made
): RoutineDraft | null {
  const { routines } = getState();
  const { input } = draft;
  const source = input.id ?? input.copiedFrom;
  const from = routines.find((r) => r.id === source);
  // The same as for an open window (RoutinesPage).
  if (source !== undefined && from === undefined) {
    return null;
  }
  // One of a person's own never becomes the team's, nor the other way: asked
  // for so, it is another one.
  const there = placeOf(
    input,
    made,
    routines.filter(({ scope = "me" }) => scope === (input.scope ?? "me"))
  );
  followRecovered(draft, there);
  const has = there && wordsOfRoutine(there);
  const left = leftOf(draft, routineNow(draft), has, there ? made : new Map());
  if (left === null || there === undefined) {
    return left;
  }
  const { wasEnabled = there.enabled, wasSchedule = there.schedule } = input;
  const { wasModel = there.model ?? null } = input;
  return {
    ...left,
    unanswered: left.sent.size === 0 ? new Set() : left.unanswered,
    origin: originOf(there),
    input: {
      ...input,
      id: there.id,
      ...recoverTrigger(input, there),
      schedule: scheduleOver(input.schedule, wasSchedule),
      wasEnabled,
      wasModel,
      wasSchedule,
    },
  };
}

// What an open window has left once the save of `sent` is answered: nothing, and
// it closes, unless something else is written in it by `now`. That is a change to
// what was saved, as if the window had opened on it.
export const leftOfSkill = (
  now: SkillDraft,
  sent: SkillInput,
  saved: Skill
): SkillDraft | null =>
  wordsOfSkill(now.input) === wordsOfSkill(sent)
    ? null
    : {
        ...now,
        changed: false,
        sent: new Map(),
        was: wordsOfSkill(saved),
        ...(onPostgres() ? { expectedAt: saved.updatedAt } : {}),
        input: { ...now.input, id: saved.id },
      };

export const leftOfRoutine = (
  now: RoutineDraft,
  sent: RoutineAsked,
  saved: Routine
): RoutineDraft | null => {
  if (
    !(now.invalidArgs === true && now.input.trigger?.kind === "poll") &&
    wordsOfRoutine(now.input) === wordsOfRoutine(sent)
  ) {
    return null;
  }
  const { agentId, conversationId, name, prompt, schedule, trigger } =
    now.input;
  const { trigger: savedTrigger, ...rest } = saved;
  const startsOn = trigger === sent.trigger ? savedTrigger : trigger;
  // Someone else may have picked another one since the window opened, and the
  // save left it there.
  const model = now.input.model ?? null;
  const isPicked = model !== (sent.model ?? null);
  return {
    ...now,
    changed: false,
    sent: new Map(),
    unanswered: new Set(),
    was: wordsOfRoutine(saved),
    input: {
      ...rest,
      agentId,
      conversationId,
      model: isPicked ? model : (saved.model ?? null),
      name,
      prompt,
      schedule: scheduleOver(schedule, saved.schedule),
      ...(now.input.scope === undefined ? {} : { scope: now.input.scope }),
      ...(startsOn === undefined ? {} : { trigger: startsOn }),
      wasEnabled: saved.enabled,
      wasModel: saved.model ?? null,
      wasSchedule: saved.schedule,
    },
    origin: originOf(saved),
  };
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((one) => typeof one === "string");
const isNumbers = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((one) => typeof one === "number");

// An earlier version of the page may have written what this one reads: one that
// misses any of what its form needs stays out.
const validId = (id: string): boolean => /^[\u0021-\u007E]{1,100}$/u.test(id);
const readRest = (
  v: Record<string, unknown>
): Omit<Draft<unknown>, "input"> => {
  const sent: Sent = new Map();
  for (const pair of listOf(v.sent)) {
    const [words, clientId] = listOf(pair);
    if (typeof words === "string") {
      sent.set(
        words,
        typeof clientId === "string" && validId(clientId) ? clientId : undefined
      );
    }
  }
  const { original } = v;
  if (
    isObject(original) &&
    typeof original.words === "string" &&
    sent.has(original.words) &&
    typeof original.id === "string" &&
    validId(original.id)
  ) {
    sent.original = { id: original.id, words: original.words };
  }
  sent.expired = v.expired === true;
  if (typeof v.unlistedDm === "string" && validId(v.unlistedDm)) {
    sent.unlistedDm = v.unlistedDm;
  }
  return {
    changed: v.changed === true,
    key: nextKey(),
    sent,
    was: typeof v.was === "string" ? v.was : "",
  };
};

function readSkill(v: unknown): SkillDraft | null {
  if (!isObject(v) || !isObject(v.input)) {
    return null;
  }
  const { agents, body, description, id, name } = v.input;
  if (
    typeof name !== "string" ||
    typeof description !== "string" ||
    typeof body !== "string" ||
    (id !== undefined && (typeof id !== "string" || !validId(id))) ||
    !isTexts(agents)
  ) {
    return null;
  }
  return {
    ...readRest(v),
    ...(typeof v.expectedAt === "number" ? { expectedAt: v.expectedAt } : {}),
    input: {
      agents,
      body,
      description,
      name,
      ...(typeof id === "string" ? { id } : {}),
    },
  };
}

function readSchedule(v: unknown): Schedule | undefined {
  if (!isObject(v) || typeof v.time !== "string" || !isNumbers(v.days)) {
    return undefined;
  }
  const { date, days, monthDay, once, time, times } = v;
  return {
    days,
    time,
    ...(isTexts(times) ? { times } : {}),
    ...(once === true ? { once } : {}),
    ...(typeof date === "string" ? { date } : {}),
    ...(typeof monthDay === "number" ? { monthDay } : {}),
  };
}

const isModel = (v: unknown): v is string | null =>
  v === null || typeof v === "string";
const readModels = ({ model, wasModel }: Record<string, unknown>) => ({
  ...(isModel(model) ? { model } : {}),
  ...(isModel(wasModel) ? { wasModel } : {}),
});

function readOrigin(origin: unknown): Pick<RoutineDraft, "origin"> {
  if (
    !isObject(origin) ||
    typeof origin.agentId !== "string" ||
    typeof origin.conversationId !== "string"
  ) {
    return {};
  }
  return {
    origin: originOf({
      agentId: origin.agentId,
      conversationId: origin.conversationId,
    }),
  };
}

// A poll revision identifies a configuration without storing its contents.
function triggerMode(trigger: Trigger | undefined) {
  if (trigger?.kind === "poll") {
    return { kind: trigger.kind, revision: pollRevision(trigger.revision) };
  }
  if (trigger?.kind === "quiet") {
    return { kind: trigger.kind, minutes: trigger.minutes };
  }
  return trigger && { kind: trigger.kind };
}

export function emptyPoll(): Poll {
  return { kind: "poll", args: {}, connectorId: "", everyMinutes: 5, tool: "" };
}

function readTrigger(mode: unknown): Pick<RoutineInput, "trigger"> {
  if (onPostgres() || !isObject(mode)) {
    return {};
  }
  if (
    mode.kind === "quiet" &&
    typeof mode.minutes === "number" &&
    mode.minutes > 0
  ) {
    return { trigger: { kind: "quiet", minutes: mode.minutes } };
  }
  if (mode.kind === "webhook") {
    return { trigger: { kind: "webhook", token: "" } };
  }
  if (mode.kind === "poll") {
    return {
      trigger: {
        ...emptyPoll(),
        revision: pollRevision(mode.revision) ?? undefined,
      },
    };
  }
  return {};
}

function readRoutine(v: unknown): RoutineDraft | null {
  if (!isObject(v) || !isObject(v.input)) {
    return null;
  }
  const { agentId, conversationId, copiedFrom, enabled, id, name, prompt } =
    v.input;
  const { scope, wasEnabled } = v.input;
  const schedule = readSchedule(v.input.schedule);
  const wasSchedule = readSchedule(v.input.wasSchedule);
  if (
    typeof name !== "string" ||
    typeof prompt !== "string" ||
    typeof agentId !== "string" ||
    typeof conversationId !== "string" ||
    typeof enabled !== "boolean" ||
    (id !== undefined && (typeof id !== "string" || !validId(id))) ||
    schedule === undefined
  ) {
    return null;
  }
  const rest = readRest(v);
  return {
    ...rest,
    ...readOrigin(v.origin),
    needsPollSetup: v.needsPollSetup === true,
    // One kept without them doesn't say which were refused: any may be there.
    unanswered: new Set(
      isTexts(v.unanswered) ? v.unanswered : rest.sent.keys()
    ),
    ...(typeof v.watch === "boolean" ? { watch: v.watch } : {}),
    input: {
      agentId,
      conversationId,
      enabled,
      name,
      prompt,
      schedule,
      ...(typeof id === "string" ? { id } : {}),
      ...(typeof copiedFrom === "string" ? { copiedFrom } : {}),
      ...(scope === "me" || scope === "channel" ? { scope } : {}),
      ...readModels(v.input),
      ...readTrigger(v.input.trigger),
      ...(typeof wasEnabled === "boolean" ? { wasEnabled } : {}),
      ...(wasSchedule === undefined ? {} : { wasSchedule }),
    },
  };
}

const written = (draft: Draft<unknown>) => ({
  changed: draft.changed,
  unlistedDm: draft.sent.unlistedDm,
  expired: draft.sent.expired,
  original: draft.sent.original,
  sent: [...draft.sent],
  was: draft.was,
});
// Only what the form has, field by field: a saved routine comes with more, and
// the address that calls one is a secret.
function writtenSkill(draft: SkillDraft) {
  const { agents, body, description, id, name } = draft.input;
  return {
    ...written(draft),
    expectedAt: draft.expectedAt,
    input: { agents, body, description, id, name },
  };
}
// Poll arguments can contain credentials. Redact every copy, including receipt keys.
// A reload cannot establish that a re-entered configuration matches the one sent.
function storedWords(words: string): string {
  const parts = fieldsOf(words);
  if (parts.at(-2) !== "poll" || !Array.isArray(parts.at(-1))) {
    return words;
  }
  const revision = pollRevision(listOf(parts.at(-1))[4]);
  return JSON.stringify([...parts.slice(0, -1), revision]);
}

// An outside change alone is no reason to reopen an untouched editor. Compare
// the local revision with the opening one before reading today's configuration.
function untouchedPoll(draft: RoutineDraft, kept: unknown): boolean {
  return (
    draft.input.id !== undefined &&
    draft.input.trigger?.kind === "poll" &&
    draft.sent.size === 0 &&
    isObject(kept) &&
    kept.needsPollSetup === false &&
    storedWords(wordsOfRoutine(draft.input)) === draft.was
  );
}

// Only an existing local edit has an authoritative poll to read back. Restore
// the same comparison keys in memory before deciding what remains to save.
function restorePollEdit(draft: RoutineDraft, kept: unknown): void {
  const { id } = draft.input;
  if (draft.input.trigger?.kind === "poll") {
    draft.needsPollSetup = true;
  }
  if (onPostgres() || id === undefined) {
    return;
  }
  const trigger = getState().routines.find((row) => row.id === id)?.trigger;
  if (trigger?.kind !== "poll") {
    return;
  }
  const revision = pollRevision(trigger.revision);
  const restoreKey = (words: string): string => {
    const parts = fieldsOf(words);
    return parts.at(-2) === "poll" && parts.at(-1) === revision
      ? JSON.stringify([...parts.slice(0, -1), triggerWords(trigger)])
      : words;
  };
  draft.was = restoreKey(draft.was);
  draft.sent = new Map(
    [...draft.sent].map(([words, value]) => [restoreKey(words), value])
  );
  draft.unanswered = new Set([...draft.unanswered].map(restoreKey));
  if (
    draft.input.trigger?.kind === "poll" &&
    isObject(kept) &&
    kept.needsPollSetup === false &&
    pollRevision(draft.input.trigger.revision) === revision
  ) {
    draft.input.trigger = trigger;
    delete draft.needsPollSetup;
  }
}

const writtenRoutine = (draft: RoutineDraft) => {
  const { agentId, conversationId, copiedFrom, enabled, id, name } =
    draft.input;
  const { model, prompt, schedule, scope, wasEnabled } = draft.input;
  const { wasModel, wasSchedule } = draft.input;
  return {
    ...written(draft),
    needsPollSetup:
      draft.input.trigger?.kind === "poll"
        ? draft.invalidArgs === true ||
          !draft.input.trigger.connectorId ||
          !draft.input.trigger.tool
        : draft.needsPollSetup === true,
    was: storedWords(draft.was),
    sent: [...draft.sent].map(([words, attempt]) => [
      storedWords(words),
      attempt,
    ]),
    original: draft.sent.original && {
      id: draft.sent.original.id,
      words: storedWords(draft.sent.original.words),
    },
    origin: draft.origin && originOf(draft.origin),
    watch: draft.watch,
    unanswered: [...draft.unanswered].map(storedWords),
    input: {
      agentId,
      conversationId,
      copiedFrom,
      enabled,
      id,
      model,
      name,
      prompt,
      schedule: readSchedule(schedule),
      trigger: triggerMode(draft.input.trigger),
      scope,
      wasEnabled,
      wasModel,
      wasSchedule: readSchedule(wasSchedule),
    },
  };
};

// The tab is already isolated by origin. Servers on the same host may use
// different folders. A local desktop workspace has its own session scope.
function accountOf(you: string): string {
  const path =
    typeof location === "undefined" ? "/" : folderOf(location.pathname);
  return JSON.stringify([sessionScope() || (path === "/" ? "" : path), you]);
}

const desktop = (): boolean =>
  !!sessionScope() ||
  (typeof window !== "undefined" && "tucanoDesktop" in window);
const storageKey = (): string => (desktop() ? DESKTOP_FORMS : KEY);
const storage = (): Storage => (desktop() ? localStorage : sessionStorage);

// An unsaved edit can point somewhere different from every pending save.
function allowedAttempts(
  state: State,
  draft: RoutineDraft,
  visible: (place: RoutineOrigin) => boolean
): boolean {
  const { sent, unanswered } = draft;
  for (const words of new Set([...sent.keys(), ...unanswered])) {
    const [agentId, conversationId, scope] = fieldsOf(words).slice(2);
    if (
      typeof agentId !== "string" ||
      typeof conversationId !== "string" ||
      (scope === "channel" && !reportAdmin(state))
    ) {
      return false;
    }
    const waiting =
      conversationId === sent.unlistedDm &&
      !state.conversations.some((c) => c.id === conversationId) &&
      scope === "me";
    if (!visible({ agentId, conversationId: waiting ? "" : conversationId })) {
      return false;
    }
  }
  return true;
}

export function allowedRoutine(state: State, draft: RoutineDraft): boolean {
  if (!serves("saveRoutine")) {
    return false;
  }
  const { input, origin } = draft;
  if (input.scope === "channel" && !reportAdmin(state)) {
    return false;
  }
  const source = input.id ?? input.copiedFrom;
  if (
    source !== undefined &&
    state.routinesUnsure !== true &&
    !state.routines.some((r) => r.id === source)
  ) {
    return false;
  }
  if (!onPostgres()) {
    return true;
  }
  const visible = ({ agentId, conversationId }: RoutineOrigin): boolean => {
    const agent = state.agents.find((a) => a.id === agentId);
    if (!agent || agent.archived || agent.deleted) {
      return false;
    }
    if (!conversationId) {
      return true;
    }
    const room = state.conversations.find((c) => c.id === conversationId);
    if (!room || room.archived === true || room.pair === true) {
      return false;
    }
    if (room.kind === "dm") {
      return !!dmWithAgent([room], agentId, state.you);
    }
    return (
      room.members.includes(agentId) &&
      (!room.people || room.people.some((p) => p.id === state.you))
    );
  };
  return (
    visible(input) &&
    (!origin || visible(origin)) &&
    allowedAttempts(state, draft, visible)
  );
}

const canWrite = (form: Form, state: State): boolean =>
  form === "routine"
    ? serves("saveRoutine")
    : serves("saveSkill") && reportAdmin(state);

function reference(value: unknown): Reference[] {
  if (!isObject(value)) {
    return [];
  }
  const { clientId, form, until } = value;
  if (
    (form !== "skill" && form !== "routine") ||
    typeof clientId !== "string" ||
    !validId(clientId) ||
    typeof until !== "number" ||
    until <= serverNow() ||
    until > serverNow() + WEEK ||
    !canWrite(form, getState())
  ) {
    return [];
  }
  return [{ clientId, form, until }];
}

const noDrafts = (): Held => ({
  detached: [],
  late: { routine: [], skill: [] },
  routine: null,
  skill: null,
});
// By account: another one in this window starts with none of these.
const drafts = new Map<string, Held>();
const heldBy = (you: string): Held => {
  const account = accountOf(you);
  const held = drafts.get(account) ?? noDrafts();
  drafts.set(account, held);
  return held;
};
let stashed = true;
// The page that is open, to be told of a window that opens late.
const pages = new Set<() => void>();

// With no answer in this long, what a save made isn't known.
const ANSWER_MS = 10_000;
// What the saves of a new one made, by the receipt that each left
// (made-once.ts). Nothing when the server doesn't say, as one from before this
// question: then it comes back as a new one.
const madeBy = async (
  method: "routineMade" | "skillMade",
  { sent }: Draft<unknown>
): Promise<Made> => {
  if (sent.original) {
    return new Map([[sent.original.words, sent.original.id]]);
  }
  const answers = await Promise.all(
    [...sent].map(async ([words, clientId]): Promise<[string, string][]> => {
      if (clientId === undefined || !onPostgres() || !serves(method)) {
        return [];
      }
      try {
        const id = await callWithTimeout(ANSWER_MS, method, { clientId });
        return typeof id === "string" && id.length > 0 ? [[words, id]] : [];
      } catch {
        return [];
      }
    })
  );
  const made = new Map(answers.flat());
  const last = [...made].at(-1);
  if (last) {
    sent.original = { words: last[0], id: last[1] };
  }
  return made;
};

type Form = keyof FormDrafts;
type Editor = SkillDraft | RoutineDraft;
type Choice = "retry" | "confirm" | "fresh" | "check";

const FORM_ID =
  /^form1:(?<issued>\d{13}):[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u;
const issuedAt = (id?: string): number =>
  Number(FORM_ID.exec(id ?? "")?.groups?.issued);
const dated = (id?: string): boolean => Number.isSafeInteger(issuedAt(id));

// A personal routine cannot be changed into a channel routine (or vice
// versa). Only a visible row proves that a separate creation is needed.
function otherScope(draft: Editor): boolean {
  if (!("unanswered" in draft) || !draft.sent.original) {
    return false;
  }
  const { id } = draft.sent.original;
  const row = getState().routines.find((r) => r.id === id);
  return !!row && (row.scope ?? "me") !== (draft.input.scope ?? "me");
}

function choiceOf(form: Form, draft: Editor, words: string): Choice {
  if (draft.input.id !== undefined || draft.sent.size === 0) {
    return "fresh";
  }
  if (draft.sent.original) {
    return otherScope(draft) ? "confirm" : "check";
  }
  const age = serverNow() - issuedAt(draft.sent.get(words));
  const safe =
    draft.sent.expired !== true &&
    onPostgres() &&
    serves("beginFormSave", `${form}Made`) &&
    age >= 0 &&
    age < WEEK;
  return formAction("unknown", !draft.sent.has(words), safe) === "retry"
    ? "retry"
    : "confirm";
}

export function useSaveChoice(
  form: Form,
  draft: Editor,
  words: string
): Choice {
  const [, redraw] = useState(0);
  const choice = choiceOf(form, draft, words);
  const start = issuedAt(draft.sent.get(words));
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (choice === "retry") {
      timer = setTimeout(
        () => {
          redraw((n) => n + 1);
        },
        start + WEEK - serverNow()
      );
    }
    return () => {
      clearTimeout(timer);
    };
  }, [choice, start]);
  return choice;
}

export function saveWarning(choice: Choice): string {
  if (choice === "check") {
    return L("ui.formDrafts.waiting");
  }
  const unknown = L("ui.formDrafts.unknown");
  return choice === "confirm"
    ? `${unknown} ${L("ui.formDrafts.duplicate")}`
    : unknown;
}

export const choiceLabel = (choice: Choice, normal: string): string => {
  if (choice === "check") {
    return L("ui.formDrafts.check");
  }
  if (choice === "confirm") {
    return L("ui.formDrafts.another");
  }
  return choice === "retry" ? L("ui.formDrafts.retry") : normal;
};

async function newId(): Promise<string> {
  if (!onPostgres() || !serves("beginFormSave")) {
    return crypto.randomUUID();
  }
  const id = await callWithTimeout(ANSWER_MS, "beginFormSave");
  if (typeof id !== "string" || !dated(id)) {
    throw new Error(L("ui.formDrafts.prepare"));
  }
  return id;
}

interface Save<D extends Editor, Saved> {
  current: () => boolean;
  draft: D;
  finish: (saved: Saved) => void | Promise<void>;
  form: Form;
  intent: Choice;
  latest: () => D;
  replace: (left: D | null) => void;
  send: (clientId?: string) => Promise<Saved>;
  settle: (draft: D, made: Made) => D | null;
  words: string;
}

function clearAttempt(draft: Editor): void {
  draft.sent.clear();
  delete draft.sent.original;
  delete draft.sent.expired;
  delete draft.sent.unlistedDm;
  if ("unanswered" in draft) {
    draft.unanswered.clear();
  }
}

// A click may have been for a retry just as the deadline passed. Never turn
// it into consent to create a second item, even if the server rejects the id.
async function reconcile<D extends Editor, Saved>(
  save: Save<D, Saved>,
  beforeSend: boolean
): Promise<boolean> {
  const { form, draft, current, latest, replace, settle, intent, words } = save;
  const creating = draft.input.id === undefined;
  const made = creating
    ? await madeBy(`${form}Made`, draft)
    : new Map<string, string>();
  if (!current()) {
    return false;
  }
  const read = await readFormList(form, current);
  if (!current()) {
    return false;
  }
  const now = latest();
  const left = read ? settle(now, made) : now;
  if (left === null || (creating && left.input.id !== undefined)) {
    replace(left);
    return false;
  }
  if (!read) {
    replace({ ...now });
    return false;
  }
  if (!creating) {
    if (left.sent.size === 0 || left.changed === true) {
      clearAttempt(left);
      replace(left);
      return false;
    }
    if (beforeSend && intent !== "check") {
      return true;
    }
  } else if (
    beforeSend &&
    intent !== "check" &&
    intent === choiceOf(form, now, words) &&
    now.input === draft.input
  ) {
    return true;
  }
  replace({ ...left });
  return false;
}

const refusal = (error: unknown) => {
  if (error instanceof Refused && error.code === "not-allowed") {
    return "denied";
  }
  if (error instanceof Refused && error.code === "form-expired") {
    return "expired";
  }
  return error instanceof RpcRejection && !(error instanceof FailedError)
    ? "refused"
    : "unknown";
};

async function handleLoss<D extends Editor, Saved>(
  save: Save<D, Saved>,
  error: unknown
): Promise<void> {
  if (!save.current()) {
    return;
  }
  // A local rejection only rules out this dispatch, never an earlier save.
  const result =
    error instanceof NotSent && save.intent === "retry"
      ? "unknown"
      : refusal(error);
  const action = formAction(result, false, false);
  if (action === "clear") {
    save.replace(null);
    return;
  }
  if (action === "fresh") {
    clearAttempt(save.draft);
    save.replace({ ...save.latest() });
    throw error;
  }
  if (result === "expired") {
    save.draft.sent.expired = true;
  }
  await reconcile(save, false);
}

// The routines on the page may miss some that are theirs (`routinesUnsure`): not
// the time to compare one with what the server has.
const isUnsureOf = (form: keyof FormDrafts, state: State): boolean =>
  form === "routine" && state.routinesUnsure === true;

// Opens what came back, unless another window is open: then, once it closes.
// Not while another account has the page.
function openLate(form: keyof FormDrafts, you: string): void {
  const held = heldBy(you);
  const next = held.late[form].find(({ open }) => open !== undefined);
  if (
    getState().you !== you ||
    held[form] !== null ||
    isUnsureOf(form, getState()) ||
    next?.open === undefined
  ) {
    return;
  }
  held.late[form] = held.late[form].filter((late) => late !== next);
  next.open();
  for (const tell of pages) {
    tell();
  }
  // Another one that waits, when this had nothing left to save.
  openLate(form, you);
}

// Once the DM has appeared, its absence means access was lost. This also
// applies while a restored editor is waiting for its receipt.
function noteListedDm(state: State, draft?: RoutineDraft | null): boolean {
  const pending = draft?.sent;
  if (
    pending?.unlistedDm === undefined ||
    !state.conversations.some((c) => c.id === pending.unlistedDm)
  ) {
    return false;
  }
  delete pending.unlistedDm;
  return true;
}

// What the last reload kept, once the page knows who it is, and with it what the
// server has. Someone else's goes unread.
function restore(persist: () => void): void {
  const { you } = getState();
  if (!stashed || you === "" || answerScope(getState()) === null) {
    return;
  }
  stashed = false;
  try {
    const raw = storage().getItem(storageKey());
    storage().removeItem(storageKey());
    const kept: unknown = JSON.parse(raw ?? "null");
    if (!isObject(kept) || kept.account !== accountOf(you)) {
      return;
    }
    const held = heldBy(you);
    held.detached = listOf(kept.detached).flatMap(reference);
    const comeBack = (
      form: keyof FormDrafts,
      draft: Draft<{ id?: string }>,
      late: Late,
      open: (made: Made) => void
    ): void => {
      const scopeOf = form === "skill" ? adminAnswerScope : answerScope;
      const scope = scopeOf(getState());
      const current = (): boolean =>
        scope !== null &&
        scopeOf(getState()) === scope &&
        drafts.get(accountOf(you)) === held &&
        held.late[form].includes(late);
      if (scope === null || !canWrite(form, getState())) {
        return;
      }
      if (draft.input.id !== undefined || draft.sent.size === 0) {
        open(new Map());
        return;
      }
      held.late[form].push(late);
      void (async () => {
        const made = await madeBy(`${form}Made`, draft);
        if (!current()) {
          return;
        }
        if (isObject(late.kept)) {
          late.kept.original = draft.sent.original;
        }
        await readFormList(form, current);
        if (!current()) {
          return;
        }
        late.open = () => {
          open(made);
        };
        openLate(form, you);
        if (desktop()) {
          persist();
        }
      })();
    };
    for (const one of listOf(kept.skill)) {
      const skill = readSkill(one);
      if (skill) {
        comeBack("skill", skill, { kept: writtenSkill(skill) }, (made) => {
          held.skill = settledSkill(skill, made);
        });
      }
    }
    for (const one of listOf(kept.routine)) {
      const routine = readRoutine(one);
      if (
        routine &&
        allowedRoutine(getState(), routine) &&
        !untouchedPoll(routine, one)
      ) {
        noteListedDm(getState(), routine);
        comeBack(
          "routine",
          routine,
          { kept: writtenRoutine(routine), routine },
          (made) => {
            restorePollEdit(routine, one);
            held.routine = settledRoutine(routine, made);
          }
        );
      }
    }
  } catch {
    // Nothing kept, or storage is off: no window opens.
  }
}

// Keep the desktop copy up to date even if the process exits without pagehide.
// Browser copies live only in this tab.
export function stashFormDrafts(): void {
  if (getState().you === "" || (!onPostgres() && !desktop())) {
    return;
  }
  const { detached, late, routine, skill } = heldBy(getState().you);
  // The one in the window first, and those that still wait for theirs.
  const kept = {
    detached: detached.filter((ref) => ref.until > serverNow()),
    routine: [
      ...(routine && allowedRoutine(getState(), routine)
        ? [writtenRoutine(routine)]
        : []),
      ...late.routine.map((one) =>
        one.routine ? writtenRoutine(one.routine) : one.kept
      ),
    ],
    skill: [
      ...(skill && canWrite("skill", getState()) ? [writtenSkill(skill)] : []),
      ...late.skill.map((one) => one.kept),
    ],
  };
  try {
    if (kept.detached.length + kept.routine.length + kept.skill.length === 0) {
      storage().removeItem(storageKey());
    } else {
      const value = JSON.stringify({
        account: accountOf(getState().you),
        ...kept,
      });
      if (desktop()) {
        localStorage.setItem(DESKTOP_FORMS, value);
      } else {
        sessionStorage.setItem(KEY, value);
      }
    }
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload.
  }
}

function mine(): Held {
  restore(stashFormDrafts);
  return heldBy(getState().you);
}

// Whether both are of the same opening of a window. What is typed makes another
// draft.
const isSameWindow = (
  one: Draft<unknown> | null,
  other: Draft<unknown> | null
): boolean => one?.key === other?.key;

export const holdsFormDraft = (form: keyof FormDrafts, key: number): boolean =>
  drafts.get(accountOf(getState().you))?.[form]?.key === key;

// The draft of a page's window, kept while that window is open, and how to
// change it: null closes it. The answer to a save may come once its window is
// closed, or the next one open: it opens nothing, and changes only its own.
export function useFormDraft<Kind extends keyof FormDrafts>(
  form: Kind
): [FormDrafts[Kind], (draft: FormDrafts[Kind]) => void] {
  const you = useStore((s) => s.you);
  const isUnsure = useStore((s) => isUnsureOf(form, s));
  const account = accountOf(you);
  const [whose, setWhose] = useState(account);
  const kept = (): FormDrafts[Kind] => mine()[form];
  const [draft, setDraft] = useState(kept);
  if (whose !== account) {
    setWhose(account);
    setDraft(kept);
  }
  useLayoutEffect(() => {
    const tell = (): void => {
      const late = mine()[form];
      setDraft((now) => now ?? late);
    };
    pages.add(tell);
    // A receipt may have arrived after render and before the listener.
    queueMicrotask(() => {
      if (pages.has(tell)) {
        tell();
      }
    });
    return () => {
      pages.delete(tell);
    };
  }, [form]);
  useLayoutEffect(() => {
    const held: FormDrafts = mine();
    if (draft !== null) {
      held[form] = draft;
    } else if (!isUnsure) {
      openLate(form, you);
    }
    if (desktop()) {
      stashFormDrafts();
    }
    return () => {
      if (held[form] === draft) {
        // Keep desktop drafts and uncertain saves through navigation. Give
        // the next opening a new key so an in-flight reply cannot edit it.
        held[form] =
          draft && (desktop() || draft.sent.size > 0)
            ? { ...draft, key: nextKey() }
            : null;
      }
    };
  }, [draft, form, isUnsure, you]);
  return [
    draft,
    (next) => {
      const held: FormDrafts = heldBy(you);
      if (next === null && isSameWindow(held[form], draft)) {
        held[form] = null;
      }
      if (next === null && desktop()) {
        stashFormDrafts();
      }
      const isOpening = next !== null && !isSameWindow(next, draft);
      setDraft((now) => (isOpening || isSameWindow(now, draft) ? next : now));
    },
  ];
}

interface Reference {
  clientId: string;
  form: Form;
  until: number;
}

function detach(form: Form, draft: Editor): void {
  const held = mine();
  for (const clientId of draft.sent.values()) {
    if (clientId === undefined) {
      continue;
    }
    const until = (dated(clientId) ? issuedAt(clientId) : serverNow()) + WEEK;
    if (until > serverNow()) {
      held.detached.push({ clientId, form, until });
    }
  }
}

// The map is shared with newer keystrokes and the reload handler. Record the
// attempt synchronously before sending, never while just requesting a key.
export async function saveForm<D extends Editor, Saved>(
  save: Save<D, Saved>
): Promise<void> {
  const { current, draft, form, intent, words } = save;
  if (!current()) {
    return;
  }
  if (draft.sent.size > 0 && !(await reconcile(save, true))) {
    return;
  }
  if (!current() || intent === "check") {
    return;
  }
  let clientId: string | undefined;
  if (draft.input.id === undefined) {
    try {
      clientId = intent === "retry" ? draft.sent.get(words) : await newId();
    } catch (error) {
      if (error instanceof RpcRejection) {
        throw error;
      }
      throw new Error(L("ui.formDrafts.prepare"), { cause: error });
    }
    if (!current() || clientId === undefined) {
      return;
    }
    if (intent === "confirm") {
      detach(form, draft);
      clearAttempt(draft);
    }
  }
  draft.sent.set(words, clientId);
  if ("unanswered" in draft) {
    draft.unanswered.add(words);
    const conversationId = fieldsOf(words).at(3);
    if (
      !draft.input.conversationId &&
      typeof conversationId === "string" &&
      !getState().conversations.some((c) => c.id === conversationId)
    ) {
      draft.sent.unlistedDm = conversationId;
    }
  }
  if (desktop()) {
    stashFormDrafts();
  }
  let saved: Saved;
  try {
    saved = await save.send(clientId);
  } catch (error) {
    await handleLoss(save, error);
    return;
  }
  if (current()) {
    clearAttempt(draft);
    await save.finish(saved);
  }
}

function removeStored(): void {
  try {
    storage().removeItem(storageKey());
  } catch {
    // Storage is off: nothing was kept.
  }
}

const looking = new WeakSet<Reference>();
async function notice(held: Held, ref: Reference): Promise<void> {
  const { clientId, form } = ref;
  const scopeOf = form === "skill" ? adminAnswerScope : answerScope;
  const scope = scopeOf(getState());
  const active = (): boolean =>
    scope !== null &&
    scopeOf(getState()) === scope &&
    drafts.get(accountOf(getState().you)) === held &&
    canWrite(form, getState());
  if (
    !active() ||
    looking.has(ref) ||
    !onPostgres() ||
    !serves(`${form}Made`)
  ) {
    return;
  }
  looking.add(ref);
  try {
    const id = await callWithTimeout(ANSWER_MS, `${form}Made`, { clientId });
    if (
      typeof id !== "string" ||
      !active() ||
      !held.detached.includes(ref) ||
      ref.until <= serverNow()
    ) {
      return;
    }
    const visible = (): boolean =>
      active() &&
      (form === "routine"
        ? getState().routines.some((r) => r.id === id)
        : getState().skills.some((k) => k.id === id && k.state === "active"));
    if (!visible()) {
      await readFormList(form, active);
    }
    const result =
      visible() && held.detached.includes(ref) ? "detached" : "unknown";
    if (
      ref.until <= serverNow() ||
      formAction(result, true, true) !== "notify"
    ) {
      return;
    }
    held.detached = held.detached.filter((other) => other !== ref);
    stashFormDrafts();
    toast(
      form === "routine"
        ? L("ui.formDrafts.foundRoutine")
        : L("ui.formDrafts.foundSkill"),
      {
        label: L("ui.pages.open"),
        run: () => {
          if (!visible()) {
            return;
          }
          navigate(
            form === "routine"
              ? { kind: "routines", routineId: id }
              : { kind: "skills", id }
          );
        },
      }
    );
  } catch {
    // Another opening or a list update will check again.
  } finally {
    looking.delete(ref);
  }
}

function checkReferences(held: Held): void {
  held.detached = held.detached.filter(
    (ref) => ref.until > serverNow() && canWrite(ref.form, getState())
  );
  for (const ref of held.detached) {
    void notice(held, ref);
  }
}

const countDrafts = (held: Held): number =>
  Number(held.skill !== null) +
  Number(held.routine !== null) +
  held.late.skill.length +
  held.late.routine.length +
  held.detached.length;

function removeInaccessible(held: Held, state: State): void {
  if (answerScope(state) === null) {
    Object.assign(held, noDrafts());
    return;
  }
  if (!canWrite("skill", state)) {
    held.skill = null;
    held.late.skill = [];
  }
  if (held.routine && !allowedRoutine(state, held.routine)) {
    held.routine = null;
  }
  held.late.routine = held.late.routine.filter(
    ({ routine }) => routine !== undefined && allowedRoutine(state, routine)
  );
}

// Keep watching even if neither editor is mounted. A role change must also
// remove windows that are waiting behind another one or for a receipt.
export function restoreFormDrafts(): () => void {
  restore(stashFormDrafts);
  const { you } = getState();
  const account = accountOf(you);
  let last = getState();
  const check = (): void => {
    const state = getState();
    const held = drafts.get(account);
    if (!held) {
      return;
    }
    if (accountOf(state.you) !== account) {
      drafts.delete(account);
      removeStored();
      return;
    }
    if (state.answersClosed || state.coreDown) {
      return;
    }
    const before = last;
    last = state;
    const count = countDrafts(held);
    if (count === 0) {
      return;
    }
    let listed = noteListedDm(state, held.routine);
    for (const late of held.late.routine) {
      listed = noteListedDm(state, late.routine) || listed;
    }
    const refresh =
      before.skills !== state.skills ||
      before.routines !== state.routines ||
      before.people !== state.people;
    if (
      refresh ||
      before.agents !== state.agents ||
      before.conversations !== state.conversations
    ) {
      removeInaccessible(held, state);
    }
    if (refresh) {
      checkReferences(held);
    }
    // Access can disappear before the list refresh finishes, even when
    // no editor is mounted to remove its copy from disk.
    if (listed || count !== countDrafts(held)) {
      stashFormDrafts();
    }
  };
  const online = (): void => {
    const held = drafts.get(account);
    if (held) {
      checkReferences(held);
    }
  };
  online();
  if (desktop() && you !== "") {
    stashFormDrafts();
  }
  const stop = subscribe(check);
  window.addEventListener("online", online);
  return () => {
    stop();
    window.removeEventListener("online", online);
  };
}

// This device was signed out: nothing they wrote stays in it.
export function forgetFormDrafts(): void {
  stashed = false;
  drafts.clear();
  removeStored();
}
