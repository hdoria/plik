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

import { skillName } from "../../shared/skill-import";
import { TAB_TEXTS } from "../../shared/tab-texts";
import { cleanTimes, timesOf } from "../../shared/types";
import type {
  Conversation,
  RoutineInput,
  Schedule,
  SkillInput,
} from "../../shared/types";
import { callWithTimeout } from "./rpc";
import { onPostgres } from "./served";
import { sessionScope } from "./session";
import {
  getState,
  reportAdmin,
  subscribe,
  useStore,
  watchRoutine,
} from "./store";

// The words of each save asked from the window, with the id that a new one went
// with. The same one sent again, after an answer that got lost, has the same id,
// and the server makes nothing twice. With other words it is another one.
type Sent = Map<string, string | undefined>;

interface Draft<Input> {
  // Someone changed it on the server since the window opened: the form says so,
  // as saving goes over that.
  changed?: boolean;
  input: Input;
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
// What came back and has no window yet: the page is asking what its saves made,
// and `open` comes with the answer, or another window was opened meanwhile.
interface Late {
  // As the tab had it, for a reload that comes first.
  kept: unknown;
  open?: () => void;
}
interface Held extends FormDrafts {
  late: Map<keyof FormDrafts, Late>;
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

// The window opens with this written in it.
export const openedSkill = (
  input: SkillInput,
  expectedAt?: number
): SkillDraft => ({
  expectedAt,
  input,
  sent: new Map(),
  was: wordsOfSkill(input),
});
export const openedRoutine = (input: RoutineAsked): RoutineDraft => ({
  input,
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

// Where a draft would be saved: the one it changes or, for a new one, the last
// that its own saves made (`made`), as what was typed since is a change to it.
const placeOf = <T extends { id: string }>(
  { id }: { id?: string },
  made: readonly string[],
  all: readonly T[]
): T | undefined =>
  (id === undefined ? made : [id])
    .map((one) => all.find((there) => there.id === one))
    .findLast((there) => there !== undefined);

// One that was archived, or that is gone, keeps the revision they read, and the
// server refuses the save, as in an open window. Whoever can't write skills any
// more has none.
function settledSkill(draft: SkillDraft, made: string[]): SkillDraft | null {
  if (!reportAdmin(getState())) {
    return null;
  }
  const { input } = draft;
  const active = getState().skills.filter((k) => k.state === "active");
  const there = placeOf(input, made, active);
  const left = leftOf(draft, wordsOfSkill(input), there && wordsOfSkill(there));
  return left && there
    ? {
        ...left,
        expectedAt: there.updatedAt,
        input: { ...input, id: there.id },
      }
    : left;
}

function settledRoutine(
  draft: RoutineDraft,
  made: string[]
): RoutineDraft | null {
  const { conversations, routines, you } = getState();
  const { input } = draft;
  const source = input.id ?? input.copiedFrom;
  // The same as for an open window (RoutinesPage).
  if (source !== undefined && !routines.some((r) => r.id === source)) {
    return null;
  }
  const there = placeOf(input, made, routines);
  // To be told of the runs of a new one goes in a request of its own, after the
  // answer that got lost.
  if (
    input.id === undefined &&
    draft.watch === true &&
    there?.scope === "channel" &&
    there.watchers?.includes(you) !== true
  ) {
    watchRoutine(there.id, true);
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

const accountOf = (you: string): string =>
  JSON.stringify([sessionScope(), you]);

const noDrafts = (): Held => ({ late: new Map(), routine: null, skill: null });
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
// The ids of what the saves of a new one made, by the receipt that each left
// (made-once.ts). None when the server doesn't say, as one from before this
// question: then it comes back as a new one.
const madeBy = async (
  method: "routineMade" | "skillMade",
  { sent }: Draft<unknown>
): Promise<string[]> => {
  const asked = [...sent.values()].filter((clientId) => clientId !== undefined);
  const answers = await Promise.allSettled(
    asked.map(
      async (clientId) => await callWithTimeout(ANSWER_MS, method, { clientId })
    )
  );
  return answers.flatMap((answer) =>
    answer.status === "fulfilled" && answer.value !== null ? [answer.value] : []
  );
};

// The page's list may come a moment after what the server says, and an edit is
// only of one that is there.
const untilListed = async (
  form: keyof FormDrafts,
  made: string[]
): Promise<void> => {
  const isListed = (): boolean =>
    made.length === 0 ||
    getState()[`${form}s`].some(({ id }) => made.includes(id));
  if (isListed()) {
    return;
  }
  // oxlint-disable-next-line promise/avoid-new -- the store has only a callback
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      forget();
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(stop, ANSWER_MS);
    const forget = subscribe(() => {
      if (isListed()) {
        stop();
      }
    });
  });
};

// Opens what came back, unless another window is open: then, once it closes.
// Not while another account has the page.
function openLate(form: keyof FormDrafts, you: string): void {
  const held = heldBy(you);
  const open = held.late.get(form)?.open;
  if (getState().you !== you || held[form] !== null || open === undefined) {
    return;
  }
  held.late.delete(form);
  open();
  for (const tell of pages) {
    tell();
  }
}

// What the last reload kept, once the page knows who it is, and with it what the
// server has. Someone else's goes unread.
function restore(): void {
  const { you } = getState();
  if (!stashed || you === "") {
    return;
  }
  stashed = false;
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const kept: unknown = JSON.parse(raw ?? "null");
    if (!isObject(kept) || kept.account !== accountOf(you)) {
      return;
    }
    const held = heldBy(you);
    const comeBack = (
      form: keyof FormDrafts,
      draft: Draft<{ id?: string }>,
      open: (made: string[]) => void
    ): void => {
      if (draft.input.id !== undefined || draft.sent.size === 0) {
        open([]);
        return;
      }
      const late: Late = { kept: kept[form] };
      held.late.set(form, late);
      void (async () => {
        const made = await madeBy(`${form}Made`, draft);
        await untilListed(form, made);
        late.open = () => {
          open(made);
        };
        openLate(form, you);
      })();
    };
    const skill = readSkill(kept.skill);
    if (skill) {
      comeBack("skill", skill, (made) => {
        held.skill = settledSkill(skill, made);
      });
    }
    const routine = readRoutine(kept.routine);
    if (routine) {
      comeBack("routine", routine, (made) => {
        held.routine = settledRoutine(routine, made);
      });
    }
  } catch {
    // Nothing kept, or storage is off: no window opens.
  }
}

function mine(): Held {
  restore();
  return heldBy(getState().you);
}

// The draft of a page's window, kept while that window is open, and how to
// change it: null closes it.
export function useFormDraft<Form extends keyof FormDrafts>(
  form: Form
): [FormDrafts[Form], (draft: FormDrafts[Form]) => void] {
  const you = useStore((s) => s.you);
  const [whose, setWhose] = useState(you);
  const kept = (): FormDrafts[Form] => mine()[form];
  const [draft, setDraft] = useState(kept);
  if (whose !== you) {
    setWhose(you);
    setDraft(kept);
  }
  useLayoutEffect(() => {
    const tell = (): void => {
      const late = mine()[form];
      setDraft((now) => now ?? late);
    };
    pages.add(tell);
    return () => {
      pages.delete(tell);
    };
  }, [form]);
  useLayoutEffect(() => {
    const held = mine();
    held[form] = draft;
    if (draft === null) {
      openLate(form, you);
    }
    return () => {
      held[form] = noDrafts()[form];
    };
  }, [draft, form, you]);
  return [draft, setDraft];
}

// Once the page knows who it is (App.tsx), on whatever screen it opens.
export const restoreFormDrafts = restore;

// Before the page reloads: this account's only. The desktop app, which has no
// PostgreSQL, has no line that comes back and starts it over.
export function stashFormDrafts(): void {
  if (getState().you === "" || !onPostgres()) {
    return;
  }
  const { late, routine, skill } = mine();
  const kept = {
    routine: routine ? writtenRoutine(routine) : late.get("routine")?.kept,
    skill: skill ? written(skill) : late.get("skill")?.kept,
  };
  try {
    if (kept.routine === undefined && kept.skill === undefined) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({ account: accountOf(getState().you), ...kept })
      );
    }
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload.
  }
}

// This device was signed out: nothing they wrote stays in it.
export function forgetFormDrafts(): void {
  stashed = false;
  drafts.clear();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
}
