// A channel's edit that leaves its #name out (renameChannel), as the core on SQLite answers it, with fake engines: the
// name stays as it is by then, so a page that didn't hear of a new one never brings the old one back.
// test/postgres-channel-rename.test.ts asks the same of PostgreSQL. One core for the whole file.
import { beforeAll, describe, expect, it } from "vitest";

import type { Conversation, Person } from "../src/shared/types";
import { bootCore } from "./helpers/core";
import type { Client } from "./helpers/core";

const NOT_YOURS = "Só quem criou o canal ou um admin";
let ana: Client;
let bruno: Client;
let carla: Client;
let id = "";

const channel = async (): Promise<Conversation | undefined> => {
  const { conversations } = await ana.call<{ conversations: Conversation[] }>(
    "snapshot"
  );
  return conversations.find((c) => c.id === id);
};

describe("a channel's edit that leaves its #name out, on SQLite", () => {
  beforeAll(async () => {
    const core = await bootCore({ server: true });
    ana = core.connect();
    const join = async (
      name: string,
      role: Person["role"]
    ): Promise<string> => {
      const { code } = await ana.call<{ code: string }>("createInvite", {
        role,
      });
      const { data } = await core.ask<{ data: { person?: Person } }>(
        { code, name, type: "join" },
        "join-result"
      );
      if (data.person === undefined) {
        throw new Error(`${name} didn't come in`);
      }
      return data.person.id;
    };
    bruno = core.connect(await join("Bruno", "member"));
    carla = core.connect(await join("Carla", "admin"));
    id = await ana.call<string>("createChannel", {
      name: "deals",
      topic: "Plans",
    });
    // Someone else gives it another name, and the page that edits it below never hears of it.
    await carla.call("renameChannel", { id, name: "sales" });
  }, 60_000);

  it("keeps the name someone else gave it", async () => {
    await ana.call("renameChannel", { id, threads: true, topic: "This week" });
    await expect(channel()).resolves.toMatchObject({
      name: "sales",
      threads: true,
      topic: "This week",
    });
    await ana.call("renameChannel", { id, label: "Our deals" });
    await expect(channel()).resolves.toMatchObject({
      label: "Our deals",
      name: "sales",
      threads: true,
      topic: "This week",
    });
  });

  it("changes nothing and tells no one when nothing else is asked", async () => {
    const before = await channel();
    const told = carla.events.length;
    await ana.call("renameChannel", { id });
    await ana.call("renameChannel", { id, name: null });
    await expect(channel()).resolves.toStrictEqual(before);
    expect(carla.events.slice(told)).toStrictEqual([]);
  });

  it("refuses whoever may not edit it, as with a name", async () => {
    const before = await channel();
    for (const change of [
      {},
      { label: "Mine" },
      { name: "mine" },
      { threads: false, topic: "Mine" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one channel, in order
      await expect(
        bruno.call("renameChannel", { ...change, id })
      ).rejects.toThrow(NOT_YOURS);
    }
    await expect(channel()).resolves.toStrictEqual(before);
    // Nor an admin outside a closed one.
    const closed = await ana.call<string>("createChannel", {
      name: "board",
      people: [],
    });
    await expect(
      carla.call("renameChannel", { id: closed, label: "Mine" })
    ).rejects.toThrow(NOT_YOURS);
  });

  it("still comes from the label when the name goes empty, and needs one of the two", async () => {
    await ana.call("renameChannel", { id, label: "Our prices", name: "" });
    await expect(channel()).resolves.toMatchObject({
      label: "Our prices",
      name: "our-prices",
    });
    await expect(ana.call("renameChannel", { id, name: "" })).rejects.toThrow(
      "Dê um nome ao canal"
    );
  });
});
