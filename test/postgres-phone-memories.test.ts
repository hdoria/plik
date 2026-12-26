// The memories of an agent as the Android app changes them: its own Store, Link
// and shelf, two phones over the same one, against the built server and a real
// PostgreSQL. The iPhone's core is the same. What the server does with two at
// once is in test/postgres-agent-memory-changes.test.ts.
// Needs `npm run build` and Docker: runs only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { keepMemory, signedIn } from "./helpers/kept-memory";
import type { MemoryPlace } from "./helpers/kept-memory";
import { phoneApp } from "./helpers/phone-app";
import type {
  PhoneApp,
  PhoneMemory,
  PhoneShelf,
  PhoneStore,
} from "./helpers/phone-app";

const NOTE = "Invoices leave on the 5th";
const THEIRS = "Invoices leave on the 7th";
const MINE = "Invoices leave on the 9th";

/** The next change on this phone reaches the server, and its answer doesn't come back. */
const loseNextAnswer = (store: PhoneStore): void => {
  const { request } = store;
  store.request = async (method, params) => {
    const answer = await request.call(store, method, params);
    if (method === "agentMemories") {
      return answer;
    }
    store.request = request;
    throw Object.assign(new Error("the line fell"), { offline: true });
  };
};

describe.skipIf(!builtServerReady)("an agent's memory on two phones", () => {
  let app: PhoneApp;
  let server: BuiltServer;
  let place: MemoryPlace;
  let ana: PhoneStore;
  let bia: PhoneStore;
  let mine: PhoneShelf;
  let theirs: PhoneShelf;
  let id = "";
  const phones: PhoneStore[] = [];

  const open = async (key: string): Promise<PhoneStore> => {
    const store = new app.Store(
      { id: randomUUID(), origin: server.url, pin: null },
      key
    );
    phones.push(store);
    store.start();
    await vi.waitFor(
      () => {
        expect(store.phase).toBe("live");
      },
      { interval: 50, timeout: 20_000 }
    );
    return store;
  };

  const shown = (shelf: PhoneShelf): PhoneMemory => {
    const found = shelf.list?.memories.find((memory) => memory.id === id);
    if (found === undefined) {
      throw new Error("the phone doesn't show the memory");
    }
    return found;
  };

  const words = async (): Promise<string[]> => {
    const { rows } = await server.admin.query<{ body: string }>(
      "SELECT body FROM agent_memories WHERE id = $1",
      [id]
    );
    return rows.map((row) => row.body);
  };

  beforeAll(async () => {
    app = await phoneApp();
    server = await builtServer("Pomar");
    const [owner, member] = await signedIn(server, ["Bia"]);
    if (!(owner && member)) {
      throw new Error("Two people are needed");
    }
    ana = await open(owner.key);
    bia = await open(member.key);
    const agentId = await ana.createAgent(
      { ...app.newAgent, name: "Vera" },
      false,
      false
    );
    const channel = await ana.request("createChannel", { name: "vendas" });
    if (agentId === null || typeof channel !== "string") {
      throw new Error("The phone made no agent, or no channel");
    }
    await bia.request("sendMessage", {
      conversationId: channel,
      text: "keep this",
    });
    place = { agentId, conversationId: channel, keptBy: member.id };
  }, 300_000);

  beforeEach(async () => {
    id = randomUUID();
    await keepMemory(server, place, id, NOTE);
    mine = new app.MemoryShelf(ana, null);
    theirs = new app.MemoryShelf(bia, null);
    await Promise.all([mine.load(), theirs.load()]);
  });

  afterAll(async () => {
    for (const store of phones) {
      store.stop();
    }
    await server?.clean();
  }, 120_000);

  it("shows whoever saves second what it says now, and saves over that", async () => {
    mine.editing = shown(mine);
    await expect(theirs.edit(shown(theirs), THEIRS)).resolves.toBeTruthy();

    await expect(mine.edit(mine.editing, MINE)).resolves.toBeFalsy();
    expect(mine.changedSince).toBeTruthy();
    expect(mine.editing).toMatchObject({ by: place.keptBy, text: THEIRS });
    await expect(words()).resolves.toStrictEqual([THEIRS]);

    await expect(mine.edit(mine.editing, MINE)).resolves.toBeTruthy();
    await expect(words()).resolves.toStrictEqual([MINE]);
    expect(shown(mine).text).toBe(MINE);
  }, 60_000);

  it("asks again, with the new words, before it deletes them", async () => {
    const read = shown(mine);
    await expect(theirs.edit(shown(theirs), THEIRS)).resolves.toBeTruthy();

    // The question is off the screen by the time its answer goes.
    await expect(mine.remove(read)).resolves.toBeFalsy();
    expect(mine.changedSince).toBeTruthy();
    expect(mine.removing).toMatchObject({ by: place.keptBy, text: THEIRS });
    await expect(words()).resolves.toStrictEqual([THEIRS]);

    await expect(mine.remove(shown(mine))).resolves.toBeTruthy();
    await expect(words()).resolves.toStrictEqual([]);
  }, 60_000);

  it("takes one that someone else deleted for deleted", async () => {
    const read = shown(mine);
    await expect(theirs.remove(shown(theirs))).resolves.toBeTruthy();
    await expect(mine.remove(read)).resolves.toBeTruthy();
    expect(mine.list?.memories.some((memory) => memory.id === id)).toBeFalsy();
  }, 60_000);

  it("takes a change whose answer was lost for done, and not for someone else's", async () => {
    mine.editing = shown(mine);
    loseNextAnswer(ana);
    await expect(mine.edit(mine.editing, MINE)).resolves.toBeTruthy();
    expect(mine.changedSince).toBeFalsy();

    loseNextAnswer(ana);
    await expect(mine.remove(shown(mine))).resolves.toBeTruthy();
    await expect(words()).resolves.toStrictEqual([]);
  }, 60_000);

  it("takes a lost answer for done also when the server tidied the words", async () => {
    mine.editing = shown(mine);
    loseNextAnswer(ana);
    await expect(
      mine.edit(mine.editing, ` ${NOTE},\r\n\n\n\tor\u200B before `)
    ).resolves.toBeTruthy();
    await expect(words()).resolves.toStrictEqual([`${NOTE},\n\n or before`]);
    expect(shown(mine).text).toBe(`${NOTE},\n\n or before`);
  }, 60_000);

  it("doesn't take the same words from someone else for its own lost change", async () => {
    mine.editing = shown(mine);
    const { request } = ana;
    ana.request = async (method, params) => {
      ana.request = request;
      await expect(theirs.edit(shown(theirs), MINE)).resolves.toBeTruthy();
      throw Object.assign(new Error(`${method} fell`), {
        offline: true,
        params,
      });
    };
    await expect(mine.edit(mine.editing, MINE)).rejects.toMatchObject({
      offline: true,
    });
    expect(shown(mine)).toMatchObject({ by: place.keptBy, text: MINE });
  }, 60_000);

  it("keeps open the one that someone else deleted, and says so, on saving or on reading again", async () => {
    mine.editing = shown(mine);
    await expect(theirs.remove(shown(theirs))).resolves.toBeTruthy();
    await expect(mine.edit(mine.editing, MINE)).resolves.toBeFalsy();
    expect(mine.gone).toBeTruthy();
    expect(mine.editing).toMatchObject({ id, text: NOTE });
    expect(mine.list?.memories.some((memory) => memory.id === id)).toBeFalsy();

    id = randomUUID();
    await keepMemory(server, place, id, NOTE);
    await Promise.all([mine.load(), theirs.load()]);
    mine.editing = shown(mine);
    expect(mine.gone).toBeFalsy();
    await expect(theirs.remove(shown(theirs))).resolves.toBeTruthy();
    await mine.load();
    expect(mine.gone).toBeTruthy();
    mine.editing = null;
    expect(mine.gone).toBeFalsy();
  }, 60_000);

  // Last, because the others need the channel.
  it("shows nothing more of it to whoever no longer sees its conversation", async () => {
    theirs.editing = shown(theirs);
    await ana.request("deleteConversation", { id: place.conversationId });
    await vi.waitFor(
      () => {
        expect(bia.conversation(place.conversationId)).toBeNull();
      },
      { interval: 50, timeout: 20_000 }
    );
    await expect(theirs.edit(theirs.editing, MINE)).rejects.toMatchObject({
      code: "not-found",
    });
    expect(theirs.editing).toBeNull();
    expect(theirs.gone).toBeFalsy();
  }, 60_000);
});
