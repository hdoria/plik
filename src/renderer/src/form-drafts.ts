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
  Routine,
  RoutineInput,
  Schedule,
  Skill,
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
import type { State } from "./store";

// The words of each save asked from the window, with the id that a new one went
// with. The same one sent again, after an answer that got lost, has the same id,
// and the server makes nothing twice. With other words it is another one.
type Sent = Map<string, string | undefined>;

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
  open?: () => void;
}
interface Held extends FormDrafts {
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
  ]);

// Whether one of these saves, of the words of the whole form, went with another
// model than this one.
export const wentWithOther = (
  saves: Iterable<string>,
  model: string | null
): boolean =>
  [...saves].some((words) => (listOf(JSON.parse(words))[6] ?? null) !== model);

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
    has === now ||
    made.has(now) ||
    (draft.sent.size === 0 && now === draft.was)
  ) {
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
  made: Made,
  all: readonly T[]
): T | undefined =>
  (id === undefined ? [...made.values()] : [id])
    .map((one) => all.find((there) => there.id === one))
    .findLast((there) => there !== undefined);

// One that was archived, or that is gone, keeps the revision they read, if any,
// and the server refuses the save, as in an open window. Whoever can't write
// skills any more has none.
function settledSkill(draft: SkillDraft, made: Made): SkillDraft | null {
  const { skills } = getState();
  if (!reportAdmin(getState())) {
    return null;
  }
  const { expectedAt = 0, input } = draft;
  const there = placeOf(input, made, skills);
  const active = there?.state === "active" ? there : undefined;
  const has = active && wordsOfSkill(active);
  const left = leftOf(draft, wordsOfSkill(input), has, made);
  return left && there
    ? {
        ...left,
        expectedAt: active?.updatedAt ?? expectedAt,
        input: { ...input, id: there.id },
      }
    : left;
}

// The words of a routine, to run in the conversation that saving it would pick.
const routineNow = ({ input, sent, was }: RoutineDraft): string => {
  const { conversations, you } = getState();
  const typed = wordsOfRoutine(input);
  if (input.conversationId !== "" || (sent.size === 0 && typed === was)) {
    return typed;
  }
  const dm = dmWithAgent(conversations, input.agentId, you);
  return wordsOfRoutine({ ...input, conversationId: dm?.id ?? "" });
};
// The form knows by this one being the same object that nobody touched it.
const scheduleOver = (typed: Schedule, saved: Schedule): Schedule =>
  scheduleWords(typed) === scheduleWords(saved) ? saved : typed;

function settledRoutine(draft: RoutineDraft, made: Made): RoutineDraft | null {
  const { routines, you } = getState();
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
  const has = there && wordsOfRoutine(there);
  const origin = from ?? there;
  const kept =
    draft.origin === undefined && origin !== undefined
      ? { ...draft, origin: originOf(origin) }
      : draft;
  const left = leftOf(kept, routineNow(draft), has, made);
  if (left === null || there === undefined) {
    return left;
  }
  const { wasEnabled = input.enabled, wasSchedule = there.schedule } = input;
  const { wasModel = there.model ?? null } = input;
  return {
    ...left,
    input: {
      ...input,
      id: there.id,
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
        ...(onPostgres() ? { expectedAt: saved.updatedAt } : {}),
        input: { ...now.input, id: saved.id },
      };

export const leftOfRoutine = (
  now: RoutineDraft,
  sent: RoutineAsked,
  saved: Routine
): RoutineDraft | null => {
  if (wordsOfRoutine(now.input) === wordsOfRoutine(sent)) {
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
const readRest = (
  v: Record<string, unknown>
): Omit<Draft<unknown>, "input"> => {
  const sent: Sent = new Map();
  for (const pair of listOf(v.sent)) {
    const [words, clientId] = listOf(pair);
    if (typeof words === "string") {
      sent.set(words, typeof clientId === "string" ? clientId : undefined);
    }
  }
  return {
    key: nextKey(),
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

const isModel = (v: unknown): v is string | null =>
  v === null || typeof v === "string";
const readModels = ({ model, wasModel }: Record<string, unknown>) => ({
  ...(isModel(model) ? { model } : {}),
  ...(isModel(wasModel) ? { wasModel } : {}),
});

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
  const rest = readRest(v);
  const { origin } = v;
  return {
    ...rest,
    ...(isObject(origin) &&
    typeof origin.agentId === "string" &&
    typeof origin.conversationId === "string"
      ? {
          origin: originOf({
            agentId: origin.agentId,
            conversationId: origin.conversationId,
          }),
        }
      : {}),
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
  const { model, prompt, schedule, scope, wasEnabled } = draft.input;
  const { wasModel, wasSchedule } = draft.input;
  return {
    ...written(draft),
    unanswered: [...draft.unanswered],
    input: {
      agentId,
      conversationId,
      copiedFrom,
      enabled,
      id,
      model,
      name,
      prompt,
      schedule,
      scope,
      wasEnabled,
      wasModel,
      wasSchedule,
    },
  };
};

const accountOf = (you: string): string =>
  JSON.stringify([sessionScope(), you]);

const noDrafts = (): Held => ({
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
  const answers = await Promise.all(
    [...sent].map(async ([words, clientId]): Promise<[string, string][]> => {
      if (clientId === undefined) {
        return [];
      }
      try {
        const id = await callWithTimeout(ANSWER_MS, method, { clientId });
        return id === null ? [] : [[words, id]];
      } catch {
        return [];
      }
    })
  );
  return new Map(answers.flat());
};

// The page's list may come a moment after what the server says, and an edit is
// only of one that is there: the last one made.
const untilListed = async (
  form: keyof FormDrafts,
  made: Made
): Promise<void> => {
  const last = [...made.values()].at(-1);
  const isListed = (): boolean =>
    last === undefined ||
    getState()[`${form}s`].some(({ id }: { id: string }) => id === last);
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
      late: Late,
      open: (made: Made) => void
    ): void => {
      if (draft.input.id !== undefined || draft.sent.size === 0) {
        open(new Map());
        return;
      }
      held.late[form].push(late);
      void (async () => {
        const made = await madeBy(`${form}Made`, draft);
        await untilListed(form, made);
        late.open = () => {
          open(made);
        };
        openLate(form, you);
      })();
    };
    for (const one of listOf(kept.skill)) {
      const skill = readSkill(one);
      if (skill) {
        comeBack("skill", skill, { kept: one }, (made) => {
          held.skill = settledSkill(skill, made);
        });
      }
    }
    for (const one of listOf(kept.routine)) {
      const routine = readRoutine(one);
      if (routine) {
        comeBack("routine", routine, { kept: one }, (made) => {
          held.routine = settledRoutine(routine, made);
        });
      }
    }
  } catch {
    // Nothing kept, or storage is off: no window opens.
  }
}

function mine(): Held {
  restore();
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
export function useFormDraft<Form extends keyof FormDrafts>(
  form: Form
): [FormDrafts[Form], (draft: FormDrafts[Form]) => void] {
  const you = useStore((s) => s.you);
  const isUnsure = useStore((s) => isUnsureOf(form, s));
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
    return () => {
      if (held[form] === draft) {
        held[form] = null;
      }
    };
  }, [draft, form, isUnsure, you]);
  return [
    draft,
    (next) => {
      const held: FormDrafts = heldBy(you);
      if (next === null && held[form] === draft) {
        held[form] = null;
      }
      const isOpening = next !== null && !isSameWindow(next, draft);
      setDraft((now) => (isOpening || isSameWindow(now, draft) ? next : now));
    },
  ];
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
  // The one in the window first, and those that still wait for theirs.
  const kept = {
    routine: [
      ...(routine ? [writtenRoutine(routine)] : []),
      ...late.routine.map((one) => one.kept),
    ],
    skill: [
      ...(skill ? [written(skill)] : []),
      ...late.skill.map((one) => one.kept),
    ],
  };
  try {
    if (kept.routine.length + kept.skill.length === 0) {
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
