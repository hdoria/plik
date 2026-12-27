import { beforeEach, describe, expect, test, vi } from "vitest";

import { History } from "../History";
import { MessageIndex } from "../MessageIndex";
import { Message, Snapshot } from "../Models";
import { threadForReply, ThreadRoots } from "../ThreadRoots";
import type { ThreadLook, ThreadStanding } from "../ThreadRoots";

const message = (id: string, at: number, more: object = {}): Message =>
  Message.decode({
    at,
    author: { id: "p", kind: "person" },
    conversationId: "c",
    id,
    text: id,
    ...more,
  } as never);

let roots: ThreadRoots;
const root = message("r", 1);
const standing = (here: Message | null = null, online = true): ThreadStanding =>
  roots.standing("r", "c", here, online);

beforeEach(() => {
  roots = new ThreadRoots();
});

describe("where the first message of a thread is", () => {
  test("is not known until the server says, and with no line stays in doubt", () => {
    expect([standing(), standing(null, false)]).toStrictEqual([
      "looking",
      "unsure",
    ]);
  });

  test("is here with the message, whatever was said before", () => {
    roots.removed(["r"]);
    expect([
      standing(root),
      standing(root, false),
      standing(message("r", 1, { deletedAt: 2 })),
    ]).toStrictEqual(["here", "here", "here"]);
  });

  test("is gone when the server says so, also with no line after", () => {
    roots.removed(["r", "x"]);
    expect([standing(), standing(null, false)]).toStrictEqual(["gone", "gone"]);
  });

  test("is gone when it is of another conversation", () => {
    expect(
      standing(message("r", 1, { conversationId: "other" }))
    ).toStrictEqual("gone");
  });

  test("is asked again with each whole state", async () => {
    roots.removed(["r"]);
    roots.opened();
    expect(standing()).toBe("looking");
    await roots.look("r", async () => await Promise.reject(new Error("no")));
    roots.opened();
    expect(standing()).toBe("looking");
  });

  test("counts the whole states, and nothing else, for the screen to ask with each", async () => {
    const before = roots.round;
    roots.removed(["r"]);
    await roots.look("r", async () => await Promise.resolve("gone"));
    expect(roots.round).toBe(before);
    roots.opened();
    expect(roots.round).toBe(before + 1);
  });
});

test("without it a thread shows nothing, and never the conversation", () => {
  const index = new MessageIndex();
  for (const m of [
    message("a", 1),
    message("r", 2),
    message("r1", 3, { threadId: "r" }),
    message("o", 4, { conversationId: "other" }),
  ]) {
    index.put(m);
  }
  const rows = (thread: string | null): string[] =>
    index.rows("c", thread, false).map(({ id }) => id);
  expect([rows(null), rows("r"), rows("o")]).toStrictEqual([
    ["a", "r"],
    ["r", "r1"],
    [],
  ]);
  index.remove(["r"]);
  expect([rows("r"), rows(null)]).toStrictEqual([[], ["a"]]);
});

describe("a look for it", () => {
  test.each<[ThreadLook, ThreadStanding]>([
    ["gone", "gone"],
    ["here", "looking"],
    ["unsure", "unsure"],
  ])("that ends %s leaves it %s", async (found, left) => {
    await roots.look("r", async () => await Promise.resolve(found));
    expect(standing()).toBe(left);
  });

  test("that fails says nothing of it, and undoes nothing that the server said", async () => {
    const fails = async (): Promise<ThreadLook> =>
      await Promise.reject(new Error("no answer"));
    await roots.look("r", fails);
    expect(standing()).toBe("unsure");
    roots.removed(["r"]);
    await roots.look("r", fails);
    expect(standing()).toBe("gone");
  });

  test("is one for everybody who waits, and another once it ended", async () => {
    let bring: (found: ThreadLook) => void = () => null;
    const ask = vi.fn<() => Promise<ThreadLook>>(
      async () =>
        await new Promise((done) => {
          bring = done;
        })
    );
    const both = Promise.all([roots.look("r", ask), roots.look("r", ask)]);
    expect(ask).toHaveBeenCalledTimes(1);
    bring("unsure");
    await both;
    const again = roots.look("r", ask);
    expect([ask.mock.calls.length, standing()]).toStrictEqual([2, "looking"]);
    bring("gone");
    await again;
    expect(standing()).toBe("gone");
  });

  test("asks again when the answer came too late, and not for ever", async () => {
    const ask = vi
      .fn<() => Promise<ThreadLook>>()
      .mockResolvedValueOnce("stale")
      .mockResolvedValueOnce("gone")
      .mockResolvedValue("stale");
    await roots.look("r", ask);
    expect([ask.mock.calls.length, standing()]).toStrictEqual([2, "gone"]);
    roots.opened();
    await roots.look("r", ask);
    expect([ask.mock.calls.length, standing()]).toStrictEqual([5, "unsure"]);
  });
});

describe("a thread read on its own", () => {
  let history: History;
  const snapshot = (messages: object[]): Snapshot =>
    Snapshot.decode({
      conversations: [{ id: "c", kind: "channel", name: "c" }],
      messages,
      since: { c: 10 },
      you: "me",
    } as never);
  const json = (id: string, at: number): object => ({
    at,
    author: { id: "p", kind: "person" },
    conversationId: "c",
    id,
    text: id,
  });
  const has = (id: string): boolean => history.messages.has(id);

  beforeEach(() => {
    history = new History();
    history.open(snapshot([json("last", 11)]), history.asking(), false);
  });

  test("comes with its replies, and is as the server has it", () => {
    const thread = [message("r", 1), message("r1", 2, { threadId: "r" })];
    expect(history.joinThread("c", "r", history.asking(), thread)).toBe(true);
    expect([has("r"), has("r1"), history.sure("r")]).toStrictEqual([
      true,
      true,
      true,
    ]);
  });

  test("brings back nothing deleted since it was asked for", () => {
    const asked = history.asking();
    history.removed(["r"]);
    expect(history.joinThread("c", "r", asked, [root])).toBe(false);
    expect(has("r")).toBe(false);
  });

  test("takes a first message that the server no longer has, but for one that came since", () => {
    history.heard(root);
    expect(history.joinThread("c", "r", history.asking(), [])).toBe(false);
    expect(has("r")).toBe(false);
    const asked = history.asking();
    history.heard(root);
    expect(history.joinThread("c", "r", asked, [])).toBe(true);
  });

  test("brings nothing of another conversation", () => {
    const other = message("r", 1, { conversationId: "other" });
    expect(history.joinThread("c", "r", history.asking(), [other])).toBe(false);
    expect(has("r")).toBe(false);
  });

  test("is in doubt while its page, from before the whole state, wasn't read again", () => {
    history.joinThread("c", "r", history.asking(), [root]);
    history.open(snapshot([json("last", 11)]), history.asking(), true);
    expect([has("r"), history.sure("r"), history.sure("last")]).toStrictEqual([
      true,
      false,
      true,
    ]);
    history.joinThread("c", "r", history.asking(), [root]);
    expect(history.sure("r")).toBe(true);
  });
});

describe("a reply that waited, with its first message from an older page", () => {
  const whole = Snapshot.decode({
    conversations: [{ id: "c", kind: "channel", name: "c" }],
    messages: [],
    since: { c: 10 },
    you: "me",
  } as never);
  let history: History;
  let roots: ThreadRoots;

  beforeEach(() => {
    history = new History();
    roots = new ThreadRoots();
    history.open(whole, history.asking(), false);
    history.joinThread("c", "r", history.asking(), [root]);
    history.open(whole, history.asking(), true);
  });

  /** As the Store does: what each question to the server brings, or that it fails. */
  const go = async (
    answer: () => readonly Message[]
  ): Promise<[ThreadStanding, ThreadStanding]> => {
    const shown = (): ThreadStanding =>
      roots.standing("r", "c", history.messages.get("r") ?? null, true);
    const found = await threadForReply(
      () => history.sure("r"),
      async () => {
        await roots.look("r", async () => {
          const asked = history.asking();
          const thread = await Promise.resolve(answer());
          if (!history.counts({ asked, conversationId: "c" })) {
            return "stale";
          }
          return history.joinThread("c", "r", asked, thread) ? "here" : "gone";
        });
        return shown();
      }
    );
    return [found, shown()];
  };

  test("stays when the server fails, with the thread still on the screen", async () => {
    const failed = await go(() => {
      throw new Error("no answer");
    });
    expect(failed).toStrictEqual(["unsure", "here"]);
  });

  test("stays when another whole state comes before each answer", async () => {
    const answer = vi.fn<() => Message[]>(() => {
      history.open(whole, history.asking(), true);
      return [root];
    });
    await expect(go(answer)).resolves.toStrictEqual(["unsure", "here"]);
    expect(answer).toHaveBeenCalledTimes(3);
  });

  test("goes once the server answers, and asks nothing more", async () => {
    const answer = vi.fn<() => Message[]>(() => [root]);
    await expect(go(answer)).resolves.toStrictEqual(["here", "here"]);
    await expect(go(answer)).resolves.toStrictEqual(["here", "here"]);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("stays when the server no longer has it", async () => {
    await expect(go(() => [])).resolves.toStrictEqual(["gone", "gone"]);
  });
});
