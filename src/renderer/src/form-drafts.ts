// What someone is writing in the window of a skill or of a routine
// (components/Skills.tsx, components/Routines.tsx) and has not saved: one of
// each while its window is open, for the account that wrote it.
//
// On a server the page reloads by itself to reconnect (src/server's bridge).
// For that moment they are kept in this tab, as what was written over a
// proposal is (proposal-drafts.ts), and the window opens again with them, for
// the same account only. The answer to a save may have been lost with the line,
// so what comes back is compared first with what the server has by then
// (`settledSkill`, `settledRoutine`). Nothing is sent again by itself.
import { useLayoutEffect, useState } from "react";

import { skillName } from "../../shared/skill-import";
import { TAB_TEXTS } from "../../shared/tab-texts";
import { cleanTimes, timesOf } from "../../shared/types";
import type {
  Conversation,
  RoutineInput,
  Schedule,
  SkillInput,
} from "../../shared/types";
import { onPostgres } from "./served";
import { sessionScope } from "./session";
import { getState, useStore, watchRoutine } from "./store";

// The words of each save asked from the window, with the id that a new one went
// with. The same one sent again, after an answer that got lost, has the same id,
// and the server makes nothing twice. With other words it is another one.
type Sent = Map<string, string | undefined>;

interface Draft<Input> {
  // Someone changed it on the server since the window opened: the form says so,
  // as saving goes over that.
  changed?: boolean;
  input: Input;
  // When the newest one that the server had as the window opened was made: one
  // from before is not what was sent from here, even with the same words.
  newest: number;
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
export type RoutineAsked = RoutineInput & { copiedFrom?: string };
export interface RoutineDraft extends Draft<RoutineAsked> {
  // Whether they want to be told of the runs of a new one.
  watch?: boolean;
}
interface FormDrafts {
  routine: RoutineDraft | null;
  skill: SkillDraft | null;
}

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
// Not whether it is on: no one says that in the window, and the clock turns off
// one that runs only once.
export const wordsOfRoutine = ({
  agentId,
  conversationId,
  name,
  prompt,
  schedule,
  scope = "me",
}: RoutineInput): string =>
  JSON.stringify([
    name.trim(),
    prompt.trim(),
    agentId,
    conversationId,
    scope,
    scheduleWords(schedule),
  ]);

const newestOf = (made: readonly { createdAt: number }[]): number =>
  Math.max(0, ...made.map(({ createdAt }) => createdAt));
// The window opens with this written in it.
export const openedSkill = (
  input: SkillInput,
  expectedAt?: number
): SkillDraft => ({
  expectedAt,
  input,
  newest: newestOf(getState().skills),
  sent: new Map(),
  was: wordsOfSkill(input),
});
export const openedRoutine = (input: RoutineAsked): RoutineDraft => ({
  input,
  newest: newestOf(getState().routines),
  sent: new Map(),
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

// What is left to save of a draft that says `now`, with what the server `has`
// where it would be saved: nothing, once the server has it all, or when nothing
// was typed or sent since the window opened.
const leftOf = <T extends Draft<unknown>>(
  draft: T,
  now: string,
  has: string | undefined
): T | null => {
  if (has === now || (draft.sent.size === 0 && now === draft.was)) {
    return null;
  }
  const isTheirs =
    has !== undefined && has !== draft.was && !draft.sent.has(has);
  return { ...draft, changed: isTheirs };
};

// A new one that was made before its answer got lost is there: what was typed
// since is a change to it. One that was archived, or that is gone, keeps the
// revision they read, and the server refuses the save, as in an open window.
function settledSkill(draft: SkillDraft): SkillDraft | null {
  const { input, newest, sent } = draft;
  const there = getState().skills.find(
    (k) =>
      k.state === "active" &&
      (input.id === undefined
        ? k.createdAt > newest && sent.has(wordsOfSkill(k))
        : k.id === input.id)
  );
  const left = leftOf(draft, wordsOfSkill(input), there && wordsOfSkill(there));
  return left && there
    ? {
        ...left,
        expectedAt: there.updatedAt,
        input: { ...input, id: there.id },
      }
    : left;
}

// The new routines made before their answer got lost whose runs this person
// asked to be told of, which goes in a request of its own.
let unwatched: string[] = [];

function settledRoutine(draft: RoutineDraft): RoutineDraft | null {
  const { conversations, routines, you } = getState();
  const { input, newest, sent } = draft;
  const isNew = input.id === undefined;
  const source = input.id ?? input.copiedFrom;
  // The same as for an open window (RoutinesPage).
  if (source !== undefined && !routines.some((r) => r.id === source)) {
    return null;
  }
  const [there] = routines
    .filter((r) =>
      isNew
        ? r.createdAt > newest && sent.has(wordsOfRoutine(r))
        : r.id === input.id
    )
    .toSorted((a, b) => b.createdAt - a.createdAt);
  if (
    isNew &&
    draft.watch === true &&
    there?.scope === "channel" &&
    there.watchers?.includes(you) !== true
  ) {
    unwatched.push(there.id);
  }
  const conversationId =
    input.conversationId === ""
      ? (dmWithAgent(conversations, input.agentId, you)?.id ?? "")
      : input.conversationId;
  const typed = wordsOfRoutine(input);
  const left = leftOf(
    draft,
    typed === draft.was ? typed : wordsOfRoutine({ ...input, conversationId }),
    there && wordsOfRoutine(there)
  );
  if (left === null || there === undefined) {
    return left;
  }
  const { wasEnabled = input.enabled, wasSchedule = there.schedule } = input;
  // The form knows by this one being the same object that nobody touched it.
  const schedule =
    scheduleWords(input.schedule) === scheduleWords(wasSchedule)
      ? wasSchedule
      : input.schedule;
  return {
    ...left,
    input: {
      ...input,
      id: there.id,
      schedule,
      wasEnabled,
      wasSchedule,
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((one) => typeof one === "string");
const isNumbers = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((one) => typeof one === "number");

// An earlier version of the page may have written what this one reads: one that
// misses any of what its form needs stays out.
const readRest = (
  v: Record<string, unknown>
): Omit<Draft<unknown>, "input"> => {
  const sent: Sent = new Map();
  const pairs: unknown[] = Array.isArray(v.sent) ? v.sent : [];
  for (const pair of pairs) {
    const both: unknown[] = Array.isArray(pair) ? pair : [];
    const [words, clientId] = both;
    if (typeof words === "string") {
      sent.set(words, typeof clientId === "string" ? clientId : undefined);
    }
  }
  return {
    newest: typeof v.newest === "number" ? v.newest : 0,
    sent,
    was: typeof v.was === "string" ? v.was : "",
  };
};

function readSkill(v: unknown): SkillDraft | null {
  if (!isObject(v) || !isObject(v.input)) {
    return null;
  }
  const { agents, body, description, id, name, source } = v.input;
  if (
    typeof name !== "string" ||
    typeof description !== "string" ||
    typeof body !== "string" ||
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
      ...(typeof source === "string" ? { source } : {}),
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
    schedule === undefined
  ) {
    return null;
  }
  return {
    ...readRest(v),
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
      ...(typeof wasEnabled === "boolean" ? { wasEnabled } : {}),
      ...(wasSchedule === undefined ? {} : { wasSchedule }),
    },
  };
}

const written = <T extends Draft<unknown>>(draft: T) => ({
  ...draft,
  sent: [...draft.sent],
});
// Only what the form has, field by field: a saved routine comes with more, and
// the address that calls one is a secret.
const writtenRoutine = (draft: RoutineDraft) => {
  const { agentId, conversationId, copiedFrom, enabled, id, name } =
    draft.input;
  const { prompt, schedule, scope, wasEnabled, wasSchedule } = draft.input;
  return {
    ...written(draft),
    input: {
      agentId,
      conversationId,
      copiedFrom,
      enabled,
      id,
      name,
      prompt,
      schedule,
      scope,
      wasEnabled,
      wasSchedule,
    },
  };
};

const accountNow = (): string =>
  JSON.stringify([sessionScope(), getState().you]);

const noDrafts = (): FormDrafts => ({ routine: null, skill: null });
// By account: another one in this window starts with none of these.
const drafts = new Map<string, FormDrafts>();
let stashed = true;

// What the last reload kept, once the page knows who it is, and with it what the
// server has. Someone else's goes unread.
function restore(): void {
  if (!stashed || getState().you === "") {
    return;
  }
  stashed = false;
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const kept: unknown = JSON.parse(raw ?? "null");
    if (isObject(kept) && kept.account === accountNow()) {
      const skill = readSkill(kept.skill);
      const routine = readRoutine(kept.routine);
      drafts.set(accountNow(), {
        routine: routine && settledRoutine(routine),
        skill: skill && settledSkill(skill),
      });
    }
  } catch {
    // Nothing kept, or storage is off: no window opens.
  }
}

function mine(): FormDrafts {
  restore();
  const account = accountNow();
  const held = drafts.get(account) ?? noDrafts();
  drafts.set(account, held);
  return held;
}

// The draft of a page's window, kept while that window is open, and how to
// change it: null closes it. `may`: whoever can't write them any more has none.
export function useFormDraft<Form extends keyof FormDrafts>(
  form: Form,
  may = true
): [FormDrafts[Form], (draft: FormDrafts[Form]) => void] {
  const you = useStore((s) => s.you);
  const [whose, setWhose] = useState(you);
  const kept = (): FormDrafts[Form] => (may ? mine() : noDrafts())[form];
  const [draft, setDraft] = useState(kept);
  if (whose !== you) {
    setWhose(you);
    setDraft(kept);
  }
  useLayoutEffect(() => {
    const held = mine();
    held[form] = draft;
    return () => {
      held[form] = noDrafts()[form];
    };
  }, [draft, form]);
  return [draft, setDraft];
}

// Once the page knows who it is (App.tsx), on whatever screen it opens.
export function restoreFormDrafts(): void {
  restore();
  for (const id of unwatched) {
    watchRoutine(id, true);
  }
  unwatched = [];
}

// Before the page reloads: this account's only. The desktop app, which has no
// PostgreSQL, has no line that comes back and starts it over.
export function stashFormDrafts(): void {
  if (getState().you === "" || !onPostgres()) {
    return;
  }
  const { routine, skill } = mine();
  const kept = {
    routine: routine && writtenRoutine(routine),
    skill: skill && written(skill),
  };
  try {
    if (kept.routine === null && kept.skill === null) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({ account: accountNow(), ...kept })
      );
    }
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload.
  }
}

// This device was signed out: nothing they wrote stays in it.
export function forgetFormDrafts(): void {
  stashed = false;
  unwatched = [];
  drafts.clear();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
}
