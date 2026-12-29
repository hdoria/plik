// What an agent does on the desktop (docs/adr/0021): it reads what the windows
// have (look.ts) and uses what it read, with the hands a person has. Before each
// act the desktop is read again, and what isn't as the agent read it isn't
// touched. Every act is answered with what is there after it.
import { isRecord, isTurn } from "../protocol.ts";
import { askingOf, stepsOf } from "./acts.ts";
import type { Act, Step } from "./acts.ts";
import type { Opened, Seen } from "./eyes.ts";
import type { FolderSaid } from "./files-said.ts";
import { spotOf, titledOf } from "./look.ts";
import type { Item, Kind, Look, Spot, Titled } from "./look.ts";
import { isFileName, isStart, STARTS, wordsFor } from "./opens.ts";
import { SIZE } from "./picture.ts";
import { focusOf, isNear, isSameItem, sameIn } from "./sight.ts";
import type { Under } from "./windows.ts";

// These and no others: one letter at a time would be a way around what `type`
// refuses.
export const AGENT_KEYS: readonly string[] = [
  ..."arrowdown arrowleft arrowright arrowup backspace delete end enter escape f2 f10 home pagedown pageup space tab".split(
    " "
  ),
  ..."shift+arrowdown shift+arrowleft shift+arrowright shift+arrowup shift+end shift+home shift+tab".split(
    " "
  ),
  ..."ctrl+arrowdown ctrl+arrowleft ctrl+arrowright ctrl+arrowup ctrl+end ctrl+home ctrl+pagedown ctrl+pageup".split(
    " "
  ),
  ..."ctrl+a ctrl+b ctrl+c ctrl+f ctrl+h ctrl+i ctrl+n ctrl+o ctrl+s ctrl+u ctrl+v ctrl+w ctrl+x ctrl+y ctrl+z".split(
    " "
  ),
  ..."ctrl+shift+arrowdown ctrl+shift+arrowleft ctrl+shift+arrowright ctrl+shift+arrowup ctrl+shift+end ctrl+shift+home ctrl+shift+s".split(
    " "
  ),
];

export type AgentAsk =
  | { do: "files" }
  | { do: "look" }
  // Another of the windows, put in front.
  | { do: "front"; window: Titled }
  | { do: "open"; words: readonly string[]; file?: string }
  // On something that was read, in the window that was in front.
  | {
      act: Extract<Act, { do: "click" | "scroll" }>;
      do: "point";
      item: Spot;
      of: Titled;
    }
  // To what is typed in, which has to be the same as when it was read.
  | {
      act: Extract<Act, { do: "key" | "type" }>;
      do: "press";
      item: Spot | undefined;
      of: Titled;
    };

// Why nothing was done, or that it was.
export type Did =
  // What was read isn't there as it was.
  | "changed"
  // Nothing that is typed in, or nobody can tell what.
  | "focus"
  // It takes one line, and this has more.
  | "lines"
  // No such file, or no program for it.
  | "missing"
  // A password: a person writes those.
  | "secret"
  | "yes";

export type Answer =
  | { did: Did; look: Look }
  | { did: "yes"; files: FolderSaid };

export interface Body {
  files: () => Promise<FolderSaid>;
  // Once what is in front has done what it had to, or `ms` went by.
  rest: (ms: number) => Promise<void>;
  see: () => Promise<Seen>;
  // Whether all of it was done.
  does: (steps: readonly Step[]) => Promise<boolean>;
  starts: (words: readonly string[]) => void;
  under: (x: number, y: number) => Promise<Under | undefined>;
  wait: (ms: number) => Promise<void>;
  windows: () => Promise<Opened[]>;
}

export const AGENT_MS = {
  look: 200,
  // For the window of what was started.
  opens: 15_000,
  // For what an act began.
  rest: 1500,
  // For a program that just came.
  starts: 5000,
} as const;

const pressOf = (v: Record<string, unknown>): Act | undefined => {
  if (v.do === "type") {
    return askingOf({ do: "type", text: v.text, turn: 1 })?.act;
  }
  if (typeof v.key !== "string" || !AGENT_KEYS.includes(v.key)) {
    return undefined;
  }
  const held = v.key.split("+");
  const key = held.pop();
  return askingOf({ do: "key", key, turn: 1, with: held })?.act;
};

const middle = ({ at }: Spot): { x: number; y: number } => ({
  x: Math.floor(at.x + at.width / 2),
  y: Math.floor(at.y + at.height / 2),
});

const pointOf = (v: Record<string, unknown>, item: Spot): Act | undefined => {
  const { x, y } = middle(item);
  const { button, do: does, down, times } = v;
  return askingOf({
    ...(does === "click" ? { button, times } : { down }),
    do: does,
    turn: 1,
    x: x / SIZE.width,
    y: y / SIZE.height,
  })?.act;
};

const openOf = ({
  file,
  program,
}: Record<string, unknown>): AgentAsk | undefined => {
  if (isStart(program) && file === undefined) {
    return { do: "open", words: STARTS[program] };
  }
  return isFileName(file) && program === undefined
    ? { do: "open", file, words: wordsFor(file) ?? [] }
    : undefined;
};

const askOf = (v: Record<string, unknown>): AgentAsk | undefined => {
  if (v.do === "look") {
    return { do: v.do };
  }
  if (v.do === "files") {
    return { do: v.do };
  }
  if (v.do === "open") {
    return openOf(v);
  }
  const window = titledOf(v.window);
  if (window === undefined) {
    return undefined;
  }
  if (v.do === "front") {
    return { do: v.do, window };
  }
  const item = spotOf(v.item);
  if (v.item !== undefined && item === undefined) {
    return undefined;
  }
  if (v.do === "key" || v.do === "type") {
    const act = pressOf(v);
    return act?.do === "key" || act?.do === "type"
      ? { act, do: "press", item, of: window }
      : undefined;
  }
  const act = item && pointOf(v, item);
  return item !== undefined && (act?.do === "click" || act?.do === "scroll")
    ? { act, do: "point", item, of: window }
    : undefined;
};

// Undefined: not something an agent may ask.
export const agentAsk = (
  v: unknown
): { ask: AgentAsk; turn: number } | undefined => {
  const ask = isRecord(v) ? askOf(v) : undefined;
  return ask !== undefined && isRecord(v) && isTurn(v.turn)
    ? { ask, turn: v.turn }
    : undefined;
};

// What is used by key and not only pressed. A button that was just used still
// says the keyboard is in it, when it is in something else by now.
const USED_BY_KEY: ReadonlySet<Kind> = new Set<Kind>([
  "cell",
  "document",
  "list item",
  "paragraph",
  "table",
]);
const isSure = (focus: Item | undefined): boolean =>
  focus !== undefined &&
  (focus.over || focus.is.includes("writable") || USED_BY_KEY.has(focus.kind));

// Undefined: any key may be pressed there.
const whyNoKey = (
  { look, secret }: Seen,
  focus: Item | undefined,
  item: Spot | undefined
): Did | undefined => {
  const isSaid = look.items.some(({ is }) => is.includes("focused"));
  if (secret === "focused" || (secret === "there" && !isSaid)) {
    return "secret";
  }
  // What was left out may be a password with the keyboard in it.
  if (!look.whole && !isSure(focus)) {
    return "focus";
  }
  const isOther =
    item !== undefined && (focus === undefined || !isSameItem(focus, item));
  return isOther ? "changed" : undefined;
};

// Undefined: this text may be written there.
const whyNoText = (
  { items }: Look,
  focus: Item | undefined,
  text: string
): Did | undefined => {
  if (focus?.is.includes("writable") !== true) {
    return "focus";
  }
  // A menu or a list that is open takes the letters.
  if (!focus.over && items.some(({ over }) => over)) {
    return "focus";
  }
  const isLong =
    focus.is.includes("lines") ||
    focus.kind === "document" ||
    focus.kind === "table";
  return isLong || !/[\n\t]/u.test(text) ? undefined : "lines";
};

const whyNot = (
  seen: Seen,
  { act, item, of }: Extract<AgentAsk, { do: "press" }>
): Did | undefined => {
  const { look } = seen;
  if (look.front?.program !== of.program || look.front.title !== of.title) {
    return "changed";
  }
  const focus = focusOf(look);
  return (
    whyNoKey(seen, focus, item) ??
    (act.do === "type" ? whyNoText(look, focus, act.text) : undefined)
  );
};

export class Agent {
  private readonly body: Body;
  private readonly goes: () => boolean;

  constructor(body: Body, goes: () => boolean) {
    this.body = body;
    this.goes = goes;
  }

  // Undefined: the turn was over before it was done.
  async do(ask: AgentAsk): Promise<Answer | undefined> {
    if (!this.goes()) {
      return undefined;
    }
    if (ask.do === "files") {
      const files = await this.body.files();
      return this.goes() ? { did: "yes", files } : undefined;
    }
    const did = await this.act(ask);
    if (!this.goes()) {
      return undefined;
    }
    const { look } = await this.body.see();
    return this.goes() ? { did, look } : undefined;
  }

  private async act(ask: Exclude<AgentAsk, { do: "files" }>): Promise<Did> {
    if (ask.do === "look") {
      return "yes";
    }
    if (ask.do === "open") {
      return await this.open(ask);
    }
    const did =
      ask.do === "front"
        ? await this.front(ask.window)
        : await (ask.do === "point" ? this.point(ask) : this.press(ask));
    if (did === "yes") {
      await this.body.rest(AGENT_MS.rest);
    }
    return did;
  }

  private async does(...steps: Step[]): Promise<Did> {
    return (await this.body.does(steps)) ? "yes" : "changed";
  }

  private async press(ask: Extract<AgentAsk, { do: "press" }>): Promise<Did> {
    const seen = await this.body.see();
    return whyNot(seen, ask) ?? (await this.does(...stepsOf(ask.act)));
  }

  // The pointer goes there first, and what is under it by then is what counts.
  private async point({
    act,
    item,
    of,
  }: Extract<AgentAsk, { do: "point" }>): Promise<Did> {
    const { at, look, over, pid } = await this.body.see();
    const there = sameIn(look, item, of);
    if (there === undefined) {
      return "changed";
    }
    const { x, y } = middle(there);
    const place = { x: x / SIZE.width, y: y / SIZE.height };
    const isThere = await this.does(...stepsOf({ do: "move", ...place }));
    // Whoever takes over waits for one thing here, never for two.
    if (isThere !== "yes" || !this.goes()) {
      return "changed";
    }
    const under = await this.body.under(x, y);
    return under !== undefined &&
      under.pid === (there.over ? over : pid) &&
      under.isLoose === there.over &&
      (there.over || (at !== undefined && isNear({ at: under.at }, { at })))
      ? await this.does(...stepsOf({ ...act, ...place }))
      : "changed";
  }

  private async front({ program, title }: Titled): Promise<Did> {
    const all = await this.body.windows();
    const one = all.find(
      (other) => other.program === program && other.title === title
    );
    return one === undefined
      ? "changed"
      : await this.does(`windowactivate ${one.id}`);
  }

  private async open({
    file,
    words,
  }: Extract<AgentAsk, { do: "open" }>): Promise<Did> {
    if (file !== undefined) {
      const { files } = await this.body.files();
      const isThere = files.some(
        ({ isFolder, name }) => name === file && !isFolder
      );
      if (!isThere || words.length === 0) {
        return "missing";
      }
    }
    if (!this.goes()) {
      return "changed";
    }
    const ids = async (): Promise<number[]> => {
      const all = await this.body.windows();
      return all.map(({ id }) => id);
    };
    const before = new Set(await ids());
    if (!this.goes()) {
      return "changed";
    }
    this.body.starts(words);
    for (let ms = 0; ms < AGENT_MS.opens && this.goes(); ms += AGENT_MS.look) {
      // oxlint-disable no-await-in-loop -- one look after the other
      await this.body.wait(AGENT_MS.look);
      const now = await ids();
      // oxlint-enable no-await-in-loop
      if (now.some((id) => !before.has(id))) {
        break;
      }
    }
    await this.body.rest(AGENT_MS.starts);
    return "yes";
  }
}
