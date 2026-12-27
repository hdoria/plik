// What whoever changes an agent had read of it, and whether someone else changed that meanwhile
// (src/core/postgres/agents.ts). Every value of it came from a page.
import { isDeepStrictEqual } from "node:util";

import { refuseAgent } from "../../shared/agents";
import type { AiChoice } from "../../shared/ai-providers";
import { isRecord } from "../ai/service";
import type { Identity } from "./agent-identity";

// The fields a change may say, each as every page is told it.
export interface AgentState extends Identity {
  ai: AiChoice | null;
  handle: string;
  name: string;
  web: boolean;
  webSearch: boolean;
  wiki: string;
}

export type AgentRead = Partial<Record<keyof AgentState, unknown>>;

const isText = (v: unknown): boolean => typeof v === "string";
const isSwitch = (v: unknown): boolean => typeof v === "boolean";
const isThing = (v: unknown): boolean => v === null || isRecord(v);

const TAKES: Record<keyof AgentState, (v: unknown) => boolean> = {
  ai: isThing,
  effort: isText,
  handle: isText,
  instructions: isText,
  look: isThing,
  name: isText,
  role: isText,
  web: isSwitch,
  webSearch: isSwitch,
  wiki: isText,
};
// oxlint-disable-next-line no-unsafe-type-assertion -- its keys are the ones of the type
const FIELDS = Object.keys(TAKES) as (keyof AgentState)[];

// Nothing said, as an app from before this: a change goes over anything. A field that isn't one here is left out, as a
// newer page may say one this server has not.
export const agentRead = (v: unknown): AgentRead => {
  if (v === undefined || v === null) {
    return {};
  }
  const said = isRecord(v) ? v : refuseAgent("invalid");
  const read: AgentRead = {};
  for (const field of FIELDS) {
    const value = said[field];
    if (value !== undefined) {
      read[field] = TAKES[field](value) ? value : refuseAgent("invalid");
    }
  }
  return read;
};

// Whether the change from `now` to `next` goes over something this person didn't read. Only a field that would change
// counts: the same change asked twice takes nothing from anyone.
export const goesOverUnread = (
  read: AgentRead,
  now: AgentState,
  next: AgentState
): boolean =>
  FIELDS.some(
    (field) =>
      read[field] !== undefined &&
      !isDeepStrictEqual(next[field], now[field]) &&
      !isDeepStrictEqual(read[field], now[field])
  );
