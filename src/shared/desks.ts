// An agent's desktop (docs/adr/0021), as whoever may use it sees it.

// The longest one stays open is BOX_LIMITS.deskMs (src/runner/protocol.ts).
export const DESK_LIMITS = {
  // Acts in one request.
  acts: 50,
  // How often it is asked again who may still use it.
  checkMs: 5000,
  // Nobody uses it or watches for this long, and it closes.
  idleMs: 15 * 60_000,
  // Used since the last copy of its files, and this long after it, there is
  // another.
  keepMs: 10 * 60_000,
  // The least between two requests for a picture, however many people watch. One
  // that shows what a hand just did may come sooner.
  pictureMs: 100,
  // Without a request from whoever is in control for this long, they are gone.
  signalMs: 2 * 60_000,
  // How often the copies that were to be erased are asked for again.
  sweepMs: 60_000,
  // Requests of acts that may wait for the one before.
  waiting: 8,
  // Without a request from whoever watches for this long, they no longer do.
  watchMs: 30_000,
} as const;

export interface DeskState {
  // Of this opening alone: what was asked of one before it is never of this one.
  id: string;
  // The one in control, or about to be.
  personId?: string;
  // changing: on its way to somebody else, and nobody sees it. hidden: control
  // ended without being given back, so only whoever takes it sees it.
  state: "changing" | "held" | "hidden" | "shown";
  // What is seen and done is of one turn, and ends with it.
  turn: number;
  // Its last changes couldn't be kept, and it doesn't close by itself.
  unkept?: true;
  // Who sees it now, whoever is in control apart.
  watching: string[];
}

// closing: its files are being kept. none: there is none for this agent, or not
// for whoever asks. files: what is there of it, for whoever may erase it, also
// when the agent may have no desktop now. gaveWay: it closed for another agent's.
export interface DeskAway {
  files?: "erasing" | "kept";
  gaveWay?: true;
  state: "closed" | "closing" | "none" | "opening";
}

// It opens only once somebody chooses, in `openDesk`, since its files aren't the
// last ones known. gone: the machine that had them has none. other: this copy,
// which that machine's clock dates, may not be the last. spoiled: they are damaged.
// unseen: no machine here now has them, and the one that did may be away. But for
// other, it can only begin empty.
export interface DeskAsking {
  kept?: { at: number; id: string };
  state: "asks";
  why: "gone" | "other" | "spoiled" | "unseen";
}

export type DeskView = DeskAsking | DeskAway | DeskState;

// Chosen instead of a copy's id. What there is of it is erased.
export const BEGIN_EMPTY = "empty";

// take: sees it alone, and acts on it. return: everyone who may sees it again, as
// it is. return-clean: the same, once every program was closed. clear: that for a
// hidden one, which nobody looks at first. close: once its files were kept.
// close-anyway: also when they can't be.
export const DESK_STEPS = [
  "clear",
  "close",
  "close-anyway",
  "return",
  "return-clean",
  "take",
] as const;
export type DeskStep = (typeof DESK_STEPS)[number];
