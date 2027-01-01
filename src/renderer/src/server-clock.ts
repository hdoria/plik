// The server's clock, as this page knows it: what the server said as the page
// opened, and what has passed since. Receipts of sends go by that clock
// (src/core/postgres/message-receipts.ts), and this device's own may be wrong, or
// be set while the page is open. The timer that nobody sets may stop while the
// computer sleeps. So there are two answers: the least it may be, for when
// something is asked, and the most, for whether it is still in time.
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

// Undefined where the server doesn't say its time.
export const askingAt = (): number | undefined =>
  opened && passed(Math.min, opened);

// What the answer with the time took to get here, and the ask itself on its way.
const ON_THE_WAY_MS = 60 * 60_000;

// Whether the server surely still knows a send first asked at that time, by its
// clock. Not when the time is not known, nor when it is ahead of the server's: one
// of the two was set since.
export const isStillKnown = (askedAt: number | undefined): boolean => {
  if (askedAt === undefined || opened === undefined) {
    return false;
  }
  const age = passed(Math.max, opened) - askedAt;
  return age >= 0 && age < RECEIPT_RETENTION_MS - ON_THE_WAY_MS;
};
