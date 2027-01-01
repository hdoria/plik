// What the panel takes from a server and what each summary changes
// (docs/installations-panel.md), without a file or a door.
import { describe, expect, it } from "vitest";

import {
  GONE,
  heard,
  NEW_RECORD,
  serverState,
  SILENCE,
  stateOf,
} from "../src/server/panel/record";
import type { ServerRecord } from "../src/server/panel/record";
import { summaryIn, SummaryError } from "../src/server/panel/summary";
import type { Summary } from "../src/server/panel/summary";
import {
  DOWN,
  measuredNothing,
  telling,
  wellOne,
} from "./helpers/panel-servers";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2027, 0, 1, 12);

// Each summary with when it arrived, in minutes from the first. The clock of
// the server is the same unless it is said.
const after = (
  ...steps: [minutes: number, tell: (at: number) => Summary][]
): ServerRecord => {
  let record = NEW_RECORD;
  for (const [minutes, tell] of steps) {
    const at = NOW + minutes * MINUTE;
    const next = heard(record, tell(at), at);
    if (!next) {
      throw new Error(`The summary of minute ${minutes} was late`);
    }
    record = next;
  }
  return record;
};
const well = (at: number): Summary => telling(at, [wellOne("acme", at)]);
const down = (at: number): Summary => telling(at, [wellOne("acme", at, DOWN)]);
const minute = (n: number): number => NOW + n * MINUTE;
const openOf = (record: ServerRecord): [string | null, string, number][] =>
  record.open.map(({ from, kind, slug }) => [slug, kind, from]);

// Why it is refused, which is never with an error of its own.
const refused = (input: unknown): string => {
  try {
    summaryIn(input);
  } catch (error) {
    expect(error).toBeInstanceOf(SummaryError);
    return error instanceof Error ? error.message : "";
  }
  return "taken";
};
const disk = (text: string) => (at: number) =>
  telling(at, [], { problems: [{ kind: "disk", text }] });
const stuck = (at: number): Summary =>
  telling(at, [
    wellOne("acme", at, {
      problems: [{ kind: "replies", text: "one waits" }],
    }),
  ]);
const unseen = (at: number): Summary =>
  telling(at, [wellOne("acme", at, { unchecked: ["replies"] })]);
const nothing = (at: number): Summary => measuredNothing(at, ["acme"]);
const both = (at: number): Summary =>
  telling(at, [wellOne("acme", at), wellOne("globex", at, DOWN)]);
const besides =
  (more: Parameters<typeof wellOne>[2]) =>
  (at: number): Summary =>
    telling(at, [wellOne("acme", at), wellOne("globex", at, more)]);
const stateAt = (minutes: number, tell: (at: number) => Summary): string =>
  serverState(after([0, tell]), minute(minutes));
const given = telling(NOW, [wellOne("acme", NOW)]);
const one = wellOne("acme", NOW);
const withOne = (more: object): unknown => ({
  ...given,
  installations: [{ ...one, ...more }],
});

describe("what a server may say", () => {
  it("is kept as it came, and only what is known of it", () => {
    expect(summaryIn(given)).toStrictEqual(given);
    const more = {
      ...given,
      conversation: "what someone wrote",
      installations: [
        {
          ...wellOne("acme", NOW, DOWN),
          owner: "Ana",
          replies: { last: "hi", oldestMs: 0, running: 0, waiting: 0 },
        },
      ],
    };
    const kept = JSON.stringify(summaryIn(more));
    for (const word of [
      "conversation",
      "someone wrote",
      "owner",
      "Ana",
      "hi",
    ]) {
      expect(kept).not.toContain(`"${word}`);
    }
    expect(summaryIn({ ...nothing(NOW), owner: "Ana" })).toStrictEqual(
      nothing(NOW)
    );
  });

  it("is refused when a field isn't what it should be, without repeating it", () => {
    const wrong: [unknown, string][] = [
      [undefined, "The summary"],
      [[], "The summary"],
      [{ ...given, format: 2 }, "format"],
      [{ ...given, checkedAt: "now" }, "checkedAt"],
      [{ ...given, checkedAt: -1 }, "checkedAt"],
      [{ ...given, disk: { freeBytes: 2, totalBytes: 1 } }, "disk"],
      [{ ...given, disk: undefined }, "disk"],
      [{ ...given, installations: {} }, "installations"],
      [{ ...given, problems: [{ kind: "disk" }] }, "problems[0].text"],
      [
        { ...given, problems: [{ kind: "_gone", text: "" }] },
        "problems[0].kind",
      ],
      [withOne({ slug: "" }), "installations[0].slug"],
      [withOne({ server: "x".repeat(201) }), "installations[0].server"],
      [withOne({ url: 5 }), "installations[0].url"],
      [withOne({ backupAt: "secret" }), "installations[0].backupAt"],
      [withOne({ replies: { waiting: 1 } }), "installations[0].replies"],
      [{ ...given, installations: [one, one] }, "installations"],
      [
        { ...given, installations: Array.from({ length: 101 }, () => one) },
        "installations",
      ],
      [{ ...measuredNothing(NOW, []), slugs: "acme" }, "slugs"],
    ];
    for (const [input, field] of wrong) {
      const why = refused(input);
      expect(why.startsWith(field), `${field}: ${why}`).toBeTruthy();
      expect(why).not.toContain("secret");
    }
  });

  it("has nothing that hides or breaks a line", () => {
    const summary = summaryIn({
      ...given,
      problems: [
        { kind: "disk", text: "a\u001B[31m\r\nb\u202E\u200B c\uD800" },
      ],
    });
    expect(summary).toMatchObject({
      problems: [{ kind: "disk", text: "a[31m b c" }],
    });
  });
});

describe("since when something is wrong", () => {
  it("a problem lasts from the first summary with it to the first without", () => {
    const wrong = after([0, well], [5, down], [10, down]);
    expect(openOf(wrong)).toStrictEqual([
      ["acme", "server", minute(5)],
      ["acme", "site", minute(5)],
    ]);
    const over = after([0, well], [5, down], [10, down], [15, well]);
    expect(over.open).toStrictEqual([]);
    expect(
      over.past.map(({ from, kind, to }) => [kind, from, to])
    ).toStrictEqual([
      ["server", minute(5), minute(15)],
      ["site", minute(5), minute(15)],
    ]);
  });

  it("keeps when it began while what is said of it changes", () => {
    const record = after([0, disk("9% free")], [5, disk("8% free")]);
    expect(record.open).toStrictEqual([
      { from: NOW, kind: "disk", slug: null, text: "8% free" },
    ]);
  });

  it("what nobody could look at isn't over", () => {
    const record = after([0, stuck], [5, unseen], [10, nothing]);
    expect(openOf(record)).toStrictEqual([
      ["acme", "replies", NOW],
      [null, "docker", minute(10)],
    ]);
    const seen = after([0, stuck], [5, unseen], [10, nothing], [15, well]);
    expect(seen.open).toStrictEqual([]);
  });

  it("time without news is in the history once it ends", () => {
    const record = after([0, well], [90, well]);
    expect(record.past).toStrictEqual([
      { from: NOW, kind: SILENCE, slug: null, text: "", to: minute(90) },
    ]);
    expect(after([0, well], [19, well]).past).toStrictEqual([]);
  });

  it("an installation that left is said for a week, and takes its problems along", () => {
    const left = after([0, both], [5, well]);
    expect(openOf(left)).toStrictEqual([["globex", GONE, minute(5)]]);
    expect(left.past).toHaveLength(2);
    expect(serverState(left, minute(6))).toBe("problem");
    // Also when nothing could be measured after it.
    const still = after([0, both], [5, well], [10, nothing]);
    expect(openOf(still)).toContainEqual(["globex", GONE, minute(5)]);
    expect(serverState(still, minute(11))).toBe("problem");
    const all = after([0, well], [5, (at) => measuredNothing(at, [])]);
    expect(serverState(all, minute(6))).toBe("problem");
    const week = 7 * 24 * 60;
    const later = after(
      [0, both],
      [5, well],
      [5 + week, well],
      [10 + week, well]
    );
    expect(later.open).toStrictEqual([]);
    expect(serverState(later, minute(11 + week))).toBe("well");
    const back = after([0, both], [5, well], [10, both]);
    expect(openOf(back).map(([, kind]) => kind)).toStrictEqual([
      "server",
      "site",
    ]);
  });

  it("forgets what ended long ago, and keeps no more than there is room for", () => {
    const old = after([0, down], [5, well], [5 + 89 * 24 * 60, well]);
    expect(old.past.some(({ kind }) => kind === "site")).toBeTruthy();
    const older = after([0, down], [5, well], [5 + 90 * 24 * 60, well]);
    expect(older.past.map(({ kind }) => kind)).toStrictEqual([SILENCE]);
    let record = NEW_RECORD;
    for (let i = 0; i < 600; i += 1) {
      const at = minute(i * 5);
      const next = heard(record, i % 2 === 0 ? down(at) : well(at), at);
      record = next ?? record;
    }
    expect(record.past).toHaveLength(500);
    expect(record.past[0]?.to).toBe(minute(599 * 5));
  });
});

describe("a server with a good key and bad intentions", () => {
  it("fills no more than there is room for, whatever it names", () => {
    let record = NEW_RECORD;
    for (let i = 0; i < 30; i += 1) {
      const at = minute(i);
      const slugs = Array.from({ length: 100 }, (_, n) => `a-${i}-${n}`);
      const text = "x".repeat(300);
      const problems = Array.from({ length: 30 }, () => ({
        kind: "site",
        text,
      }));
      const summary =
        i % 2 === 0
          ? telling(
              at,
              slugs.map((slug) => wellOne(slug, at, { problems }))
            )
          : {
              ...measuredNothing(at, slugs),
              unmeasured: { kind: `docker:${i}`, text },
            };
      record = heard(record, summary, at) ?? record;
    }
    expect(record.open.length).toBeLessThanOrEqual(1000);
    expect(record.past.length).toBeLessThanOrEqual(500);
    expect(
      Math.max(...record.open.map(({ text }) => text.length))
    ).toBeLessThanOrEqual(1000);
  });

  it("what its host finds wrong once the key is another has room", () => {
    let record = NEW_RECORD;
    for (let i = 0; i < 12; i += 1) {
      const slugs = Array.from({ length: 100 }, (_, n) => `a-${i}-${n}`);
      const at = minute(i);
      record = heard(record, measuredNothing(at, slugs), at) ?? record;
    }
    expect(record.open).toHaveLength(1000);
    const then = heard(record, down(minute(30)), minute(30));
    expect(then && openOf(then).slice(0, 2)).toStrictEqual([
      ["acme", "server", minute(30)],
      ["acme", "site", minute(30)],
    ]);
  });
});

describe("which summary counts", () => {
  it("one that is late changes nothing", () => {
    const record = after([0, well], [5, down]);
    // Made before the last one and arriving after it, and the same one again.
    expect(heard(record, well(minute(3)), minute(6))).toBeUndefined();
    expect(heard(record, down(minute(5)), minute(6))).toBeUndefined();
  });

  it("a server whose clock went back is heard again within 10 minutes", () => {
    const record = after([0, down]);
    const behind = NOW - DAY;
    expect(heard(record, well(behind), minute(9))).toBeUndefined();
    const again = heard(record, well(behind + MINUTE), minute(10));
    expect(again?.open).toStrictEqual([]);
    expect(again?.last?.at).toBe(minute(10));
  });

  it("the panel's own clock going back hides no silence and no news", () => {
    const record = after([0, down]);
    const earlier = NOW - DAY;
    expect(serverState(record, earlier)).toBe("silent");
    const again = heard(record, down(NOW + 1), earlier);
    expect(again?.open.map(({ from }) => from)).toStrictEqual([
      earlier,
      earlier,
    ]);
    expect(again && serverState(again, earlier)).toBe("problem");
  });
});

describe("how a server is", () => {
  it("problem, not measured and no news are never one another, nor well", () => {
    expect(stateAt(1, well)).toBe("well");
    expect(stateAt(1, down)).toBe("problem");
    expect(stateAt(1, nothing)).toBe("unmeasured");
    expect(serverState(NEW_RECORD, NOW)).toBe("waiting");
    for (const tell of [well, down, nothing]) {
      expect(stateAt(20, tell)).not.toBe("silent");
      expect(stateAt(21, tell)).toBe("silent");
    }
  });

  it("the worst of its installations is the server's", () => {
    expect(stateAt(1, besides(DOWN))).toBe("problem");
    expect(stateAt(1, besides({ unchecked: ["site"] }))).toBe("unmeasured");
    expect(
      stateAt(1, (at) =>
        telling(at, [wellOne("acme", at)], {
          problems: [{ kind: "disk", text: "disk: 2% free" }],
        })
      )
    ).toBe("problem");
  });

  it("is well only with everything measured, whatever it leaves out", () => {
    expect(stateAt(1, (at) => telling(at, []))).toBe("unmeasured");
    expect(
      stateAt(1, (at) => telling(at, [wellOne("acme", at)], { disk: null }))
    ).toBe("unmeasured");
    const unmeasured: Parameters<typeof wellOne>[2][] = [
      { backupAt: null },
      { databaseBytes: null },
      { replies: null },
      { version: null },
      { unchecked: ["backup"] },
      { problems: [{ kind: "site-unchecked", text: "site: no answer" }] },
    ];
    for (const more of unmeasured) {
      expect(stateOf(wellOne("acme", NOW, more))).toBe("unmeasured");
    }
    const wrong: Parameters<typeof wellOne>[2][] = [
      { server: "missing" },
      { database: "Restarting (1) 2 seconds ago" },
      { backupAt: "never" },
      { backupAt: "damaged" },
      { problems: [{ kind: "new-kind", text: "something" }] },
    ];
    for (const more of wrong) {
      expect(stateOf(wellOne("acme", NOW, more))).toBe("problem");
    }
  });
});
