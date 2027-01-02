// The server's clock, as this page knows it: what the server said as the page
// opened, and what has passed since. Receipts of sends go by that clock
// (src/core/postgres/message-receipts.ts), and this device's own may be wrong, or
// be set while the page is open. The timer that nobody sets may stop while the
// computer sleeps. So there are two answers, the least it may be and the most.
import { RECEIPT_RETENTION_MS } from "../../shared/receipt-time";

let opened: { at: number; date: number; steady: number } | undefined;

export const setServerClock = (at: number | undefined): void => {
  opened =
    at === undefined
      ? undefined
      : { at, date: Date.now(), steady: performance.now() };
};

const passed = (
  choose: (...both: number[]) => number,
  since: NonNullable<typeof opened>
): number =>
  since.at +
  Math.max(
    0,
    choose(Date.now() - since.date, performance.now() - since.steady)
  );

// When something is asked now: the least it may be, for how long the server knows it.
// Nothing where the server doesn't say its time.
export const askingNow = (): { askedAt?: number } =>
  opened ? { askedAt: passed(Math.min, opened) } : {};

// What the answer with the time took to get here, and the ask itself on its way.
const ON_THE_WAY_MS = 60 * 60_000;
// Two windows don't have quite the same time: the opening of one took longer.
const APART_MS = 5 * 60_000;

// Whether the server surely still knows a send first asked at that time, by its
// clock. Not when the time is not known, nor when it is well ahead of the server's,
// which was set back since.
export const isStillKnown = (askedAt: number | undefined): boolean => {
  if (askedAt === undefined || opened === undefined) {
    return false;
  }
  const age = passed(Math.max, opened) - askedAt;
  return age > -APART_MS && age < RECEIPT_RETENTION_MS - ON_THE_WAY_MS;
};

// Dated form requests also have a write-time deadline on the server.
export const serverNow = (): number =>
  opened ? passed(Math.max, opened) : Date.now();
