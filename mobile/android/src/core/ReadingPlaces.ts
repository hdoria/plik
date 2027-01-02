// Where this person stopped reading each conversation and each thread, for it to open there again (ReturnPlace.ts): the
// message at the top of the screen, how far from the top it was, when it was said and the message after it. Never what any
// of them says. The page of the server keeps the same (src/renderer/src/reading-places.ts), and the iPhone's core too.
export interface Place {
  readonly at: number;
  readonly id: string;
  readonly next?: string;
  readonly offset: number;
}

/** A message in the list, measured from the top of what the screen shows. */
export interface Row {
  readonly at: number;
  readonly bottom: number;
  readonly id: string;
  readonly top: number;
}

/** One time a list was open. What it says of where the person is counts until something newer than it does away with it. */
export interface Visit {
  readonly name: string;
  readonly opened: number;
}

/** What is written on the phone: whose the places are, and each with its name, the one left last at the end. */
export interface KeptPlaces {
  readonly person: string;
  readonly places: readonly (readonly [string, Place])[];
}

const KEPT = 40;
/** Closer than this to the end of the list is at its end, and that is where it opens anyway. */
export const AT_END = 60;

/** A conversation, or a thread of it: the name says which conversation, to drop them together. */
export const placeName = (
  conversationId: string,
  rootId: string | null
): string =>
  rootId === null
    ? `chat/${conversationId}`
    : `thread/${conversationId}/${rootId}`;
const conversationOf = (name: string): string => name.split("/")[1] ?? "";

/** The place on the screen now. Null: the end of the list. Undefined: the list isn't drawn, and says nothing. */
export const placeOn = (
  rows: readonly Row[],
  { below, height }: { below: number; height: number }
): Place | null | undefined => {
  if (height <= 0 || rows.length === 0) {
    return undefined;
  }
  const first = rows.findIndex(({ bottom }) => bottom > 0);
  const row = rows[first];
  if (row === undefined || below <= AT_END) {
    return null;
  }
  const next = rows[first + 1]?.id;
  return {
    at: row.at,
    id: row.id,
    offset: row.top,
    ...(next !== undefined && { next }),
  };
};

const isPlace = (value: unknown): value is Place =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "at" in value &&
  Number.isFinite(value.at) &&
  "offset" in value &&
  Number.isFinite(value.offset) &&
  (!("next" in value) || typeof value.next === "string");

const isNamed = (value: unknown): value is [string, Place] =>
  Array.isArray(value) && typeof value[0] === "string" && isPlace(value[1]);

const read = (kept: unknown): KeptPlaces | null =>
  typeof kept === "object" &&
  kept !== null &&
  "person" in kept &&
  typeof kept.person === "string" &&
  "places" in kept &&
  Array.isArray(kept.places)
    ? { person: kept.person, places: kept.places.filter(isNamed) }
    : null;

/** How many times what the phone kept of each server was erased. */
const erasures = new Map<string, number>();
const erasuresOf = (server: string): number => erasures.get(server) ?? 0;

/** What the phone kept of this server goes: a list still open, or a write on its way, puts nothing back. */
export const erasePlaces = (server: string): void => {
  erasures.set(server, erasuresOf(server) + 1);
};

/** The places of one person on one server. */
export class ReadingPlaces {
  private readonly server: string;
  private readonly save: (kept: KeptPlaces | null) => void;
  /** Whose the phone is now. Null: nobody said yet, and nothing is kept. */
  private person: string | null;
  private owner: string | null;
  private places: (readonly [string, Place])[];
  private erased: number;
  private clock = 0;
  /** Until when the lists that were open don't count any more: all of them, those of a conversation, or one's. */
  private readonly over = new Map<string, number>();
  private allOver = 0;
  private touched?: Set<string>;

  constructor(
    server: string,
    {
      deferred,
      kept,
      person,
      save,
    }: {
      deferred?: boolean;
      kept: unknown;
      person: string | null;
      save: (kept: KeptPlaces | null) => void;
    }
  ) {
    this.touched = deferred ? new Set() : undefined;
    const before = read(kept);
    this.server = server;
    this.save = save;
    this.person = person;
    this.owner = before?.person ?? null;
    this.places = [...(before?.places ?? [])];
    this.erased = erasuresOf(server);
  }

  /** Keep newer positions, including a chat read to its end while the disk was locked. */
  recover(
    kept: unknown,
    person: string | null,
    allowed: (chat: string) => boolean
  ): void {
    const touched = this.touched;
    this.touched = undefined;
    if (!touched) {
      return;
    }
    const before = read(kept);
    const saved = before?.person === person ? before.places : [];
    const older = saved.filter(
      ([name]) =>
        allowed(conversationOf(name)) &&
        !touched.has(name) &&
        !this.over.has(name) &&
        !this.over.has(conversationOf(name))
    );
    const newer = this.owner === person ? this.places : [];
    this.places = [...older, ...newer].slice(-KEPT);
    this.owner = person;
    if (touched.size || saved.length !== older.length || before?.person !== person) {
      this.write();
    }
  }

  private write(): void {
    if (this.erased !== erasuresOf(this.server)) {
      return;
    }
    this.save(
      this.owner === null || this.places.length === 0
        ? null
        : { person: this.owner, places: this.places }
    );
  }

  private drop(mine: (name: string) => boolean): void {
    const left = this.places.filter(([name]) => !mine(name));
    if (left.length < this.places.length) {
      this.places = left;
      this.write();
    }
  }

  private counts({ name, opened }: Visit): boolean {
    return (
      opened > this.allOver &&
      opened > (this.over.get(name) ?? 0) &&
      opened > (this.over.get(conversationOf(name)) ?? 0)
    );
  }

  /** Where this person stopped there. */
  of(name: string): Place | null {
    return this.person !== null && this.person === this.owner
      ? (this.places.find(([kept]) => kept === name)?.[1] ?? null)
      : null;
  }

  /** A list opened. */
  visit(name: string): Visit {
    this.clock += 1;
    return { name, opened: this.clock };
  }

  /** Where the person is in it now. Null: at its end, where it opens anyway. */
  keep(visit: Visit, place: Place | null): void {
    if (this.person === null || !this.counts(visit)) {
      return;
    }
    this.touched?.add(visit.name);
    const others =
      this.person === this.owner
        ? this.places.filter(([name]) => name !== visit.name)
        : [];
    const places =
      place === null ? others : [...others, [visit.name, place] as const];
    this.owner = this.person;
    this.places = places.slice(-KEPT);
    this.write();
  }

  /** Someone who opens a notice comes for what just arrived, not to go on reading: there and, for a thread, in its conversation. */
  notice(conversationId: string, rootId: string | null): void {
    this.clock += 1;
    const names = new Set([
      placeName(conversationId, null),
      placeName(conversationId, rootId),
    ]);
    for (const name of names) {
      this.over.set(name, this.clock);
    }
    this.drop((name) => names.has(name));
  }

  /** This person lost the conversation. */
  forget(conversationId: string): void {
    this.clock += 1;
    this.over.set(conversationId, this.clock);
    this.drop((name) => conversationOf(name) === conversationId);
  }

  /** The server said who this is and what they read: someone else's places go, and those of a conversation lost meanwhile. */
  opened(person: string | null, conversations: ReadonlySet<string>): void {
    if (person !== this.person && this.person !== null) {
      this.clock += 1;
      this.allOver = this.clock;
    }
    this.person = person;
    const mine = person !== null && person === this.owner;
    this.drop((name) => !mine || !conversations.has(conversationOf(name)));
  }

  /** Signed out, or removed: nothing stays, and nothing more is kept until the server says who comes in. */
  left(): void {
    this.clock += 1;
    this.allOver = this.clock;
    this.person = null;
    this.owner = null;
    this.places = [];
    this.erased = erasuresOf(this.server);
    this.write();
  }
}
