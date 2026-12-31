// The renderer's real store and RPC, with only the other end of the port replaced.
import { beforeEach, expect, test, vi } from "vitest";

import { FAILED } from "../src/shared/rpc";
import type { CoreEvent, Request, Response, Wire } from "../src/shared/rpc";
import type { Conversation, Message } from "../src/shared/types";

const room: Conversation = {
  id: "room",
  kind: "channel",
  members: [],
  name: "room",
};
const root: Message = {
  at: 1,
  author: { kind: "person", id: "me" },
  conversationId: room.id,
  id: "root",
  text: "first",
};
const reply: Message = {
  ...root,
  id: "reply",
  threadId: root.id,
  text: "second",
};
const answer =
  vi.fn<
    (
      method: string,
      params: unknown
    ) => Omit<Response, "id"> & { transport?: number }
  >();
const respond = ({ method, params }: Request): Omit<Response, "id"> => {
  if (method === "snapshot") {
    return { result: snapshot };
  }
  if (method === "archiveThread") {
    return { error: "Unknown", code: FAILED };
  }
  return method === "olderMessages" || method === "threadMessages"
    ? answer(method, params)
    : {};
};
const port = {
  onmessage: (_event: { data: Wire }): void => undefined,
  postMessage(req: Request): void {
    queueMicrotask(() => {
      port.onmessage({ data: { id: req.id, ...respond(req) } });
    });
  },
};
const emit = (event: CoreEvent): void => {
  port.onmessage({ data: { event } });
};
let signedOut = false;
const createWindow = () => {
  const browser = Object.assign(new EventTarget(), {
    tucano: {
      connect(): void {
        browser.dispatchEvent(
          Object.assign(new Event("message"), {
            source: browser,
            data: "core:port",
            ports: [port],
          })
        );
      },
      isSignedOut: () => signedOut,
      onNavigate: (): void => undefined,
      viewing: (): void => undefined,
    },
  });
  return browser;
};
vi.stubGlobal("window", createWindow());
vi.stubGlobal("localStorage", { getItem: () => null });
const store = await import("../src/renderer/src/store");
let snapshot: unknown;
const open = async (
  mode: "pages" | "old" | "sqlite" = "pages",
  messages: Message[] = []
): Promise<void> => {
  vi.stubGlobal("window", createWindow());
  snapshot = {
    agents: [],
    approvals: [],
    artifacts: [],
    browsers: [],
    computers: [],
    connectors: [],
    conversations: [room],
    memories: [],
    messages,
    people: [],
    routines: [],
    settings: { language: "en" },
    since: { room: 10 },
    skills: [],
    you: "me",
    ...(mode === "sqlite"
      ? {}
      : {
          postgres: {
            methods: [
              "snapshot",
              "olderMessages",
              "threadMessages",
              "archiveThread",
              "markRead",
            ],
            ...(mode === "pages" ? { historyPages: true } : {}),
          },
        }),
  };
  await store.start();
};
const messages = (): Message[] => store.messagesIn(store.getState(), room.id);
const before = { before: 10, conversationId: room.id };
const first = { messages: [root], since: 1, next: "a" };
beforeEach(async () => {
  signedOut = false;
  answer.mockReset().mockReturnValue({ error: "Unexpected call" });
  await open();
});

test("publishes older messages only once all pages arrive, preserving the request, ties and edits", async () => {
  const params = { ...before, through: "reply", reopening: true };
  answer.mockReturnValueOnce({ result: first }).mockImplementationOnce(() => {
    expect(messages()).toStrictEqual([]);
    expect(store.getState().history).toStrictEqual({ room: 10 });
    emit({ type: "message_changed", message: { ...root, text: "edited" } });
    return { result: { messages: [reply], since: 0 } };
  });
  await expect(store.loadOlder(room.id, "reply", true)).resolves.toBeTruthy();
  expect(answer.mock.calls).toStrictEqual([
    ["olderMessages", { ...params, cursor: "" }],
    ["olderMessages", { ...params, cursor: "a" }],
  ]);
  expect(messages().map((m) => m.text)).toStrictEqual(["edited", "second"]);
  expect(store.getState().history).toStrictEqual({});
});

test("keeps earlier messages when the final history page is empty", async () => {
  answer.mockReturnValueOnce({ result: first }).mockImplementationOnce(() => {
    expect(messages()).toStrictEqual([]);
    expect(store.getState().history).toStrictEqual({ room: 10 });
    return { result: { messages: [], since: 0 } };
  });

  await expect(store.loadOlder(room.id)).resolves.toBeTruthy();
  expect(answer.mock.calls).toStrictEqual([
    ["olderMessages", { ...before, cursor: "" }],
    ["olderMessages", { ...before, cursor: "a" }],
  ]);
  expect(messages()).toStrictEqual([root]);
  expect(store.getState().history).toStrictEqual({});
});

test("keeps the root first and joins every page of a thread", async () => {
  answer
    .mockReturnValueOnce({ result: { messages: [root], next: "one" } })
    .mockReturnValueOnce({ result: { messages: [reply] } });
  await expect(store.loadThread(root.id)).resolves.toBeTruthy();
  expect(answer.mock.calls).toStrictEqual([
    ["threadMessages", { rootId: root.id, cursor: "" }],
    ["threadMessages", { rootId: root.id, cursor: "one" }],
  ]);
  expect(messages()).toStrictEqual([root, reply]);
});

test.each(["old", "sqlite"] as const)(
  "preserves the %s protocol after a new opening",
  async (mode) => {
    await open(mode);
    answer
      .mockReturnValueOnce({ result: { messages: [root], since: 0 } })
      .mockReturnValueOnce({ result: [root, reply] });
    await store.loadOlder(room.id);
    await store.loadThread(root.id);
    expect(answer.mock.calls).toStrictEqual([
      ["olderMessages", before],
      ["threadMessages", { rootId: root.id }],
    ]);
    expect(messages()).toStrictEqual([root, reply]);
  }
);

test("checks only the first page after an unconfirmed archive", async () => {
  await open("pages", [root]);
  answer.mockReturnValueOnce({
    result: { messages: [{ ...root, threadArchivedAt: 3 }], next: "another" },
  });
  await store.archiveThread(root.id, true);
  expect(answer.mock.calls).toStrictEqual([
    ["threadMessages", { rootId: root.id, cursor: "" }],
  ]);
  expect(messages()[0]?.threadArchivedAt).toBe(3);
});

test("keeps the reading place when reopening too far away", async () => {
  answer.mockReturnValueOnce({
    result: { messages: [], since: 10, far: true },
  });
  await expect(store.loadOlder(room.id, root.id, true)).resolves.toBe("far");
  expect(store.getState().history).toStrictEqual({ room: 10 });
  expect(answer).toHaveBeenCalledWith("olderMessages", {
    ...before,
    through: root.id,
    reopening: true,
    cursor: "",
  });
});

test.each([
  [{ error: "Refused" }, "refused"],
  [{ code: FAILED, error: "Lost" }, false],
  [{ result: { messages: [reply], since: 0, next: "" } }, false],
  [{ result: { messages: [reply], since: 0, next: 3 } }, false],
  [{ result: { messages: [reply], since: 0, next: "a" } }, false],
  [{ result: { messages: [], since: 0, next: "b" } }, false],
  [{ result: { messages: [null], since: 0 } }, false],
  [{ result: { messages: [reply] } }, false],
] as const)(
  "discards all pages after an incomplete continuation %j",
  async (last, result) => {
    answer.mockReturnValueOnce({ result: first }).mockReturnValueOnce(last);
    await expect(store.loadOlder(room.id)).resolves.toBe(result);
    expect(answer).toHaveBeenCalledTimes(2);
    expect(messages()).toStrictEqual([]);
    expect(store.getState().history).toStrictEqual({ room: 10 });
  }
);

test("stops a thread across a loss of access even if granted again", async () => {
  answer.mockImplementationOnce(() => {
    emit({ type: "conversation_removed", id: room.id, for: "me" });
    emit({ type: "conversation", conversation: room });
    return { result: { messages: [root], next: "more" } };
  });
  await store.loadThread(root.id);
  expect(answer).toHaveBeenCalledOnce();
  expect(messages()).toStrictEqual([]);
});

test("stops before asking for another page after sign-out", async () => {
  answer.mockImplementationOnce(() => {
    signedOut = true;
    return { result: first };
  });
  await expect(store.loadOlder(room.id)).resolves.toBeFalsy();
  expect(answer).toHaveBeenCalledOnce();
  expect(messages()).toStrictEqual([]);
});

test("a thread cannot continue with a legacy answer or messages from a different room", async () => {
  answer
    .mockReturnValueOnce({ result: { messages: [root], next: "a" } })
    .mockReturnValueOnce({ result: [reply] })
    .mockReturnValueOnce({ result: { messages: [root], next: "a" } })
    .mockReturnValueOnce({
      result: { messages: [{ ...reply, conversationId: "elsewhere" }] },
    });
  await expect(store.loadThread(root.id)).resolves.toBeFalsy();
  await expect(store.loadThread(root.id)).resolves.toBeFalsy();
  expect(messages()).toStrictEqual([]);
});

test("a cursor cycle spanning several pages leaves the entire thread out", async () => {
  answer
    .mockReturnValueOnce({ result: { messages: [root], next: "a" } })
    .mockReturnValueOnce({ result: { messages: [reply], next: "b" } })
    .mockReturnValueOnce({
      result: { messages: [{ ...reply, id: "third" }], next: "a" },
    });
  await expect(store.loadThread(root.id)).resolves.toBeFalsy();
  expect(answer).toHaveBeenCalledTimes(3);
  expect(messages()).toStrictEqual([]);
});

test("after the bridge loses a continuation, the next scroll starts again", async () => {
  answer
    .mockReturnValueOnce({ result: first })
    .mockReturnValueOnce({ transport: 0 })
    .mockReturnValueOnce({ result: { messages: [root], since: 0 } });
  await expect(store.loadOlder(room.id)).resolves.toBeFalsy();
  expect(messages()).toStrictEqual([]);
  await expect(store.loadOlder(room.id)).resolves.toBeTruthy();
  expect(answer).toHaveBeenLastCalledWith("olderMessages", {
    ...before,
    cursor: "",
  });
  expect(messages()).toStrictEqual([root]);
});

test("a continuation outside the request's cursor limit is not sent back", async () => {
  answer.mockReturnValueOnce({ result: { ...first, next: "x".repeat(1001) } });
  await expect(store.loadOlder(room.id)).resolves.toBeFalsy();
  expect(answer).toHaveBeenCalledOnce();
  expect(messages()).toStrictEqual([]);
});
