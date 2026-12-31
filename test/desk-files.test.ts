// Which copy of a desktop's files opens by itself (src/core/desk-files.ts).
import { describe, expect, it } from "vitest";

import { chosen, counted, nextMarks, opening } from "../src/core/desk-files.ts";
import type { Known } from "../src/core/desk-files.ts";
import type { Copy } from "../src/runner/wire.ts";

const copy = (n: number, id = `copy-${n}`): Copy => ({ at: 1, id, n, size: 1 });
const NEW: Known = { given: [], last: 0, unsure: false };
const known = (o: Partial<Known>): Known => ({ ...NEW, ...o });
const mark = (n: number, id = `copy-${n}`) => ({ id, n });

describe("a desktop's files", () => {
  it("begin empty when there never were any", () => {
    expect(opening(NEW, undefined)).toStrictEqual({ opens: undefined });
  });

  it("are the ones that count", () => {
    const one = known({ last: 3, valid: mark(3) });
    expect(opening(one, copy(3))).toStrictEqual({ opens: "copy-3" });
  });

  it("are a newer one the server gave the mark of, and it counts from then on", () => {
    const one = known({ given: [mark(4), mark(5)], last: 5, valid: mark(3) });
    const kept = copy(5);
    expect(opening(one, kept)).toStrictEqual({ notes: kept, opens: "copy-5" });
    expect(opening(counted(one, kept), kept)).toStrictEqual({
      opens: "copy-5",
    });
  });

  it("are also the first ones, made while nobody was told", () => {
    const { known: marks, spare } = nextMarks(NEW, () => "copy-first");
    const kept = copy(spare.n, spare.id);
    expect(opening(known(marks), kept)).toStrictEqual({
      notes: kept,
      opens: "copy-first",
    });
  });

  it.each([
    ["the runner has none any more", {}, undefined, "gone"],
    ["it has an older one", {}, copy(2), "other"],
    ["it has a newer one nobody gave", {}, copy(9), "other"],
    ["its number is the same and its id isn't", {}, copy(3, "x"), "other"],
    [
      "its id was given with another number",
      { given: [mark(4)] },
      copy(5, "copy-4"),
      "other",
    ],
    [
      "one was left where it was to begin empty",
      { valid: undefined },
      copy(2),
      "other",
    ],
    [
      "the database came back, and they match",
      { unsure: true },
      copy(3),
      "other",
    ],
    [
      "the database came back, and there are none",
      { unsure: true },
      undefined,
      "gone",
    ],
  ])("wait for somebody to choose when %s", (_when, o, kept, asks) => {
    const one = known({ last: 4, valid: mark(3), ...o });
    expect(opening(one, kept)).toMatchObject({ asks });
  });

  it("don't ask again after a choice, whichever it was", () => {
    const one = known({
      given: [mark(4)],
      last: 4,
      unsure: true,
      valid: mark(3),
    });
    const kept = copy(2);
    const taken = chosen(one, { kept, takes: true });
    expect(opening(taken, kept)).toStrictEqual({ opens: "copy-2" });
    const empty = chosen(one, { kept, takes: false });
    expect(opening(empty, undefined)).toStrictEqual({ opens: undefined });
  });

  it("aren't opened by themselves once somebody chose without them", () => {
    const one = known({ given: [mark(4)], last: 4, valid: mark(3) });
    const empty = chosen(one, { kept: undefined, takes: false });
    expect(opening(empty, copy(4))).toMatchObject({ asks: "other" });
  });

  it("have a number above any that was given or seen", () => {
    const seen = chosen(NEW, { kept: copy(40), takes: false });
    let made = 0;
    const id = (): string => {
      made += 1;
      return `new-${made}`;
    };
    const { known: marks, mark: next, spare } = nextMarks(seen, id);
    expect([next, spare]).toStrictEqual([mark(41, "new-1"), mark(42, "new-2")]);
    expect(marks).toStrictEqual({ given: [next, spare], last: 42 });
  });

  it("keep what was given after a copy, for one the runner makes by itself", () => {
    const one = known({ given: [mark(1), mark(2)], last: 2 });
    const after = counted(one, mark(1));
    expect(after.given).toStrictEqual([mark(2)]);
    expect(opening(after, copy(2))).toMatchObject({ opens: "copy-2" });
  });
});
