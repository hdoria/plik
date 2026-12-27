// When what a screen asked for and got no answer to is asked for again (src/renderer/src/ask-again.ts). On the screen:
// test/conversation-return-ui.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { askAgain } from "../src/renderer/src/ask-again";
import type { AskAgain } from "../src/renderer/src/ask-again";

// One that never gets an answer, and how many times it was asked for after the first.
const unanswered = (): {
  again: AskAgain;
  leave: () => void;
  times: () => number;
} => {
  let asks = 0;
  const again = askAgain();
  const leave = again.watch(() => {
    asks += 1;
    again.asked();
    again.answered(false);
  });
  again.asked();
  again.answered(false);
  return { again, leave, times: () => asks };
};

describe("asking again for what got no answer", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits a little more each time, and stops after five", () => {
    const { times } = unanswered();
    const seen = [999, 1, 1999, 1, 3999, 1, 7999, 1, 15_999, 1].map((ms) => {
      vi.advanceTimersByTime(ms);
      return times();
    });
    expect(seen).toStrictEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
    vi.advanceTimersByTime(3_600_000);
    expect(times()).toBe(5);
  });

  it("asks at once when the network is back, and as many times again if it drops", () => {
    const { again, times } = unanswered();
    vi.advanceTimersByTime(3_600_000);
    again.back();
    expect(times()).toBe(6);
    vi.advanceTimersByTime(3_600_000);
    expect(times()).toBe(11);
  });

  it("asks for the person after the last time, and no more than once a second", () => {
    const { again, times } = unanswered();
    vi.advanceTimersByTime(3_600_000);
    for (let turn = 0; turn < 100; turn += 1) {
      again.want();
      vi.advanceTimersByTime(10);
    }
    expect(times()).toBe(6);
    again.want();
    expect(times()).toBe(7);
  });

  it("asks at once for another movement of the hand, and once for all of it", () => {
    const { again, times } = unanswered();
    again.want();
    expect(times()).toBe(0);
    again.moves();
    for (let told = 0; told < 10; told += 1) {
      again.want();
    }
    expect(times()).toBe(1);
    again.moves();
    again.want();
    expect(times()).toBe(2);
  });

  it("asks for nothing that came, was never lost or is on its way", () => {
    const ask = vi.fn<() => void>();
    const again = askAgain();
    again.watch(ask);
    const press = (): void => {
      again.back();
      vi.advanceTimersByTime(60_000);
      again.moves();
      again.want();
    };
    press();
    again.asked();
    press();
    again.answered(true);
    press();
    // Lost, and then asked for by something else, such as a scroll.
    again.answered(false);
    again.asked();
    press();
    expect(ask).not.toHaveBeenCalled();
  });

  it("starts from the first wait again once an answer came", () => {
    const ask = vi.fn<() => void>();
    const again = askAgain();
    again.watch(ask);
    for (const came of [false, false, false, true, false]) {
      again.answered(came);
    }
    vi.advanceTimersByTime(1000);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("starts from the first wait again for what is asked for next", () => {
    const { again, leave } = unanswered();
    vi.advanceTimersByTime(3_600_000);
    leave();
    const ask = vi.fn<() => void>();
    again.watch(ask);
    again.asked();
    again.answered(false);
    vi.advanceTimersByTime(1000);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("starts from the first wait for one that the drop that just ended took", () => {
    const { again, times } = unanswered();
    vi.advanceTimersByTime(3_600_000);
    again.asked();
    again.back();
    again.answered(false);
    vi.advanceTimersByTime(1000);
    expect(times()).toBe(6);
  });

  it("asks again for a refusal only when the person wants it", () => {
    const ask = vi.fn<() => void>();
    const again = askAgain();
    again.watch(ask);
    again.asked();
    again.answered("refused");
    vi.advanceTimersByTime(3_600_000);
    again.back();
    vi.advanceTimersByTime(3_600_000);
    expect(ask).not.toHaveBeenCalled();
    again.want();
    expect(ask).toHaveBeenCalledOnce();
    again.want();
    expect(ask).toHaveBeenCalledOnce();
  });

  it("asks again by itself for what is lost after a refusal", () => {
    const { again, times } = unanswered();
    again.asked();
    again.answered("refused");
    again.want();
    vi.advanceTimersByTime(1000);
    again.want();
    expect(times()).toBe(1);
    vi.advanceTimersByTime(3_600_000);
    expect(times()).toBe(6);
  });

  it("asks for nothing once the screen is gone, not even for an answer lost after that", () => {
    const { again, leave, times } = unanswered();
    leave();
    vi.advanceTimersByTime(60_000);
    again.answered(false);
    vi.advanceTimersByTime(60_000);
    again.back();
    again.want();
    expect(times()).toBe(0);
  });
});
