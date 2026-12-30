// "há 3 dias" counts days of the calendar, also in the week when the clocks
// change and one of its days has 23 or 25 hours. What happened today is never
// "ontem", not even at the end of the day.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ago } from "../src/renderer/src/components/ui.tsx";
import { setLang } from "../src/shared/lang.ts";

const HOUR = 3_600_000;
const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;

beforeEach(() => {
  setLang("pt");
});
// Named, not deleted: on Windows, Node keeps the last zone when TZ goes away.
afterEach(() => {
  process.env.TZ = zone;
});

describe.each([
  { change: [2, 8], hours: 23, tz: "America/New_York" },
  { change: [2, 29], hours: 23, tz: "Europe/Lisbon" },
  { change: [9, 25], hours: 25, tz: "Europe/Lisbon" },
  { change: [10, 1], hours: 25, tz: "America/New_York" },
] as const)("after a day of $hours hours in $tz", ({ change, hours, tz }) => {
  const [month, date] = change;
  const at = (day: number, hour = 0, minute = 0) =>
    new Date(2026, month, date + day, hour, minute).getTime();

  it.each([
    [0, 1],
    [12, 0],
    [23, 59],
  ])("counts days of the calendar at %i:%i", (hour, minute) => {
    process.env.TZ = tz;
    // Without the change of the clocks, the rest would prove nothing.
    expect((at(1) - at(0)) / HOUR).toBe(hours);

    for (const today of [1, 2, 3, 4, 5, 6, 7]) {
      const now = at(today, hour, minute);
      const said = [2, 3, 4, 5, 6, 7].map((days) =>
        ago(at(today - days, hour, minute), now)
      );
      expect(said).toStrictEqual([
        "há 2 dias",
        "há 3 dias",
        "há 4 dias",
        "há 5 dias",
        "há 6 dias",
        "há 1 semana",
      ]);
    }
  });

  it("says yesterday only of the day before", () => {
    process.env.TZ = tz;
    expect((at(1) - at(0)) / HOUR).toBe(hours);

    expect(ago(at(0, 12), at(1, 12))).toBe("ontem");
    expect(ago(at(-1, 12), at(1, 12))).toBe("há 2 dias");
  });
});

describe.each([
  { day: [11, 16], hours: 24, tz: "America/Sao_Paulo" },
  { day: [9, 25], hours: 25, tz: "Europe/Lisbon" },
  { day: [10, 1], hours: 25, tz: "America/New_York" },
] as const)("on a day of $hours hours in $tz", ({ day, hours, tz }) => {
  const [month, date] = day;
  const at = (hour: number, minute = 0) =>
    new Date(2026, month, date, hour, minute).getTime();

  it("says in hours, to its last minute, what happened that day", () => {
    process.env.TZ = tz;
    expect((at(24) - at(0)) / HOUR).toBe(hours);

    expect(ago(at(0, 1), at(23, 59))).toBe(`há ${hours} h`);
    expect(ago(at(0, 10), at(23, 45))).toBe(`há ${hours} h`);
  });

  it("goes on as it was the day after", () => {
    process.env.TZ = tz;
    expect((at(24) - at(0)) / HOUR).toBe(hours);

    const noon = at(36);
    expect(ago(at(12), noon)).toBe("ontem");
    expect(ago(at(12, 20), noon)).toBe("ontem");
    expect(ago(at(16), noon)).toBe("há 20 h");
  });
});
