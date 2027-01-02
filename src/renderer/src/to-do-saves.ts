// What is changed in a to-do of the board (components/Board.tsx) and not saved yet. A to-do's changes go to the server
// one at a time, so that the last one made is the one that stays: the others wait their turn here, and so does what is
// being written in the open one (use-to-do-words.ts).
//
// The page may go before they are saved, also by itself, to reconnect (src/server's bridge). So all of it is also kept
// in this tab, for the account that made it, until the server answers. With each field goes what this person knows of
// it. Once the page is back, a field that still says something they know of is saved, and one that another device
// changed meanwhile stays as that device left it: they are told, and what they had written there is shown to them in
// the to-do (components/LeftWords.tsx). With the to-do itself gone, deleted there or started, it is over the columns
// (components/WentWords.tsx).
import { useMemo, useSyncExternalStore } from "react";

import { L } from "../../shared/lang";
import { TAB_TEXTS } from "../../shared/tab-texts";
import { MAX_TASK_NOTES, MAX_TASK_TITLE } from "../../shared/types";
import type { Conversation, Task, TaskInput } from "../../shared/types";
import { saveTaskOnce } from "./made-once";
import { NoAnswer } from "./rpc-errors";
import { keepsTaskTitle, onPostgres, serves } from "./served";
import { sessionScope } from "./session";
import {
  getState,
  loadTasks,
  subscribe as onStore,
  toast,
  useStore,
  windowless,
} from "./store";

const FIELDS = [
  "title",
  "notes",
  "agentId",
  "conversationId",
  "dueAt",
  "position",
] as const;
type Field = (typeof FIELDS)[number];
// The fields that a change gives a to-do, and nothing of the others.
export type Wants = Partial<Pick<Task, Field>>;
export type ToDoTexts = Pick<Wants, "notes" | "title">;

// One change, from the moment it is made until the server answers.
interface Ask {
  // Once it goes to the server, until that answers.
  done?: Promise<unknown>;
  // The answer never came: it may be saved or not, and the next list says which.
  isLost: boolean;
  readonly wants: Wants;
}
// What this person knows of each field that isn't saved: what it said when they changed it, and what they sent, which
// the server may have. Anything else there came from another device.
type Known = Partial<Record<Field, unknown[]>>;
// The open to-do that words are written in (use-to-do-words.ts). One that was left goes on until they are saved, and
// the same to-do may be open again by then.
export interface Panel {
  account: string;
  isGone: boolean;
}
interface Line {
  asks: Ask[];
  // It came back with the page, and wasn't compared with the list yet.
  isBack: boolean;
  known: Known;
  // Where `rest` is being written.
  panel?: Panel;
  // Not asked for yet: what is being written, or what came back with the page.
  rest: Wants;
  task: Task;
  // The last one that goes to the server, or went.
  turn: Promise<unknown> | undefined;
}
// What they wrote in a to-do and couldn't be saved, until they say what to do with it, and what the to-do is called.
export interface Left {
  // The to-do is no longer on the list: the words have no field to go back to.
  isGone: boolean;
  texts: ToDoTexts;
  title: string;
}
interface Held {
  account: string;
  aside: ReadonlyMap<string, Left>;
  lines: Map<string, Line>;
}

const KEY = TAB_TEXTS.toDoSaves;
const NOTHING: ToDoTexts = {};
const NO_TASKS: Task[] = [];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const fieldsOf = (wants: Wants): Field[] =>
  FIELDS.filter((field) => wants[field] !== undefined);
const only = (wants: Wants, keeps: (field: Field) => boolean): Wants => {
  const left = { ...wants };
  for (const field of FIELDS) {
    if (!keeps(field)) {
      Reflect.deleteProperty(left, field);
    }
  }
  return left;
};
const isText = (field: Field): boolean =>
  field === "notes" || field === "title";
const textsOf = (wants: Wants): ToDoTexts => only(wants, isText);

// As the server keeps it (cleanText in src/core/postgres/tasks.ts), to know a value when it comes back. An empty field
// comes back without one.
const asKept = (field: Field, value: unknown): unknown => {
  if (typeof value !== "string") {
    return value === undefined || value === null || value === 0 ? "" : value;
  }
  const text = value
    // oxlint-disable-next-line no-control-regex -- what the server takes out
    .replaceAll(/[\u0000-\u0009\u000B-\u001F\u007F]/gu, "")
    .trim();
  return field === "title"
    ? text.replaceAll(/\s+/gu, " ").slice(0, MAX_TASK_TITLE)
    : text.slice(0, MAX_TASK_NOTES);
};
const same = (field: Field, a: unknown, b: unknown): boolean =>
  asKept(field, a) === asKept(field, b);

// Whether a to-do may go to this conversation: a channel (not between two people, not set aside) its agent is in.
export const takesTask = (
  c: Conversation | undefined,
  agentId: string | undefined
): c is Conversation =>
  c?.kind === "channel" &&
  c.pair !== true &&
  c.archived !== true &&
  (agentId === undefined || agentId === "" || c.members.includes(agentId));

// What a to-do is saved with: only what they change, for the rest to stay as another device left it. An older server asks
// for the title every time, so there the one it has by then goes along. A new agent that isn't in its channel takes it
// to their DM, unless this person had lost the channel already.
const inputOf = (now: Task, wants: Wants): TaskInput => {
  const along = keepsTaskTitle() ? {} : { title: now.title };
  const to = { id: now.id, ...along, ...wants };
  const place = wants.conversationId ?? now.conversationId;
  if (wants.agentId === undefined || place === undefined || place === "") {
    return to;
  }
  const channel = getState().conversations.find((c) => c.id === place);
  const before = wants.conversationId === undefined ? now.agentId : undefined;
  const wasLost = onPostgres() && !takesTask(channel, before);
  return wasLost || takesTask(channel, wants.agentId)
    ? to
    : { ...to, conversationId: "" };
};

// ---------- the to-dos, as they are by now ----------

// One saved from here is as the server answered it at once: the list on screen doesn't say so until it comes back. On an
// older server, which gets the title along (inputOf), the next save would put the old one over the new.
interface Answers {
  list: Task[] | null;
  tasks: Map<string, Task>;
}
let answers: Answers = { list: null, tasks: new Map() };
const listeners = new Set<() => void>();
const listen = (heard: () => void): (() => void) => {
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
};
const changed = (): void => {
  for (const heard of listeners) {
    heard();
  }
};
// Only over the list that was here when they came: a newer one knows better, also what another device wrote.
const withAnswers = (list: Task[] | null, known: Answers): Task[] =>
  list && list === known.list
    ? list.map((t) => known.tasks.get(t.id) ?? t)
    : (list ?? NO_TASKS);
const answered = (task: Task): void => {
  const { tasks: list } = getState();
  const before = answers.list === list ? answers.tasks : [];
  answers = { list, tasks: new Map([...before, [task.id, task]]) };
  changed();
};

export const useToDos = (): Task[] => {
  const list = useStore((s) => s.tasks);
  const known = useSyncExternalStore(
    listen,
    () => answers,
    () => answers
  );
  return useMemo(() => withAnswers(list, known), [known, list]);
};

// One that is gone stays as it was: the server says so when asked for it.
export const latestToDo = (t: Task): Task =>
  withAnswers(getState().tasks, answers).find(({ id }) => id === t.id) ?? t;

// ---------- what isn't saved, kept in the tab ----------

let mine: Held = { account: "", aside: new Map(), lines: new Map() };
// Until this page goes, which is a moment after it hears that this device was signed out. Signing in again opens
// another page, which starts without this.
let signedOut = false;

const wantsOf = ({ asks, rest }: Line): Wants => {
  const all: Wants = {};
  for (const { wants } of asks) {
    Object.assign(all, wants);
  }
  return { ...all, ...rest };
};

// The browser asks before the tab closes with something still to be saved. In the app's own window that would only stop
// it from closing, without a word.
const askFirst = (event: Event): void => {
  event.preventDefault();
};
let isAsking = false;
// The page starts over by itself, and what it keeps comes back with it: nothing to ask.
let isStartingOver = false;
const askBeforeClosing = (waits: boolean): void => {
  const asks =
    waits && !isStartingOver && windowless() && !("tucanoDesktop" in window);
  if (asks === isAsking) {
    return;
  }
  isAsking = asks;
  if (asks) {
    window.addEventListener("beforeunload", askFirst);
  } else {
    window.removeEventListener("beforeunload", askFirst);
  }
};
const startsOver = (): void => {
  isStartingOver = true;
  askBeforeClosing(false);
};

const emptyTab = (): void => {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
};
// At every change, since the page may go at any moment.
const store = (): void => {
  const { account, aside, lines } = mine;
  const unsaved: Record<string, unknown> = {};
  let waits = aside.size > 0;
  for (const [id, line] of lines) {
    const wants = wantsOf(line);
    if (fieldsOf(wants).length === 0) {
      lines.delete(id);
    } else {
      for (const field of FIELDS) {
        if (wants[field] === undefined) {
          Reflect.deleteProperty(line.known, field);
        }
      }
      const { title } = latestToDo(line.task);
      unsaved[id] = { known: line.known, title, wants };
      waits ||=
        fieldsOf(line.rest).length > 0 || line.asks.some((a) => !a.isLost);
    }
  }
  askBeforeClosing(waits && !signedOut);
  if (signedOut || getState().you === "") {
    return;
  }
  try {
    if (lines.size === 0 && aside.size === 0) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({ account, aside: Object.fromEntries(aside), unsaved })
      );
    }
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload. What it has is from before, and half a text
    // would be saved then as if it were all of it.
    emptyTab();
  }
};

// An earlier version of the page may have written what this one reads.
const readWants = (v: unknown): Wants => {
  if (!isObject(v)) {
    return NOTHING;
  }
  const { agentId, conversationId, dueAt, notes, position, title } = v;
  return {
    ...(typeof agentId === "string" ? { agentId } : {}),
    ...(typeof conversationId === "string" ? { conversationId } : {}),
    ...(typeof dueAt === "number" ? { dueAt } : {}),
    ...(typeof notes === "string" ? { notes } : {}),
    ...(typeof position === "number" ? { position } : {}),
    ...(typeof title === "string" ? { title } : {}),
  };
};
const readLeft = (v: unknown): Left => {
  const { isGone, texts, title } = isObject(v) ? v : {};
  return {
    isGone: isGone === true,
    texts: textsOf(readWants(texts)),
    title: typeof title === "string" ? title : "",
  };
};
const readKnown = (v: unknown): Known => {
  const known: Known = {};
  for (const field of FIELDS) {
    const values: unknown = isObject(v) ? v[field] : undefined;
    if (Array.isArray(values)) {
      known[field] = values;
    }
  }
  return known;
};
const readLine = (id: string, v: unknown): Line => {
  const { known, title, wants } = isObject(v) ? v : {};
  return {
    asks: [],
    isBack: true,
    known: readKnown(known),
    rest: readWants(wants),
    task: {
      createdAt: 0,
      id,
      owner: "",
      position: 0,
      title: typeof title === "string" ? title : "",
    },
    turn: undefined,
  };
};
// Someone else's goes unread.
const readTab = (account: string): Held => {
  const none = { account, aside: new Map(), lines: new Map() };
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (!isObject(kept) || kept.account !== account) {
      return none;
    }
    const aside = isObject(kept.aside) ? Object.entries(kept.aside) : [];
    const unsaved = isObject(kept.unsaved) ? Object.entries(kept.unsaved) : [];
    return {
      account,
      aside: new Map(aside.map(([id, v]) => [id, readLeft(v)])),
      lines: new Map(unsaved.map(([id, v]) => [id, readLine(id, v)])),
    };
  } catch {
    return none;
  }
};

// Of the account this page has now: a window may go to another one.
const held = (): Held => {
  const { you } = getState();
  const account = JSON.stringify([sessionScope(), you]);
  if (mine.account !== account) {
    const none = { account, aside: new Map(), lines: new Map() };
    mine = you === "" || signedOut ? none : readTab(account);
    store();
  }
  return mine;
};
// Whether what goes on after a wait is still for this page to say: not once the account was left.
const isHeld = (line: Line): boolean =>
  !signedOut && held().lines.get(line.task.id) === line;

const lineOf = (t: Task): Line => {
  const { lines } = held();
  const line = lines.get(t.id) ?? {
    asks: [],
    isBack: false,
    known: {},
    rest: {},
    task: t,
    turn: undefined,
  };
  lines.set(t.id, line);
  return line;
};
const know = (line: Line, field: Field, value: unknown): void => {
  const known = line.known[field] ?? [];
  if (!known.some((v) => same(field, v, value))) {
    line.known[field] = [...known, value ?? null];
  }
};

// Words that the to-do says already have nothing left to save, unless others are still on their way to it.
const dropSaid = (line: Line, now: Task): void => {
  const { asks, rest } = line;
  line.rest = only(
    rest,
    (field) =>
      asks.some(({ wants }) => wants[field] !== undefined) ||
      !same(field, rest[field], now[field])
  );
};

// ---------- saving ----------

// Kept from the moment it is made, also while it waits for what is written in the to-do to be saved first. What the
// person knows of a text is what it said before they wrote (keepToDoWords): it may say another thing by now, and only
// the field's own words be on screen.
export const wantToDo = (t: Task, wants: Wants): Ask => {
  const line = lineOf(t);
  const now = latestToDo(t);
  for (const field of fieldsOf(wants)) {
    if (!isText(field)) {
      know(line, field, now[field]);
    }
  }
  // What was sent before with no answer gives way to this, also once this one is refused.
  line.asks = line.asks
    .map((a) =>
      a.isLost
        ? { ...a, wants: only(a.wants, (field) => wants[field] === undefined) }
        : a
    )
    .filter((a) => fieldsOf(a.wants).length > 0);
  const ask = { isLost: false, wants };
  line.asks.push(ask);
  store();
  return ask;
};

// It won't be asked for, since what goes before it couldn't be saved. With that one's answer lost, the page may be about
// to start over, and this one waits for the list too.
export const dropToDo = (t: Task, ask: Ask): void => {
  const line = held().lines.get(t.id);
  if (!line) {
    return;
  }
  if (line.asks.some(({ isLost }) => isLost)) {
    ask.isLost = true;
  } else {
    line.asks = line.asks.filter((a) => a !== ask);
  }
  store();
};

const sendNow = async (
  t: Task,
  line: Line,
  ask: Ask
): Promise<Task | undefined> => {
  if (!isHeld(line)) {
    return undefined;
  }
  const to = inputOf(latestToDo(t), ask.wants);
  // The title that only goes along (inputOf) may be another device's, which this person hasn't seen under what they write.
  const theirs = fieldsOf(to).filter(
    (field) => field !== "title" || ask.wants.title !== undefined
  );
  const waiting = wantsOf(line);
  for (const field of theirs) {
    if (waiting[field] !== undefined) {
      know(line, field, to[field]);
    }
  }
  store();
  try {
    const kept = await saveTaskOnce(to);
    if (!isHeld(line)) {
      return undefined;
    }
    answered(kept);
    for (const field of theirs) {
      if (line.known[field]) {
        line.known[field] = [kept[field] ?? null];
      }
    }
    // The answer also says what became of the ones before it.
    line.asks = line.asks.filter((a) => a !== ask && !a.isLost);
    store();
    return kept;
  } catch (error) {
    if (!isHeld(line)) {
      return undefined;
    }
    if (error instanceof NoAnswer) {
      ask.isLost = true;
      void loadTasks();
    } else {
      line.asks = line.asks.filter((a) => a !== ask);
      dropSaid(line, latestToDo(t));
    }
    store();
    throw error;
  }
};

// One goes at a time: two sent together may get there in any order, with the older one staying. Each is made when its
// turn comes, with what the to-do has by then of what goes along (inputOf): the one before may have changed it, and so
// may another device. It rejects as the call does, and has no answer once the account was left.
export const saveToDo = async (
  t: Task,
  ask: Ask
): Promise<Task | undefined> => {
  const line = held().lines.get(t.id);
  if (!line) {
    return undefined;
  }
  const before = line.turn;
  const turn = (async () => {
    await Promise.allSettled([before]);
    return await sendNow(t, line, ask);
  })();
  line.turn = turn;
  ask.done = turn;
  return await turn;
};

// For a to-do to start with all that was asked of it, once what is on its way was answered: whether all was saved. It
// may be on its way since before the board was open, or the page.
export const isToDoSaved = async (t: Task): Promise<boolean> => {
  const asks = held().lines.get(t.id)?.asks ?? [];
  const going = asks.flatMap(({ done, isLost }) =>
    done && !isLost ? [done] : []
  );
  if (going.length === 0) {
    // A save without an answer still needs a fresh list before starting.
    return !asks.some(({ isLost }) => isLost);
  }
  const came = await Promise.allSettled(going);
  return (
    came.every(({ status }) => status === "fulfilled") && (await isToDoSaved(t))
  );
};

// The words of a to-do that were sent and never answered: the server may have them or not, until a list says so.
export const lostWords = (t: Task): ToDoTexts => {
  const all: Wants = {};
  for (const { isLost, wants } of held().lines.get(t.id)?.asks ?? []) {
    if (isLost) {
      Object.assign(all, textsOf(wants));
    }
  }
  return all;
};
// Whether what a text of the to-do says now is what this person knows of it, and not what another device wrote.
export const isKnownText = (t: Task, field: Field, text: string): boolean =>
  held()
    .lines.get(t.id)
    ?.known[field]?.some((v) => same(field, v, text)) === true;

// What is written in the open to-do and not saved, at every letter. `over` is what each field said before. What was
// written since in the same to-do, open again, isn't for the one that was left to change.
export const keepToDoWords = (
  t: Task,
  words: ToDoTexts,
  over: Wants,
  panel: Panel
): void => {
  const { account, lines } = held();
  const before = lines.get(t.id);
  const isNone = fieldsOf(words).length === 0;
  const isOthers = before?.panel !== undefined && before.panel !== panel;
  if ((isNone && !before) || (isOthers && (isNone || panel.isGone))) {
    return;
  }
  const line = lineOf(t);
  for (const field of fieldsOf(words)) {
    know(line, field, over[field]);
  }
  panel.account = account;
  line.panel = panel;
  line.rest = words;
  store();
};

// A toast goes by itself after a moment, and the page starts over also out of sight: it is said once someone is there,
// unless the account was left by then.
const tell = (text: string): void => {
  if (document.visibilityState !== "hidden") {
    toast(text);
    return;
  }
  const { account } = held();
  const said = new AbortController();
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState !== "hidden") {
        said.abort();
        if (!signedOut && held().account === account) {
          toast(text);
        }
      }
    },
    { signal: said.signal }
  );
};

// ---------- what couldn't be saved, for the person to say ----------

const setAside = (
  id: string,
  texts: ToDoTexts,
  title = "",
  isGone = false
): void => {
  const aside = new Map(held().aside);
  if (fieldsOf(texts).length === 0) {
    aside.delete(id);
  } else {
    aside.set(id, { isGone, texts, title });
  }
  mine.aside = aside;
  store();
  changed();
};
export const dropLeftWords = (id: string): void => {
  const { aside, lines } = held();
  const line = lines.get(id);
  // Of one that is gone, nothing waits for a list to say whether it got there.
  if (line && aside.get(id)?.isGone === true) {
    line.asks = line.asks.filter((ask) => !ask.isLost);
  }
  setAside(id, NOTHING);
};
// The to-dos that they delete here, and the ones that they did: nothing of those is left to say.
const deleting = new Set<string>();
const deleted = new Set<string>();
const isTheirDoing = (id: string): boolean =>
  deleting.has(id) || deleted.has(id);
// Also while there is no list to say otherwise.
const isOnList = (id: string): boolean =>
  getState().tasks?.some((task) => task.id === id) !== false;
// The board shows them by itself. On any other screen it is said once where they are.
const sayGone = (title: string): void => {
  const { view } = getState();
  if (view?.kind !== "board" || view.team !== undefined) {
    tell(L("ui.board.wordsOnBoard", { title }));
  }
};
const addAside = ({ id, title }: Task, texts: ToDoTexts): void => {
  const before = held().aside.get(id);
  // Deleted or started on another device.
  const isGone = !isOnList(id) && !isTheirDoing(id);
  setAside(id, { ...before?.texts, ...texts }, title, isGone);
  if (isGone && before?.isGone !== true) {
    sayGone(title);
  }
};
const isTheirs = (panel: Panel): boolean =>
  !signedOut && panel.account === held().account;
// Out of the to-do with words in it that couldn't be saved: there is no field left to show them.
export const leaveWords = (t: Task, words: ToDoTexts, panel: Panel): void => {
  if (isTheirs(panel) && !deleted.has(t.id)) {
    if (fieldsOf(words).length > 0) {
      addAside(latestToDo(t), words);
    }
    keepToDoWords(t, NOTHING, NOTHING, panel);
  }
};
export const hasLeftWords = (id: string): boolean => held().aside.has(id);
export const useLeftWords = (): ReadonlyMap<string, Left> =>
  useSyncExternalStore(
    listen,
    () => mine.aside,
    () => mine.aside
  );

const forgetToDo = (id: string): void => {
  deleted.add(id);
  deleting.delete(id);
  held().lines.delete(id);
  dropLeftWords(id);
};
// The answer was lost: the next list says whether the to-do went, which is their doing too.
const learnDeleted = async (id: string): Promise<void> => {
  await loadTasks();
  if (isOnList(id)) {
    deleting.delete(id);
  } else {
    forgetToDo(id);
  }
};
// They delete a to-do, with all that is left to save of it. If it can't be, that stays as it was.
export const removeToDo = async (
  id: string,
  remove: () => Promise<unknown>
): Promise<void> => {
  deleting.add(id);
  try {
    await remove();
  } catch (error) {
    if (error instanceof NoAnswer) {
      void learnDeleted(id);
    } else {
      deleting.delete(id);
    }
    throw error;
  }
  forgetToDo(id);
};

// ---------- once the page is back ----------

const sendAgain = async (now: Task, ask: Ask): Promise<void> => {
  try {
    await saveToDo(now, ask);
  } catch (error) {
    const why = error instanceof Error ? error.message : "";
    tell(`“${now.title}”: ${why || L("ui.board.couldntSaveTheTask")}`);
    addAside(now, textsOf(ask.wants));
  }
};

// What goes in one save, for a refusal of one thing to take no other along. An agent and the channel picked for it go
// together. The DM picked for it goes by itself, as the server asks (docs/postgres-tasks.md).
const savesOf = (wants: Wants): Wants[] => {
  const place: Field[][] =
    wants.conversationId === ""
      ? [["agentId"], ["conversationId"]]
      : [["agentId", "conversationId"]];
  return [["title", "notes"], ...place, ["dueAt"], ["position"]]
    .map((group) => only(wants, (field) => group.some((g) => g === field)))
    .filter((save) => fieldsOf(save).length > 0);
};

const compare = async (line: Line, list: Task[]): Promise<void> => {
  const { known, rest, task } = line;
  const now = list.find(({ id }) => id === task.id);
  if (!now) {
    held().lines.delete(task.id);
    const texts = textsOf(rest);
    if (fieldsOf(texts).length > 0 || hasLeftWords(task.id)) {
      addAside(task, texts);
    } else {
      store();
      tell(L("ui.board.gone", { title: task.title }));
    }
    return;
  }
  const missing = only(rest, (field) => !same(field, now[field], rest[field]));
  const isKnown = (field: Field): boolean =>
    known[field]?.some((v) => same(field, v, now[field])) === true;
  const newer = only(missing, (field) => !isKnown(field));
  const again = only(missing, isKnown);
  // Nothing to say what to do with while it is being saved.
  const left: Wants = held().aside.get(task.id)?.texts ?? NOTHING;
  const isGoing = (field: Field): boolean =>
    again[field] !== undefined && same(field, left[field], again[field]);
  const asks = savesOf(again).map((wants) => ({
    isLost: false,
    wants,
  }));
  line.asks = asks;
  line.isBack = false;
  line.rest = {};
  line.task = now;
  if (fieldsOf(newer).length > 0) {
    tell(L("ui.board.changedElsewhere", { title: now.title }));
  }
  setAside(
    now.id,
    { ...only(left, (field) => !isGoing(field)), ...textsOf(newer) },
    now.title
  );
  await Promise.all(
    asks.map(async (ask) => {
      await sendAgain(now, ask);
    })
  );
};

// Every list says what became of the changes with no answer, whether what couldn't be saved still matters, and, the
// first time, what to do with what came back with the page.
let seen: Task[] | null = null;
const listCame = (): void => {
  const { tasks: list } = getState();
  // The page that is about to start over leaves all of this to the next one, whose list is newer.
  if (list === seen || signedOut || isStartingOver) {
    return;
  }
  seen = list;
  if (!list) {
    return;
  }
  const { aside, lines } = held();
  for (const line of lines.values()) {
    line.asks = line.asks.filter((ask) => !ask.isLost);
    const now = list.find(({ id }) => id === line.task.id);
    if (now && !line.isBack) {
      dropSaid(line, now);
    }
  }
  for (const [id, left] of aside) {
    const texts: Wants = left.texts;
    const now = list.find((t) => t.id === id);
    if (now) {
      const stays = (field: Field): boolean =>
        !same(field, texts[field], now[field]);
      setAside(id, only(texts, stays), now.title);
    } else if (isTheirDoing(id)) {
      setAside(id, NOTHING);
    } else if (!left.isGone && lines.get(id)?.isBack !== true) {
      // With more of it that came back with the page, that goes along (compare).
      setAside(id, texts, left.title, true);
      sayGone(left.title);
    }
  }
  store();
  for (const line of lines.values()) {
    if (line.isBack) {
      void compare(line, list);
    }
  }
};

// What the last page left, once this one knows who it is (App.tsx).
let isListening = false;
export const restoreToDoSaves = (): void => {
  if (getState().you === "" || !serves("saveTask", "tasks")) {
    return;
  }
  if (!isListening) {
    isListening = true;
    window.addEventListener("tucano:reloading", startsOver);
    onStore(listCame);
  }
  const { aside, lines } = held();
  changed();
  if (aside.size > 0 || lines.size > 0) {
    void loadTasks();
  }
};

// This device was signed out: nothing they changed stays in it, and nothing more is sent.
export const forgetToDoSaves = (): void => {
  signedOut = true;
  mine = { ...mine, aside: new Map(), lines: new Map() };
  askBeforeClosing(false);
  changed();
  emptyTab();
};
