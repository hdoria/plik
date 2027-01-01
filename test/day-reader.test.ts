// When a page reads the person's day again, what it keeps of a read that failed
// and what it lets go of (src/renderer/src/day-work.ts). With a clock of the
// test's own.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DayReader,
  heardForDay,
  onDayNews,
} from "../src/renderer/src/day-work";
import type { DayView } from "../src/renderer/src/day-work";
import type { DayRequest, DayWork } from "../src/shared/day-work";
import type { CoreEvent } from "../src/shared/rpc";
import type { Message } from "../src/shared/types";
import { Gate } from "./helpers/gate";

const DAY = 24 * 60 * 60_000;
const work = (title: string): DayRequest => ({
  agents: ["desk"],
  at: 1,
  conversationId: "room",
  id: title,
  kind: "request",
  messageId: title,
  state: "working",
  title,
});
const dayWith = (title: string, more: Partial<DayWork> = {}): DayWork => ({
  cards: {
    items: [
      { id: title, kind: "card", team: { id: "t", name: "Team" }, title },
    ],
  },
  earlier: { items: [work(title)] },
  refreshInMs: DAY,
  today: { items: [work(title)] },
  underway: { items: [work(title)] },
  ...more,
});

let shown: DayView[] = [];
const read = vi.fn<() => Promise<DayWork>>();
let reader: DayReader;
const last = (): DayView | undefined => shown.at(-1);
// As long as it takes, and what was waiting on it.
const after = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
const underway = (view = last()): string[] | undefined =>
  view?.day?.underway.items.map(({ title }) => title);

beforeEach(() => {
  vi.useFakeTimers();
  shown = [];
  read.mockReset().mockResolvedValue(dayWith("first"));
  reader = new DayReader(read, (view) => {
    shown.push(view);
  });
});
afterEach(() => {
  reader.stop();
  vi.useRealTimers();
});

describe("reading the day again", () => {
  it("makes one read of all that is heard at once, and none sooner than three seconds after", async () => {
    reader.heard("changed");
    await after(0);
    expect(underway()).toStrictEqual(["first"]);
    read.mockResolvedValue(dayWith("second"));
    for (let i = 0; i < 20; i += 1) {
      reader.heard("changed");
    }
    await after(2999);
    expect(read).toHaveBeenCalledOnce();
    await after(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(underway()).toStrictEqual(["second"]);
    await after(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("has one read at a time, and reads once more for what it heard meanwhile", async () => {
    const answer = new Gate();
    read.mockImplementationOnce(async () => {
      await answer.passed();
      return dayWith("late", { refreshInMs: 1 });
    });
    reader.heard("changed");
    await after(0);
    reader.heard("changed");
    reader.heard("changed");
    reader.ask();
    await after(10_000);
    expect(read).toHaveBeenCalledOnce();
    answer.open();
    await after(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(underway()).toStrictEqual(["first"]);
  });

  it("reads again when the day is over by the server's clock", async () => {
    read.mockResolvedValueOnce(dayWith("today", { refreshInMs: 90_000 }));
    reader.heard("changed");
    await after(89_999);
    expect(read).toHaveBeenCalledOnce();
    await after(2);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("a read that fails", () => {
  it("leaves what was here, and is made again after longer and longer", async () => {
    reader.heard("changed");
    await after(0);
    read.mockRejectedValue(new Error("Offline"));
    reader.heard("changed");
    await after(3000);
    expect(last()).toMatchObject({ lost: 1 });
    expect(underway()).toStrictEqual(["first"]);
    // When each of the next ones was made.
    const start = performance.now();
    const tries: number[] = [];
    read.mockImplementation(async () => {
      tries.push(performance.now() - start);
      return await Promise.reject(new Error("Offline"));
    });
    await after(200_000);
    expect(tries).toStrictEqual([
      5000, 15_000, 35_000, 75_000, 135_000, 195_000,
    ]);
    expect(underway()).toStrictEqual(["first"]);
    read.mockReset().mockResolvedValue(dayWith("back"));
    reader.ask();
    await after(0);
    expect(last()).toMatchObject({ lost: 0 });
    expect(underway()).toStrictEqual(["back"]);
  });

  it("keeps only the part that is missing as it was", async () => {
    reader.heard("changed");
    await after(0);
    const empty = { items: [] };
    read.mockResolvedValue(
      dayWith("second", { missing: ["asked"], underway: empty })
    );
    reader.heard("changed");
    await after(3000);
    expect(last()).toMatchObject({ day: { missing: ["asked"] }, lost: 1 });
    expect(underway()).toStrictEqual(["first"]);
    expect(last()?.day?.today.items[0]?.title).toBe("second");
    expect(last()?.day?.cards.items[0]?.title).toBe("second");
    read.mockResolvedValue(
      dayWith("third", {
        cards: empty,
        earlier: empty,
        missing: ["cards", "ended"],
        today: empty,
      })
    );
    reader.ask();
    await after(0);
    expect(underway()).toStrictEqual(["third"]);
    expect(last()?.day).toMatchObject({
      cards: { items: [{ title: "second" }] },
      earlier: { items: [{ title: "second" }] },
      today: { items: [{ title: "second" }] },
    });
  });
});

describe("a change of access", () => {
  it("drops the answer that was on its way, whenever it comes", async () => {
    const answer = new Gate();
    read.mockImplementationOnce(async () => {
      await answer.passed();
      return dayWith("late", { refreshInMs: 1 });
    });
    reader.heard("changed");
    await after(0);
    reader.heard("access");
    await after(3000);
    expect(underway()).toStrictEqual(["first"]);
    answer.open();
    await after(0);
    expect(shown.map((view) => underway(view))).toStrictEqual([["first"]]);
  });

  it("lets go at once of the cards and of what else there is, and has none of it with no connection", async () => {
    const first = dayWith("first");
    const others = { more: true as const };
    read.mockResolvedValueOnce({
      ...first,
      cards: { ...first.cards, ...others },
      earlier: { ...first.earlier, ...others },
      today: { ...first.today, ...others },
      underway: { ...first.underway, ...others },
    });
    reader.heard("changed");
    await after(0);
    read.mockRejectedValue(new Error("Offline"));
    reader.heard("access");
    // Nothing was asked yet.
    expect(read).toHaveBeenCalledOnce();
    expect(last()).toStrictEqual({
      day: { ...first, cards: { items: [] } },
      lost: 0,
      unsure: true,
    });
    await after(3000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(last()).toStrictEqual({ lost: 1 });
    read.mockResolvedValue(dayWith("back"));
    await after(5000);
    expect(last()).toStrictEqual({ day: dayWith("back"), lost: 0 });
  });

  it("keeps nothing of before when the next read fails, whole or in part", async () => {
    reader.heard("changed");
    await after(0);
    read.mockResolvedValueOnce(
      dayWith("second", { missing: ["asked"], underway: { items: [] } })
    );
    reader.heard("access");
    await after(3000);
    expect(underway()).toStrictEqual([]);
    read.mockRejectedValueOnce(new Error("Offline"));
    reader.heard("access");
    await after(3000);
    expect(last()).toStrictEqual({ lost: 2 });
  });
});

describe("leaving the page", () => {
  it("shows nothing that comes after, and asks for nothing more", async () => {
    const answer = new Gate();
    read.mockImplementationOnce(async () => {
      await answer.passed();
      return dayWith("late", { refreshInMs: 1 });
    });
    reader.heard("changed");
    await after(0);
    reader.stop();
    answer.open();
    reader.heard("changed");
    reader.ask();
    await after(DAY);
    expect(shown).toStrictEqual([]);
    expect(read).toHaveBeenCalledOnce();
  });
});

const heardAs = (e: CoreEvent): string[] => {
  const news: string[] = [];
  const off = onDayNews((what) => {
    news.push(what);
  });
  heardForDay(e);
  off();
  heardForDay(e);
  return news;
};
const said = (kind: "agent" | "person"): CoreEvent => {
  const message: Message = {
    at: 1,
    author: { id: "x", kind },
    conversationId: "room",
    id: "m",
    text: "Hello",
  };
  return { message, type: "message" };
};

describe("what a page hears", () => {
  it("is what changes their work, apart from what takes some of it away", () => {
    expect(heardAs({ id: "t", type: "team_board" })).toStrictEqual(["changed"]);
    expect(
      heardAs({ conversationId: "room", replies: [], type: "agent_replies" })
    ).toStrictEqual(["changed"]);
    expect(heardAs(said("agent"))).toStrictEqual(["changed"]);
    expect(heardAs({ id: "room", type: "conversation_removed" })).toStrictEqual(
      ["access"]
    );
  });

  it("is not what a person says, nor that the inbox is to be read", () => {
    expect(heardAs(said("person"))).toStrictEqual([]);
    expect(heardAs({ type: "inbox" })).toStrictEqual([]);
  });
});
