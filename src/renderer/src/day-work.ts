// "For you", the person's day (docs/postgres-notices.md, "O dia"): when the
// page reads it again, what it keeps when a read fails and what it lets go of.
// Nothing of it is in the store: it is read only while a page shows it, and goes
// with that page.
import type { DayPart, DayWork } from "../../shared/day-work";
import type { CoreEvent } from "../../shared/rpc";

// Work changes at every step of an agent: this long between two reads.
const APART = 3000;
// A read that failed is made again after this, twice as long each time.
const AGAIN = 5000;
const AGAIN_MOST = 60_000;

// What can change the day, and what can also take work away from who reads it.
// What they decide on is not here: the page hears of it by its own inbox, which
// also lets go of what ran out of time with nobody saying so (DayWork.tsx).
const CHANGES: ReadonlySet<CoreEvent["type"]> = new Set([
  "agent",
  "agent_replies",
  "conversation",
  "message_changed",
  "messages_removed",
  "routine",
  "routine_removed",
  "routines_changed",
  "team_board",
]);
const ACCESS: ReadonlySet<CoreEvent["type"]> = new Set([
  "agent_access",
  "agent_removed",
  "conversation_removed",
  "people",
]);

type News = "access" | "changed";
const listeners = new Set<(news: News) => void>();

// What a page that shows the day hears of it, until it calls what this returns.
export const onDayNews = (hear: (news: News) => void): (() => void) => {
  listeners.add(hear);
  return () => {
    listeners.delete(hear);
  };
};

// Called with every event the page hears, but for a `conversation` that only says
// it has something new to read. A message of a person changes nothing here; one of
// an agent may be what a routine delivered.
export const heardForDay = (e: CoreEvent): void => {
  if (listeners.size === 0) {
    return;
  }
  const said = e.type === "message" && e.message.author.kind !== "person";
  const news = ACCESS.has(e.type) ? "access" : "changed";
  if (news === "access" || said || CHANGES.has(e.type)) {
    for (const tell of listeners) {
      tell(news);
    }
  }
};

export interface DayView {
  day?: DayWork;
  // How many reads failed since one came.
  lost: number;
  // What the person may see changed since `day` was read.
  unsure?: true;
}

// The parts a read missed stay as they were last read, still named as missing.
const withKept = (
  now: DayWork,
  had: DayWork | undefined,
  missing: ReadonlySet<DayPart>
): DayWork => ({
  ...now,
  ...(had === undefined
    ? {}
    : {
        ...(missing.has("asked") ? { underway: had.underway } : {}),
        ...(missing.has("cards") ? { cards: had.cards } : {}),
        ...(missing.has("ended")
          ? { earlier: had.earlier, today: had.today }
          : {}),
      }),
});

// What only the server can say is still theirs goes: the cards of a team's board,
// and that a group has others. The page knows by itself which conversations and
// agents are theirs, and lets go of the lines of the others (DayWork.tsx).
const withoutTeams = ({
  earlier,
  today,
  underway,
  ...day
}: DayWork): DayWork => ({
  ...day,
  cards: { items: [] },
  earlier: { items: earlier.items },
  today: { items: today.items },
  underway: { items: underway.items },
});

// One read at a time, and never two closer than APART unless the person asks.
// After a change of access the cards go at once, and the rest goes too unless the
// next read says it again.
export class DayReader {
  private again = false;
  private asked = Number.NEGATIVE_INFINITY;
  private day: DayWork | undefined;
  private due = Number.POSITIVE_INFINITY;
  private live = true;
  private lost = 0;
  private readonly read: () => Promise<DayWork>;
  private reading = 0;
  private readonly show: (view: DayView) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private turn: ReturnType<typeof setTimeout> | undefined;
  private unsure = false;
  private visit = 0;
  private waiting = "";

  constructor(read: () => Promise<DayWork>, show: (view: DayView) => void) {
    this.read = read;
    this.show = show;
  }

  // What is on its way may be from before a change of access: it is never shown.
  heard(news: News): void {
    if (news === "access") {
      this.unsure = true;
      this.visit += 1;
      this.reading = 0;
      if (this.day !== undefined) {
        this.day = withoutTeams(this.day);
        this.tell();
      }
    }
    this.soon();
  }

  // What waits on a decision of theirs. Decided, here or elsewhere, or out of
  // time, it is work of the day again.
  waits(waiting: string): void {
    if (waiting !== this.waiting) {
      this.waiting = waiting;
      this.soon();
    }
  }

  // Asked by the person, or due.
  ask(): void {
    this.forget();
    if (!this.live) {
      return;
    }
    if (this.reading > 0) {
      this.again = true;
      return;
    }
    void this.once();
  }

  // Nothing that is still to come is shown.
  stop(): void {
    this.live = false;
    this.visit += 1;
    this.forget();
    clearTimeout(this.turn);
  }

  private forget(): void {
    clearTimeout(this.timer);
    this.due = Number.POSITIVE_INFINITY;
  }

  // News comes before a later try of what failed.
  private soon(at = this.asked + APART): void {
    if (this.reading > 0) {
      this.again = true;
      return;
    }
    if (this.live && at < this.due) {
      this.forget();
      this.due = at;
      this.timer = setTimeout(
        () => {
          this.ask();
        },
        Math.max(0, at - performance.now())
      );
    }
  }

  private async once(): Promise<void> {
    this.visit += 1;
    const mine = this.visit;
    this.reading = mine;
    this.again = false;
    this.asked = performance.now();
    let found: DayWork | undefined;
    try {
      found = await this.read();
    } catch {
      // What is here stays, and the page says that it may be old.
    }
    if (mine !== this.visit) {
      return;
    }
    this.reading = 0;
    this.took(found);
    if (this.again) {
      this.soon();
    } else if (found === undefined || found.missing !== undefined) {
      const wait = Math.min(AGAIN_MOST, AGAIN * 2 ** (this.lost - 1));
      this.soon(performance.now() + wait);
    }
  }

  private took(found: DayWork | undefined): void {
    const had = this.unsure ? undefined : this.day;
    const missing = new Set(found?.missing);
    this.day = found === undefined ? had : withKept(found, had, missing);
    this.unsure = false;
    this.lost = found === undefined || missing.size > 0 ? this.lost + 1 : 0;
    if (found !== undefined) {
      // The day is over by the server's clock, whatever this device's says.
      clearTimeout(this.turn);
      this.turn = setTimeout(() => {
        this.soon();
      }, found.refreshInMs);
    }
    this.tell();
  }

  private tell(): void {
    this.show({
      lost: this.lost,
      ...(this.day === undefined ? {} : { day: this.day }),
      ...(this.unsure ? { unsure: true as const } : {}),
    });
  }
}
