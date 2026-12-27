// Where a conversation opens again: the message someone was reading when they left (ReadingPlaces.ts), and the nearest one
// still there once that one is known to be gone. The rule is the page's (src/renderer/src/return-place.ts). "Not in the
// list" alone doesn't say which: it can also be further back, on a page still to come. Asked for the messages back to it
// (`olderMessages` with `through`), the server brings it if it exists, so an answer without it settles the question. At
// most two are asked for: that message, and the one that was after it. The iPhone's core decides the same.
import type { Place } from "./ReadingPlaces";

/** `end`: none of them is near. */
export type Goal = { readonly id: string; readonly offset: number } | "end";

interface Said {
  readonly at: number;
  readonly id: string;
}

const ASKS = 2;
/** The rows around it take their real height a moment after they are drawn. */
const SETTLES = 1000;

/**
 * `cut`: there is more before the first message. `asks`: what is left to ask the server for. `root`: the message a thread
 * is about, which is there whatever is still missing after it. Null: not known until then.
 */
export const returnTo = (
  rows: readonly Said[],
  { at, id, next, offset }: Place,
  {
    asks,
    cut,
    root = null,
  }: { asks: number; cut: boolean; root?: string | null }
): Goal | null => {
  if (rows.some((row) => row.id === id)) {
    return { id, offset };
  }
  if (asks === ASKS) {
    return null;
  }
  if (next !== undefined && rows.some((row) => row.id === next)) {
    return { id: next, offset: 0 };
  }
  // Both gone: by when it was said, if what is here goes back that far.
  const said = rows.filter((row) => row.id !== root);
  const later = said.findIndex((row) => row.at >= at);
  const row = said.at(later);
  if (row !== undefined && (later !== 0 || !cut)) {
    return { id: row.id, offset: 0 };
  }
  return asks > 0 && next !== undefined ? null : "end";
};

/** One list on its way back to where the person stopped. */
export class Returning {
  private readonly saved: Place | null;
  private readonly root: string | null;
  private goal: Goal | null = null;
  private asks = ASKS;
  private over = false;
  private arrival: number | null = null;

  /** Null: there is nowhere to go back to, or the person came for something else. It opens at its end. */
  constructor(saved: Place | null, root: string | null = null) {
    this.saved = saved;
    this.root = root;
  }

  /** The place is still to be known. */
  get looking(): boolean {
    return this.saved !== null && this.goal === null && !this.over;
  }

  /** What is on the screen is where the person is. Before that, it is not where they stopped. */
  get there(): boolean {
    return this.saved === null || this.over || this.arrival !== null;
  }

  /**
   * Where to go. `known`: the messages came from the server, and not only from the copy on the phone, which says nothing
   * of what it lacks. Once the list is on it, it is that one: what comes or goes after doesn't move it.
   */
  find(
    rows: readonly Said[],
    { cut, known }: { cut: boolean; known: boolean }
  ): Goal | null {
    const { goal } = this;
    if (
      goal !== null &&
      goal !== "end" &&
      this.arrival === null &&
      !rows.some((row) => row.id === goal.id)
    ) {
      this.goal = null;
    }
    if (this.saved !== null && this.looking) {
      const left = cut ? this.asks : 0;
      this.goal = returnTo(rows, this.saved, {
        asks: known ? left : ASKS,
        cut,
        root: this.root,
      });
    }
    return this.goal;
  }

  /** The message to ask the server for. */
  get through(): string | null {
    if (this.saved === null || !this.looking) {
      return null;
    }
    return (this.asks === ASKS ? this.saved.id : this.saved.next) ?? null;
  }

  /** The server answered about this one. No answer is no news: nothing is decided, and the place stays kept. */
  answered(through: string): void {
    if (through === this.through) {
      this.asks -= 1;
    }
  }

  /** The list is on it. */
  arrived(now: number): void {
    this.arrival ??= now;
  }

  /** The list still holds the message where it was, while the rows around it settle. */
  holds(now: number): boolean {
    return this.arrival !== null && !this.over && now - this.arrival < SETTLES;
  }

  /** The person scrolled, or something else took the list: what is found later doesn't move them. */
  stop(): void {
    this.over = true;
  }
}

/** How many of the last messages to draw: what was asked for, and never less than what goes back to each of these. */
export const rowsBackTo = (
  rows: readonly Said[],
  asked: number,
  ids: readonly (string | null | undefined)[]
): number => {
  let count = asked;
  for (const id of ids) {
    const row = rows.findIndex((said) => said.id === id);
    if (row !== -1) {
      count = Math.max(count, rows.length - row);
    }
  }
  return count;
};

/**
 * Whether a new last message takes the list to its end: for who is there, and for who wrote it here. One that came with
 * the whole state (`live` false: the line was not up before it) was written while the person was away.
 */
export const newTakesToEnd = ({
  atEnd,
  live,
  mine,
}: {
  atEnd: boolean;
  live: boolean;
  mine: boolean;
}): boolean => atEnd || (mine && live);
