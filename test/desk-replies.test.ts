import { describe, expect, it, vi } from "vitest";

import { DeskReplies } from "../src/core/desk-replies.ts";
import type {
  DeskReplyLimits,
  DeskReplyTurn,
  ReplyPlace,
} from "../src/core/desk-replies.ts";
import { ReplyPlaces } from "../src/core/reply-places.ts";

const placeIn = (places: ReplyPlaces): ReplyPlace => {
  const place = places.enter();
  if (place === undefined) {
    throw new Error("No place");
  }
  return place;
};

const held = async (signal: AbortSignal): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- work waits until its turn is over
  await new Promise<void>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true }
    );
  });
};

const setup = (limits: Partial<DeskReplyLimits> = {}, capacity = 1) => {
  const replies = new DeskReplies(limits);
  const places = new ReplyPlaces(capacity, () => {});
  let ready = true;
  let allowed = true;
  const revoked = new Set<string>();
  let turn = 0;
  const desktop = {
    enter: async () => await Promise.resolve({ id: "desk", turn: (turn += 1) }),
    leave: vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    }),
    ready: async () => await Promise.resolve(ready),
  };
  const start = (
    personId: string,
    work: (turn: DeskReplyTurn) => Promise<void>,
    agentId = "agent"
  ) => {
    const stop = new AbortController();
    const place = placeIn(places);
    const result = replies
      .run(
        { agentId, personId, place, signal: stop.signal },
        {
          ...desktop,
          allowed: async () =>
            await Promise.resolve(allowed && !revoked.has(personId)),
        },
        work
      )
      .finally(() => {
        place.give();
      });
    return { result, stop };
  };
  return {
    desktop,
    personUsesDesk: (has: boolean) => {
      if (has) {
        replies.pause("agent");
      }
      ready = !has;
      replies.wake();
    },
    places,
    replies,
    revoke: (personId?: string) => {
      if (personId === undefined) {
        allowed = false;
      } else {
        revoked.add(personId);
      }
    },
    start,
  };
};

describe("replies using a desktop", () => {
  it("wait in order without a place and turn away the fourth waiting reply", async () => {
    const { personUsesDesk, places, start } = setup();
    personUsesDesk(true);
    const order: string[] = [];
    const turn = (person: string) => async () => {
      order.push(person);
      await Promise.resolve();
    };
    const first = start("first", turn("first"));
    const second = start("second", turn("second"));
    const third = start("third", turn("third"));
    const full = start("fourth", turn("fourth"));
    await expect(full.result).resolves.toBe("busy");
    expect(order).toStrictEqual([]);
    expect(places.hasRoom).toBeTruthy();
    personUsesDesk(false);
    await expect(
      Promise.all([first.result, second.result, third.result])
    ).resolves.toStrictEqual(["done", "done", "done"]);
    expect(order).toStrictEqual(["first", "second", "third"]);
  });

  it("gives the same result when the wait runs out and lets someone else try", async () => {
    const { personUsesDesk, replies, start } = setup({ waitMs: 75 });
    personUsesDesk(true);
    const work = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const waiting = start("one", work);
    await expect(waiting.result).resolves.toBe("busy");
    expect(work).not.toHaveBeenCalled();
    expect(replies.has("agent")).toBeFalsy();
    personUsesDesk(false);
    await expect(start("one", work).result).resolves.toBe("done");
    expect(work).toHaveBeenCalledOnce();
  });

  it("allows one place in line per person, and removes a stopped wait", async () => {
    const { personUsesDesk, places, start } = setup();
    personUsesDesk(true);
    const work = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    const first = start("one", work);
    const other = start("one", work, "other-agent");
    await expect(other.result).resolves.toBe("busy");
    expect(places.hasRoom).toBeTruthy();
    first.stop.abort();
    await expect(first.result).resolves.toBe("ended");
    expect(work).not.toHaveBeenCalled();
  });

  it("drops the old turn and waits with the area reserved for a free place", async () => {
    const { personUsesDesk, places, replies, start } = setup();
    const rounds: DeskReplyTurn[] = [];
    let old: (() => void) | undefined;
    const first = start("one", async (turn) => {
      rounds.push(turn);
      if (!turn.resumed) {
        // oxlint-disable-next-line promise/avoid-new -- a late result from the first turn
        await new Promise<void>((resolve) => {
          old = resolve;
        });
      }
    });
    await vi.waitFor(
      () => {
        expect(rounds).toHaveLength(1);
      },
      { interval: 5 }
    );
    personUsesDesk(true);
    expect(rounds[0]?.signal.aborted).toBeTruthy();
    const other = placeIn(places);
    personUsesDesk(false);
    expect(rounds).toHaveLength(1);
    expect(replies.has("agent")).toBeTruthy();
    other.give();
    await expect(first.result).resolves.toBe("done");
    old?.();
    expect(rounds).toMatchObject([
      { resumed: false, turn: 1 },
      { resumed: true, turn: 2 },
    ]);
    expect(places.hasRoom).toBeTruthy();
  });

  it.each([true, false])(
    "ends a pause that ran out, with a person still using it: %s",
    async (withPerson) => {
      const { personUsesDesk, places, replies, start } = setup({ pauseMs: 80 });
      const work = vi.fn<(turn: DeskReplyTurn) => Promise<void>>(
        async (turn) => {
          await held(turn.signal);
        }
      );
      const first = start("one", work);
      await vi.waitFor(
        () => {
          expect(work).toHaveBeenCalledOnce();
        },
        {
          interval: 5,
        }
      );
      personUsesDesk(true);
      const other = placeIn(places);
      if (!withPerson) {
        personUsesDesk(false);
      }
      await expect(first.result).resolves.toBe("needs-person");
      expect(work).toHaveBeenCalledOnce();
      expect(replies.has("agent")).toBeFalsy();
      other.give();
      expect(places.hasRoom).toBeTruthy();
    }
  );

  it("adds the time spent in each pause", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const { personUsesDesk, replies, start } = setup({
      pauseMs: 500,
      pausesMs: 700,
    });
    const work = vi.fn<(turn: DeskReplyTurn) => Promise<void>>(async (turn) => {
      await held(turn.signal);
    });
    try {
      const first = start("one", work);
      await vi.waitFor(
        () => {
          expect(work).toHaveBeenCalledOnce();
        },
        {
          interval: 5,
        }
      );
      personUsesDesk(true);
      clock.mockReturnValue(now + 400);
      personUsesDesk(false);
      await vi.waitFor(
        () => {
          expect(work).toHaveBeenCalledTimes(2);
        },
        {
          interval: 5,
        }
      );
      personUsesDesk(true);
      clock.mockReturnValue(now + 701);
      personUsesDesk(false);
      await expect(first.result).resolves.toBe("needs-person");
      expect(work).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      replies.stop();
    }
  });

  it("releases a revoked waiter's place before it reaches the front", async () => {
    const { personUsesDesk, replies, revoke, start } = setup();
    personUsesDesk(true);
    const order: string[] = [];
    const turn = (person: string) => async () => {
      order.push(person);
      await Promise.resolve();
    };
    const first = start("first", turn("first"));
    const second = start("second", turn("second"));
    const third = start("third", turn("third"));
    revoke("second");
    await replies.recheck();
    const fourth = start("fourth", turn("fourth"));
    personUsesDesk(false);
    await expect(
      Promise.all([first.result, second.result, third.result, fourth.result])
    ).resolves.toStrictEqual(["done", "ended", "done", "done"]);
    expect(order).toStrictEqual(["first", "third", "fourth"]);
  });

  it("cuts the turn on a revoked access check", async () => {
    const { replies, revoke, start } = setup();
    const work = vi.fn<(turn: DeskReplyTurn) => Promise<void>>(async (turn) => {
      await held(turn.signal);
    });
    const first = start("one", work);
    await vi.waitFor(
      () => {
        expect(work).toHaveBeenCalledOnce();
      },
      {
        interval: 5,
      }
    );
    revoke();
    await replies.recheck("agent");
    await expect(first.result).resolves.toBe("ended");
    expect(work.mock.calls[0]?.[0].signal.aborted).toBeTruthy();
  });

  it("releases the area and place when the box does not pass the turn", async () => {
    const { desktop, places, replies, start } = setup();
    const enter = vi.spyOn(desktop, "enter");
    enter.mockRejectedValueOnce(new Error("No box"));
    const work = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    await expect(start("one", work).result).rejects.toThrow("No box");
    expect(work).not.toHaveBeenCalled();
    expect(desktop.leave).toHaveBeenCalledOnce();
    expect(replies.has("agent")).toBeFalsy();
    expect(places.hasRoom).toBeTruthy();
    await expect(start("two", work).result).resolves.toBe("done");
  });
});
