import { describe, expect, test } from "vitest";

import { History } from "../History";
import { Message, Snapshot } from "../Models";
import { afterSend, reopened } from "../Outgoing";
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

describe("the end of a conversation, read again", () => {
  const message = (id: string, at: number): Message =>
    Message.decode({ at, conversationId: "c", id, text: id });
  const opened = (): History => {
    const history = new History();
    history.open(
      Snapshot.decode({
        conversations: [{ id: "c", kind: "channel" }],
        messages: [{ at: 11, conversationId: "c", id: "m1", text: "m1" }],
        since: { c: 10 },
      }),
      history.asking(),
      false
    );
    return history;
  };

  test("is asked for whatever is here, and brings what no one told this phone", () => {
    const history = opened();
    const page = history.latest("c");
    expect(page).toMatchObject({
      before: Number.MAX_SAFE_INTEGER,
      conversationId: "c",
    });
    expect(history.counts(page)).toBeTruthy();
    history.found(page, [message("m1", 11), message("m2", 12)]);
    expect([...history.messages.keys()]).toStrictEqual(["m1", "m2"]);
  });

  test("leaves how far back the conversation goes as it was", () => {
    const history = opened();
    history.found(history.latest("c"), [message("m0", 3)]);
    expect(history.older("c")?.before).toBe(10);
    expect(history.whole.has("c")).toBeFalsy();
    history.join({ asked: 99, before: 10, conversationId: "c" }, [], 0);
    history.found(history.latest("c"), []);
    expect(history.older("c")).toBeNull();
    expect(history.latest("c").before).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("brings back nothing deleted since it was asked for, and doesn't count once the conversation went", () => {
    const history = opened();
    const page = history.latest("c");
    history.removed(["m2"]);
    history.found(page, [message("m2", 12)]);
    expect([...history.messages.keys()]).toStrictEqual(["m1"]);
    history.leave("c");
    expect(history.counts(page)).toBeFalsy();
  });
});
