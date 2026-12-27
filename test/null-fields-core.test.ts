// A field sent as null is the field left out (withoutNulls, src/shared/rpc-shapes.ts), as the core on SQLite answers a
// page, with fake engines. test/postgres-null-fields.test.ts asks the same of PostgreSQL. One core for the whole file.
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Snapshot } from "../src/shared/rpc";
import type {
  ActivityEntry,
  Conversation,
  Person,
  Report,
  WikiPage,
} from "../src/shared/types";
import { bootCore } from "./helpers/core";
import type { Client } from "./helpers/core";

const NOT_YOURS = "Só quem criou o canal ou um admin";
let ana: Client;
let bruno: Client;

const channel = async (id: string): Promise<Conversation | undefined> => {
  const { conversations } = await ana.call<{ conversations: Conversation[] }>(
    "snapshot"
  );
  return conversations.find((c) => c.id === id);
};

// The same call twice, with the field left out and with it null: the answer of each.
const both = async <T>(
  method: string,
  params: Record<string, unknown>,
  nulls: Record<string, null>
): Promise<[T, T]> => [
  await ana.call<T>(method, params),
  await ana.call<T>(method, { ...params, ...nulls }),
];

describe("a field sent as null, on SQLite", () => {
  beforeAll(async () => {
    const core = await bootCore({ server: true });
    ana = core.connect();
    const { code } = await ana.call<{ code: string }>("createInvite", {
      role: "member",
    });
    const { data } = await core.ask<{ data: { person?: Person } }>(
      { code, name: "Bruno", type: "join" },
      "join-result"
    );
    if (data.person === undefined) {
      throw new Error("Bruno didn't come in");
    }
    bruno = core.connect(data.person.id);
  }, 60_000);

  it("leaves a channel's label, topic and threads as they are", async () => {
    const id = await ana.call<string>("createChannel", {
      label: "Our deals",
      name: "deals",
      threads: true,
      topic: "Plans",
    });
    const before = await channel(id);
    expect(before).toMatchObject({
      label: "Our deals",
      threads: true,
      topic: "Plans",
    });
    const told = bruno.events.length;
    for (const change of [
      { label: null },
      { topic: null },
      { threads: null },
      { label: null, name: null, threads: null, topic: null },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one channel, in order
      await ana.call("renameChannel", { ...change, id });
      // oxlint-disable-next-line no-await-in-loop -- one channel, in order
      await expect(channel(id)).resolves.toStrictEqual(before);
    }
    expect(bruno.events.slice(told)).toStrictEqual([]);

    // Beside what is asked, only that changes.
    await ana.call("renameChannel", {
      id,
      label: null,
      threads: null,
      topic: "This week",
    });
    await expect(channel(id)).resolves.toStrictEqual({
      ...before,
      topic: "This week",
    });
    // Empty still clears, and false still turns off.
    await ana.call("renameChannel", { id, label: "", threads: false });
    const cleared = await channel(id);
    expect(cleared?.label).toBeUndefined();
    expect(cleared?.threads ?? false).toBeFalsy();
    expect(cleared?.topic).toBe("This week");
  });

  it("still refuses whoever may not edit the channel first", async () => {
    const id = await ana.call<string>("createChannel", {
      label: "Prices",
      name: "prices",
    });
    const before = await channel(id);
    for (const change of [
      { label: null },
      { topic: null },
      { threads: null },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one channel, in order
      await expect(
        bruno.call("renameChannel", { ...change, id })
      ).rejects.toThrow(NOT_YOURS);
    }
    await expect(channel(id)).resolves.toStrictEqual(before);
  });

  it("writes a message whose pictures are null", async () => {
    const id = await ana.call<string>("createChannel", { name: "harvest" });
    await ana.call("sendMessage", {
      conversationId: id,
      files: null,
      images: null,
      text: "The plums are ripe",
      threadId: null,
    });
    await vi.waitFor(async () => {
      const { messages } = await ana.call<Snapshot>("snapshot");
      expect(
        messages.filter((m) => m.conversationId === id).map((m) => m.text)
      ).toContain("The plums are ripe");
    });

    // Found in every conversation, as with no conversation said. A search too soon after another is held back.
    await vi.waitFor(async () => {
      await expect(
        ana.call("searchMessages", { conversationId: null, q: "plums" })
      ).resolves.toHaveLength(1);
    });
  });

  it("reads this week's report, the latest activity and the first page of replies", async () => {
    const [week, sameWeek] = await both<Report>("report", {}, { week: null });
    expect(week.since).toBeGreaterThan(0);
    expect(sameWeek.since).toBe(week.since);
    const [activity, sameActivity] = await both<ActivityEntry[]>(
      "activity",
      {},
      { before: null, beforeId: null, kind: null, personId: null }
    );
    expect(activity.length).toBeGreaterThan(0);
    expect(sameActivity).toStrictEqual(activity);
    const [replies, sameReplies] = await both<unknown>(
      "executions",
      { days: 7 },
      { agentId: null, beforeAt: null, beforeId: null, status: null }
    );
    expect(sameReplies).toStrictEqual(replies);
  });

  it("refuses it where it would open an invite to anyone or write over a page unread", async () => {
    for (const lost of [{ access: null }, { email: null }]) {
      // oxlint-disable-next-line no-await-in-loop -- one core, in order
      await expect(
        ana.call("createInvite", { ...lost, role: "member" })
      ).rejects.toThrow(`(${Object.keys(lost)[0]})`);
    }
    await ana.call("wikiSave", { body: "Plums.", title: "Harvest" });
    await expect(
      ana.call("wikiSave", {
        body: "Pears.",
        expectedHash: null,
        title: "Harvest",
      })
    ).rejects.toThrow("(expectedHash)");
    const { body } = await ana.call<WikiPage>("wikiPage", { title: "Harvest" });
    expect(body.trim()).toBe("Plums.");
    // What only says more of it may still be null.
    const saved = await ana.call<WikiPage>("wikiSave", {
      body: "Plums and pears.",
      kind: null,
      rename: null,
      title: "Harvest",
    });
    expect(saved.body.trim()).toBe("Plums and pears.");
  });
});
