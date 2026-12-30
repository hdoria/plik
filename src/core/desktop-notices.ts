// The notices of the desktop app (docs/postgres-push.md). No push service
// reaches it: each goes down the line its page keeps with this server, and the
// page says that it took it. What had nobody to take it (no line, or a computer
// asleep at the other end) is kept for when that device is back, and asked
// about again then. Kept in memory, as what waits for a push service is.
import { randomUUID } from "node:crypto";

import type { PushNote, PushWhy } from "../shared/push";

const HOUR_MS = 60 * 60_000;
// A page answers at once. Past this, nobody is listening on that line.
const TAKEN_MS = 10_000;
// As long as a push service keeps one.
const KEPT_MS = 24 * HOUR_MS;
const MOST_KEPT = 50;
// How many a device gets when it is back: the rest is in the app, still unread.
const MOST_ON_RETURN = 3;

// The most pressing first (shared/push.ts).
const PRESSING: Record<PushWhy, number> = {
  approval: 0,
  question: 1,
  mention: 2,
  reply: 3,
  direct: 4,
  document: 5,
  wiki: 6,
  limit: 7,
  room: 8,
  message: 9,
};

export interface DesktopNotice {
  note: PushNote;
  why: PushWhy;
}

// The same notice as it is now, or undefined when it is no longer to be told.
type Again = () => Promise<DesktopNotice | undefined>;

// Down the line of that device. False when it has none.
export type GiveNotice = (
  device: string,
  id: string,
  note: PushNote
) => boolean;

interface One {
  again: Again;
  at: number;
  deadline?: number;
  id: string;
  order: number;
  tag: string;
  timer?: NodeJS.Timeout;
  why: PushWhy;
}

interface Device {
  // Sent and not yet taken, by id.
  given: Map<string, One>;
  // Of each tag, the newest that nobody took.
  kept: Map<string, One>;
  // One went down its line and nobody took it: no more go until it answers.
  silent: boolean;
  // Which return this is: the newest is the one that goes on.
  turn: number;
}

// A change of the server's clock changes no wait.
const elapsed = (): number => performance.now();

export class DesktopNotices {
  readonly #devices = new Map<string, Device>();
  readonly #returning = new Map<string, Promise<void>>();
  #give: GiveNotice | undefined;
  #stopped = false;
  #swept = 0;
  #order = 0;

  // The pages come after the notices do.
  through(give: GiveNotice): void {
    this.#give = give;
  }

  tell(device: string, { note, why }: DesktopNotice, again: Again): void {
    if (this.#stopped) {
      return;
    }
    const known = this.#devices.get(device);
    const its = known ?? {
      given: new Map(),
      kept: new Map(),
      silent: false,
      turn: 0,
    };
    this.#devices.set(device, its);
    this.#order += 1;
    const one: One = {
      again,
      at: elapsed(),
      id: randomUUID(),
      order: this.#order,
      tag: note.tag,
      why,
    };
    this.#send(device, its, one, note);
  }

  #send(device: string, its: Device, one: One, note: PushNote): boolean {
    const inFlight = [...its.given.values()].filter(
      ({ tag }) => tag === one.tag
    );
    const kept = its.kept.get(one.tag);
    if (
      (kept !== undefined && kept.order > one.order) ||
      inFlight.some(({ order }) => order > one.order)
    ) {
      return false;
    }
    const now = elapsed();
    const deadline = Math.min(
      now + TAKEN_MS,
      ...inFlight.map((old) => old.deadline ?? now + TAKEN_MS)
    );
    for (const old of inFlight) {
      clearTimeout(old.timer);
      its.given.delete(old.id);
    }
    its.kept.delete(one.tag);
    const went = !its.silent && this.#give?.(device, one.id, note) === true;
    if (!went) {
      this.#keep(its, one);
      return true;
    }
    one.deadline = deadline;
    its.given.set(one.id, one);
    one.timer = setTimeout(
      () => {
        its.given.delete(one.id);
        its.silent = true;
        this.#keep(its, one);
      },
      Math.max(0, deadline - now)
    );
    one.timer.unref();
    return true;
  }

  // Its page took that one, late or not. Another device's says nothing here.
  // Whatever it took, its page listens again, also when that one had already
  // given its place to a newer.
  taken(device: string, id: string): void {
    const its = this.#devices.get(device);
    if (its === undefined) {
      return;
    }
    const late = [...its.kept.values()].find((one) => one.id === id);
    clearTimeout(its.given.get(id)?.timer);
    its.given.delete(id);
    if (late !== undefined) {
      its.kept.delete(late.tag);
    }
    if (its.silent) {
      its.silent = false;
      this.#comesBack(device, its);
    }
    this.#forgetIdle(device, its);
  }

  // A page of that device has a new line: what went down the one before and
  // wasn't taken is asked about again too.
  back(device: string): void {
    const its = this.#devices.get(device);
    if (its === undefined) {
      return;
    }
    its.silent = false;
    for (const one of its.given.values()) {
      clearTimeout(one.timer);
      this.#keep(its, one);
    }
    its.given.clear();
    this.#comesBack(device, its);
  }

  // How many nobody took yet, on their way or kept.
  waiting(device: string): number {
    const its = this.#devices.get(device);
    return its === undefined ? 0 : its.given.size + its.kept.size;
  }

  async idle(): Promise<void> {
    await Promise.all(this.#returning.values());
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const { given } of this.#devices.values()) {
      for (const { timer } of given.values()) {
        clearTimeout(timer);
      }
    }
    this.#devices.clear();
    await this.idle();
  }

  #keep(its: Device, one: One): void {
    its.kept.delete(one.tag);
    its.kept.set(one.tag, one);
    const [oldest] = its.kept.keys();
    if (its.kept.size > MOST_KEPT && oldest !== undefined) {
      its.kept.delete(oldest);
    }
    this.#sweep();
  }

  // A device that never comes back leaves nothing here for good.
  #sweep(): void {
    const now = elapsed();
    if (now - this.#swept < HOUR_MS) {
      return;
    }
    this.#swept = now;
    for (const [device, its] of this.#devices) {
      for (const [tag, { at }] of its.kept) {
        if (now - at > KEPT_MS) {
          its.kept.delete(tag);
        }
      }
      this.#forgetIdle(device, its);
    }
  }

  #forgetIdle(device: string, its: Device): void {
    if (
      this.#devices.get(device) === its &&
      its.given.size === 0 &&
      its.kept.size === 0 &&
      !its.silent
    ) {
      this.#devices.delete(device);
    }
  }

  // One return at a time for each device. Another that begins meanwhile (its
  // page loaded again) takes over what the one before didn't get to.
  #comesBack(device: string, its: Device): void {
    if (its.kept.size === 0) {
      return;
    }
    its.turn += 1;
    const { turn } = its;
    const before = this.#returning.get(device);
    const work = async (): Promise<void> => {
      await before;
      await this.#return(device, its, turn);
      if (its.turn === turn) {
        this.#returning.delete(device);
        this.#forgetIdle(device, its);
      }
    };
    this.#returning.set(device, work());
  }

  async #return(device: string, its: Device, turn: number): Promise<void> {
    const waited = [...its.kept.values()].toSorted(
      (a, b) => PRESSING[a.why] - PRESSING[b.why] || b.at - a.at
    );
    let told = 0;
    for (const one of waited) {
      const late = told === MOST_ON_RETURN || elapsed() - one.at > KEPT_MS;
      const now = late
        ? undefined
        : // oxlint-disable-next-line no-await-in-loop -- one at a time, so that a return never takes the database from the chat
          await DesktopNotices.#asked(one);
      if (this.#stopped || its.silent || its.turn !== turn) {
        return;
      }
      // Unless newer news took its place meanwhile.
      if (its.kept.get(one.tag) === one) {
        its.kept.delete(one.tag);
        if (now !== undefined && elapsed() - one.at <= KEPT_MS) {
          const retry = {
            again: one.again,
            at: one.at,
            id: randomUUID(),
            order: one.order,
            tag: now.note.tag,
            why: now.why,
          };
          told += Number(this.#send(device, its, retry, now.note));
        }
      }
    }
  }

  static async #asked({ again }: One): Promise<DesktopNotice | undefined> {
    try {
      return await again();
    } catch {
      // The database is away: it stays unread in the app.
      return undefined;
    }
  }
}
