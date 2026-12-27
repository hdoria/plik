import { describe, expect, it } from "vitest";

import type { Place } from "../ReadingPlaces";
import { newTakesToEnd, returnTo, Returning, rowsBackTo } from "../ReturnPlace";

// Where a conversation opens again. The iPhone's core has the same cases (ReturnPlaceTests.swift), and the first ones are
// the page's (test/return-place.test.ts).
const rows = (...times: number[]): { at: number; id: string }[] =>
  times.map((at) => ({ at, id: `m${at}` }));
const saved: Place = { at: 5, id: "m5", next: "m6", offset: -30 };
const whole = { asks: 0, cut: false };
const further = { cut: true, known: true };

describe("the place a conversation goes back to", () => {
  it("is the message itself, as far down the screen as it was", () => {
    expect(
      returnTo(rows(4, 5, 6), saved, { asks: 2, cut: true })
    ).toStrictEqual({ id: "m5", offset: -30 });
  });

  it("is not known while the message can be further back", () => {
    expect(returnTo(rows(6, 7), saved, { asks: 2, cut: true })).toBeNull();
    expect(returnTo(rows(6, 7), saved, { asks: 1, cut: true })).toStrictEqual({
      id: "m6",
      offset: 0,
    });
  });

  it("is the nearest one said after it when the next is gone too, and the one before when all of those are", () => {
    expect(returnTo(rows(3, 8, 9), saved, whole)).toStrictEqual({
      id: "m8",
      offset: 0,
    });
    expect(returnTo(rows(3, 4), saved, whole)).toStrictEqual({
      id: "m4",
      offset: 0,
    });
    expect(returnTo(rows(8, 9), saved, whole)).toStrictEqual({
      id: "m8",
      offset: 0,
    });
  });

  it("is the end when what is here does not go back that far, after asking for the message and for the next one", () => {
    expect(returnTo(rows(80, 90), saved, { asks: 1, cut: true })).toBeNull();
    expect(returnTo(rows(80, 90), saved, { asks: 0, cut: true })).toBe("end");
    expect(returnTo([], saved, whole)).toBe("end");
  });

  it("is the end when it was the last one, and nothing here goes back that far", () => {
    const last: Place = { at: 5, id: "m5", offset: 0 };
    expect(returnTo(rows(80), last, { asks: 1, cut: true })).toBe("end");
  });
});

describe("going back", () => {
  it("asks for the message, then for the one after it, and only then decides", () => {
    const back = new Returning(saved);
    expect(back.find(rows(80), further)).toBeNull();
    expect([back.through, back.there]).toStrictEqual(["m5", false]);
    back.answered("m5");
    expect(back.find(rows(80), further)).toBeNull();
    expect(back.through).toBe("m6");
    // The first one, asked for twice, answers again.
    back.answered("m5");
    expect(back.find(rows(80), further)).toBeNull();
    expect(back.through).toBe("m6");
    back.answered("m6");
    expect(back.find(rows(80), further)).toBe("end");
    expect([back.through, back.looking]).toStrictEqual([null, false]);
  });

  it("decides nothing without an answer, nor by the copy on the phone alone", () => {
    const back = new Returning(saved);
    expect(back.find(rows(6, 7), { cut: false, known: false })).toBeNull();
    expect(back.find(rows(6, 7), further)).toBeNull();
    expect([back.looking, back.there, back.through]).toStrictEqual([
      true,
      false,
      "m5",
    ]);
  });

  it("asks for nothing when the whole conversation is here, or the copy has the message", () => {
    expect(
      new Returning(saved).find(rows(3, 6), { cut: false, known: true })
    ).toStrictEqual({ id: "m6", offset: 0 });
    expect(
      new Returning(saved).find(rows(5), { cut: true, known: false })
    ).toStrictEqual({ id: "m5", offset: -30 });
  });

  it("stays on the one it found, whatever goes after", () => {
    const back = new Returning(saved);
    back.find(rows(5, 6), further);
    back.arrived(100);
    expect(back.find(rows(6), further)).toStrictEqual({
      id: "m5",
      offset: -30,
    });
  });

  it("looks again when the one it found goes before the list is on it", () => {
    const back = new Returning(saved);
    back.find(rows(5, 6), further);
    expect(back.find(rows(6), { cut: false, known: true })).toStrictEqual({
      id: "m6",
      offset: 0,
    });
  });

  it("asks for the one after it in a thread too, whose first message is there without the ones that follow", () => {
    const back = new Returning(saved, "m1");
    expect(back.find(rows(1, 80, 90), further)).toBeNull();
    back.answered("m5");
    expect(back.find(rows(1, 80, 90), further)).toBeNull();
    expect(back.through).toBe("m6");
    back.answered("m6");
    expect(back.find(rows(1, 80, 90), further)).toBe("end");
    // With all of it here, the nearest one.
    expect(
      new Returning(saved, "m1").find(rows(1, 80, 90), {
        cut: false,
        known: true,
      })
    ).toStrictEqual({ id: "m80", offset: 0 });
  });

  it("leaves who scrolled meanwhile where they are, and that is their place now", () => {
    const back = new Returning(saved);
    back.find(rows(80), further);
    back.stop();
    expect(back.find(rows(5, 80), further)).toBeNull();
    expect([back.looking, back.through, back.there]).toStrictEqual([
      false,
      null,
      true,
    ]);
  });

  it("holds the message for a second while the rows settle, unless the person moves", () => {
    const back = new Returning(saved);
    back.find(rows(5), further);
    expect([back.there, back.holds(100)]).toStrictEqual([false, false]);
    back.arrived(100);
    back.arrived(900);
    expect([back.there, back.holds(1099), back.holds(1100)]).toStrictEqual([
      true,
      true,
      false,
    ]);
    back.stop();
    expect(back.holds(101)).toBe(false);
  });

  it("is nothing for who stopped at the end", () => {
    const back = new Returning(null);
    expect(back.find(rows(5), further)).toBeNull();
    expect([back.looking, back.there, back.through]).toStrictEqual([
      false,
      true,
      null,
    ]);
  });
});

describe("the messages drawn", () => {
  it("go back to the ones the person needs, and never fewer than asked for", () => {
    expect(rowsBackTo(rows(1, 2, 3, 4), 2, [null, undefined, "gone"])).toBe(2);
    expect(rowsBackTo(rows(1, 2, 3, 4), 2, ["m4", "m2"])).toBe(3);
  });
});

describe("a new message", () => {
  it("leaves who is reading further up where they are", () => {
    expect(newTakesToEnd({ atEnd: false, live: true, mine: false })).toBe(
      false
    );
    expect(newTakesToEnd({ atEnd: true, live: true, mine: false })).toBe(true);
  });

  it("takes who wrote it to the end, but not when it was written while they were away", () => {
    expect(newTakesToEnd({ atEnd: false, live: true, mine: true })).toBe(true);
    expect(newTakesToEnd({ atEnd: false, live: false, mine: true })).toBe(
      false
    );
  });
});
