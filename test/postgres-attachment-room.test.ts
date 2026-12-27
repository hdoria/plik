// The room the files of messages have on PostgreSQL (src/core/postgres/attachment-room.ts): one person's, and the
// team's. A message that would go over either is refused with nothing of it written, two at once never go over it
// together, and what is deleted gives its room back. What an agent makes when there is no room is in
// postgres-made-files.test.ts and postgres-computer-use.test.ts. These tests start real PostgreSQL servers in Docker,
// so they run only with POSTGRES_PROOF=1.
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
import { ATTACHMENT_ROOM } from "../src/core/postgres/attachment-room";
import type { AttachmentRoom } from "../src/core/postgres/attachment-room";
import { PostgresChannels } from "../src/core/postgres/channels";
import { PostgresChat } from "../src/core/postgres/chat";
import type { ChatDelivery } from "../src/core/postgres/chat";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { openingFor } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { Refusal } from "../src/core/postgres/refusal";
import { answerRpc } from "../src/core/postgres/server-messages";
import { setLang } from "../src/shared/lang";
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

const { owner } = FIXTURE;
const LARGE = 1024 ** 4;
const LATE = 30_000;
const ofBytes = (bytes: number, name = "notes.txt") => ({
  data: Buffer.alloc(bytes, "a").toString("base64"),
  name,
});

const send = async (
  chat: PostgresChat,
  id: string,
  params: Record<string, unknown>
): Promise<void> => {
  await answerRpc(chat, { id }, "sendMessage", params);
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the room for the files of messages on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    // From outside the application.
    let sql: Pool;
    let serial = 0;
    const chats: PostgresChat[] = [];

    // `sent` runs in the message's transaction, once its files are written and before it commits.
    const chatWith = (
      attachmentRoom: AttachmentRoom | undefined,
      sent: () => Promise<void> = async () => {
        await Promise.resolve();
      }
    ) => {
      const heard: ChatDelivery[] = [];
      const chat = new PostgresChat(pool, {
        agents: { committed: () => {}, sent, service: () => "unavailable" },
        ...(attachmentRoom === undefined ? {} : { attachmentRoom }),
        deliver: (out) => {
          heard.push(...out);
        },
        revocations: revocationsOf(alpha),
      });
      chats.push(chat);
      return { chat, heard };
    };
    const newcomer = async (): Promise<string> => {
      const { code } = await new PostgresAdministration(pool).createInvite(
        owner,
        { role: "member" }
      );
      serial += 1;
      const joined = await new PostgresPeople(pool).join(
        code,
        `Room ${serial}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };
    const channelOf = async (
      chat: PostgresChat,
      people: string[]
    ): Promise<string> => {
      serial += 1;
      return await new PostgresChannels(pool, chat).createChannel(
        { id: owner },
        { name: `room-${serial}`, people }
      );
    };
    // Bytes of the files kept on the whole installation.
    const kept = async (): Promise<number> => {
      const { rows } = await sql.query<{ bytes: string }>(
        "SELECT coalesce(sum(size), 0) AS bytes FROM message_attachments"
      );
      return Number(rows[0]?.bytes);
    };
    // Messages with files that wait: for the same person's before, or for anyone's.
    const waiting = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted"
      );
      return rows[0]?.n ?? 0;
    };
    const written = async (conversationId: string) => {
      const { rows } = await sql.query<{ files: number; text: string }>(
        `SELECT m.text, count(a.id)::int AS files FROM messages m
           LEFT JOIN message_attachments a ON a.message_id = m.id
          WHERE m.conversation_id = $1 GROUP BY m.id ORDER BY m.seq`,
        [conversationId]
      );
      return rows;
    };

    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-room-")), "p");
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

    it("gives a person 512 MB and the team 4 GB", () => {
      expect(ATTACHMENT_ROOM).toStrictEqual({
        person: 536_870_912,
        team: 4_294_967_296,
      });
    });

    it("takes files up to the last byte of a person's room, and refuses the next message whole", async () => {
      const { chat, heard } = chatWith({ person: 100, team: LARGE });
      const [ana, bia] = [await newcomer(), await newcomer()];
      const id = await channelOf(chat, [ana, bia]);
      await send(chat, ana, {
        conversationId: id,
        files: [ofBytes(60), ofBytes(30)],
        text: "two files",
      });
      await send(chat, ana, {
        conversationId: id,
        files: [ofBytes(10)],
        text: "the last byte",
      });
      await chat.idle();
      heard.length = 0;

      const clientId = randomUUID();
      const over = send(chat, ana, {
        clientId,
        conversationId: id,
        files: [ofBytes(1)],
        text: "one more",
      });
      await expect(over).rejects.toThrow(Refusal);
      await expect(over).rejects.toThrow(
        /^Your files in chats can take up to 0 MB, and these don't fit\. To make room, delete messages of yours with files/u
      );
      await chat.idle();
      const both = [
        { files: 2, text: "two files" },
        { files: 1, text: "the last byte" },
      ];
      await expect(written(id)).resolves.toStrictEqual(both);
      const { rowCount } = await sql.query(
        "SELECT 1 FROM message_receipts WHERE client_id = $1",
        [clientId]
      );
      expect(rowCount).toBe(0);
      expect(heard).toStrictEqual([]);

      // Words alone go, and someone else has room of their own.
      await send(chat, ana, { conversationId: id, text: "only words" });
      await send(chat, bia, {
        conversationId: id,
        files: [ofBytes(100)],
        text: "mine",
      });
      await expect(written(id)).resolves.toStrictEqual([
        ...both,
        { files: 0, text: "only words" },
        { files: 1, text: "mine" },
      ]);
    });

    it("refuses anyone's files once the team's room is full", async () => {
      const { chat } = chatWith({ person: LARGE, team: (await kept()) + 50 });
      const [ana, bia] = [await newcomer(), await newcomer()];
      const id = await channelOf(chat, [ana, bia]);
      await send(chat, ana, {
        conversationId: id,
        files: [ofBytes(50)],
        text: "",
      });
      await expect(
        send(chat, bia, { conversationId: id, files: [ofBytes(1)], text: "b" })
      ).rejects.toThrow(
        /^The files in the team's chats can take up to 0 GB, and these don't fit\./u
      );
      await expect(written(id)).resolves.toStrictEqual([
        { files: 1, text: "" },
      ]);
    });

    it.each([
      [
        "one person's",
        async () => await Promise.resolve({ person: 100, team: LARGE }),
      ],
      [
        "the team's",
        async () => ({ person: LARGE, team: (await kept()) + 100 }),
      ],
    ])(
      "never lets two messages at once go over %s room together",
      async (whose, roomNow) => {
        const holding = latch();
        const go = latch();
        let first = true;
        const { chat } = chatWith(await roomNow(), async () => {
          if (first) {
            first = false;
            holding.open();
            await go.opened;
          }
        });
        const ana = await newcomer();
        // Two of her own messages, or hers and someone else's.
        const second = whose === "the team's" ? await newcomer() : ana;
        const [one, other, third] = [
          await channelOf(chat, [ana]),
          await channelOf(chat, [second]),
          await channelOf(chat, [ana]),
        ];
        const before = await kept();
        const sixty = { files: [ofBytes(60)], text: "sixty" };
        const held = send(chat, ana, { conversationId: one, ...sixty });
        await holding.opened;
        // The first wrote its file and didn't commit: the second waits for it, instead of counting without it.
        const late = send(chat, second, { conversationId: other, ...sixty });
        const both = Promise.allSettled([held, late]);
        try {
          await vi.waitUntil(async () => (await waiting()) === 1, {
            timeout: LATE,
          });
          // A message without files waits for nobody.
          await send(chat, ana, { conversationId: third, text: "words" });
        } finally {
          go.open();
        }
        await expect(both).resolves.toMatchObject([
          { status: "fulfilled" },
          { status: "rejected" },
        ]);
        await expect(late).rejects.toThrow(/don't fit/u);
        await expect(kept()).resolves.toBe(before + 60);
        await expect(written(other)).resolves.toStrictEqual([]);
      },
      2 * LATE
    );

    it("lets the second go when the first didn't commit", async () => {
      const holding = latch();
      const go = latch();
      let first = true;
      const { chat } = chatWith({ person: 100, team: LARGE }, async () => {
        if (first) {
          first = false;
          holding.open();
          await go.opened;
          throw new Error("simulated failure");
        }
      });
      const ana = await newcomer();
      const [one, other] = [
        await channelOf(chat, [ana]),
        await channelOf(chat, [ana]),
      ];
      const sixty = { files: [ofBytes(60)], text: "sixty" };
      const held = send(chat, ana, { conversationId: one, ...sixty });
      await holding.opened;
      const second = send(chat, ana, { conversationId: other, ...sixty });
      const both = Promise.allSettled([held, second]);
      try {
        await vi.waitUntil(async () => (await waiting()) === 1, {
          timeout: LATE,
        });
      } finally {
        go.open();
      }
      await expect(both).resolves.toMatchObject([
        { reason: { message: "simulated failure" }, status: "rejected" },
        { status: "fulfilled" },
      ]);
      await expect(written(one)).resolves.toStrictEqual([]);
      await expect(written(other)).resolves.toHaveLength(1);
    }, 60_000);

    it("keeps nobody waiting for the room while it waits for the person", async () => {
      const { chat } = chatWith({ person: 100, team: LARGE });
      const [ana, bia] = [await newcomer(), await newcomer()];
      const [one, other] = [
        await channelOf(chat, [ana]),
        await channelOf(chat, [bia]),
      ];
      const small = { files: [ofBytes(10)], text: "small" };
      // Something else of hers has her turn, as a memory being changed does.
      const elsewhere = await sql.connect();
      let sent: Promise<void> | undefined;
      try {
        await elsewhere.query("BEGIN");
        await elsewhere.query(
          "SELECT id FROM people WHERE id = $1 FOR NO KEY UPDATE",
          [ana]
        );
        sent = send(chat, ana, { conversationId: one, ...small });
        await vi.waitUntil(async () => (await waiting()) === 1, {
          timeout: LATE,
        });
        await send(chat, bia, { conversationId: other, ...small });
        await expect(written(one)).resolves.toStrictEqual([]);
      } finally {
        await elsewhere.query("ROLLBACK");
        elsewhere.release();
      }
      await sent;
      await expect(written(one)).resolves.toHaveLength(1);
    }, 60_000);

    it("counts for someone only what they can still delete", async () => {
      const { chat } = chatWith({ person: 100, team: (await kept()) + 200 });
      const [ana, bia] = [await newcomer(), await newcomer()];
      const [one, other] = [
        await channelOf(chat, [ana]),
        await channelOf(chat, [ana]),
      ];
      const whole = { files: [ofBytes(100)], text: "all of it" };
      await send(chat, ana, { conversationId: one, ...whole });
      // Out of the channel, she can't take her files back from it. They stay, and count for the team.
      await chat.setChannelPeople({ id: owner }, { id: one, people: [bia] });
      await send(chat, ana, { conversationId: other, ...whole });
      await expect(
        send(chat, owner, {
          conversationId: one,
          files: [ofBytes(1)],
          text: "",
        })
      ).rejects.toThrow(/^The files in the team's chats/u);
      // Back in it, they are hers again.
      await chat.setChannelPeople({ id: owner }, { id: one, people: [ana] });
      await expect(
        send(chat, ana, {
          conversationId: other,
          files: [ofBytes(1)],
          text: "",
        })
      ).rejects.toThrow(/^Your files in chats/u);
    });

    it("gives the room back with the message, and with the channel", async () => {
      const { chat } = chatWith({ person: 100, team: LARGE });
      const ana = await newcomer();
      const [one, other] = [
        await channelOf(chat, [ana]),
        await channelOf(chat, [ana]),
      ];
      const whole = { files: [ofBytes(100)], text: "all of it" };
      await send(chat, ana, { conversationId: one, ...whole });
      const again = async (): Promise<void> => {
        await send(chat, ana, { conversationId: other, ...whole });
      };
      await expect(again()).rejects.toThrow(/don't fit/u);

      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM messages WHERE conversation_id = $1",
        [one]
      );
      await new PostgresMessageEdits(pool, chat, () => {}).delete(
        ana,
        { messageId: rows[0]?.id ?? "" },
        Date.now()
      );
      await again();
      await expect(again()).rejects.toThrow(/don't fit/u);

      const channels = new PostgresChannels(pool, chat);
      await channels.deleteConversation({ id: owner }, { id: other });
      await send(chat, ana, { conversationId: one, ...whole });
      await expect(written(one)).resolves.toMatchObject([
        { files: 0 },
        { files: 1, text: "all of it" },
      ]);
    });

    it("leaves whoever is over it already with all they have, adding nothing", async () => {
      const before = chatWith(undefined).chat;
      const [ana, bia] = [await newcomer(), await newcomer()];
      const id = await channelOf(before, [ana, bia]);
      await send(before, ana, {
        conversationId: id,
        files: [ofBytes(80), ofBytes(70, "more.txt")],
        text: "from before",
      });
      await before.idle();

      // The server starts again with less room than they take.
      const { chat } = chatWith({ person: 100, team: 100 });
      for (const reader of [ana, bia]) {
        // oxlint-disable-next-line no-await-in-loop -- one reader after the other
        const { messages } = await openingFor(pool, { id: reader });
        const files = messages.find(
          (m) => m.conversationId === id
        )?.attachments;
        expect(files?.map(({ name }) => name)).toStrictEqual([
          "notes.txt",
          "more.txt",
        ]);
        // oxlint-disable-next-line no-await-in-loop -- one reader after the other
        const file = await chat.attachmentFile(
          { id: reader },
          files?.[1]?.id ?? ""
        );
        expect(file?.data).toHaveLength(70);
      }
      await expect(
        send(chat, ana, { conversationId: id, files: [ofBytes(1)], text: "" })
      ).rejects.toThrow(/don't fit/u);
      await send(chat, ana, { conversationId: id, text: "only words" });
      await expect(written(id)).resolves.toMatchObject([
        { files: 2 },
        { files: 0, text: "only words" },
      ]);
    });

    it("answers a message asked again after its files took the last of the room", async () => {
      const { chat } = chatWith({ person: 100, team: LARGE });
      const ana = await newcomer();
      const id = await channelOf(chat, [ana]);
      const params = {
        clientId: randomUUID(),
        conversationId: id,
        files: [ofBytes(100)],
        text: "sent, and the answer was lost",
      };
      await send(chat, ana, params);
      await send(chat, ana, params);
      await expect(written(id)).resolves.toStrictEqual([
        { files: 1, text: params.text },
      ]);
    });
  }
);
