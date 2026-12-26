import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { History } from "../History";
import { delay } from "../L";
import { Message, Snapshot } from "../Models";
import { Outgoing, afterSend, mayRepeat, reopened } from "../Outgoing";
import { SameSend } from "../SameSend";

/** A message that may have arrived without this phone hearing of it. The iPhone's core has the same cases. */
describe("a message of the queue, once it was sent", () => {
  test("is over when the server has it, and when the person lost the conversation", () => {
    for (const checked of [true, false]) {
      expect(afterSend("sent", false, checked)).toBe("over");
      for (const end of ["sent", "refused", "unsure", "unsent"] as const) {
        expect(afterSend(end, true, checked)).toBe("over");
      }
    }
  });

  test("whose line went first is checked again once, and is in no doubt", () => {
    expect(afterSend("unsent", false, false)).toStrictEqual({
      state: "queued",
    });
    expect(afterSend("unsent", false, true)).toStrictEqual({ state: "failed" });
  });

  test("refused stays without a doubt, and with one when no one knows whether it arrived", () => {
    for (const checked of [true, false]) {
      expect(afterSend("refused", false, checked)).toStrictEqual({
        state: "failed",
      });
      expect(afterSend("unsure", false, checked)).toStrictEqual({
        doubt: true,
        state: "failed",
      });
    }
  });

  test("on its way when the app closed is in doubt when it opens, and the others are as they were", () => {
    expect(reopened("sending")).toStrictEqual({ doubt: true, state: "failed" });
    expect(reopened("queued")).toStrictEqual({ state: "queued" });
    expect(reopened("failed")).toStrictEqual({ state: "failed" });
  });
});

test("a message in doubt may be there twice once the server knows its id no more, and one that never went can't", () => {
  const [hour, now] = [60 * 60_000, Date.now()];
  const week = 7 * 24 * hour;
  expect(mayRepeat({ created: now - week + 2 * hour, doubt: true })).toBeFalsy();
  // A little before the server's own week, for what the way there takes.
  expect(mayRepeat({ created: now - week + 60_000, doubt: true })).toBeTruthy();
  expect(mayRepeat({ created: now - 2 * week, doubt: true })).toBeTruthy();
  expect(mayRepeat({ created: now - 2 * week })).toBeFalsy();
});

describe("the id of a message that isn't in the queue", () => {
  test("is the same for the same words in the same conversation, until the server has them", () => {
    const sends = new SameSend();
    const first = sends.id("c", "Hi");
    expect(sends.id("c", "Hi")).toBe(first);
    expect(new Set([first, sends.id("d", "Hi"), sends.id("c", "Hi!")])).toHaveLength(3);
    sends.went("d", "Hi");
    expect(sends.id("c", "Hi")).toBe(first);
    sends.went("c", "Hi");
    expect(sends.id("c", "Hi")).not.toBe(first);
  });

  test("is another one once what was written is gone", () => {
    const sends = new SameSend();
    const first = sends.id("c", "Hi");
    sends.clear();
    expect(sends.id("c", "Hi")).not.toBe(first);
  });
});

describe("a message looked for, once its answer said nothing sure", () => {
  const now = Date.now();
  const message = (id: string, at: number, text = id): Message =>
    Message.decode({ at, conversationId: "c", id, text });
  const mine = message("mine", now, "Hi");
  const opened = (
    history: History,
    messages: { at: number; conversationId: string; id: string; text: string }[],
    since: number,
    asked = history.asking()
  ): void => {
    history.open(
      Snapshot.decode({
        conversations: [{ id: "c", kind: "channel" }],
        messages,
        since: { c: since },
      }),
      asked,
      true
    );
  };
  let history: History;
  let shown: string[][];
  let left: boolean;
  /** The message was here as the send was told to be over. */
  let inPlace: boolean;
  let isMine: boolean;
  /** Null: a server that keeps no id. */
  let again: (() => Promise<boolean>) | null;
  /** `reload`: whether the whole state came. It takes a while, and `shown` has what was here as it was asked for. */
  const looked = async (
    read: () => Promise<Message[]>,
    reload = (): boolean => true
  ): Promise<string> => {
    const outgoing = new Outgoing("c", null, "Hi", history.messages.values());
    const end = outgoing.lookedFor({
      again,
      here: () => history.messages.values(),
      isMine: () => isMine,
      left: () => left,
      read,
      reload: async () => {
        shown.push([...history.messages.keys()]);
        await delay(700);
        return reload();
      },
    });
    void end.then(() => {
      inPlace = history.messages.has("mine");
    });
    await vi.advanceTimersByTimeAsync(12_000);
    return await end;
  };
  beforeEach(() => {
    vi.useFakeTimers({ now });
    history = new History();
    opened(history, [{ at: 11, conversationId: "c", id: "m1", text: "m1" }], 10);
    shown = [];
    left = false;
    isMine = true;
    again = null;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("and found before the whole state came leaves no hole: what is missing between is still asked for", async () => {
    // The line came back after more than a page of news, and its snapshot is on its way.
    const asked = history.asking();
    const last = [
      { at: now - 5, conversationId: "c", id: "tip", text: "tip" },
      { at: now, conversationId: "c", id: "mine", text: "Hi" },
    ];
    const end = await looked(
      async () => await Promise.resolve([message("tip", now - 5), mine]),
      () => {
        opened(history, last, now - 5, asked);
        return true;
      }
    );
    expect(end).toBe("sent");
    expect(inPlace).toBeTruthy();
    expect(shown).toStrictEqual([["m1"]]);
    expect([...history.messages.keys()].toSorted()).toStrictEqual(["m1", "mine", "tip"]);
    expect(history.older("c")?.before).toBe(now - 5);
  });

  test("and found is sent once the whole state came, also when it is too far back to be in it", async () => {
    const end = await looked(async () => await Promise.resolve([mine]));
    expect([end, inPlace]).toStrictEqual(["sent", false]);
  });

  test("and found, but with no whole state to show it, stays in doubt", async () => {
    const end = await looked(
      async () => await Promise.resolve([mine]),
      () => false
    );
    expect([end, shown]).toStrictEqual(["unsure", [["m1"]]]);
  });

  test("and found is still waited for when the whole state didn't come: another may bring it", async () => {
    setTimeout(() => {
      history.heard(mine);
    }, 5000);
    const end = await looked(
      async () => await Promise.resolve([mine]),
      () => false
    );
    expect([end, inPlace]).toStrictEqual(["sent", true]);
  });

  test("says nothing sure to who signed out as the whole state came", async () => {
    const end = await looked(
      async () => await Promise.resolve([mine]),
      () => {
        left = true;
        return true;
      }
    );
    expect(end).toBe("unsure");
  });

  test("is on this phone already: nothing is asked for again", async () => {
    const end = await looked(async () => {
      history.heard(mine);
      return await Promise.resolve([]);
    });
    expect([end, shown]).toStrictEqual(["sent", []]);
  });

  test("isn't there, or can't be read: it stays in doubt", async () => {
    await expect(looked(async () => await Promise.resolve([message("m2", now)]))).resolves.toBe("unsure");
    await expect(looked(async () => await Promise.reject(new Error("offline")))).resolves.toBe("unsure");
    expect(shown).toStrictEqual([]);
  });

  test("and found late still shows, for the person who checks the conversation", async () => {
    const end = await looked(
      async () =>
        await new Promise((resolve) => {
          setTimeout(resolve, 15_000, [mine]);
        })
    );
    expect([end, shown]).toStrictEqual(["unsure", []]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown).toHaveLength(1);
  });

  describe("on a server that keeps the id of a send", () => {
    const asked = vi.fn<() => Promise<boolean>>();
    const found = async (): Promise<Message[]> => await Promise.resolve([mine]);
    beforeEach(() => {
      asked.mockReset().mockResolvedValue(true);
      again = asked;
    });

    test("is asked for again once when some with its words are found, and is sent if the server has it", async () => {
      await expect(looked(found)).resolves.toBe("sent");
      expect([asked.mock.calls, shown]).toStrictEqual([[[]], [["m1"]]]);
    });

    test("may not be the one on this phone: the whole state still comes to show it", async () => {
      const end = await looked(async () => {
        history.heard(mine);
        return await Promise.resolve([]);
      });
      expect([end, asked.mock.calls, shown]).toStrictEqual(["sent", [[]], [["m1", "mine"]]]);
    });

    test("stays in doubt when the server didn't say so, isn't asked for a third time, and what was found is shown", async () => {
      asked.mockResolvedValue(false);
      await expect(looked(found)).resolves.toBe("unsure");
      expect([asked.mock.calls, shown]).toStrictEqual([[[]], [["m1"]]]);
    });

    test("is asked for once also when the whole state didn't come", async () => {
      await expect(looked(found, () => false)).resolves.toBe("unsure");
      expect([asked.mock.calls, shown]).toStrictEqual([[[]], [["m1"]]]);
    });

    test("that it has isn't taken for the other one on this phone, when the whole state didn't come", async () => {
      const end = await looked(
        async () => {
          history.heard(message("other", now, "Hi"));
          return await Promise.resolve([]);
        },
        () => false
      );
      expect([end, asked.mock.calls]).toStrictEqual(["unsure", [[]]]);
    });

    test("that it has is sent once it gets to this phone, though the whole state didn't come", async () => {
      setTimeout(() => {
        history.heard(mine);
      }, 5000);
      const end = await looked(
        async () => {
          history.heard(message("other", now, "Hi"));
          return await Promise.resolve([]);
        },
        () => false
      );
      expect([end, inPlace, asked.mock.calls]).toStrictEqual(["sent", true, [[]]]);
    });

    test("isn't asked for when nothing like it was found, or was only found late", async () => {
      await expect(looked(async () => await Promise.resolve([]))).resolves.toBe("unsure");
      const late = async (): Promise<Message[]> =>
        await new Promise((resolve) => {
          setTimeout(resolve, 15_000, [mine]);
        });
      await expect(looked(late)).resolves.toBe("unsure");
      await vi.advanceTimersByTimeAsync(5000);
      expect([asked.mock.calls, shown]).toStrictEqual([[], [["m1"]]]);
    });

    test("isn't asked for once the server may not know its id any more", async () => {
      const end = await looked(async () => {
        // The app slept through the search.
        vi.setSystemTime(now + 7 * 24 * 60 * 60_000);
        return await found();
      });
      expect([end, asked.mock.calls]).toStrictEqual(["unsure", []]);
    });

    test("says and shows nothing to who signed out as it was asked for", async () => {
      asked.mockImplementation(async () => {
        left = true;
        return await Promise.resolve(true);
      });
      await expect(looked(found)).resolves.toBe("unsure");
      expect(shown).toStrictEqual([]);
    });
  });

  test("isn't the same words of someone else", async () => {
    isMine = false;
    history.heard(message("theirs", now, "Hi"));
    const end = await looked(async () => await Promise.resolve([mine]));
    expect([end, shown]).toStrictEqual(["unsure", []]);
  });

  test("isn't looked for in the next session", async () => {
    setTimeout(() => {
      left = true;
      history.heard(mine);
    }, 1200);
    const end = await looked(async () => await Promise.resolve([]));
    expect(end).toBe("unsure");
  });

  test("asks nothing for the next session", async () => {
    const end = await looked(async () => {
      left = true;
      return await Promise.resolve([mine]);
    });
    expect([end, shown]).toStrictEqual(["unsure", []]);
  });
});
