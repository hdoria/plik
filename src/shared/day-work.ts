// "For you", a person's day (docs/postgres-notices.md, "O dia"): what is under
// way, what ended today and what ended in the days before. What waits on a
// decision of theirs is the Inbox, and never here as well.

// The reads it is made of. One that failed is named in `missing`, so the page
// says so instead of showing nothing.
export const DAY_PARTS = ["asked", "ended", "cards"] as const;
export type DayPart = (typeof DAY_PARTS)[number];

// The most lines of a group.
export const DAY_ROWS = 30;
// How many days before today still count as recent.
export const DAY_RECENT = 7;

export type DayState = "done" | "failed" | "queued" | "stopped" | "working";

// One piece of work, by what it is of: the message that asked for it, however
// many agents, attempts and steps it took, or a card on a team's board.
export interface DayRequest {
  // Who works or worked on it. Only agents this person sees.
  agents: string[];
  // When something last happened in it.
  at: number;
  conversationId: string;
  // The message that asked for it.
  id: string;
  kind: "request" | "routine";
  // Where it opens: the answer, once there is one, or what was asked.
  messageId: string;
  state: DayState;
  threadId?: string;
  // Empty when what was asked had no words, only files.
  title: string;
}

export interface DayCard {
  id: string;
  kind: "card";
  team: { id: string; name: string };
  title: string;
}

export interface DayGroup<Item> {
  items: Item[];
  // There are others past these.
  more?: true;
}

export interface DayWork {
  cards: DayGroup<DayCard>;
  // Before today, newest first.
  earlier: DayGroup<DayRequest>;
  missing?: DayPart[];
  // How long until today is over, by the installation's clock.
  refreshInMs: number;
  today: DayGroup<DayRequest>;
  underway: DayGroup<DayRequest>;
}
