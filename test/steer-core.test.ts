// What the person writes from a running reply's own pill, sent to the real core as the page sends it: sendMessage, with
// the reply it was written for. The steps around this one: test/steer-pill.test.tsx (the pill),
// test/message-retry-identity.test.ts (the store) and test/send-modes.test.ts (the runner).
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Turn } from "../src/core/engines/types";
import type { Agent, Message } from "../src/shared/types";
import { bootCore } from "./helpers/core";
import type { Client } from "./helpers/core";
import { latch } from "./helpers/latch";

// Every call to an engine waits until the test lets it go, so the replies stay at work.
const held = vi.hoisted(() => ({ until: Promise.resolve() }));
vi.mock(import("../src/core/engines/fake"), async (load) => {
  const real = await load();
  return {
    ...real,
    fakeEngine: (...of: Parameters<typeof real.fakeEngine>) => {
      const engine = real.fakeEngine(...of);
      return {
        ...engine,
        async *run(turn: Turn) {
          await held.until;
          yield* engine.run(turn);
        },
      };
    },
  };
});

const SLOW = { timeout: 20_000 };
let ana: Client;
let dm = "";

interface Working {
  asked: string;
  id: string;
  steers: (string | undefined)[];
}
// The replies at work, by the words each one answers, with what was steered into it.
const working = async (): Promise<Working[]> => {
  const { messages } = await ana.call<{ messages: Message[] }>("snapshot");
  const texts = new Map(messages.map((m) => [m.id, m.text]));
  return messages
    .filter((m) => m.conversationId === dm)
    .flatMap(({ id, run }) =>
      run?.status === "working"
        ? {
            asked: texts.get(run.replyTo ?? "") ?? "",
            id,
            steers: run.steps
              .filter((s) => s.kind === "steer")
              .map((s) => s.input),
          }
        : []
    )
    .toSorted((a, b) => a.asked.localeCompare(b.asked));
};
const send = async (text: string, steerTo?: string): Promise<void> => {
  await ana.call("sendMessage", {
    conversationId: dm,
    text,
    ...(steerTo !== undefined && { mode: "steer", steerTo }),
  });
};

describe("a steer sent to the core", () => {
  beforeAll(async () => {
    const core = await bootCore();
    ana = core.connect();
    const { agents } = await ana.call<{ agents: Agent[] }>("snapshot");
    const lia = agents.find((a) => a.handle === "lia")!;
    dm = await ana.call<string>("openDm", { agentId: lia.id });
  }, 60_000);

  it("goes into the reply it was written for alone, from either of two running", async () => {
    const { open, opened } = latch();
    held.until = opened;
    await send("1. the list?");
    await send("2. the dates?");
    await expect.poll(working, SLOW).toHaveLength(2);
    const [list, dates] = await working();
    await send("only the open ones", list!.id);
    await send("only this week", dates!.id);
    await expect.poll(working, SLOW).toStrictEqual([
      { asked: "1. the list?", id: list!.id, steers: ["only the open ones"] },
      { asked: "2. the dates?", id: dates!.id, steers: ["only this week"] },
    ]);
    open();
    await expect.poll(working, SLOW).toStrictEqual([]);
  }, 60_000);
});
