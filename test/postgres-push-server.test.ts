// Notices with the app closed, on the built server (docs/postgres-push.md):
// that src/server/index.ts gives what makes a notice the way to send it. The
// other tests put those together themselves, so none of them sees it there. A
// case for each of those connections, all on one installation, whose server one
// of them starts again: each does its own, and none counts on what another left.
// The AI and the push service answer inside the server's process, and nothing
// leaves this machine. Needs `npm run build` and Docker: runs only with
// POSTGRES_PROOF=1.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ATTACHMENT_ROOM, isNear } from "../src/core/postgres/attachment-room";
import { PostgresPeople } from "../src/core/postgres/people";
import { FULL } from "../src/core/postgres/wiki-reading-rules";
import { tellOfRoom } from "../src/server/postgres-attachment-room";
import type { Doc, DocFolder } from "../src/shared/docs";
import { MESSAGE_ATTACHMENTS } from "../src/shared/message-attachments";
import type { Agent, Inbox, WikiSource } from "../src/shared/types";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
import { pushBrowser } from "./helpers/push-browser";

const HELPERS = path.join(import.meta.dirname, "helpers");
const FAKES = ["fake-openai.mjs", "fake-push-service.ts"].map(
  (name) => `--import=${pathToFileURL(path.join(HELPERS, name)).href}`
);
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/fixture";
// The owner's, while a case has it on.
const OWN = "https://fcm.googleapis.com/fcm/send/fixture-own";

// What the administrator's device is handed of a message that mentions her.
const mentionIn = (conversationId: string): unknown => ({
  endpoint: ENDPOINT,
  note: {
    again: true,
    body: "Mencionaram você.",
    conversationId,
    tag: `mention:${conversationId}`,
    title: "Pomar",
  },
});
// And of the room for files.
const ROOM = {
  endpoint: ENDPOINT,
  note: {
    again: true,
    body: "O espaço dos arquivos está acabando.",
    page: "approvals",
    tag: "room",
    title: "Pomar",
  },
};

// How many of the largest files there may be leave the room just under where it
// is told of: some 3 GB.
const justUnder = (): number => {
  let files = 0;
  while (
    !isNear((files + 1) * MESSAGE_ATTACHMENTS.bytes, ATTACHMENT_ROOM.team)
  ) {
    files += 1;
  }
  return files;
};

describe.skipIf(!builtServerReady)(
  "told while the app is closed, by a server",
  () => {
    let server: BuiltServer;
    let pushes = "";
    // The owner, who sets most of it going. Her device is told of nothing, but in
    // the case that turns it on.
    let ana: Page;
    const own = pushBrowser();
    // An administrator, on a device that is told of what is for her, and of no
    // other message.
    let bia: Page;
    const phone = pushBrowser();
    // A member, and their id.
    let caio: Page;
    let member = "";
    // What each of the three signs in with.
    let keys: string[] = [];

    // The server, and a page of each: they go when it stops.
    const start = async (): Promise<void> => {
      await server.start({
        NODE_OPTIONS: [process.env.NODE_OPTIONS ?? "", ...FAKES].join(" "),
        PUSHES_FILE: pushes,
        TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
      });
      const enter = async (key = ""): Promise<Page> =>
        await openPage(server.url, { cookie: `tucano=${key}` });
      ana = await enter(keys[0]);
      bia = await enter(keys[1]);
      caio = await enter(keys[2]);
    };
    const stop = async (): Promise<void> => {
      for (const page of [ana, bia, caio]) {
        page?.close();
      }
      await server?.stop();
    };

    // What their devices were handed since the case began, by address.
    const told = (): unknown[] =>
      readFileSync(pushes, "utf-8")
        .split("\n")
        .slice(0, -1)
        .map((line) => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as fake-push-service.ts writes it
          const one = JSON.parse(line) as { body: string; endpoint: string };
          const { endpoint } = one;
          const browser = endpoint === OWN ? own : phone;
          const words = browser.read(Buffer.from(one.body, "base64"));
          const note: unknown = JSON.parse(words);
          return { endpoint, note };
        })
        .toSorted((a, b) => a.endpoint.localeCompare(b.endpoint));
    const noticesOf = async (what: string, many = 1): Promise<unknown[]> => {
      await waitFor(`the notice of ${what}`, () => told().length >= many);
      return told();
    };
    // The change that waits for a decision on this page of the wiki.
    const proposed = async (page: string): Promise<string | undefined> => {
      const { wiki } = await bia.call<Inbox>("inbox");
      return wiki?.newest.find(({ pages }) => pages.includes(page))?.id;
    };
    // Takes the room with this many of the largest files there may be, and no
    // other. They are an agent's, so they are of nobody's own room. All have the
    // bytes of the first, which PostgreSQL keeps compressed and copies as they
    // are, so on disk they take some 40 MB.
    const fill = async (
      conversationId: string,
      files: number
    ): Promise<void> => {
      const { bytes, count } = MESSAGE_ATTACHMENTS;
      await server.admin.query(
        "DELETE FROM messages WHERE id IN (SELECT message_id FROM message_attachments)"
      );
      await server.admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT 'before-' || i, $1, 'agent', 'before', 'before', 1 FROM generate_series(0, ($2::int - 1) / $3::int) i`,
        [conversationId, files, count]
      );
      await server.admin.query(
        `INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         VALUES ('before-0', 'before-0', 0, 'file', 'a.bin', 'application/octet-stream', $1::int, convert_to(repeat('a', $1::int), 'UTF8'), 1)`,
        [bytes]
      );
      await server.admin.query(
        `INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         SELECT 'before-' || i, 'before-' || i / $2::int, i % $2::int, kind, name, mime, size, data, created_at
           FROM message_attachments, generate_series(1, $1::int - 1) i WHERE id = 'before-0'`,
        [files, count]
      );
    };

    beforeAll(async () => {
      pushes = path.join(
        mkdtempSync(path.join(tmpdir(), "pg-push-server-")),
        "pushes"
      );
      writeFileSync(pushes, "");
      server = await builtServer("Pomar");
      server.command("owner", "Ana Prado");
      const people = new PostgresPeople(server.admin);
      const { rows } = await server.admin.query<{ id: string }>(
        "SELECT id FROM people WHERE role = 'owner'"
      );
      const owner = { id: rows[0]?.id ?? "" };
      const joins = async (
        name: string,
        role: "admin" | "member"
      ): Promise<{ id: string; key: string }> => {
        const { code } = await people.createInvite(owner, { role });
        const joined = await people.join(code, name);
        if ("error" in joined) {
          throw new Error(joined.error);
        }
        return { id: joined.person.id, key: joined.key };
      };
      const mine = await people.deviceKey(owner.id, "computer");
      const admin = await joins("Bia", "admin");
      const other = await joins("Caio", "member");
      member = other.id;
      keys = [mine?.key ?? "", admin.key, other.key];
      await start();
      await bia.call("setWebPush", {
        ...phone.keys,
        endpoint: ENDPOINT,
        lang: "pt",
        level: "mine",
      });
    }, 300_000);

    beforeEach(async () => {
      await ana.call("setWebPush", { level: "off" });
      writeFileSync(pushes, "");
    });

    afterAll(async () => {
      await stop();
      await server?.clean();
    }, 120_000);

    it("tells who else decides it of a change proposed from a source of the wiki", async () => {
      // The words fake-openai.mjs writes a page from.
      const { id } = await ana.call<WikiSource>("wikiAddNote", {
        text: "Encontro fictício na quinta",
        title: "Reunião",
      });
      await ana.call("wikiIngestAgain", { id });
      // It waits for a decision, whoever is told of it.
      const changeId = await proposed("Reunião");
      expect(changeId).toBeDefined();

      await expect(noticesOf("the proposal")).resolves.toStrictEqual([
        {
          endpoint: ENDPOINT,
          note: {
            again: false,
            body: "Uma mudança na wiki espera a sua decisão.",
            changeId,
            tag: "wiki",
            title: "Pomar",
          },
        },
      ]);
    }, 60_000);

    it("tells whoever decides it of a change proposed from what a channel said, with nobody asking, also who enabled that", async () => {
      await ana.call("setWebPush", {
        ...own.keys,
        endpoint: OWN,
        lang: "pt",
        level: "mine",
      });
      const conversationId = await ana.call<string>("createChannel", {
        name: "decisoes",
      });
      await ana.call("setWikiCapture", { conversationId, on: true });
      // As many as are read without waiting for the channel to go quiet.
      await Promise.all(
        Array.from({ length: FULL }, async (_, i) => {
          const text = `Decisão fictícia ${i + 1}`;
          await ana.call("sendMessage", { conversationId, text });
        })
      );
      let changeId: string | undefined;
      await waitFor("the proposal from the channel", async () => {
        changeId = await proposed("#decisoes");
        return changeId !== undefined;
      });

      await expect(
        noticesOf("the proposal from the channel", 2)
      ).resolves.toStrictEqual(
        [ENDPOINT, OWN].map((endpoint) => ({
          endpoint,
          note: {
            again: false,
            body: "Uma mudança na wiki espera a sua decisão.",
            changeId,
            tag: "wiki",
            title: "Pomar",
          },
        }))
      );
    }, 60_000);

    it("tells who is mentioned in a message", async () => {
      const conversationId = await ana.call<string>("createChannel", {
        name: "obras",
      });
      await ana.call("sendMessage", { conversationId, text: "@Bia pode ver?" });

      await expect(noticesOf("the mention")).resolves.toStrictEqual([
        mentionIn(conversationId),
      ]);
    }, 60_000);

    it("tells who approves it of a document that waits", async () => {
      // What an administrator sends there doesn't wait: a member's does.
      const { id: folderId } = await ana.call<DocFolder>("docFolderSave", {
        access: {
          agents: {},
          everyone: "view",
          people: { [member]: "edit" },
          sectors: {},
        },
        name: "Contratos",
        needsApproval: true,
        parentId: null,
        rule: "",
      });
      const { id: documentId } = await caio.call<Doc>("docAdd", {
        data: Buffer.from("Contrato fictício").toString("base64"),
        folderId,
        name: "contrato.txt",
      });

      await expect(noticesOf("the document")).resolves.toStrictEqual([
        {
          endpoint: ENDPOINT,
          note: {
            again: false,
            body: "Um documento espera a sua aprovação.",
            documentId,
            folderId,
            tag: "document",
            title: "Pomar",
          },
        },
      ]);
    }, 60_000);

    it("tells who runs the installation of a limit on AI use that is near", async () => {
      // The agent's own, smaller than any call: nothing is sent to the AI, and
      // the installation's stays without one for what others ask of it.
      const { id } = await ana.call<Agent>("createAgent", { name: "Lia" });
      await ana.call("setAiLimitOf", { id, of: "agent", tokens: 1 });
      const conversationId = await ana.call<string>("openDm", { agentId: id });
      await ana.call("sendMessage", { conversationId, text: "Oi" });

      await expect(noticesOf("the limit")).resolves.toStrictEqual([
        {
          endpoint: ENDPOINT,
          note: {
            again: true,
            body: "Um limite mensal de IA está acabando.",
            page: "approvals",
            tag: "limit",
            title: "Pomar",
          },
        },
      ]);
    }, 60_000);

    it("tells who runs the installation that the room for files is nearly full", async () => {
      const conversationId = await ana.call<string>("createChannel", {
        name: "arquivos",
      });
      // Only now: the server looks at the room as it starts, and tells of it then
      // by another way.
      await fill(conversationId, justUnder());
      const more = Buffer.alloc(MESSAGE_ATTACHMENTS.bytes, "a").toString(
        "base64"
      );
      await ana.call("sendMessage", {
        conversationId,
        files: [{ data: more, name: "a.txt" }],
        text: "Mais um",
      });

      await expect(noticesOf("the room for files")).resolves.toStrictEqual([
        ROOM,
      ]);
    }, 60_000);

    it("tells who runs the installation, as the server starts, that the room for files was nearly full already, and only the first time", async () => {
      const conversationId = await ana.call<string>("createChannel", {
        name: "estoque",
      });
      // With the server down, no message is what tells of it. And nobody was told
      // yet, as on the day of the update that began to.
      await stop();
      await fill(conversationId, justUnder() + 1);
      await server.admin.query("DELETE FROM attachment_room_near");
      await start();

      await expect(noticesOf("the room for files")).resolves.toStrictEqual([
        ROOM,
      ]);

      // A later start makes the same decision from the saved mark. Observe
      // that decision directly, since two pushes can reach the device in
      // either order after they have been queued.
      const room = vi.fn<() => void>();
      await tellOfRoom(server.admin, { room });
      expect(room).not.toHaveBeenCalled();
    }, 60_000);
  }
);
