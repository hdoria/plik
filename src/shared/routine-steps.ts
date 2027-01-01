import type { ReplyStep } from "./agents";

// What one run of a routine did, as whoever reads the conversation may follow it
// (docs/postgres-reply-work.md, "The steps of a routine's run"). Kinds, times and how each one went: never the name of
// a service, what it looked for or found, nor why the AI service failed.
export type RoutineStep =
  // It took its turn among the answers. `waiting`: it still hasn't.
  | { at: number; state?: "waiting"; what: "start" }
  // A round of lookups. Without `state`, the server didn't keep how it went. A kind that the routine's page doesn't tell
  // this person by now isn't there, so there may be none.
  | {
      at: number;
      kinds: ReplyStep["kind"][];
      state?: "done" | "failed" | "partly" | "stopped" | "working";
      what: "work";
    }
  // It asked whoever saved the routine to approve something. Only they have `state`.
  | {
      at: number;
      state?: "approved" | "closed" | "refused" | "waiting";
      what: "approval";
    }
  // It is over.
  | {
      at: number;
      state: "answered" | "failed" | "interrupted" | "quiet" | "stopped";
      what: "end";
    };

export interface RoutineSteps {
  // Something may still come: it waits for its turn or is under way.
  going: boolean;
  // False: it ran before the server kept its rounds, so that none is listed doesn't say that there was none.
  recorded: boolean;
  // In order.
  steps: RoutineStep[];
}
