// How often the server reads a person's replies in a conversation for their pages (src/server/postgres-agents.ts,
// `changed`): one read at a time, and one more for all that changed meanwhile, which brings how it all ended. Each read
// waits here until the test lets it go. With real replies: postgres-agent-replies-shown.test.ts.
import { setImmediate as settled } from "node:timers/promises";

import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import type { ChatDelivery } from "../src/core/postgres/chat";
import { PostgresAgentPages } from "../src/server/postgres-agents";
import { AgentRefusal } from "../src/shared/agents";
import { Gate } from "./helpers/gate";

type Parts = ConstructorParameters<typeof PostgresAgentPages>[1];

interface Read {
  end: Gate;
  error?: Error;
}

// The replies are what `state` says when a read begins, as a snapshot of the database is.
const pagesOf = () => {
  const reads: Read[] = [];
  const heard: ChatDelivery[] = [];
  const log = vi.fn<Parts["log"]>();
  const now = { reads: true, state: "none" };
  const parts = {
    chat: {
      announce: (out: ChatDelivery[]) => {
        heard.push(...out);
      },
    },
    log,
    replies: {
      replies: async () => {
        const found = [{ id: now.state }];
        const read: Read = {
          end: new Gate(),
          ...(now.reads
            ? {}
            : { error: new AgentRefusal("not-found", "Not found") }),
        };
        reads.push(read);
        await read.end.passed();
        if (read.error) {
          throw read.error;
        }
        return found;
      },
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what `changed` and `forget` use
  const pages = new PostgresAgentPages(new Pool(), parts as unknown as Parts);
  const change = (state: string): void => {
    now.state = state;
    pages.changed("ana", "general");
  };
  // The read this many places after the first, once it began.
  const read = async (place: number): Promise<Read> =>
    await vi.waitFor(() => {
      const found = reads[place];
      if (found === undefined) {
        throw new Error(`Read ${place} hasn't begun`);
      }
      return found;
    });
  return { change, heard, log, now, pages, read, reads };
};

const news = (state: string) => ({
  event: {
    conversationId: "general",
    replies: [{ id: state }],
    type: "agent_replies",
  },
  to: "ana",
});

describe("the reads of a person's replies, as they change", () => {
  it("reads once more for all that changed during a read, and says how it ended", async () => {
    const { change, heard, read, reads } = pagesOf();
    change("asked");
    const first = await read(0);
    for (const state of ["running", "searching", "writing", "answered"]) {
      change(state);
    }
    await settled();
    expect(reads).toHaveLength(1);
    first.end.open();
    const last = await read(1);
    expect(heard).toStrictEqual([]);
    last.end.open();
    await settled();
    expect(heard).toStrictEqual([news("answered")]);
    expect(reads).toHaveLength(2);
  });

  it("reads once for changes that come together", async () => {
    const { change, heard, read, reads } = pagesOf();
    change("asked");
    change("running");
    change("answered");
    const only = await read(0);
    only.end.open();
    await settled();
    expect(heard).toStrictEqual([news("answered")]);
    expect(reads).toHaveLength(1);
  });

  it("says each change that comes after the news of the one before", async () => {
    const { change, heard, read } = pagesOf();
    change("running");
    const first = await read(0);
    first.end.open();
    await settled();
    change("answered");
    const second = await read(1);
    second.end.open();
    await settled();
    expect(heard).toStrictEqual([news("running"), news("answered")]);
  });

  // The end of a read takes a few steps, all in one instant. A change at each of them, from before the read is looked at
  // to after its news went, is one more to say.
  it("says a change that comes at any step of the end of a read", async () => {
    const ends = await Promise.all(
      Array.from({ length: 20 }, async (_, steps) => {
        const { change, heard, read, reads } = pagesOf();
        change("running");
        const first = await read(0);
        first.end.open();
        for (let step = 0; step < steps; step += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
          await Promise.resolve();
        }
        change("answered");
        const last = await read(1);
        last.end.open();
        await settled();
        return { count: reads.length, heard };
      })
    );
    for (const { count, heard } of ends) {
      expect(count).toBe(2);
      expect(heard.at(-1)).toStrictEqual(news("answered"));
    }
    // Some came too late to hold back what the first read found, and some didn't.
    expect(new Set(ends.map(({ heard }) => heard.length))).toStrictEqual(
      new Set([1, 2])
    );
  });

  it("goes on after a read that fails, with what changed meanwhile and with what changes later", async () => {
    const { change, heard, log, read, reads } = pagesOf();
    const lost = new Error("connection lost");
    change("asked");
    const first = await read(0);
    change("running");
    change("answered");
    first.error = lost;
    first.end.open();
    const second = await read(1);
    second.end.open();
    await settled();
    expect(heard).toStrictEqual([news("answered")]);
    change("tried again");
    const third = await read(2);
    third.error = lost;
    third.end.open();
    await settled();
    change("answered again");
    const fourth = await read(3);
    fourth.end.open();
    await settled();
    expect(heard).toStrictEqual([news("answered"), news("answered again")]);
    expect(log.mock.calls).toStrictEqual([
      ["agentReplies", lost],
      ["agentReplies", lost],
    ]);
    expect(reads).toHaveLength(4);
  });

  it("tells nothing to someone who stopped reading the conversation meanwhile", async () => {
    const { change, heard, log, now, read, reads } = pagesOf();
    change("asked");
    const first = await read(0);
    change("running");
    now.reads = false;
    change("answered");
    first.end.open();
    const last = await read(1);
    last.end.open();
    await settled();
    expect(heard).toStrictEqual([]);
    expect(log).not.toHaveBeenCalled();
    expect(reads).toHaveLength(2);
  });

  it("neither shows nor makes a read asked for before they left", async () => {
    const { change, heard, pages, read, reads } = pagesOf();
    change("asked");
    const old = await read(0);
    change("running");
    change("answered");
    pages.forget("ana", "general");
    old.end.open();
    await settled();
    expect(heard).toStrictEqual([]);
    expect(reads).toHaveLength(1);
  });

  it("shows only what changed since they came back, while a read from before is still out", async () => {
    const { change, heard, pages, read, reads } = pagesOf();
    change("asked");
    const old = await read(0);
    change("running");
    pages.forget("ana", "general");
    change("asked again");
    const fresh = await read(1);
    fresh.end.open();
    await settled();
    old.end.open();
    await settled();
    expect(heard).toStrictEqual([news("asked again")]);
    expect(reads).toHaveLength(2);
  });
});
