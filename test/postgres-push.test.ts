// Told while the app is closed, on PostgreSQL (docs/postgres-push.md): who is
// told of what and on which device, what leaves the server, and that a device
// signed out of here is told of nothing more, however that came about. The
// push services are fake. Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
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

import { PostgresAgents } from "../src/core/postgres/agents";
import { monthOf } from "../src/core/postgres/ai-limit";
import { aiServices } from "../src/core/postgres/ai-services";
import type { AiServices } from "../src/core/postgres/ai-services";
import { deviceIdOf } from "../src/core/postgres/devices";
import { openAiService } from "../src/core/postgres/openai-responses";
import type { HttpAnswer } from "../src/core/postgres/openai-responses";
import { PostgresPeople } from "../src/core/postgres/people";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveMessageEdits } from "../src/server/postgres-message-edits";
import { servePeople } from "../src/server/postgres-people";
import { servePush, startPush } from "../src/server/postgres-push";
import type { Push } from "../src/server/postgres-push";
import { serveWikiCapture } from "../src/server/postgres-wiki-capture";
import { serveWikiChanges } from "../src/server/postgres-wiki-changes";
import { serveWikiSources } from "../src/server/postgres-wiki-sources";
import type { LimitWarning } from "../src/shared/ai-limit";
import type { Doc, DocFolder, FolderAccess } from "../src/shared/docs";
import { L } from "../src/shared/lang";
import type { PushLevel, PushNote } from "../src/shared/push";
import type { Inbox, WikiSource } from "../src/shared/types";
import { openPage } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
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
import { pushBrowser } from "./helpers/push-browser";

const HOST = "https://fcm.googleapis.com/fcm/send";

const answered = (...output: object[]): HttpAnswer => ({
  json: async () => await Promise.resolve({ output, status: "completed" }),
  status: 200,
});
const said = (text: string): HttpAnswer =>
  answered({ content: [{ text, type: "output_text" }], type: "message" });
const calls = (name: string, args: unknown): HttpAnswer =>
  answered({
    arguments: JSON.stringify(args),
    call_id: "call_1",
    id: "fc_1",
    name,
    status: "completed",
    type: "function_call",
  });

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
}

// One word each, so that "@" and it is enough to call them.
const nameOf = (personId: string): string => personId.replace("person-", "Bia");

// Someone's browser, signed in and with its page open.
interface Device {
  endpoint: string;
  id: string;
  keys: { auth: string; p256dh: string };
  page: Page;
  // Its page again, on another line. `late`: its opening not asked for yet.
  reopen: (late?: boolean) => Promise<Page>;
  subscribe: (
    level: PushLevel,
    more?: Record<string, unknown>
  ) => Promise<unknown>;
  // Which conversation its page has on screen, or that it is out of sight.
  // `word`: which of the page's words it is, as the page counts them.
  view: (
    conversationId: string | null,
    hidden?: boolean,
    word?: number
  ) => Promise<void>;
}

const levelOn = async ({ page }: Device): Promise<unknown> =>
  await page.call("webPush", {});

// The desktop app on that device, told of this much down its own page.
const pick = async (
  { page }: Device,
  level: PushLevel,
  lang = "en"
): Promise<unknown> =>
  await page.call("setWebPush", { desktop: true, lang, level });

const inboxNews = (device: Device): number =>
  device.page.events().filter((e) => e.type === "inbox").length;
const wikiWaiting = async ({ page }: Device): Promise<Inbox["wiki"]> => {
  const inbox = await page.call<Inbox>("inbox");
  return inbox.wiki;
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "told while the app is closed",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let serial = 0;
    const fresh = (): number => {
      serial += 1;
      return serial;
    };

    let base = "";
    let http: Server;
    let pages: PostgresChatPages;
    let people: PostgresPeople;
    let pool: Pool;
    let push: Push;
    let agents: PostgresAgents;
    let ai: AiServices;
    let opened: Page[] = [];
    let logged: string[] = [];
    // What the service of each browser was handed, opened as it would.
    let got: { endpoint: string; note: unknown }[] = [];
    const browsers = new Map<string, ReturnType<typeof pushBrowser>>();
    let service: (endpoint: string) => Promise<Response>;
    let respond: () => HttpAnswer;

    const request: typeof fetch = async (input, init) => {
      const endpoint = input instanceof Request ? input.url : input.toString();
      const body = await new Response(init?.body).arrayBuffer();
      const words = browsers.get(endpoint)?.read(Buffer.from(body)) ?? "null";
      const note: unknown = JSON.parse(words);
      got.push({ endpoint, note });
      return await service(endpoint);
    };

    const serve = async (
      req: IncomingMessage,
      res: ServerResponse
    ): Promise<void> => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const [, key] = (req.headers.cookie ?? "").split("tucano=");
      const person = await people.authenticate(key);
      if (person === undefined || !pages.handles(url.pathname)) {
        res.writeHead(401).end();
        return;
      }
      pages.handle(req, res, url, person, deviceIdOf(key));
    };

    const enter = async (personId: string): Promise<Device> => {
      const made = await people.deviceKey(personId, "test", 1);
      const key = made?.key ?? "";
      const page = await openPage(base, { cookie: `tucano=${key}` });
      opened.push(page);
      const browser = pushBrowser();
      const endpoint = `${HOST}/${fresh()}`;
      browsers.set(endpoint, browser);
      return {
        endpoint,
        id: deviceIdOf(key) ?? "",
        keys: browser.keys,
        page,
        reopen: async (late) => {
          const next = await openPage(base, { cookie: `tucano=${key}` }, late);
          opened.push(next);
          return next;
        },
        subscribe: async (level, more = {}) =>
          await page.call(
            "setWebPush",
            level === "off"
              ? { level }
              : { ...browser.keys, endpoint, lang: "en", level, ...more }
          ),
        view: async (conversationId, hidden, word) => {
          const { status } = await fetch(
            `${base}/viewing?c=${encodeURIComponent(page.id)}`,
            {
              body: JSON.stringify({ conversationId, hidden, word }),
              headers: {
                "content-type": "application/json",
                cookie: `tucano=${key}`,
                origin: base,
              },
              method: "POST",
            }
          );
          expect(status).toBe(204);
        },
      };
    };
    const newcomer = async (): Promise<string> => {
      const id = `person-${fresh()}`;
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'member', 1)",
        [id, nameOf(id)]
      );
      return id;
    };
    const room = async (...members: string[]): Promise<string> =>
      await boss.page.call<string>("createChannel", {
        name: `room-${fresh()}`,
        people: [FIXTURE.owner, ...members],
      });
    const settle = async (): Promise<void> => {
      await pages.replies.idle();
      await pages.chat.idle();
      await push.idle();
    };
    const say = async (
      from: Device,
      conversationId: string,
      text: string,
      more: object = {}
    ): Promise<string> => {
      await from.page.call("sendMessage", { conversationId, text, ...more });
      await settle();
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'person' ORDER BY seq DESC LIMIT 1",
        [conversationId]
      );
      return rows[0]?.id ?? "";
    };
    const lastChange = async (): Promise<string> => {
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM wiki_changes ORDER BY seq DESC LIMIT 1"
      );
      return rows[0]?.id ?? "";
    };
    const conflicts = async (): Promise<void> => {
      await sql.query("UPDATE wiki_changes SET state = 'conflict'");
    };
    // What an administrator asks the AI for, from a source of the team's.
    const proposes = async (from: Device): Promise<string> => {
      const n = fresh();
      const { id } = await from.page.call<WikiSource>("wikiAddNote", {
        text: `Overtime ${n}`,
        title: `Payroll-${n}`,
      });
      await from.page.call("wikiIngestAgain", { id });
      return await lastChange();
    };
    // What each of these was told until now, by its words; and it counts for
    // nothing after.
    const told = async (...devices: Device[]): Promise<string[][]> => {
      await settle();
      const all = got;
      got = [];
      return devices.map(({ endpoint }) =>
        all
          .filter((one) => one.endpoint === endpoint)
          .map(({ note }) =>
            typeof note === "object" && note !== null && "body" in note
              ? String(note.body)
              : ""
          )
      );
    };
    const kept = async (device: Device): Promise<number> => {
      const { rows } = await sql.query(
        "SELECT 1 FROM push_devices WHERE endpoint = $1",
        [device.endpoint]
      );
      return rows.length;
    };
    // Its service is always busy, and `change` happens before the second try.
    // Returns how that went.
    const meanwhile = (
      device: Device,
      change: () => Promise<unknown>
    ): (() => string) => {
      let went = "";
      service = async (endpoint) => {
        if (endpoint !== device.endpoint) {
          return new Response(null, { status: 201 });
        }
        if (went === "") {
          went = await refusal(change());
        }
        return new Response(null, {
          headers: { "retry-after": "0" },
          status: 503,
        });
      };
      return () => went;
    };
    // Says no to what an agent asked there, from another screen: its message is
    // still to be read.
    const refuse = async (conversationId: string): Promise<void> => {
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM tool_approvals WHERE conversation_id = $1",
        [conversationId]
      );
      await boss.page.call("decideApproval", {
        decision: "refused",
        id: rows[0]?.id,
      });
    };
    let boss: Device;

    const admin = async (): Promise<string> => {
      const id = await newcomer();
      await boss.page.call("setRole", { id, role: "admin" });
      return id;
    };
    // A team folder these people may change, and everyone may see.
    const folder = async (
      needsApproval: boolean,
      ...editors: string[]
    ): Promise<DocFolder> => {
      const access: FolderAccess = {
        agents: {},
        allAgents: "read",
        everyone: "view",
        people: Object.fromEntries(editors.map((id) => [id, "edit"])),
        sectors: {},
      };
      return await boss.page.call<DocFolder>("docFolderSave", {
        access,
        name: `Payroll-${fresh()}`,
        needsApproval,
        parentId: null,
        rule: "",
      });
    };
    const add = async (from: Device, folderId: string): Promise<Doc> => {
      const n = fresh();
      return await from.page.call<Doc>("docAdd", {
        data: Buffer.from(`Salary ${n}`).toString("base64"),
        folderId,
        name: `salaries-${n}.txt`,
      });
    };
    type Kept = Pick<Doc, "folderId" | "id" | "name" | "version">;
    const lastIn = async (folderId: string): Promise<Kept> => {
      const { rows } = await sql.query<Kept>(
        'SELECT id, folder_id AS "folderId", name, version FROM documents WHERE folder_id = $1',
        [folderId]
      );
      const [doc] = rows;
      if (doc === undefined) {
        throw new Error("Nothing was saved there");
      }
      return doc;
    };
    const again = async (from: Device, doc: Kept): Promise<Doc> =>
      await from.page.call<Doc>("docAddVersion", {
        data: Buffer.from(`Salary ${fresh()}`).toString("base64"),
        expectedVersion: doc.version,
        folderId: doc.folderId,
        id: doc.id,
        name: doc.name,
      });
    const move = async (
      from: Device,
      { id, version }: Kept,
      folderId: string
    ): Promise<void> => {
      const { folders } = await from.page.call<{ folders: DocFolder[] }>(
        "docs",
        {}
      );
      await from.page.call("docMove", {
        audience: folders.find((one) => one.id === folderId)?.audience,
        folderId,
        id,
        version,
      });
    };
    const on = async (personId: string, level: PushLevel): Promise<Device> => {
      const device = await enter(personId);
      await device.subscribe(level);
      return device;
    };
    // A message with one file of this size, as anyone sends it.
    const sendsFile = async (from: Device, size: number): Promise<void> => {
      await say(from, FIXTURE.general, "words", {
        files: [
          {
            data: Buffer.alloc(size, "a").toString("base64"),
            name: "a.txt",
          },
        ],
      });
    };
    const freeFiles = async (): Promise<void> => {
      await sql.query("DELETE FROM message_attachments");
    };
    const inApp = async (personId: string): Promise<Device> => {
      const device = await enter(personId);
      await pick(device, "all");
      return device;
    };
    // What a page was handed until now. What it asks is answered on the same
    // line, after all that went down it before.
    const handed = async (page: Page): Promise<PushNote[]> => {
      await settle();
      await page.call("webPush", {});
      return page
        .events()
        .flatMap((event) => (event.type === "notice" ? [event.note] : []));
    };
    const bodies = async ({ page }: Device): Promise<string[]> => {
      const notes = await handed(page);
      return notes.map(({ body }) => body);
    };

    // Its line ends here a moment after the page closes it.
    const missed = async (app: Device, channel: string): Promise<string> => {
      app.page.close();
      let message = "";
      await vi.waitFor(async () => {
        message = await say(boss, channel, "one");
        expect(push.desktop.waiting(app.id)).toBe(1);
      });
      return message;
    };

    const notesOf = (device: Device): unknown[] =>
      got
        .filter(({ endpoint }) => endpoint === device.endpoint)
        .map(({ note }) => note);
    // Sends five, and holds the first on its way to `device` until the other
    // four are in line behind it. A call answers before it is read whom to tell,
    // so the calls alone don't say when that is. `other` does: it is told of the
    // same, nothing holds it there, and each is put in line for both at once.
    const fiveBehindOne = async (
      device: Device,
      other: Device,
      send: () => Promise<string>
    ): Promise<string[]> => {
      const line = new EventTarget();
      let free = false;
      service = async (endpoint) => {
        if (endpoint === device.endpoint && !free) {
          await once(line, "free");
        }
        return new Response(null, { status: 201 });
      };
      const sent: string[] = [];
      try {
        sent.push(await send());
        await expect.poll(() => notesOf(device)).toHaveLength(1);
        for (let i = 0; i < 4; i += 1) {
          sent.push(await send());
        }
        await expect
          .poll(() => JSON.stringify(notesOf(other)))
          .toContain(sent[4]);
      } finally {
        // Also when it fails: the server stops only once nothing is held.
        free = true;
        line.dispatchEvent(new Event("free"));
      }
      await settle();
      return sent;
    };

    const APPROVE = "Something is waiting for your approval.";
    const ASKED = "An agent asked you a question.";
    const NEW = "You have new messages.";
    const NAMED = "You were mentioned.";
    const REPLY = "New reply in a thread you follow.";
    const DIRECT = "You have a new direct message.";
    const DOCUMENT = "A document is waiting for your approval.";
    const LIMIT = "A monthly AI limit is almost used up.";
    const ROOM = "The room for files is almost used up.";
    const WIKI = "A wiki change is waiting for your decision.";

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-push-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      opened = [];
      logged = [];
      got = [];
      service = async () =>
        await Promise.resolve(new Response(null, { status: 201 }));
      respond = () => said("Noted.");
      pool = await startInstallation(alpha);
      people = new PostgresPeople(pool);
      push = startPush(pool, {
        brand: "Pomar",
        installationId: "one",
        key: Buffer.alloc(32, 7),
        request,
        site: "https://a.example",
      });
      ai = aiServices(
        openAiService(
          { TUCANO_OPENAI_API_KEY: "sk-test-not-a-real-key-0000" },
          async () => await Promise.resolve(respond())
        )
      );
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        arrived: push.arrived,
        attachmentRoom: { person: 1000, team: 1000 },
        installation: { name: "Pomar" },
        roomNear: push.room,
        waits: push.waits,
        log: (line) => {
          logged.push(line);
        },
        agents: { service: ai },
      });
      agents = new PostgresAgents(pool, pages.chat);
      serveChannels(pages, pool);
      serveMessageEdits(pages, pool);
      // Nobody is let back in here: a link that would is only what lets the
      // server suspend.
      servePeople(pages, pool, () => ({
        browser: "",
        code: "",
        expiresAt: 0,
        link: "",
        phone: "",
      }));
      servePush(pages, push);
      serveWikiSources(pages, pool, {
        proposed: push.proposed,
        service: ai,
      });
      serveWikiChanges(pages, pool);
      await pages.start();
      http = createServer((req, res) => {
        void serve(req, res);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      boss = await enter(FIXTURE.owner);
    }, 60_000);

    afterEach(async () => {
      for (const page of opened) {
        page.close();
      }
      await pages.stop();
      await push.stop();
      http.closeAllConnections();
      http.close();
      await pool.end();
    }, 60_000);

    afterAll(async () => {
      await sql.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    describe("choosing", () => {
      it("is each device's own, and nothing until its person says so", async () => {
        const bia = await newcomer();
        const [phone, desk] = [await enter(bia), await enter(bia)];
        await expect(levelOn(phone)).resolves.toStrictEqual({
          level: "off",
          publicKey: push.publicKey,
        });
        await phone.subscribe("mine");
        await expect(levelOn(phone)).resolves.toMatchObject({ level: "mine" });
        await expect(levelOn(desk)).resolves.toMatchObject({ level: "off" });
        await phone.subscribe("all");
        await expect(levelOn(phone)).resolves.toMatchObject({ level: "all" });
        // Another person's device is never theirs to turn off.
        await desk.subscribe("off");
        await expect(levelOn(phone)).resolves.toMatchObject({ level: "all" });
        await phone.subscribe("off");
        await expect(levelOn(phone)).resolves.toMatchObject({ level: "off" });
        await expect(kept(phone)).resolves.toBe(0);
      });

      it("takes only the address and the keys of a browser", async () => {
        const phone = await enter(await newcomer());
        for (const wrong of [
          { endpoint: "https://127.0.0.1/x" },
          { endpoint: "http://fcm.googleapis.com/x" },
          { endpoint: "" },
          { auth: "short" },
          { p256dh: "AAAA" },
          { lang: "none" },
        ]) {
          await expect(refusal(phone.subscribe("all", wrong))).resolves.toBe(
            L("server.postgresPush.notThisBrowser")
          );
        }
        await expect(
          refusal(
            phone.subscribe("all", { endpoint: `${HOST}/${"a".repeat(1100)}` })
          )
        ).resolves.not.toBe("ok");
        await expect(
          refusal(phone.page.call("setWebPush", { level: "loud" }))
        ).resolves.not.toBe("ok");
        await expect(kept(phone)).resolves.toBe(0);
      });

      it("passes with the browser to whoever signs in there next", async () => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const [first, second] = [await enter(bia), await enter(caio)];
        const channel = await room(bia, caio);
        await first.subscribe("all");
        await second.subscribe("all", {
          ...first.keys,
          endpoint: first.endpoint,
        });
        await say(boss, channel, "hello");
        await expect(told(first)).resolves.toStrictEqual([[NEW]]);
        const { rows } = await sql.query(
          "SELECT k.person_id FROM push_devices d JOIN person_keys k ON k.hash = d.key_hash WHERE d.endpoint = $1",
          [first.endpoint]
        );
        expect(rows).toStrictEqual([{ person_id: caio }]);
      });
    });

    describe("who is told", () => {
      it("tells those who chose it of everything, the others of what is for them", async () => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const [all, mine] = [await enter(bia), await enter(bia)];
        const other = await enter(caio);
        await all.subscribe("all");
        await mine.subscribe("mine");
        const channel = await room(bia, caio);
        await say(boss, channel, "good morning");
        await expect(told(all, mine, other)).resolves.toStrictEqual([
          [NEW],
          [],
          [],
        ]);
        await say(boss, channel, `@${nameOf(bia)} look at this`);
        await expect(told(all, mine)).resolves.toStrictEqual([
          [NAMED],
          [NAMED],
        ]);
        // What she writes herself is no news to her, on any device.
        const hers = await say(all, channel, "looking");
        await expect(told(all, mine)).resolves.toStrictEqual([[], []]);
        await say(boss, channel, "thanks", { threadId: hers });
        await expect(told(all, mine)).resolves.toStrictEqual([
          [REPLY],
          [REPLY],
        ]);
        const pair = await boss.page.call<string>("openPair", {
          personId: bia,
        });
        await say(boss, pair, "just the two of us");
        await expect(told(all, mine, other)).resolves.toStrictEqual([
          [DIRECT],
          [DIRECT],
          [],
        ]);
        await all.subscribe("off");
        await say(boss, pair, "still there?");
        await expect(told(all, mine)).resolves.toStrictEqual([[], [DIRECT]]);
      });

      it("says only that something came, in the language of the device", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all", { lang: "pt" });
        const channel = await room(bia);
        const thread = await say(phone, channel, "a root");
        got = [];
        await say(boss, channel, `@${nameOf(bia)} the secret is 42`);
        await say(boss, channel, "and more", { threadId: thread });
        expect(got).toStrictEqual([
          {
            endpoint: phone.endpoint,
            note: {
              again: true,
              body: "Mencionaram você.",
              conversationId: channel,
              tag: `mention:${channel}`,
              title: "Pomar",
            },
          },
          {
            endpoint: phone.endpoint,
            note: {
              again: true,
              body: "Nova resposta em uma conversa que você acompanha.",
              conversationId: channel,
              tag: `reply:${channel}`,
              threadId: thread,
              title: "Pomar",
            },
          },
        ]);
      });

      it("tells nobody who is looking at the conversation", async () => {
        const bia = await newcomer();
        const [phone, desk] = [await enter(bia), await enter(bia)];
        await phone.subscribe("all");
        const [channel, other] = [await room(bia), await room(bia)];
        const post = async (): Promise<string[]> => {
          await say(boss, channel, "news");
          const [heard = []] = await told(phone);
          return heard;
        };
        await phone.view(channel);
        await expect(post()).resolves.toStrictEqual([]);
        // The phone locks with it open.
        await phone.view(channel, true);
        await expect(post()).resolves.toStrictEqual([NEW]);
        // Open at the desk, it is being read there.
        await desk.view(channel);
        await expect(post()).resolves.toStrictEqual([]);
        // The phone comes back on another, and hides again: the desk still is.
        await phone.view(other);
        await phone.view(other, true);
        await expect(post()).resolves.toStrictEqual([]);
        await desk.view(null);
        await expect(post()).resolves.toStrictEqual([NEW]);
      });

      it("takes the latest word of a page, whatever the order they come in", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all");
        const channel = await room(bia);
        // Locked and unlocked again: the word of the first comes last.
        await phone.view(channel, false, 2);
        await phone.view(channel, true, 1);
        await say(boss, channel, "news");
        await expect(told(phone)).resolves.toStrictEqual([[]]);
        await phone.view(channel, true, 3);
        await phone.view(channel, false, 2);
        await say(boss, channel, "more news");
        await expect(told(phone)).resolves.toStrictEqual([[NEW]]);
      });

      it("tells once of a message sent twice", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all");
        const channel = await room(bia);
        await say(boss, channel, "once", { clientId: "the-same" });
        await say(boss, channel, "once", { clientId: "the-same" });
        await expect(told(phone)).resolves.toStrictEqual([[NEW]]);
      });

      it("keeps the entire result off the lock screen", async () => {
        const name = `Bot${fresh()}`;
        const bot = await agents.create(FIXTURE.owner, {
          handle: name.toLowerCase(),
          name,
        });
        const dm = await agents.openDm(FIXTURE.owner, bot.id);
        await boss.subscribe("mine");
        respond = () =>
          calls("deliver_result", {
            title: "Private plan",
            state: "stopped",
            needs: "Approve the private quote",
            link: "https://private.example/123",
            proof: { not_checked: "Private reason" },
          });
        await say(boss, dm.id, "finish");
        const { rows } = await sql.query(
          "SELECT reply_result FROM messages WHERE conversation_id=$1 AND author_kind='agent'",
          [dm.id]
        );
        expect(rows).toMatchObject([
          {
            reply_result: {
              status: "stopped",
              needs: "Approve the private quote",
            },
          },
        ]);
        expect(got).toStrictEqual([
          {
            endpoint: boss.endpoint,
            note: {
              again: true,
              body: DIRECT,
              conversationId: dm.id,
              tag: `direct:${dm.id}`,
              title: "Pomar",
            },
          },
        ]);
      });

      it("tells whoever an agent answers, asks or waits for", async () => {
        const name = `Bot${fresh()}`;
        const bot = await agents.create(FIXTURE.owner, {
          handle: name.toLowerCase(),
          name,
        });
        const dm = await agents.openDm(FIXTURE.owner, bot.id);
        await boss.subscribe("mine");
        await say(boss, dm.id, "good morning");
        await expect(told(boss)).resolves.toStrictEqual([[DIRECT]]);
        respond = () => calls("create_channel", { name: `plan-${fresh()}` });
        await say(boss, dm.id, "open a channel");
        await expect(told(boss)).resolves.toStrictEqual([[APPROVE]]);
        const curious = await agents.create(FIXTURE.owner, {
          handle: `${name.toLowerCase()}-2`,
          name: `${name}b`,
        });
        const asking = await agents.openDm(FIXTURE.owner, curious.id);
        respond = () =>
          calls("ask_question", {
            choices: ["May", "June"],
            question: "When?",
          });
        await say(boss, asking.id, "write the report");
        await expect(told(boss)).resolves.toStrictEqual([[ASKED]]);
      });

      // Its note is a message like the agent's others: to whoever it runs for in
      // their own conversation, and to who follows it in a channel.
      it("tells of a routine that failed", async () => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const [all, mine] = [await enter(bia), await enter(bia)];
        const other = await enter(caio);
        await all.subscribe("all");
        await mine.subscribe("mine");
        await other.subscribe("all");
        const name = `Bot${fresh()}`;
        const bot = await agents.create(FIXTURE.owner, {
          handle: name.toLowerCase(),
          name,
        });
        const dm = await agents.openDm(bia, bot.id);
        const channel = await boss.page.call<string>("createChannel", {
          agentIds: [bot.id],
          name: `room-${fresh()}`,
          people: [FIXTURE.owner, bia, caio],
        });
        respond = () => ({
          json: async () => await Promise.resolve({}),
          status: 500,
        });
        const fails = async (
          by: Device,
          conversationId: string,
          scope: "channel" | "me"
        ): Promise<string[][]> => {
          const { id } = await by.page.call<{ id: string }>("saveRoutine", {
            routine: {
              agentId: bot.id,
              conversationId,
              enabled: true,
              name: "Digest",
              prompt: "Summarize the week",
              schedule: { days: [1], time: "09:00" },
              scope,
            },
          });
          if (scope === "channel") {
            await all.page.call("watchRoutine", { id, on: true });
          }
          await by.page.call("runRoutine", { id });
          return await told(all, mine, other);
        };
        await expect(fails(all, dm.id, "me")).resolves.toStrictEqual([
          [DIRECT],
          [DIRECT],
          [],
        ]);
        await expect(fails(all, channel, "me")).resolves.toStrictEqual([
          [NEW],
          [],
          [],
        ]);
        await expect(fails(boss, channel, "channel")).resolves.toStrictEqual([
          [NEW],
          [],
          [],
        ]);
        const { rows } = await sql.query(
          "SELECT DISTINCT status FROM agent_replies WHERE agent_id = $1",
          [bot.id]
        );
        expect(rows).toStrictEqual([{ status: "failed" }]);
      });
    });

    describe("a file that waits for approval", () => {
      // Every administrator is told: here, only the ones of each test.
      beforeEach(async () => {
        await sql.query("DELETE FROM push_devices");
      });

      it("tells who decides it, on both levels, and nobody else", async () => {
        const [bia, caio, dora] = [
          await newcomer(),
          await newcomer(),
          await admin(),
        ];
        await boss.subscribe("mine");
        const editor = await on(bia, "all");
        const viewer = await on(caio, "all");
        const other = await on(dora, "all");
        const heard = async (): Promise<string[][]> =>
          await told(boss, other, editor, viewer);
        const [asks, free] = [
          await folder(true, bia),
          await folder(false, bia),
        ];
        const doc = await add(editor, asks.id);
        expect(doc.status).toBe("review");
        await expect(heard()).resolves.toStrictEqual([
          [DOCUMENT],
          [DOCUMENT],
          [],
          [],
        ]);
        // Another version waits on its own. Another name changes nothing.
        await again(editor, doc);
        await expect(heard()).resolves.toStrictEqual([
          [DOCUMENT],
          [DOCUMENT],
          [],
          [],
        ]);
        await editor.page.call("docRename", { id: doc.id, name: "new.txt" });
        await expect(heard()).resolves.toStrictEqual([[], [], [], []]);
        // Back from the trash it waits again, and whoever brought it knows.
        await editor.page.call("docTrash", { id: doc.id });
        await expect(heard()).resolves.toStrictEqual([[], [], [], []]);
        await other.page.call("docRestore", { id: doc.id });
        await expect(heard()).resolves.toStrictEqual([[DOCUMENT], [], [], []]);
        // What counts at once, and what is in a folder that doesn't ask.
        await add(boss, asks.id);
        const loose = await add(editor, free.id);
        await expect(heard()).resolves.toStrictEqual([[], [], [], []]);
        await move(editor, loose, asks.id);
        await expect(heard()).resolves.toStrictEqual([
          [DOCUMENT],
          [DOCUMENT],
          [],
          [],
        ]);
      });

      it("says nothing of it but where it opens, in the language of the device", async () => {
        const bia = await newcomer();
        const editor = await on(bia, "off");
        await boss.subscribe("all", { lang: "pt" });
        const asks = await folder(true, bia);
        const doc = await add(editor, asks.id);
        await settle();
        expect(got).toStrictEqual([
          {
            endpoint: boss.endpoint,
            note: {
              again: false,
              body: "Um documento espera a sua aprovação.",
              documentId: doc.id,
              folderId: asks.id,
              tag: "document",
              title: "Pomar",
            },
          },
        ]);
        for (const word of [doc.name, asks.name, nameOf(bia), "Salary"]) {
          expect(JSON.stringify(got)).not.toContain(word);
        }
      });

      it("tells of the one an agent wrote, once whoever asked keeps it", async () => {
        const bia = await newcomer();
        const editor = await on(bia, "all");
        await boss.subscribe("mine");
        const asks = await folder(true, bia);
        const name = `Bot${fresh()}`;
        const bot = await agents.create(FIXTURE.owner, {
          handle: name.toLowerCase(),
          name,
        });
        const dm = await agents.openDm(bia, bot.id);
        respond = () =>
          calls("create_document", {
            folder: asks.name,
            name: "Monday",
            text: "The minutes",
          });
        await say(editor, dm.id, "keep the minutes");
        await expect(told(editor, boss)).resolves.toStrictEqual([
          [APPROVE],
          [],
        ]);
        const { rows } = await sql.query<{ id: string }>(
          "SELECT id FROM tool_approvals WHERE conversation_id = $1",
          [dm.id]
        );
        await editor.page.call("decideApproval", {
          decision: "approved",
          id: rows[0]?.id,
        });
        await expect(told(editor, boss)).resolves.toStrictEqual([
          [],
          [DOCUMENT],
        ]);
      });

      it("has one place for many, which opens the last", async () => {
        const bia = await newcomer();
        const editor = await on(bia, "off");
        await boss.subscribe("mine");
        const other = await on(await admin(), "mine");
        const asks = await folder(true, bia);
        const sent = await fiveBehindOne(boss, other, async () => {
          const { id } = await add(editor, asks.id);
          return id;
        });
        // Until the first is delivered, the others wait in the same place.
        expect(notesOf(boss)).toMatchObject([
          { documentId: sent[0], tag: "document" },
          { documentId: sent[4], tag: "document" },
        ]);
      });

      interface Waiting {
        doc: Kept;
        editor: Device;
        folderId: string;
        id: string;
        phone: Device;
      }
      const CHANGES: [string, number, (w: Waiting) => Promise<unknown>][] = [
        ["nothing changed", 3, async () => await Promise.resolve("")],
        [
          "it was approved",
          1,
          async ({ doc: { id, version } }) =>
            await boss.page.call("docDecide", { id, ok: true, version }),
        ],
        [
          "it was sent back",
          1,
          async ({ doc: { id, version } }) =>
            await boss.page.call("docDecide", {
              id,
              note: "Fix the date",
              ok: false,
              version,
            }),
        ],
        [
          "it was thrown away",
          1,
          async ({ doc: { id }, editor }) =>
            await editor.page.call("docTrash", { id }),
        ],
        [
          "it was deleted for good",
          1,
          async ({ doc: { id } }) => {
            await boss.page.call("docTrash", { id });
            await boss.page.call("docPurge", { id });
          },
        ],
        [
          "an administrator saved another version, which counts",
          1,
          async ({ doc }) => await again(boss, doc),
        ],
        // Whoever moves it is told of nothing there: only where it was says no.
        [
          "they moved it to another that asks",
          1,
          async ({ doc, phone }) => {
            const { id } = await folder(true);
            await move(phone, doc, id);
          },
        ],
        [
          "its folder stopped asking",
          1,
          async ({ folderId }) =>
            await boss.page.call("docFolderSave", {
              id: folderId,
              needsApproval: false,
            }),
        ],
        [
          "they are no longer an administrator",
          1,
          async ({ id }) =>
            await boss.page.call("setRole", { id, role: "member" }),
        ],
        [
          "they were suspended",
          1,
          async ({ id }) => await boss.page.call("suspendPerson", { id }),
        ],
        [
          "they turned the device off",
          1,
          async ({ phone }) => await phone.subscribe("off"),
        ],
      ];

      it.each(CHANGES)(
        "waits for another try and %s: leaves %i times",
        async (_, times, change) => {
          const [bia, id] = [await newcomer(), await admin()];
          const editor = await on(bia, "off");
          const phone = await on(id, "mine");
          const asks = await folder(true, bia);
          const went = meanwhile(phone, async () => {
            await change({
              doc: await lastIn(asks.id),
              editor,
              folderId: asks.id,
              id,
              phone,
            });
          });
          await add(editor, asks.id);
          await expect(told(phone)).resolves.toStrictEqual([
            Array.from({ length: times }, () => DOCUMENT),
          ]);
          expect(went()).toBe("ok");
        }
      );

      it("leaves for where it is now once it moves to another that asks", async () => {
        const [bia, id] = [await newcomer(), await admin()];
        const editor = await on(bia, "off");
        const phone = await on(id, "mine");
        const [asks, too] = [await folder(true, bia), await folder(true, bia)];
        const went = meanwhile(phone, async () => {
          await move(boss, await lastIn(asks.id), too.id);
        });
        await add(editor, asks.id);
        await settle();
        expect(went()).toBe("ok");
        // The move came with the first notice on its way, too late for that
        // `settle` to wait for the one it brings.
        await settle();
        const folders = notesOf(phone).map((note) =>
          typeof note === "object" && note !== null && "folderId" in note
            ? note.folderId
            : ""
        );
        expect(folders[0]).toBe(asks.id);
        expect(new Set(folders.slice(1))).toStrictEqual(new Set([too.id]));
      });

      it("is told of only as it is: that version, in that folder", async () => {
        const bia = await newcomer();
        const editor = await on(bia, "off");
        await boss.subscribe("mine");
        const asks = await folder(true, bia);
        const { id } = await again(editor, await add(editor, asks.id));
        const devices = async (
          version: number,
          folderId = asks.id
        ): Promise<number> => {
          const to = [FIXTURE.owner];
          const file = { folderId, id, to, version };
          const targets = await push.devices.deciding(file);
          return targets.length;
        };
        await expect(devices(1)).resolves.toBe(0);
        await expect(devices(2)).resolves.toBe(1);
        const other = await folder(true, bia);
        await expect(devices(2, other.id)).resolves.toBe(0);
      });

      it("is kept whatever becomes of the notice, and says so without a name", async () => {
        const bia = await newcomer();
        const editor = await on(bia, "off");
        await boss.subscribe("mine");
        const asks = await folder(true, bia);
        const lines = vi.spyOn(console, "error").mockImplementation(() => {});
        service = async () =>
          await Promise.resolve(new Response("bad key", { status: 403 }));
        const doc = await add(editor, asks.id);
        await settle();
        // And when the database doesn't say whom to tell.
        const gone = new Pool(connection(alpha, "admin"));
        await gone.end();
        const blind = startPush(gone, {
          brand: "Pomar",
          installationId: "one",
          key: Buffer.alloc(32, 7),
          request,
          site: "https://a.example",
        });
        blind.waits({ folderId: asks.id, id: doc.id, to: [bia], version: 1 });
        await blind.idle();
        await blind.stop();
        const written = [...lines.mock.calls];
        lines.mockRestore();
        expect(doc.status).toBe("review");
        expect(written).toStrictEqual([
          ["push: a service refused a notice (403)"],
          ["push: could not read whom a notice is for"],
        ]);
        expect(logged).toStrictEqual([]);
      });
    });

    describe("a change proposed to the wiki", () => {
      beforeEach(async () => {
        await sql.query("DELETE FROM push_devices");
        await sql.query("TRUNCATE wiki_changes, wiki_sources");
        respond = () => said("Salary table");
      });

      it("tells who else decides it, on both levels, and nobody else", async () => {
        const [bia, caio, dora] = [
          await newcomer(),
          await admin(),
          await admin(),
        ];
        await boss.subscribe("mine");
        const other = await on(caio, "all");
        const none = await on(dora, "off");
        const member = await on(bia, "all");
        const heard = async (): Promise<string[][]> =>
          await told(boss, other, none, member);
        const first = await proposes(boss);
        await expect(heard()).resolves.toStrictEqual([[], [WIKI], [], []]);
        await proposes(other);
        await expect(heard()).resolves.toStrictEqual([[WIKI], [], [], []]);
        // Moving on under it is no news. Asked again, there is one more, and only
        // of the new one.
        await conflicts();
        const before = inboxNews(boss);
        await boss.page.call("wikiRedoChange", { id: first });
        await vi.waitFor(() => {
          expect(inboxNews(boss)).toBe(before + 1);
        });
        await expect(heard()).resolves.toStrictEqual([[], [WIKI], [], []]);
        const last = await lastChange();
        await other.page.call("wikiRefuseChange", { id: last });
        await expect(heard()).resolves.toStrictEqual([[], [], [], []]);
      });

      it("says nothing of it but where it opens, in the language of the device", async () => {
        await boss.subscribe("all", { lang: "pt" });
        const other = await on(await admin(), "off");
        const changeId = await proposes(other);
        await settle();
        expect(got).toStrictEqual([
          {
            endpoint: boss.endpoint,
            note: {
              again: false,
              body: "Uma mudança na wiki espera a sua decisão.",
              changeId,
              tag: "wiki",
              title: "Pomar",
            },
          },
        ]);
      });

      it("is For you of whoever decides, on the pages open there too, until one of them does", async () => {
        const [bia, caio] = [await newcomer(), await admin()];
        const other = await on(caio, "off");
        const member = await on(bia, "off");
        const id = await proposes(other);
        await vi.waitFor(() => {
          expect([inboxNews(boss), inboxNews(other)]).toStrictEqual([1, 1]);
        });
        const one = { newest: [{ id }], total: 1 };
        await expect(wikiWaiting(boss)).resolves.toMatchObject(one);
        await expect(wikiWaiting(other)).resolves.toMatchObject(one);
        await expect(member.page.call("inbox")).resolves.not.toHaveProperty(
          "wiki"
        );
        await other.page.call("wikiApplyChange", { id });
        await vi.waitFor(() => {
          expect([inboxNews(boss), inboxNews(other)]).toStrictEqual([2, 2]);
        });
        await expect(wikiWaiting(boss)).resolves.toBeUndefined();
        expect(inboxNews(member)).toBe(0);
      });

      it("has one place for many, which opens the last", async () => {
        const asker = await on(await admin(), "off");
        await boss.subscribe("mine");
        const other = await on(await admin(), "mine");
        const sent = await fiveBehindOne(
          boss,
          other,
          async () => await proposes(asker)
        );
        expect(notesOf(boss)).toMatchObject([
          { changeId: sent[0], tag: "wiki" },
          { changeId: sent[4], tag: "wiki" },
        ]);
      });

      it.each<
        [
          string,
          number,
          (w: {
            change: string;
            id: string;
            phone: Device;
          }) => Promise<unknown>,
        ]
      >([
        ["nothing changed", 3, async () => await Promise.resolve("")],
        ["a page changed under it", 3, conflicts],
        [
          "it was approved",
          1,
          async ({ change }) =>
            await boss.page.call("wikiApplyChange", { id: change }),
        ],
        [
          "it was approved with the others",
          1,
          async ({ change }) =>
            await boss.page.call("wikiApplyWaiting", { ids: [change] }),
        ],
        [
          "it was refused",
          1,
          async ({ change }) =>
            await boss.page.call("wikiRefuseChange", { id: change }),
        ],
        [
          "its source was removed",
          1,
          async ({ change }) => {
            const { rows } = await sql.query<{ id: string }>(
              "SELECT source_id AS id FROM wiki_changes WHERE id = $1",
              [change]
            );
            await boss.page.call("wikiRemoveSource", { id: rows[0]?.id });
          },
        ],
        [
          "they are no longer an administrator",
          1,
          async ({ id }) =>
            await boss.page.call("setRole", { id, role: "member" }),
        ],
        [
          "they were suspended",
          1,
          async ({ id }) => await boss.page.call("suspendPerson", { id }),
        ],
        [
          "they turned the device off",
          1,
          async ({ phone }) => await phone.subscribe("off"),
        ],
        [
          "the browser gave the device another address",
          1,
          async ({ phone }) =>
            await phone.subscribe("mine", { endpoint: `${HOST}/${fresh()}` }),
        ],
      ])(
        "waits for another try and %s: leaves %i times",
        async (_, times, change) => {
          const id = await admin();
          const phone = await on(id, "mine");
          const went = meanwhile(phone, async () => {
            await change({ change: await lastChange(), id, phone });
          });
          await proposes(boss);
          await settle();
          // Nor does it follow them to the address the device has now.
          expect(got.map(({ endpoint }) => endpoint)).toStrictEqual(
            Array.from({ length: times }, () => phone.endpoint)
          );
          await expect(told(phone)).resolves.toStrictEqual([
            Array.from({ length: times }, () => WIKI),
          ]);
          expect(went()).toBe("ok");
        }
      );

      describe("from what a channel said, with nobody asking", () => {
        let born = 0;
        let stopReading: () => Promise<void>;

        beforeEach(async () => {
          await sql.query("DELETE FROM wiki_captures");
          born = 0;
          stopReading = await serveWikiCapture(
            pages,
            pool,
            ai,
            (change) => {
              push.proposed(change);
              born += 1;
            },
            () => {
              logged.push("the reading failed");
            }
          );
        });

        afterEach(async () => {
          await stopReading();
        });

        // This person enables the reading of a channel of theirs, something is
        // said there, and ten minutes go by.
        const reads = async (from: Device): Promise<string> => {
          const conversationId = await from.page.call<string>("createChannel", {
            name: `room-${fresh()}`,
          });
          await from.page.call("setWikiCapture", { conversationId, on: true });
          await say(from, conversationId, `Overtime ${fresh()}`);
          // The message itself was news to some.
          got = [];
          const before = born;
          await sql.query(
            "UPDATE wiki_readings SET queued_at = queued_at - 600000"
          );
          await vi.waitFor(
            () => {
              expect(born).toBe(before + 1);
            },
            { timeout: 10_000 }
          );
          return await lastChange();
        };

        it.each(["all", "mine"] as const)(
          "tells the only one who decides, who enabled it there, and not of one they ask for: %s",
          async (level) => {
            await sql.query(
              "UPDATE people SET role = 'member' WHERE role = 'admin'"
            );
            await boss.subscribe(level);
            const changeId = await reads(boss);
            await settle();
            expect(got).toStrictEqual([
              {
                endpoint: boss.endpoint,
                note: {
                  again: false,
                  body: WIKI,
                  changeId,
                  tag: "wiki",
                  title: "Pomar",
                },
              },
            ]);
            got = [];
            await proposes(boss);
            await expect(told(boss)).resolves.toStrictEqual([[]]);
          }
        );

        it("tells everyone who decides, and nobody else", async () => {
          const [bia, caio, dora] = [
            await newcomer(),
            await admin(),
            await admin(),
          ];
          await boss.subscribe("mine");
          const enabled = await on(caio, "all");
          const none = await on(dora, "off");
          const member = await on(bia, "all");
          await reads(enabled);
          await expect(
            told(boss, enabled, none, member)
          ).resolves.toStrictEqual([[WIKI], [WIKI], [], []]);
        });

        it.each<
          [
            string,
            number,
            (w: { change: string; id: string }) => Promise<unknown>,
          ]
        >([
          ["nothing changed", 3, async () => await Promise.resolve("")],
          [
            "it was refused",
            1,
            async ({ change }) =>
              await boss.page.call("wikiRefuseChange", { id: change }),
          ],
          [
            "they are no longer an administrator",
            1,
            async ({ id }) =>
              await boss.page.call("setRole", { id, role: "member" }),
          ],
          [
            "they were suspended",
            1,
            async ({ id }) => await boss.page.call("suspendPerson", { id }),
          ],
        ])(
          "waits for another try with who enabled it and %s: leaves %i times",
          async (_, times, change) => {
            const id = await admin();
            const phone = await on(id, "mine");
            const went = meanwhile(phone, async () => {
              await change({ change: await lastChange(), id });
            });
            await reads(phone);
            await expect(told(phone)).resolves.toStrictEqual([
              Array.from({ length: times }, () => WIKI),
            ]);
            expect(went()).toBe("ok");
          }
        );
      });

      it("is kept whatever becomes of the notice, and says so without a name", async () => {
        const other = await on(await admin(), "off");
        await boss.subscribe("mine");
        const lines = vi.spyOn(console, "error").mockImplementation(() => {});
        service = async () =>
          await Promise.resolve(new Response("bad key", { status: 403 }));
        const changeId = await proposes(other);
        await settle();
        const gone = new Pool(connection(alpha, "admin"));
        await gone.end();
        const blind = startPush(gone, {
          brand: "Pomar",
          installationId: "one",
          key: Buffer.alloc(32, 7),
          request,
          site: "https://a.example",
        });
        blind.proposed({ asked: true, id: changeId });
        await blind.idle();
        await blind.stop();
        const written = [...lines.mock.calls];
        lines.mockRestore();
        await expect(
          boss.page.call("wikiChange", { id: changeId })
        ).resolves.toMatchObject({ state: "pending" });
        expect(written).toStrictEqual([
          ["push: a service refused a notice (403)"],
          ["push: could not read whom a notice is for"],
        ]);
      });
    });

    describe("a month's limit on AI use that is near", () => {
      // Of an agent, marked as the call that left it there does.
      const AGENT = "agent-near";
      const warning: LimitWarning = { id: AGENT, limit: 1000, of: "agent" };
      const limitTo = async (tokens: number): Promise<void> => {
        await sql.query(
          "INSERT INTO ai_agent_limits (agent_id, tokens) VALUES ($1, $2) ON CONFLICT (agent_id) DO UPDATE SET tokens = excluded.tokens",
          [AGENT, tokens]
        );
      };
      const inMonth = async (now: number): Promise<void> => {
        await sql.query("DELETE FROM ai_agent_months");
        await sql.query(
          "INSERT INTO ai_agent_months (month, agent_id, tokens, near_of) VALUES ($1, $2, 800, 1000)",
          [monthOf(now), AGENT]
        );
      };

      beforeEach(async () => {
        await sql.query("DELETE FROM push_devices");
        await sql.query(
          "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ($1, 'Payroll', $1, 1, 1) ON CONFLICT (id) DO NOTHING",
          [AGENT]
        );
        await limitTo(1000);
        await inMonth(Date.now());
      });
      afterEach(async () => {
        await sql.query(
          "DELETE FROM ai_agent_limits; DELETE FROM ai_agent_months"
        );
      });

      it("tells the owner and administrators, on both levels, and nobody else", async () => {
        const [bia, caio, dora] = [
          await newcomer(),
          await admin(),
          await admin(),
        ];
        await boss.subscribe("all");
        const member = await on(bia, "all");
        const mine = await on(caio, "mine");
        const none = await on(dora, "off");
        push.limits([warning]);
        await expect(told(boss, mine, member, none)).resolves.toStrictEqual([
          [LIMIT],
          [LIMIT],
          [],
          [],
        ]);
      });

      it("says neither whose nor how much, in the language of the device", async () => {
        await boss.subscribe("mine", { lang: "pt" });
        push.limits([warning]);
        await settle();
        expect(got).toStrictEqual([
          {
            endpoint: boss.endpoint,
            note: {
              again: true,
              body: "Um limite mensal de IA está acabando.",
              page: "approvals",
              tag: "limit",
              title: "Pomar",
            },
          },
        ]);
      });

      it.each<[string, (id: string, phone: Device) => Promise<unknown>]>([
        [
          "they are no longer an administrator",
          async (id) => await boss.page.call("setRole", { id, role: "member" }),
        ],
        [
          "they were suspended",
          async (id) => await boss.page.call("suspendPerson", { id }),
        ],
        [
          "they turned the device off",
          async (_, phone) => await phone.subscribe("off"),
        ],
        [
          "it is another limit",
          async () => {
            await limitTo(2000);
          },
        ],
        [
          "they dismissed it",
          async (id) =>
            await sql.query("UPDATE ai_agent_months SET seen_by = $1", [[id]]),
        ],
        [
          "the month turned",
          async () => {
            await inMonth(Date.now() - 40 * 86_400_000);
          },
        ],
      ])("waits for another try and %s: leaves once", async (_, change) => {
        const id = await admin();
        const phone = await on(id, "mine");
        const went = meanwhile(phone, async () => await change(id, phone));
        push.limits([{ ...warning, id: "agent-gone" }, warning]);
        await expect(told(phone)).resolves.toStrictEqual([[LIMIT]]);
        expect(went()).toBe("ok");
      });

      it("isn't told of when none of them is near any more", async () => {
        await boss.subscribe("all");
        push.limits([
          { ...warning, limit: 999 },
          { ...warning, id: "agent-gone" },
          { limit: 1000, of: "installation" },
        ]);
        await expect(told(boss)).resolves.toStrictEqual([[]]);
      });
    });

    describe("the room for files nearly full", () => {
      beforeEach(async () => {
        await sql.query("DELETE FROM push_devices");
        await sql.query("DELETE FROM attachment_room_near");
        await freeFiles();
      });
      afterEach(freeFiles);

      it("tells the owner and administrators once, on both levels, and nobody else", async () => {
        const [bia, caio, dora] = [
          await newcomer(),
          await admin(),
          await admin(),
        ];
        await boss.subscribe("mine");
        const member = await on(bia, "mine");
        const mine = await on(caio, "mine");
        const none = await on(dora, "off");
        const before = boss.page.events().length;
        await sendsFile(member, 799);
        await expect(told(boss, mine, member, none)).resolves.toStrictEqual([
          [],
          [],
          [],
          [],
        ]);
        await sendsFile(member, 1);
        await sendsFile(member, 1);
        await expect(told(boss, mine, member, none)).resolves.toStrictEqual([
          [ROOM],
          [ROOM],
          [],
          [],
        ]);
        // Their open pages hear that there is something "For you".
        const news = boss.page
          .events()
          .slice(before)
          .filter((e) => e.type === "inbox");
        expect(news).toHaveLength(1);
        await expect(boss.page.call("inbox")).resolves.toMatchObject({
          fileRoom: { limit: 1000, used: 801 },
        });
      });

      it("says neither whose nor how much, in the language of the device", async () => {
        await boss.subscribe("mine", { lang: "pt" });
        await sendsFile(boss, 900);
        expect(notesOf(boss)).toStrictEqual([
          {
            again: true,
            body: "O espaço dos arquivos está acabando.",
            page: "approvals",
            tag: "room",
            title: "Pomar",
          },
        ]);
      });

      it.each<[string, (id: string, phone: Device) => Promise<unknown>]>([
        [
          "they are no longer an administrator",
          async (id) => await boss.page.call("setRole", { id, role: "member" }),
        ],
        [
          "they turned the device off",
          async (_, phone) => await phone.subscribe("off"),
        ],
        [
          "they dismissed it",
          async (id) =>
            await sql.query("UPDATE attachment_room_near SET seen_by = $1", [
              [id],
            ]),
        ],
        ["some of it was freed", freeFiles],
      ])("waits for another try and %s: leaves once", async (_, change) => {
        const id = await admin();
        const phone = await on(id, "mine");
        const went = meanwhile(phone, async () => await change(id, phone));
        await sendsFile(boss, 900);
        await expect(told(phone)).resolves.toStrictEqual([[ROOM]]);
        expect(went()).toBe("ok");
      });
    });

    const WAYS: [string, (device: Device, id: string) => Promise<unknown>][] = [
      ["turned off", async (one) => await one.subscribe("off")],
      [
        "disconnected",
        async (one) => await one.page.call("removeDevice", { id: one.id }),
      ],
      [
        "suspended",
        async (_, id) => await boss.page.call("suspendPerson", { id }),
      ],
      [
        "removed",
        async (_, id) => await boss.page.call("removePerson", { id }),
      ],
      ["gone on their own", async (one) => await one.page.call("leave", {})],
    ];

    describe("a device signed out of here", () => {
      it.each(WAYS)(
        "is told nothing more, not even what was waiting: %s",
        async (_, end) => {
          const [bia, caio] = [await newcomer(), await newcomer()];
          const [phone, other] = [await enter(bia), await enter(caio)];
          await phone.subscribe("all");
          await other.subscribe("all");
          const channel = await room(bia, caio);
          const ended = meanwhile(phone, async () => await end(phone, bia));
          await say(boss, channel, "one");
          expect(ended()).toBe("ok");
          await expect(kept(phone)).resolves.toBe(0);
          await say(boss, channel, "two");
          await expect(told(phone, other)).resolves.toStrictEqual([
            [NEW],
            [NEW, NEW],
          ]);
        }
      );
    });

    describe("the desktop app", () => {
      beforeEach(async () => {
        await sql.query("DELETE FROM push_devices");
      });

      it("is told of the same, down its own page alone, and no push service hears of it", async () => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const [all, mine] = [await inApp(bia), await inApp(bia)];
        const [browser, other] = [await enter(bia), await inApp(caio)];
        await pick(mine, "mine");
        await expect(levelOn(mine)).resolves.toMatchObject({ level: "mine" });
        await expect(levelOn(browser)).resolves.toMatchObject({ level: "off" });
        const channel = await room(bia);
        await say(boss, channel, "good morning");
        await say(boss, channel, `@${nameOf(bia)} look at this`);
        const pair = await boss.page.call<string>("openPair", {
          personId: bia,
        });
        await say(boss, pair, "just the two of us");
        await expect(bodies(all)).resolves.toStrictEqual([NEW, NAMED, DIRECT]);
        await expect(bodies(mine)).resolves.toStrictEqual([NAMED, DIRECT]);
        // Neither someone else's app nor her browser, which never asked.
        await expect(bodies(other)).resolves.toStrictEqual([]);
        await expect(bodies(browser)).resolves.toStrictEqual([]);
        expect(got).toStrictEqual([]);
      });

      it("says only that something came, in the language of the device", async () => {
        const bia = await newcomer();
        const app = await enter(bia);
        await pick(app, "all", "pt");
        const channel = await room(bia);
        await say(boss, channel, `@${nameOf(bia)} the secret is 42`);
        await expect(handed(app.page)).resolves.toStrictEqual([
          {
            again: true,
            body: "Mencionaram você.",
            conversationId: channel,
            tag: `mention:${channel}`,
            title: "Pomar",
          },
        ]);
      });

      it("isn't told of the conversation in sight, and is once the window is behind another", async () => {
        const bia = await newcomer();
        const app = await inApp(bia);
        const channel = await room(bia);
        await app.view(channel);
        await say(boss, channel, "one");
        await expect(bodies(app)).resolves.toStrictEqual([]);
        // Minimized, closed or behind another, its page says that it is out of sight.
        await app.view(channel, true);
        await say(boss, channel, "two");
        await expect(bodies(app)).resolves.toStrictEqual([NEW]);
      });

      it.each(WAYS)("is told nothing more, once it was %s", async (_, end) => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const [app, other] = [await inApp(bia), await inApp(caio)];
        const channel = await room(bia, caio);
        await say(boss, channel, "one");
        await expect(bodies(app)).resolves.toStrictEqual([NEW]);
        await end(app, bia);
        const { rows } = await sql.query(
          "SELECT 1 FROM push_devices d JOIN person_keys k ON k.hash = d.key_hash WHERE k.person_id = $1",
          [bia]
        );
        expect(rows).toStrictEqual([]);
        await say(boss, channel, "two");
        await expect(bodies(other)).resolves.toStrictEqual([NEW, NEW]);
        expect(
          app.page.events().filter(({ type }) => type === "notice")
        ).toHaveLength(1);
      });

      it("goes down its newest page alone, as one from before a sleep may still be open", async () => {
        const bia = await newcomer();
        const app = await inApp(bia);
        const channel = await room(bia);
        const page = await app.reopen();
        await say(boss, channel, "one");
        await expect(handed(page)).resolves.toHaveLength(1);
        await expect(handed(app.page)).resolves.toStrictEqual([]);
      });

      it("is told of nothing for whoever signs in there next, until they choose", async () => {
        const [bia, caio] = [await newcomer(), await newcomer()];
        const first = await inApp(bia);
        await first.page.call("removeDevice", { id: first.id });
        const next = await enter(caio);
        await expect(levelOn(next)).resolves.toMatchObject({ level: "off" });
        const channel = await room(bia, caio);
        await say(boss, channel, "for both");
        await expect(bodies(next)).resolves.toStrictEqual([]);
      });

      it("gets what came while it was away once its page is back, a few at most", async () => {
        const bia = await newcomer();
        const app = await inApp(bia);
        const rooms = [
          await room(bia),
          await room(bia),
          await room(bia),
          await room(bia),
        ];
        await missed(app, rooms[0] ?? "");
        await say(boss, rooms[1] ?? "", "two");
        await say(boss, rooms[2] ?? "", "two");
        await say(boss, rooms[3] ?? "", `@${nameOf(bia)} two`);
        const page = await app.reopen();
        const back = await handed(page);
        expect(back.map(({ body }) => body)).toStrictEqual([NAMED, NEW, NEW]);
      });

      const MEANWHILE: [
        string,
        (reader: Device, channel: string) => Promise<unknown>,
      ][] = [
        [
          "read it on another device",
          async ({ page }, conversationId) =>
            await page.call("markRead", { conversationId }),
        ],
        [
          "left the channel",
          async ({ page }, id) => await page.call("leaveChannel", { id }),
        ],
        [
          "turned it off",
          async () => await sql.query("DELETE FROM push_devices"),
        ],
      ];

      it.each(MEANWHILE)(
        "is told of nothing on its return when its person %s",
        async (_, change) => {
          const bia = await newcomer();
          const [app, reader] = [await inApp(bia), await enter(bia)];
          const channel = await room(bia);
          await missed(app, channel);
          await change(reader, channel);
          await settle();
          const page = await app.reopen();
          await expect(handed(page)).resolves.toStrictEqual([]);
        }
      );

      it("isn't told of a channel its person was taken out of while its page was opening", async () => {
        const bia = await newcomer();
        const app = await inApp(bia);
        const [left, stays] = [await room(bia), await room(bia)];
        const page = await app.reopen(true);
        await say(boss, left, "one");
        await say(boss, stays, "one");
        await boss.page.call("setChannelPeople", {
          id: left,
          people: [FIXTURE.owner],
        });
        await page.call("snapshot", {});
        await expect(handed(page)).resolves.toMatchObject([
          { conversationId: stays },
        ]);
      });

      it("isn't handed again what its own page said it took", async () => {
        const bia = await newcomer();
        const app = await inApp(bia);
        const channel = await room(bia);
        await say(boss, channel, "one");
        await handed(app.page);
        const [id] = app.page
          .events()
          .flatMap((event) => (event.type === "notice" ? [event.id] : []));
        // Somebody else's page can't say it for this one.
        await boss.page.call("noticeTaken", { id });
        expect(push.desktop.waiting(app.id)).toBe(1);
        await app.page.call("noticeTaken", { id });
        expect(push.desktop.waiting(app.id)).toBe(0);
        const page = await app.reopen();
        await expect(handed(page)).resolves.toStrictEqual([]);
      });
    });

    describe("a notice that waits for another try", () => {
      interface Waiting {
        channel: string;
        desk: Device;
        id: string;
      }
      const all = { agents: [], channels: [], mode: "all", sectors: [] };
      const OPEN = "the open channel is no longer theirs to see";
      const CHANGES: [string, number, (w: Waiting) => Promise<unknown>][] = [
        ["nothing changed", 3, async () => await Promise.resolve("")],
        [
          "they were taken out of the channel",
          1,
          async ({ channel }) =>
            await boss.page.call("setChannelPeople", {
              id: channel,
              people: [FIXTURE.owner],
            }),
        ],
        [
          OPEN,
          1,
          async ({ id }) =>
            await boss.page.call("setPersonAccess", {
              access: { ...all, mode: "picked" },
              id,
              wasAccess: all,
            }),
        ],
        [
          "the message was deleted",
          1,
          async ({ channel }) => {
            const { rows } = await sql.query<{ id: string }>(
              "SELECT id FROM messages WHERE conversation_id = $1",
              [channel]
            );
            await boss.page.call("deleteMessage", { messageId: rows[0]?.id });
          },
        ],
        [
          "they read it on another device",
          1,
          async ({ channel, desk }) =>
            await desk.page.call("markRead", { conversationId: channel }),
        ],
      ];

      it.each(CHANGES)("%s: leaves %i times", async (name, times, change) => {
        const id = await newcomer();
        const [phone, desk] = [await enter(id), await enter(id)];
        await phone.subscribe("all");
        const channel =
          name === OPEN
            ? await boss.page.call<string>("createChannel", {
                name: `open-${fresh()}`,
              })
            : await room(id);
        const went = meanwhile(
          phone,
          async () => await change({ channel, desk, id })
        );
        await say(boss, channel, "one");
        expect(went()).toBe("ok");
        await expect(told(phone)).resolves.toStrictEqual([
          Array.from({ length: times }, () => NEW),
        ]);
        // The device itself is still one to tell.
        await expect(kept(phone)).resolves.toBe(1);
      });
    });

    // Apple's service refuses `localhost`, and takes a message without one.
    it.each([
      ["https://a.example/os", "https://a.example/os"],
      ["http://localhost:7337", undefined],
      ["http://127.0.0.1:7337", undefined],
    ])("says to the service whose server it is: %s", async (site, sub) => {
      const bia = await newcomer();
      const phone = await enter(bia);
      await phone.subscribe("all");
      const channel = await room(bia);
      const id = await say(boss, channel, "one");
      const notes: string[] = [];
      const other = startPush(pool, {
        brand: "Pomar",
        installationId: "one",
        key: Buffer.alloc(32, 7),
        request: async (_, init) => {
          notes.push(new Headers(init?.headers).get("authorization") ?? "");
          return await Promise.resolve(new Response(null, { status: 201 }));
        },
        site,
      });
      other.arrived({
        message: { conversationId: channel, id },
        viewing: () => false,
      });
      await other.idle();
      await other.stop();
      expect(notes).toHaveLength(1);
      const [, claims = ""] = notes.join("").split(".");
      const note = Buffer.from(claims, "base64url").toString("utf-8");
      expect(JSON.parse(note)).toMatchObject({
        aud: "https://fcm.googleapis.com",
        ...(sub === undefined ? {} : { sub }),
      });
      expect(note.includes('"sub"')).toBe(sub !== undefined);
    });

    it("tells of a message like the rest once its approval is decided", async () => {
      const name = `Bot${fresh()}`;
      const bot = await agents.create(FIXTURE.owner, {
        handle: name.toLowerCase(),
        name,
      });
      const dm = await agents.openDm(FIXTURE.owner, bot.id);
      await boss.subscribe("mine");
      respond = () => calls("create_channel", { name: `plan-${fresh()}` });
      const went = meanwhile(boss, async () => {
        await refuse(dm.id);
      });
      await say(boss, dm.id, "open a channel");
      expect(went()).toBe("ok");
      const heard = got.filter(({ endpoint }) => endpoint === boss.endpoint);
      expect(heard.map(({ note }) => note)).toMatchObject([
        { body: APPROVE, tag: `approval:${dm.id}` },
        { body: DIRECT, tag: `direct:${dm.id}` },
        { body: DIRECT, tag: `direct:${dm.id}` },
      ]);
    });

    it("waits with those like it once its approval is decided", async () => {
      const name = `Bot${fresh()}`;
      const bot = await agents.create(FIXTURE.owner, {
        handle: name.toLowerCase(),
        name,
      });
      const dm = await agents.openDm(FIXTURE.owner, bot.id);
      await boss.subscribe("mine");
      const at: number[] = [];
      service = async (endpoint) => {
        if (endpoint !== boss.endpoint) {
          return new Response(null, { status: 201 });
        }
        at.push(performance.now());
        if (at.length === 1) {
          // Read, so that only the time asked for it is left.
          await boss.page.call("markRead", { conversationId: dm.id });
        } else if (at.length === 2) {
          await refuse(dm.id);
        }
        // Three seconds for the first, which is a direct message; none for the
        // approval.
        return at.length > 2
          ? new Response(null, { status: 201 })
          : new Response(null, {
              headers: { "retry-after": at.length === 1 ? "3" : "0" },
              status: 503,
            });
      };
      await say(boss, dm.id, "good morning");
      respond = () => calls("create_channel", { name: `plan-${fresh()}` });
      await say(boss, dm.id, "open a channel");
      await vi.waitFor(() => {
        expect(at).toHaveLength(3);
      }, 10_000);
      await settle();
      const heard = got.filter(({ endpoint }) => endpoint === boss.endpoint);
      expect(heard.map(({ note }) => note)).toMatchObject([
        { tag: `direct:${dm.id}` },
        { tag: `approval:${dm.id}` },
        { tag: `direct:${dm.id}` },
      ]);
      const [first = 0, , last = 0] = at;
      expect(last - first).toBeGreaterThanOrEqual(3000);
    }, 30_000);

    it("tells no more of what waits for someone once they open it", async () => {
      const name = `Bot${fresh()}`;
      const bot = await agents.create(FIXTURE.owner, {
        handle: name.toLowerCase(),
        name,
      });
      const dm = await agents.openDm(FIXTURE.owner, bot.id);
      await boss.subscribe("mine");
      const desk = await enter(FIXTURE.owner);
      respond = () => calls("create_channel", { name: `plan-${fresh()}` });
      const went = meanwhile(boss, async () => {
        await desk.view(dm.id);
      });
      await say(boss, dm.id, "open a channel");
      expect(went()).toBe("ok");
      await expect(told(boss)).resolves.toStrictEqual([[APPROVE]]);
    });

    describe("a service that says no", () => {
      it("is not written to again once the browser is gone", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all");
        const channel = await room(bia);
        service = async () =>
          await Promise.resolve(new Response(null, { status: 410 }));
        await say(boss, channel, "one");
        await say(boss, channel, "two");
        await expect(told(phone)).resolves.toStrictEqual([[NEW]]);
        await expect(kept(phone)).resolves.toBe(0);
      });

      it("keeps an address the browser gave meanwhile", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all");
        const channel = await room(bia);
        const newer = `${HOST}/newer-${fresh()}`;
        service = async () => {
          await phone.subscribe("all", { endpoint: newer });
          return new Response(null, { status: 410 });
        };
        await say(boss, channel, "one");
        const { rows } = await sql.query(
          "SELECT 1 FROM push_devices WHERE endpoint = $1",
          [newer]
        );
        expect(rows).toHaveLength(1);
      });

      it("never holds a message, and is told of without an address", async () => {
        const bia = await newcomer();
        const phone = await enter(bia);
        await phone.subscribe("all");
        const channel = await room(bia);
        const lines = vi.spyOn(console, "error").mockImplementation(() => {});
        service = async () =>
          await Promise.resolve(new Response("bad key", { status: 403 }));
        await expect(say(boss, channel, "one")).resolves.not.toBe("");
        service = async () => await Promise.reject(new Error("no network"));
        await expect(say(boss, channel, "two")).resolves.not.toBe("");
        const written = [...lines.mock.calls];
        lines.mockRestore();
        await expect(kept(phone)).resolves.toBe(1);
        expect(written).toStrictEqual([
          ["push: a service refused a notice (403)"],
        ]);
        expect(logged).toStrictEqual([]);
      });
    });
  }
);
