// The team's room for files nearly full, on PostgreSQL (src/core/postgres/attachment-room-near.ts): told of once each
// time it rises to 80%, with the sum the message was let in with, only by a message that was kept, and only to whoever
// runs the installation, each of whom dismisses it alone. What reaches their devices is in postgres-push.test.ts. These
// tests start real PostgreSQL servers in Docker, so they run only with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresAttachmentRoom } from "../src/core/postgres/attachment-release";
import { nearAtStart } from "../src/core/postgres/attachment-room";
import { PostgresChat } from "../src/core/postgres/chat";
import { inboxFor } from "../src/core/postgres/inbox";
import { PostgresPeople } from "../src/core/postgres/people";
import { Refusal } from "../src/core/postgres/refusal";
import { answerRpc } from "../src/core/postgres/server-messages";
import {
  serveAttachmentRoom,
  tellOfRoom,
} from "../src/server/postgres-attachment-room";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { InboxFileRoom, Role } from "../src/shared/types";
import { latch } from "./helpers/latch";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const { general, owner } = FIXTURE;
const TEAM = 100;
const ROOM = { person: 1024 ** 4, team: TEAM };
const LATE = 30_000;
const NOT_ALLOWED = { code: "not-allowed" };

// A message with one file of this size.
const send = async (
  chat: PostgresChat,
  size: number,
  { by = owner, to = general }: { by?: string; to?: string } = {}
): Promise<void> => {
  await answerRpc(chat, { id: by }, "sendMessage", {
    conversationId: to,
    files: [
      { data: Buffer.alloc(size, "a").toString("base64"), name: "a.txt" },
    ],
    text: "words",
  });
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the room for files nearly full on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    // From outside the application.
    let sql: Pool;
    let admin: PostgresAdministration;
    let serial = 0;
    const chats: PostgresChat[] = [];
    const near = vi.fn<() => void>();

    // `sent` runs in the message's transaction, once its files are written and before it commits.
    const chatWith = (
      sent: () => Promise<void> = async () => {
        await Promise.resolve();
      }
    ): PostgresChat => {
      const chat = new PostgresChat(pool, {
        agents: { committed: () => {}, sent, service: () => "unavailable" },
        attachmentRoom: ROOM,
        revocations: revocationsOf(alpha),
        roomNear: near,
      });
      chats.push(chat);
      return chat;
    };
    const joins = async (role: Role): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role: "member" });
      serial += 1;
      const joined = await new PostgresPeople(pool).join(
        code,
        `Near ${serial}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      const { id } = joined.person;
      await sql.query("UPDATE people SET role = $1 WHERE id = $2", [role, id]);
      return id;
    };
    // A closed channel with this person alone.
    const closed = async (personId: string): Promise<string> => {
      serial += 1;
      const id = `closed-${serial}`;
      await sql.query(
        "INSERT INTO conversations (id, kind, name, closed, created_by, created_at) VALUES ($1, 'channel', $1, true, $2, 1)",
        [id, personId]
      );
      await sql.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ($1, $2, 1)",
        [id, personId]
      );
      return id;
    };
    // What this person has of it "For you".
    const seenBy = async (id: string): Promise<InboxFileRoom | undefined> => {
      const inbox = await inboxFor(
        pool,
        {
          datesFor: async () => await Promise.resolve([]),
          waitingFor: async () => await Promise.resolve([]),
        },
        id
      );
      return inbox.fileRoom;
    };
    const free = async (): Promise<void> => {
      await sql.query("DELETE FROM message_attachments");
    };
    const rows = async () => {
      const found = await sql.query<{ seen_by: string[] }>(
        "SELECT seen_by FROM attachment_room_near"
      );
      return found.rows;
    };
    const told = vi.fn<(personId?: string) => void>();
    // As a signed-in page asks. Whatever it says it may do, the database decides.
    const asks = async (
      personId: string,
      method: Method,
      params?: unknown
    ): Promise<unknown> => {
      const routes = new Map<Method, PostgresMethod>();
      serveAttachmentRoom(
        {
          chat: chatWith(),
          register: (name, answer) => {
            routes.set(name, answer);
          },
          tell: (event, to) => {
            expect(event).toStrictEqual({ type: "inbox" });
            told(to);
          },
          tellAdministrators: async () => {
            await Promise.resolve();
            told("administrators");
          },
        },
        pool
      );
      const person = { about: "", id: personId, name: "", role: "admin" };
      return await routes.get(method)?.({
        now: Date.now(),
        params,
        person: { ...person, role: "admin" },
      });
    };
    const dismisses = async (id: string, since: unknown): Promise<unknown> =>
      await asks(id, "dismissAttachmentRoom", { since });

    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-near-")), "p");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root, ["alpha"]);
      if (first === undefined) {
        throw new Error("No installation");
      }
      alpha = first;
      sql = new Pool(connection(first, "admin"));
      sql.on("error", () => {});
      pool = await startInstallation(first);
      admin = new PostgresAdministration(pool);
    }, 300_000);

    beforeEach(async () => {
      await free();
      await sql.query("DELETE FROM attachment_room_near");
      near.mockReset();
      told.mockReset();
    });

    afterEach(async () => {
      await Promise.all(
        chats.splice(0).map(async (chat) => {
          await chat.idle();
        })
      );
    });

    afterAll(async () => {
      await pool?.end();
      await sql?.end();
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root) {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("is told of once as it rises to 80%, and again only after it was under that", async () => {
      const chat = chatWith();
      await send(chat, 79);
      expect(near).not.toHaveBeenCalled();
      await expect(seenBy(owner)).resolves.toBeUndefined();

      await send(chat, 1);
      expect(near).toHaveBeenCalledOnce();
      const first = await seenBy(owner);
      expect(first).toMatchObject({ limit: TEAM, used: 80 });
      await send(chat, 5);
      expect(near).toHaveBeenCalledOnce();
      // How much there is now, and the same rise.
      await expect(seenBy(owner)).resolves.toStrictEqual({
        ...first,
        used: 85,
      });

      // Freed however it was, it is no longer near. The next rise is another.
      await dismisses(owner, first?.since);
      await free();
      await send(chat, 79);
      expect(near).toHaveBeenCalledOnce();
      await expect(seenBy(owner)).resolves.toBeUndefined();
      await send(chat, 20);
      expect(near).toHaveBeenCalledTimes(2);
      await expect(seenBy(owner)).resolves.toMatchObject({ used: 99 });

      // It goes as the files do, with no other message.
      await free();
      await expect(seenBy(owner)).resolves.toBeUndefined();
    });

    it("is another rise when one message takes it from under 80% again", async () => {
      const chat = chatWith();
      await send(chat, 80);
      const first = await seenBy(owner);
      await dismisses(owner, first?.since);
      await free();
      await send(chat, 90);
      expect(near).toHaveBeenCalledTimes(2);
      await expect(seenBy(owner)).resolves.toMatchObject({ used: 90 });
    });

    it("isn't told of by a message that wasn't kept", async () => {
      const failing = chatWith(async () => {
        await Promise.resolve();
        throw new Error("simulated failure");
      });
      await expect(send(failing, 90)).rejects.toThrow("simulated failure");
      expect(near).not.toHaveBeenCalled();
      await expect(rows()).resolves.toStrictEqual([]);
      await expect(send(chatWith(), 101)).rejects.toThrow(/don't fit/u);
      expect(near).not.toHaveBeenCalled();
      await send(chatWith(), 90);
      expect(near).toHaveBeenCalledOnce();
    });

    it.each([
      ["both leave it past 80%", 85, 5],
      ["it takes the two to get there", 60, 30],
    ])(
      "is told of once by two messages at the same time when %s",
      async (_, first, second) => {
        const bia = await joins("member");
        const apart = await closed(bia);
        const holding = latch();
        const go = latch();
        const slow = chatWith(async () => {
          holding.open();
          await go.opened;
        });
        const one = send(slow, first);
        await holding.opened;
        // Somebody else, elsewhere: only the room makes it wait.
        const other = send(chatWith(), second, { by: bia, to: apart });
        const both = Promise.all([one, other]);
        try {
          await vi.waitUntil(
            async () => {
              const { rowCount } = await sql.query(
                "SELECT 1 FROM pg_locks WHERE NOT granted"
              );
              return rowCount === 1;
            },
            { timeout: LATE }
          );
        } finally {
          go.open();
        }
        await both;
        expect(near).toHaveBeenCalledOnce();
        await expect(seenBy(owner)).resolves.toMatchObject({ used: 90 });
      },
      2 * LATE
    );

    it("is only for the owner and administrators, with the sum Usage shows", async () => {
      const [ana, bia] = [await joins("admin"), await joins("member")];
      await send(chatWith(), 83);
      const its = await seenBy(owner);
      await expect(seenBy(ana)).resolves.toStrictEqual(its);
      await expect(seenBy(bia)).resolves.toBeUndefined();
      const { limit, used } = await new PostgresAttachmentRoom(
        pool,
        chatWith(),
        ROOM
      ).report(ana);
      expect(its).toMatchObject({ limit, used });

      // Whoever loses the role loses it.
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [ana]);
      await expect(seenBy(ana)).resolves.toBeUndefined();
    });

    it("is dismissed by each of them alone, and only the one they see", async () => {
      const [ana, bia] = [await joins("admin"), await joins("member")];
      await send(chatWith(), 83);
      const its = await seenBy(ana);
      const since = its?.since ?? 0;
      await expect(dismisses(bia, since)).rejects.toMatchObject(NOT_ALLOWED);
      await expect(dismisses(ana, "now")).rejects.toThrow(Refusal);
      await expect(dismisses(ana, 0.5)).rejects.toThrow(Refusal);
      await dismisses(ana, since - 1);
      expect(told).not.toHaveBeenCalled();
      await expect(seenBy(ana)).resolves.toStrictEqual(its);

      await dismisses(ana, since);
      await dismisses(ana, since);
      expect(told.mock.calls).toStrictEqual([[ana]]);
      await expect(seenBy(ana)).resolves.toBeUndefined();
      await expect(seenBy(owner)).resolves.toStrictEqual(its);
      await expect(rows()).resolves.toMatchObject([{ seen_by: [ana] }]);

      // More files are no news for whoever dismissed it.
      await send(chatWith(), 5);
      await expect(seenBy(ana)).resolves.toBeUndefined();

      // A purge leaves nothing that says they did.
      await admin.removePerson(owner, ana);
      await admin.purgePerson(owner, ana);
      await expect(rows()).resolves.toMatchObject([{ seen_by: [] }]);
    });

    it("goes for all of them once one frees some of it", async () => {
      const [ana, bia] = [await joins("admin"), await joins("member")];
      await send(chatWith(), 83, { by: bia, to: await closed(bia) });
      await expect(seenBy(ana)).resolves.toMatchObject({ used: 83 });
      const { people, until } = await new PostgresAttachmentRoom(
        pool,
        chatWith()
      ).report(owner);
      await expect(
        asks(owner, "releaseAttachmentRoom", {
          mark: people.find(({ id }) => id === bia)?.part?.mark,
          personId: bia,
          until,
        })
      ).resolves.toStrictEqual({ bytes: 83, files: 1 });
      expect(told.mock.calls).toStrictEqual([["administrators"]]);
      await expect(seenBy(ana)).resolves.toBeUndefined();
    });

    it("is told of as the server starts when it was near before anyone could be", async () => {
      const now = Date.now();
      await expect(nearAtStart(pool, now, TEAM)).resolves.toBeFalsy();
      await send(chatWith(), 100);
      await sql.query("DELETE FROM attachment_room_near");
      await expect(nearAtStart(pool, now, TEAM)).resolves.toBeTruthy();
      await expect(seenBy(owner)).resolves.toStrictEqual({
        limit: TEAM,
        since: now,
        used: 100,
      });
      // Started again, it is the same one.
      await expect(nearAtStart(pool, now + 1, TEAM)).resolves.toBeFalsy();
      await expect(seenBy(owner)).resolves.toMatchObject({ since: now });
      // With more room, there is another to tell of once it is near too.
      await expect(nearAtStart(pool, now + 2, 125)).resolves.toBeTruthy();
      await expect(nearAtStart(pool, now + 3, 126)).resolves.toBeFalsy();
      await expect(rows()).resolves.toStrictEqual([]);
    });

    it("starts the server whatever becomes of that", async () => {
      const room = vi.fn<() => void>();
      const lines = vi.spyOn(console, "error").mockImplementation(() => {});
      const away = new Pool({ host: "127.0.0.1", port: 1 });
      await tellOfRoom(away, { room });
      await away.end();
      const said = [...lines.mock.calls];
      lines.mockRestore();
      expect(said).toHaveLength(1);
      expect(room).not.toHaveBeenCalled();
    });
  }
);
