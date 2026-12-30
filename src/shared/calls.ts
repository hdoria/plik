// Audio and video calls in a conversation (docs/postgres-calls.md), as a page
// hears of them.

export const CALLS = {
  // A call with an agent is over once nobody has said a thing in it for this
  // long, and the page says so this long before.
  quietMs: 600_000,
  quietWarnMs: 60_000,
  // How long someone is called for, in a conversation between two people.
  ringMs: 45_000,
} as const;

// In the call, or still being called.
export type CallPerson =
  | { id: string; joinedAt: number }
  | { id: string; ringsUntil: number };

export interface Call {
  conversationId: string;
  // When it ends if nobody says a thing. Only told once that is near.
  endsAt?: number;
  id: string;
  people: CallPerson[];
  startedAt: number;
  startedBy: string;
}

// For whoever came in: their page reaches the media at /calls/<id>/<entry>, and
// leaves with that `entry`. Coming in again, from any page, makes another one.
export interface EnteredCall extends Call {
  entry: string;
}

// `missed`: nobody answered, or whoever called gave up before. `quiet`: nobody
// had said a thing to the agent, nor it to them, for a long time.
export type CallEnd = "declined" | "missed" | "over" | "quiet";

// Between two people it lasts while both are in it, or one is being called. In
// a channel, while anyone is in it.
export const lasts = (pair: boolean, people: CallPerson[]): boolean =>
  pair ? people.length > 1 : people.some((p) => "joinedAt" in p);
