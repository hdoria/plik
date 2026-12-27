import { AGENT_LIMITS } from "./agents";
import { EFFORT_NEEDS } from "./effort";

// Whose a limit is, when it isn't the installation's.
export const LIMITS_OF = ["agent", "person"] as const;
export type LimitOf = (typeof LIMITS_OF)[number];
export const isLimitOf = (v: unknown): v is LimitOf =>
  LIMITS_OF.some((of) => of === v);

// The month's limit on what AI services may use here, in tokens
// (docs/postgres-reports.md, PostgreSQL's): the installation's, one agent's or
// one person's.
export interface MonthlyLimit {
  // Null: no limit. Zero stops every call.
  limit: number | null;
  // What counts toward it so far this month, with or without a limit.
  used: number;
  // The part of `used` that is only room: of calls in progress, and of those
  // that ended without a count, which may have been billed.
  held: number;
}

// A limit to tell whoever runs the installation of. `id`: whose, when it isn't
// the installation's. `limit`: how much it was then, so that another one isn't
// taken for it.
export interface LimitWarning {
  id?: string;
  limit: number;
  of: LimitOf | "installation";
}

export const MAX_AI_LIMIT = 1_000_000_000_000;

// The shortest call takes more than this: with less left, none is sent.
export const LEAST_ROOM = AGENT_LIMITS.outputTokens + EFFORT_NEEDS.low.room;

export const isAiLimit = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_AI_LIMIT;
