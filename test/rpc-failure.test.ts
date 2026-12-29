// How a call that fails reaches the page (rpc.ts): a refusal says what it was,
// and a server that broke isn't one, so nothing is taken as decided.
import { afterEach, beforeAll, describe, expect, it, test, vi } from "vitest";

import { catalogs, L, setLang } from "../src/shared/lang";
import { FAILED } from "../src/shared/rpc";
import type { Method } from "../src/shared/rpc";
import { COUNTED } from "../src/shared/usage-actions";

type Answer =
  | { code?: string; error: string }
  | { transport: number }
  // The server took the call, and nothing ever came back.
  | "nothing";

let answer: Answer;
const page = new EventTarget();
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id }: { id: number }): void => {
    const given = answer;
    if (given === "nothing") {
      return;
    }
    queueMicrotask(() => {
      port.onmessage({ data: { id, ...given } });
    });
  },
};
const connectPage = (): void => {
  const event = new Event("message");
  Object.assign(event, { data: "core:port", ports: [port], source: page });
  page.dispatchEvent(event);
};
Object.assign(globalThis, {
  window: Object.assign(page, { tucano: { connect: connectPage } }),
});

const { call, callWithTimeout, connect } =
  await import("../src/renderer/src/rpc");
const { FailedError, NoAnswer, Refused } =
  await import("../src/renderer/src/rpc-errors");

beforeAll(async () => {
  await connect(vi.fn<() => void>());
});

const failure = async (given: Answer): Promise<unknown> => {
  answer = given;
  return await call("exportAgents", { agentIds: [] }).catch(
    (error: unknown) => error
  );
};

test("a refusal keeps which one it is", async () => {
  const refused = await failure({ code: "changed", error: "It changed." });
  expect(refused).toBeInstanceOf(Refused);
  expect(refused).toMatchObject({ code: "changed", message: "It changed." });
});

test("a server that failed has its words, and is no refusal", async () => {
  const failed = await failure({ code: FAILED, error: "Try again." });
  expect(failed).toMatchObject({ message: "Try again." });
  expect(failed).toBeInstanceOf(FailedError);
  expect(failed).not.toBeInstanceOf(Refused);
});

test("a refusal that doesn't say which one it is isn't taken for a failure", async () => {
  const refused = await failure({ error: "Not yours to read." });
  expect(refused).toMatchObject({ message: "Not yours to read." });
  expect(refused).not.toBeInstanceOf(FailedError);
  expect(refused).not.toBeInstanceOf(NoAnswer);
});

test("no answer is neither", async () => {
  await expect(failure({ transport: 502 })).resolves.toBeInstanceOf(NoAnswer);
});

// Who asked for one of these finds out in the conversation whether it was done.
const IN_A_CONVERSATION = [
  "answerDecision",
  "answerQuestion",
  "archiveThread",
  "cancelAgentReply",
  "cancelQuestion",
  "cancelRequest",
  "confirmQuestion",
  "continueAgentReply",
  "continueJob",
  "continueRun",
  "deleteMessage",
  "editMessage",
  "muteReach",
  "openDm",
  "openPair",
  "react",
  "retryAgentReply",
  "retryRun",
  "sendMessage",
  "showVersion",
  "stopBackground",
  "stopRun",
  "submitDecisions",
];
const isMethod = (name: string): name is Method => Object.hasOwn(COUNTED, name);
const METHODS = Object.keys(COUNTED).filter(isMethod);

// Both ways to have no answer: the request that failed, and the time that ran out.
describe.each<[string, Answer]>([
  ["the request fails", { transport: 0 }],
  ["the answer never comes", "nothing"],
])("when %s", (_how, given) => {
  afterEach(() => {
    setLang("en");
  });

  const told = async (method: Method): Promise<string> => {
    answer = given;
    const error: unknown = await callWithTimeout(5, method, {
      id: "one",
    }).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(NoAnswer);
    return error instanceof NoAnswer ? error.message : "";
  };

  it("only what is of a conversation sends the person to it", async () => {
    setLang("en");
    const words = await Promise.all(
      METHODS.map(async (method) => ({ method, said: await told(method) }))
    );
    const sentTo = (sentence: string): string[] =>
      words
        .filter(({ said }) => said === sentence)
        .map(({ method }) => method)
        .toSorted();
    expect(sentTo(L("ui.rpc.noConfirmation"))).toStrictEqual(IN_A_CONVERSATION);
    expect(sentTo(L("ui.rpc.changeNotConfirmed"))).toHaveLength(
      METHODS.length - IN_A_CONVERSATION.length
    );
  });

  it.each([
    ["en", "conversation", "The server didn’t confirm the change."],
    ["pt", "conversa", "O servidor não confirmou a mudança."],
    ["tr", "konuşma", "Sunucu değişikliği onaylamadı."],
  ])(
    "in %s, a change made elsewhere is to be looked for itself",
    async (language, conversation, unconfirmed) => {
      setLang(language);
      await expect(told("sendMessage")).resolves.toContain(conversation);
      const elsewhere = await told("updateAgent");
      expect(elsewhere).toBe(
        catalogs()[language]?.["ui.rpc.changeNotConfirmed"]
      );
      expect(elsewhere.startsWith(`${unconfirmed} `)).toBeTruthy();
      expect(elsewhere).not.toContain(conversation);
    }
  );
});
