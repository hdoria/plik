// The room the files of messages take on PostgreSQL, seen and freed (src/core/postgres/attachment-release.ts): the
// sums are the ones that refuse a message, nothing says which files or where to someone who doesn't read them, what
// goes is what was confirmed or nothing, once, and only who reads the conversation hears of it. These tests start real
// PostgreSQL servers in Docker, so they run only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresAttachmentRoom } from "../src/core/postgres/attachment-release";
import { ATTACHMENT_ROOM } from "../src/core/postgres/attachment-room";
import type { AttachmentRoom } from "../src/core/postgres/attachment-room";
import { PostgresChat } from "../src/core/postgres/chat";
import type { ChatDelivery } from "../src/core/postgres/chat";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { openingFor } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { Refusal } from "../src/core/postgres/refusal";
import { answerRpc } from "../src/core/postgres/server-messages";
import { serveAttachmentRoom } from "../src/server/postgres-attachment-room";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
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
const LARGE = 1024 ** 4;
const LATE = 30_000;
const NOT_ALLOWED = { code: "not-allowed" };
const AGENT = "agent-maker";

const kept = (id: string, files: number) => ({
  files,
  removed: null,
  text: `words ${id}`,
});
const gone = (id: string, removed: number) => ({
  files: 0,
  removed,
  text: `words ${id}`,
});
// Someone's row as this reader sees it.
const rowOf = async (
  room: PostgresAttachmentRoom,
  readerId: string,
  personId: string
) => {
  const { people, until } = await room.report(readerId);
  return { person: people.find(({ id }) => id === personId), until };
};
const ANY_NUMBER: unknown = expect.any(Number);
const ANY_NAME: unknown = expect.stringMatching(/^Freed/u);
const MARK: unknown = expect.stringMatching(/^-?\d+$/u);
const part = (bytes: number, files: number) => ({
  bytes,
  files,
  mark: MARK,
});
// A message with one file of this size.
const ofBytes = (size: number) => ({
  conversationId: general,
  files: [{ data: Buffer.alloc(size, "a").toString("base64"), name: "a.txt" }],
  text: "",
});

const partFor = async (
  room: PostgresAttachmentRoom,
  personId: string
): Promise<{ mark: string; personId: string; until: number }> => {
  const { person, until } = await rowOf(room, owner, personId);
  return { mark: person?.part?.mark ?? "", personId, until };
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "seeing and freeing the room for files on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    // From outside the application.
    let sql: Pool;
    let admin: PostgresAdministration;
    let serial = 0;
    const chats: PostgresChat[] = [];

    const roomWith = (attachmentRoom: AttachmentRoom) => {
      const heard: ChatDelivery[] = [];
      const chat = new PostgresChat(pool, {
        attachmentRoom,
        deliver: (out) => {
          heard.push(...out);
        },
        revocations: revocationsOf(alpha),
      });
      chats.push(chat);
      return {
        chat,
        heard,
        room: new PostgresAttachmentRoom(pool, chat, attachmentRoom),
      };
    };
    const open = () => roomWith({ person: LARGE, team: LARGE });
    const newcomer = async (): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role: "member" });
      serial += 1;
      const joined = await new PostgresPeople(pool).join(
        code,
        `Freed ${serial}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };
    // A closed channel with these people alone. Whoever runs the installation isn't told that it exists.
    const closed = async (...people: string[]): Promise<string> => {
      serial += 1;
      const id = `closed-${serial}`;
      await sql.query(
        "INSERT INTO conversations (id, kind, name, closed, created_by, created_at) VALUES ($1, 'channel', $2, true, $3, 1)",
        [id, `hush-${serial}`, people[0] ?? owner]
      );
      await sql.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) SELECT $1, id, 1 FROM unnest($2::text[]) AS p(id)",
        [id, people]
      );
      return id;
    };
    const dmOf = async (personId: string): Promise<string> => {
      serial += 1;
      const id = `dm-${serial}`;
      await sql.query(
        "INSERT INTO conversations (id, kind, name, owner, created_by, created_at) VALUES ($1, 'dm', $2, $3, $3, 1)",
        [id, AGENT, personId]
      );
      return id;
    };
    // A message with files of these sizes, as it is once written.
    const wrote = async (
      conversationId: string,
      author: { agent?: true; id: string },
      sizes: number[],
      at = Date.now()
    ): Promise<string> => {
      const id = randomUUID();
      await sql.query(
        "INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES ($1, $2, $3, $4, $5, $6)",
        [
          id,
          conversationId,
          author.agent === true ? "agent" : "person",
          author.id,
          `words ${id}`,
          at,
        ]
      );
      await sql.query(
        `INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         SELECT $1 || ' ' || f.nth, $1, f.nth - 1, 'file', 'secret-plan-' || f.nth || '.bin', 'application/octet-stream', f.size,
                decode(repeat('00', f.size), 'hex'), $3
           FROM unnest($2::int[]) WITH ORDINALITY AS f (size, nth)`,
        [id, sizes, at]
      );
      return id;
    };
    const filesOf = async (id: string) => {
      const { rows } = await sql.query<{
        files: number;
        removed: number | null;
        text: string;
      }>(
        `SELECT m.text, m.files_removed AS removed,
                (SELECT count(*)::int FROM message_attachments f WHERE f.message_id = m.id) AS files
           FROM messages m WHERE m.id = $1`,
        [id]
      );
      return rows[0];
    };
    const waiting = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted"
      );
      return rows[0]?.n ?? 0;
    };
    const historyOf = async (target: string) => {
      const { rows } = await sql.query<{
        detail: unknown;
        kind: string;
        person_id: string;
      }>(
        "SELECT person_id, kind, detail::json AS detail FROM activity WHERE target = $1 AND kind LIKE '%files_removed' OR target = $1 AND kind = 'files.removed' ORDER BY at, id",
        [target]
      );
      return rows;
    };
    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-free-")), "p");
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
      await sql.query(
        "INSERT INTO agents (id, name, handle, instructions, created_at, updated_at) VALUES ($1, 'Maker', 'maker', '', 1, 1)",
        [AGENT]
      );
    }, 300_000);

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

    it("tells whoever runs it how much there is and whose, and never which or where", async () => {
      const { room } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const [hush, alone] = [await closed(ana, bia), await dmOf(ana)];
      const before = await room.report(owner);
      await wrote(general, { id: ana }, [10]);
      await wrote(hush, { id: ana }, [20, 5]);
      await wrote(alone, { id: ana }, [30]);
      await wrote(alone, { agent: true, id: AGENT }, [40]);
      await wrote(hush, { agent: true, id: AGENT }, [500]);
      const report = await room.report(owner);
      expect(report.used).toBe(before.used + 605);
      expect(report.team.used).toBe(before.team.used + 500);
      expect(report.people.find(({ id }) => id === ana)).toStrictEqual({
        id: ana,
        name: ANY_NAME,
        part: part(95, 4),
        unseen: 95,
        used: 105,
      });
      expect(report.people.some(({ id }) => id === bia)).toBeFalsy();
      const said = JSON.stringify(report);
      for (const secret of ["secret-plan", "hush", hush, alone, AGENT]) {
        expect(said).not.toContain(secret);
      }

      // A closed channel changes one number, as what an agent made in an open one does: nothing tells the two apart.
      expect(Object.keys(report.team).toSorted()).toStrictEqual([
        "part",
        "used",
      ]);
    });

    it("answers nobody else, and frees nothing for them", async () => {
      const { room } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const id = await wrote(await dmOf(ana), { id: ana }, [10]);
      const asked = await partFor(room, ana);
      await expect(room.report(bia)).rejects.toMatchObject(NOT_ALLOWED);
      await expect(room.release(bia, asked)).rejects.toMatchObject(NOT_ALLOWED);
      await expect(room.release(ana, asked)).rejects.toMatchObject(NOT_ALLOWED);
      await expect(filesOf(id)).resolves.toStrictEqual(kept(id, 1));
    });

    it("shows the sums that refuse a message, to the last byte", async () => {
      const { room } = open();
      const ana = await newcomer();
      const hush = await closed(ana);
      await wrote(hush, { id: ana }, [30]);
      const { used } = await room.report(owner);
      const tight = roomWith({ person: LARGE, team: used + 10 });
      const send = async (chat: PostgresChat, size: number): Promise<void> => {
        await answerRpc(chat, { id: ana }, "sendMessage", ofBytes(size));
      };
      await expect(send(tight.chat, 11)).rejects.toThrow(/don't fit/u);
      await send(tight.chat, 10);
      await expect(tight.room.report(owner)).resolves.toMatchObject({
        limit: used + 10,
        used: used + 10,
      });
      await expect(send(tight.chat, 1)).rejects.toThrow(/^The files in the/u);

      // Each person's too.
      const mine = await room.mine(ana);
      expect(mine.used).toBe(40);
      const own = roomWith({ person: 45, team: LARGE });
      await expect(send(own.chat, 6)).rejects.toThrow(/^Your files in/u);
      await send(own.chat, 5);
      await expect(own.room.mine(ana)).resolves.toMatchObject({
        limit: 45,
        used: 45,
      });
      const { person } = await rowOf(room, owner, ana);
      expect(person?.used).toBe(45);
    });

    it("frees someone's files where whoever asks doesn't read, tells only its readers, and keeps the words", async () => {
      const { chat, heard, room } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const [hush, alone] = [await closed(ana, bia), await dmOf(ana)];
      const seen = await wrote(general, { id: ana }, [10]);
      const two = await wrote(hush, { id: ana }, [20, 5]);
      const hers = await wrote(hush, { id: bia }, [7]);
      const made = await wrote(alone, { agent: true, id: AGENT }, [40]);
      const asked = await partFor(room, ana);
      await expect(room.release(owner, asked)).resolves.toStrictEqual({
        bytes: 65,
        files: 3,
      });
      await chat.idle();
      await expect(filesOf(seen)).resolves.toStrictEqual(kept(seen, 1));
      await expect(filesOf(hers)).resolves.toStrictEqual(kept(hers, 1));
      await expect(filesOf(two)).resolves.toStrictEqual(gone(two, 2));
      await expect(filesOf(made)).resolves.toStrictEqual(gone(made, 1));

      // The pages of whoever reads them, and of nobody else.
      const told = heard.map(({ event, to }) => {
        const changed = event.type === "message_changed" ? event.message : null;
        return [
          to,
          changed?.id,
          changed?.filesRemoved,
          changed?.attachments ?? [],
        ];
      });
      expect(told).toHaveLength(3);
      expect(told).toStrictEqual(
        expect.arrayContaining([
          [ana, two, 2, []],
          [bia, two, 2, []],
          [ana, made, 1, []],
        ])
      );
      const { messages } = await openingFor(pool, { id: bia });
      const read = messages.find((m) => m.id === two);
      expect(read?.filesRemoved).toBe(2);
      expect(read?.attachments).toBeUndefined();

      // Whose and how much, and neither which nor where.
      await expect(historyOf(ana)).resolves.toStrictEqual([
        {
          detail: { bytes: 65, files: 3 },
          kind: "person.files_removed",
          person_id: owner,
        },
      ]);
      const { person } = await rowOf(room, owner, ana);
      expect(person).toStrictEqual({
        id: ana,
        name: ANY_NAME,
        used: 10,
      });
    });

    it("keeps the result and only removes its image evidence when freeing files", async () => {
      const { chat, heard, room } = open();
      const person = await newcomer();
      const dm = await dmOf(person);
      const link = "https://example.org/result";
      const cases = [
        {
          before: { status: "checked", passed: true, run: 2, link },
          after: { status: "checked", passed: true, run: 2, link },
        },
        {
          before: { status: "checked" },
          after: { status: "unchecked" },
        },
        {
          before: { status: "stopped", needs: "Needs a decision" },
          after: { status: "stopped", needs: "Needs a decision" },
        },
        {
          before: { status: "unchecked", unchecked: "Preview was unavailable" },
          after: { status: "unchecked", unchecked: "Preview was unavailable" },
        },
      ];
      const messages = await Promise.all(
        cases.map(async ({ before, after }, index) => {
          const id = await wrote(dm, { agent: true, id: AGENT }, [10, 20]);
          const result =
            index === 0
              ? before
              : { ...before, image: `${id} 2`, imageBefore: `${id} 1` };
          await sql.query(
            "UPDATE messages SET reply_result = $2 WHERE id = $1",
            [id, result]
          );
          return { id, result: after };
        })
      );

      const asked = await partFor(room, person);
      await expect(room.release(owner, asked)).resolves.toStrictEqual({
        bytes: 120,
        files: 8,
      });
      await chat.idle();

      const page = await openingFor(pool, { id: person });
      for (const { id, result } of messages) {
        const message = page.messages.find((one) => one.id === id);
        expect(message?.filesRemoved).toBe(2);
        expect(message?.attachments).toBeUndefined();
        expect(message?.result).toStrictEqual(result);
        const changed = heard.find(
          ({ event, to }) =>
            to === person &&
            event.type === "message_changed" &&
            event.message.id === id
        )?.event;
        expect(changed).toMatchObject({
          type: "message_changed",
          message: { id, result },
        });
      }
    });

    it("frees all that only the team has, with what someone left behind", async () => {
      const { room } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const hush = await closed(ana, bia);
      const made = await wrote(general, { agent: true, id: AGENT }, [50]);
      const left = await wrote(hush, { id: ana }, [60]);
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = $1 AND person_id = $2",
        [hush, ana]
      );
      const parted = await wrote(general, { id: bia }, [70]);
      const removed = await newcomer();
      const theirs = await wrote(general, { id: removed }, [80]);
      await admin.removePerson(owner, removed);
      const { team, until } = await room.report(owner);
      const freed = await room.release(owner, {
        mark: team.part?.mark,
        until,
      });
      expect(freed).toStrictEqual({
        bytes: team.used,
        files: team.part?.files,
      });
      for (const [id, files] of [
        [made, 1],
        [left, 1],
        [theirs, 1],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one message after the other
        await expect(filesOf(id)).resolves.toStrictEqual(gone(id, files));
      }
      await expect(filesOf(parted)).resolves.toStrictEqual(kept(parted, 1));
      await expect(room.report(owner)).resolves.toMatchObject({
        team: { used: 0 },
      });
      await expect(historyOf("team")).resolves.toStrictEqual([
        { detail: freed, kind: "files.removed", person_id: owner },
      ]);
    });

    it("never takes what came after it was seen", async () => {
      const { room } = open();
      const ana = await newcomer();
      const alone = await dmOf(ana);
      const first = await wrote(alone, { id: ana }, [10]);
      const asked = await partFor(room, ana);
      const later = await wrote(alone, { id: ana }, [90], asked.until + 1);
      await expect(room.release(owner, asked)).resolves.toStrictEqual({
        bytes: 10,
        files: 1,
      });
      await expect(filesOf(first)).resolves.toStrictEqual(gone(first, 1));
      await expect(filesOf(later)).resolves.toStrictEqual(kept(later, 1));
    });

    it("never says when the first one came", async () => {
      const { room } = open();
      const ana = await newcomer();
      const id = await wrote(await dmOf(ana), { id: ana }, [10], 5000);
      await Promise.all(
        [4999, 5000].flatMap((until) =>
          ["0", "1"].map(async (mark) => {
            await expect(
              room.release(owner, { mark, personId: ana, until })
            ).rejects.toThrow(L("core.postgresAttachments.changed"));
          })
        )
      );
      await expect(filesOf(id)).resolves.toStrictEqual(kept(id, 1));
    });

    it("answers a page's calls, and refuses what isn't one", async () => {
      const { chat } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const id = await wrote(await dmOf(ana), { id: ana }, [10]);
      const asks = async (
        from: Pool,
        personId: string,
        method: Method,
        params?: unknown
      ): Promise<unknown> => {
        const routes = new Map<Method, PostgresMethod>();
        serveAttachmentRoom(
          {
            chat,
            register: (name, answer) => {
              routes.set(name, answer);
            },
            tell: () => {},
            tellAdministrators: async () => {
              await Promise.resolve();
            },
          },
          from
        );
        // Whatever the page says it may do, the database decides.
        const person = {
          about: "",
          id: personId,
          name: "",
          role: "admin" as const,
        };
        return await routes.get(method)?.({ now: Date.now(), params, person });
      };
      await expect(asks(pool, ana, "myAttachmentRoom")).resolves.toMatchObject({
        largest: [{ messageId: id }],
        used: 10,
      });
      await expect(asks(pool, owner, "attachmentRoom")).resolves.toMatchObject({
        limit: ATTACHMENT_ROOM.team,
      });
      const asked = await partFor(open().room, ana);
      const free = "releaseAttachmentRoom";
      await Promise.all(
        [
          undefined,
          {},
          { ...asked, mark: 5 },
          { ...asked, until: "now" },
          { ...asked, until: 0.5 },
          { ...asked, personId: 7 },
        ].map(async (params) => {
          const why = await asks(pool, owner, free, params).catch(
            (error: unknown) => error
          );
          expect(why).toBeInstanceOf(Refusal);
          // Turned down at the door, before any file was looked at.
          expect(why).not.toMatchObject({
            message: L("core.postgresAttachments.changed"),
          });
        })
      );
      const refused = { code: "not-allowed", name: "Refusal" };
      await expect(asks(pool, bia, "attachmentRoom")).rejects.toMatchObject(
        refused
      );
      await expect(asks(pool, bia, free, asked)).rejects.toMatchObject(refused);
      // A database that is away is no refusal: the page is told to try again.
      const away = new Pool({ host: "127.0.0.1", port: 1 });
      await expect(
        asks(away, owner, "attachmentRoom")
      ).rejects.not.toBeInstanceOf(Refusal);
      await away.end();
      await expect(filesOf(id)).resolves.toStrictEqual(kept(id, 1));
      await expect(asks(pool, owner, free, asked)).resolves.toStrictEqual({
        bytes: 10,
        files: 1,
      });
    });

    it.each([
      [
        "one of the messages was deleted",
        async (chat: PostgresChat, ana: string, [first = ""]: string[]) => {
          await new PostgresMessageEdits(pool, chat, () => {}).delete(
            ana,
            { messageId: first },
            Date.now()
          );
        },
      ],
      [
        "the reader came to read one of the conversations",
        async (_chat: PostgresChat, _ana: string, [first = ""]: string[]) => {
          await sql.query(
            "INSERT INTO conversation_people (conversation_id, person_id, joined_at) SELECT conversation_id, $2, 1 FROM messages WHERE id = $1",
            [first, owner]
          );
        },
      ],
      [
        "one with an earlier time was only written now",
        async (_chat: PostgresChat, ana: string) => {
          await wrote(await closed(ana), { id: ana }, [10], 5);
        },
      ],
    ])("takes nothing when %s since", async (_what, change) => {
      const { chat, room } = open();
      const ana = await newcomer();
      const ids = [
        await wrote(await closed(ana), { id: ana }, [10]),
        await wrote(await dmOf(ana), { id: ana }, [20]),
      ];
      const asked = await partFor(room, ana);
      await change(chat, ana, ids);
      await expect(room.release(owner, asked)).rejects.toThrow(
        L("core.postgresAttachments.changed")
      );
      await expect(filesOf(ids[1] ?? "")).resolves.toStrictEqual(
        kept(ids[1] ?? "", 1)
      );
      await expect(historyOf(ana)).resolves.toStrictEqual([]);
    });

    it(
      "goes once when two ask at the same time",
      async () => {
        const { room } = open();
        const ana = await newcomer();
        const id = await wrote(await dmOf(ana), { id: ana }, [10, 20]);
        const asked = await partFor(room, ana);
        // Both wait for the conversation, so each had read what there was to free.
        const elsewhere = await sql.connect();
        let both: Promise<unknown[]> | undefined;
        try {
          await elsewhere.query("BEGIN");
          await elsewhere.query(
            "SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id = c.id WHERE m.id = $1 FOR UPDATE OF c",
            [id]
          );
          both = Promise.all([
            room.release(owner, asked),
            room.release(owner, asked),
          ]);
          await vi.waitUntil(async () => (await waiting()) === 2, {
            timeout: LATE,
          });
        } finally {
          await elsewhere.query("ROLLBACK");
          elsewhere.release();
        }
        const answers = await both;
        expect(answers).toHaveLength(2);
        expect(answers).toStrictEqual(
          expect.arrayContaining([
            { bytes: 30, files: 2 },
            { bytes: 0, files: 0 },
          ])
        );
        await expect(filesOf(id)).resolves.toStrictEqual(gone(id, 2));
        await expect(historyOf(ana)).resolves.toHaveLength(1);
      },
      2 * LATE
    );

    it(
      "takes nothing where whoever asks came to read while it waited",
      async () => {
        const { room } = open();
        const ana = await newcomer();
        const hush = await closed(ana);
        const id = await wrote(hush, { id: ana }, [10]);
        const asked = await partFor(room, ana);
        const elsewhere = await sql.connect();
        let freed: Promise<unknown> | undefined;
        try {
          await elsewhere.query("BEGIN");
          await elsewhere.query(
            "SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE",
            [hush]
          );
          freed = Promise.allSettled([room.release(owner, asked)]);
          await vi.waitUntil(async () => (await waiting()) === 1, {
            timeout: LATE,
          });
          await elsewhere.query(
            "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ($1, $2, 1)",
            [hush, owner]
          );
        } finally {
          await elsewhere.query("COMMIT");
          elsewhere.release();
        }
        await expect(freed).resolves.toMatchObject([
          { value: { bytes: 0, files: 0 } },
        ]);
        await expect(filesOf(id)).resolves.toStrictEqual(kept(id, 1));
      },
      2 * LATE
    );

    it("lets an administrator free a member's, and nobody but the owner another administrator's", async () => {
      const { room } = open();
      const [ana, bia, cai] = [
        await newcomer(),
        await newcomer(),
        await newcomer(),
      ];
      await admin.setBaseRole(owner, bia, "admin");
      await admin.setBaseRole(owner, cai, "admin");
      const [hers, his] = [
        await wrote(await dmOf(ana), { id: ana }, [10]),
        await wrote(await dmOf(cai), { id: cai }, [20]),
      ];
      const mark = await partFor(room, cai);
      const { person } = await rowOf(room, bia, cai);
      expect(person).toStrictEqual({
        id: cai,
        name: ANY_NAME,
        unseen: 20,
        used: 20,
      });
      await expect(room.release(bia, mark)).rejects.toMatchObject({
        code: "owner-only",
      });
      await expect(filesOf(his)).resolves.toStrictEqual(kept(his, 1));

      // A member who manages others is no plain member.
      const dora = await newcomer();
      await wrote(await dmOf(dora), { id: dora }, [30]);
      const theirs = await partFor(room, dora);
      const { role } = await admin.createRole(owner, {
        name: "Host",
        permissions: ["manage_members"],
      });
      await admin.setPersonRoles(owner, dora, [role.id]);
      await expect(room.release(bia, theirs)).rejects.toMatchObject({
        code: "owner-only",
      });

      const asked = await partFor(room, ana);
      // No longer an administrator by the time it is confirmed.
      await admin.setBaseRole(owner, bia, "member");
      await expect(room.release(bia, asked)).rejects.toMatchObject(NOT_ALLOWED);
      await admin.setBaseRole(owner, bia, "admin");
      await expect(room.release(bia, asked)).resolves.toStrictEqual({
        bytes: 10,
        files: 1,
      });
      await expect(filesOf(hers)).resolves.toStrictEqual(gone(hers, 1));
      await expect(room.release(owner, mark)).resolves.toMatchObject({
        files: 1,
      });
    });

    it("keeps someone suspended among the people, who may come back to their files", async () => {
      const { room } = open();
      const ana = await newcomer();
      await wrote(await dmOf(ana), { id: ana }, [10]);
      await admin.suspendPerson(owner, ana);
      const { person } = await rowOf(room, owner, ana);
      expect(person).toStrictEqual({
        id: ana,
        name: ANY_NAME,
        part: part(10, 1),
        suspended: true,
        unseen: 10,
        used: 10,
      });
    });

    it("keeps the copy in Documents, and says nothing of files on a message deleted since", async () => {
      const { chat, room } = open();
      const ana = await newcomer();
      const id = await wrote(await closed(ana), { id: ana }, [10]);
      const document = randomUUID();
      await sql.query(
        `WITH folder AS (
           INSERT INTO document_folders (id, owner, name, created_at) VALUES ($1, $2, 'Personal', 1) RETURNING id, owner
         )
         INSERT INTO documents (id, owner, folder_id, name, kind, mime, size, hash, data, created_at, updated_at)
         SELECT $1, owner, id, 'kept.txt', 'text', 'text/plain', 2, repeat('0', 64), '\\x6161', 1, 1 FROM folder`,
        [document, ana]
      );
      await sql.query(
        "INSERT INTO document_attachments (document_id, attachment_id) VALUES ($1, $2)",
        [document, `${id} 1`]
      );
      await room.release(owner, await partFor(room, ana));
      const { rowCount } = await sql.query(
        "SELECT 1 FROM documents WHERE id = $1 AND data = '\\x6161'",
        [document]
      );
      expect(rowCount).toBe(1);
      await new PostgresMessageEdits(pool, chat, () => {}).delete(
        ana,
        { messageId: id },
        Date.now()
      );
      await expect(filesOf(id)).resolves.toStrictEqual({
        files: 0,
        removed: null,
        text: "",
      });
    });

    it("lists for each person the messages they still read whose files take the most", async () => {
      const { room } = open();
      const [ana, bia] = [await newcomer(), await newcomer()];
      const [hush, left, alone, others] = [
        await closed(ana, bia),
        await closed(ana),
        await dmOf(ana),
        await dmOf(bia),
      ];
      const small = await wrote(hush, { id: ana }, [10, 5]);
      const large = await wrote(alone, { agent: true, id: AGENT }, [90]);
      // From before the first invite, only the private one is still hers to open.
      const old = await wrote(alone, { id: ana }, [40], 2);
      await wrote(hush, { id: ana }, [300], 2);
      await wrote(left, { id: ana }, [1000]);
      await wrote(hush, { id: bia }, [2000]);
      await wrote(others, { agent: true, id: AGENT }, [3000]);
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = $1",
        [left]
      );
      const mine = await room.mine(ana);
      expect(mine.used).toBe(445);
      expect(mine.largest).toStrictEqual([
        {
          agentId: AGENT,
          at: ANY_NUMBER,
          bytes: 90,
          conversationId: alone,
          messageId: large,
          names: ["secret-plan-1.bin"],
        },
        {
          at: 2,
          bytes: 40,
          conversationId: alone,
          messageId: old,
          names: ["secret-plan-1.bin"],
        },
        {
          at: ANY_NUMBER,
          bytes: 15,
          conversationId: hush,
          messageId: small,
          names: ["secret-plan-1.bin", "secret-plan-2.bin"],
        },
      ]);
    });
  }
);
