// A routine's run that found nothing new ends without a message
// (docs/postgres-routines.md, "A run with nothing new"). Its reply is done with
// no answer, which is what this reads back: nothing else is kept of it.
import { SERVICE_TOOLS } from "../../shared/agent-service-tools";
import { displayKey } from "../../shared/docs";
import { L } from "../../shared/lang";
import { isNoNews, noNewsPhrase } from "../../shared/routine-news";
import { isRecord } from "../ai/service";
import type { KnowledgeRead } from "./agent-knowledge";
import { asksService } from "./reply-lookups";
import type { Ask, Lookup, Round } from "./reply-lookups";
import type { Went } from "./reply-work";
import type { OutOfReach } from "./routine-reach";

// SQL over a row of `agent_replies` that answers a routine's request. A run
// that failed left its note, and one that was ended isn't done. An answer keeps
// its row, even once it left the conversation, so it is never taken for this.
export const quietRun = (reply: string): string =>
  `(${reply}.status = 'done' AND ${reply}.answer_id IS NULL)`;

// What the run is told: the phrase in the server's language, and the rest in
// English, as everything else an agent is told by it.
export const quietRule = (): string =>
  `${L("core.runs.ifTheresNothingNewToReport", { noNewsPhrase: noNewsPhrase() })}\nA lookup that failed, found no such page or file, or came back cut or truncated is not nothing new: say then what you could not check.`;

// And in a round where something it was given is out of its reach. Never which:
// not everyone who reads the answer may know what the agent was given.
export const reachRule = (out: OutOfReach): string =>
  `\nDon't answer only "${noNewsPhrase()}" this time. ${
    out === "all"
      ? "This run can look nothing up until someone who manages the routine reviews and saves it. If the request needs a source, say that it could not be checked, and that the routine needs a review."
      : "One of the sources you were given can't be checked in this run. Whatever else you find, say that a source could not be checked."
  } Don't name it, even if your instructions do.`;

// The lookups that a run asked for and never got. Each says how far it got:
// the kind, the service, its tool, what it asked that one.
interface AmbiguousFolder {
  ids: ReadonlySet<string>;
  query: string | null;
}
export type Missed = Map<string, readonly string[] | AmbiguousFolder>;

// What it was given and never offered counts as one that nothing makes up for,
// also when it comes back before the run ends.
export function noteReach(missed: Missed, out: OutOfReach): void {
  missed.set(out, ["out of reach"]);
}

// How much of a lookup was right when it was turned down for how it was asked.
const SLIPS: Readonly<Record<string, number>> = {
  invalid_arguments: 3,
  not_available: 1,
  not_read_only: 2,
  number_too_large: 3,
  unknown_service: 1,
  unknown_tool: 2,
};

type Sought = Pick<Lookup, "ask" | "tool" | "wanted">;

const kindOf = (tool: string): string =>
  Object.hasOwn(SERVICE_TOOLS, tool) ? "service" : tool;

function pathOf({ ask: made, tool, wanted }: Sought): string[] {
  const ask: Ask | undefined = made ?? wanted;
  if (ask === undefined) {
    return tool === undefined ? [] : [kindOf(tool)];
  }
  if (ask.name === "docs_read") {
    return [ask.name, "exact", ask.document];
  }
  if (!asksService(ask)) {
    return [ask.name, JSON.stringify(ask)];
  }
  const service = [kindOf(ask.name), ask.service.toLowerCase()];
  return ask.name === "service_tools"
    ? service
    : [...service, ask.tool, JSON.stringify(ask.arguments)];
}

// Where a lookup fell short, or nothing when it came back with all it asked.
function shortOf(sought: Sought, told: unknown): string[] | undefined {
  if (typeof told !== "object" || told === null) {
    return pathOf(sought);
  }
  if ("error" in told) {
    return pathOf(sought).slice(0, SLIPS[String(told.error)]);
  }
  if (
    sought.ask?.name === "docs_read" &&
    "ambiguous" in told &&
    told.ambiguous === true
  ) {
    return [sought.ask.name, "ambiguous", sought.ask.document];
  }
  // A page, a file or a folder that isn't there, and what came cut: what is new
  // may be in it, so nothing makes up for it but the same one, whole.
  const whole =
    !("available" in told && told.available === false) &&
    !("cut" in told && told.cut === true) &&
    !("truncated" in told && told.truncated === true);
  return whole ? undefined : pathOf(sought);
}

// Only an ambiguous reference can be resolved by another lookup with the
// same displayed name or path. A missing or cut file needs its own retry.
function gotBy(sought: Sought, told: unknown): string[][] {
  const paths = [pathOf(sought)];
  const { ask } = sought;
  if (ask?.name === "docs_read" && isRecord(told)) {
    for (const ref of [ask.document, told.name, told.path]) {
      if (typeof ref === "string") {
        paths.push([ask.name, "ambiguous", displayKey(ref)]);
      }
    }
  }
  return paths;
}

// A name can look like another folder's id. Only accept the id actually read.
function folderRead(ask: Ask | undefined, reads: readonly KnowledgeRead[]) {
  if (ask?.name !== "docs_list" && ask?.name !== "docs_search") {
    return null;
  }
  const read = reads.find((r) => r.call === ask);
  const query = ask.name === "docs_search" ? ask.query : null;
  const id = read?.selectedFolder === ask.folder ? ask.folder : undefined;
  return { id, ids: read?.ambiguousIds, query };
}

// What the agent hears of a round, before it goes on. One that worked makes up
// for the same lookup that didn't, and for a slip on the way to it. It makes up
// for nothing else, whichever of a round came back first. A list of tools reads
// nothing, so it makes up for nothing.
export function noteRound(
  missed: Missed,
  { lookups }: Round,
  outputs: readonly string[],
  reads: readonly KnowledgeRead[] = []
): void {
  const short: Missed = new Map();
  const folders: { id: string; query: string | null }[] = [];
  const got: string[][] = [];
  for (const [i, lookup] of lookups.entries()) {
    if (lookup.same === undefined) {
      const output = outputs[i] ?? "";
      const told: unknown = output === "" ? null : JSON.parse(output);
      const path = shortOf(lookup, told);
      const folder = folderRead(lookup.ask, reads);
      if (folder?.ids) {
        const { ids, query } = folder;
        short.set(JSON.stringify(["folder", query, ...ids]), { ids, query });
        continue;
      }
      if (path === undefined && folder?.id !== undefined) {
        folders.push({ id: folder.id, query: folder.query });
      }
      if (path !== undefined) {
        short.set(JSON.stringify(path), path);
      } else if (lookup.ask?.name !== "service_tools") {
        got.push(...gotBy(lookup, told));
      }
    }
  }
  for (const [key, path] of missed) {
    const resolved =
      "ids" in path
        ? folders.some(
            ({ id, query }) => path.query === query && path.ids.has(id)
          )
        : got.some((g) => path.every((part, i) => g[i] === part));
    if (resolved) {
      missed.delete(key);
    }
  }
  for (const [key, path] of short) {
    missed.set(key, path);
  }
}

const toldIn = (output: string): unknown => {
  try {
    return output === "" ? null : JSON.parse(output);
  } catch {
    // Words that came as they were.
    return {};
  }
};

// How a round went, for the steps of its run (routine-steps.ts): whether all it
// looked up came, and whole. Only that a part didn't, never which one or why.
// `listed`: what has a step there. A round with none has no step to tell it of.
export function wentIn(
  { lookups }: Round,
  outputs: readonly string[],
  listed: (ask: Ask) => boolean
): Went | undefined {
  const made = lookups.flatMap((lookup, i) =>
    lookup.ask !== undefined && lookup.same === undefined && listed(lookup.ask)
      ? [{ lookup, told: toldIn(outputs[i] ?? "") }]
      : []
  );
  if (made.length === 0) {
    return undefined;
  }
  if (made.every(({ lookup, told }) => shortOf(lookup, told) === undefined)) {
    return "done";
  }
  const nothing = ({ told }: (typeof made)[number]): boolean =>
    !isRecord(told) || "error" in told || told.available === false;
  return made.every(nothing) ? "failed" : "partly";
}

// Whether this is a run that has nothing new to say. Cut, with a lookup missing
// or with something out of its reach, it goes out as any answer does.
export const isQuiet = (
  run: { by_routine: boolean },
  said: { cut?: boolean; text: string },
  missed: Missed
): boolean =>
  run.by_routine &&
  said.cut !== true &&
  missed.size === 0 &&
  isNoNews(said.text);
