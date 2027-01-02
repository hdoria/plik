// What the report service's log says apart from the clock: a time and a
// duration can have the digits of a value that was read, and that is no leak.
import type { Logged } from "../../src/reports/door";

// The lines as text, without `at` and `ms`. Those two go by name, so a field
// that comes one day is searched too, and each has to look like the clock's.
export const besidesTheClock = (lines: readonly Logged[]): string =>
  JSON.stringify(
    lines.map(({ at, ms, ...rest }) => {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(at)) {
        throw new Error(`Not a time: ${at}`);
      }
      if (!Number.isSafeInteger(ms) || ms < 0) {
        throw new Error(`Not a duration: ${ms}`);
      }
      return rest;
    })
  );
