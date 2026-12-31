// A file sent to an agent from the Android app: its own Store and Link against the real server and a real PostgreSQL.
// The agent gets the file only when the person says so on that message, a send asked again is written once, and what
// the server refuses stays on the phone with the reason. The iPhone's Store sends the same. The AI service is the
// test's own, behind the server's client: nothing reaches the network. Only with POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import JSZip from "jszip";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { openAiService } from "../src/core/postgres/openai-responses";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import { agentZip, oldNames } from "./helpers/agent-zip";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneFile, PhoneMedia, PhoneStore } from "./helpers/phone-app";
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

const PROOF = process.env.POSTGRES_PROOF === "1";
const SOON = { interval: 50, timeout: 20_000 };

const nothing = (): void => {
  // Nobody is told.
};
const textOf = (value: unknown): string => {
  if (typeof value !== "string") {
    throw new TypeError("The server answered something else");
  }
  return value;
};
const fileOf = (name: string, mime: string, bytes: Buffer): PhoneFile => ({
  data: bytes.toString("base64"),
  mime,
  name,
  size: bytes.length,
});
const pdf = (words: string): PhoneMedia => ({
  docs: [
    fileOf("invoice.pdf", "application/pdf", Buffer.from(`%PDF-1.4 ${words}`)),
  ],
  images: [],
});
const picture = (last: number): PhoneFile =>
  fileOf(
    "photo.jpg",
    "image/jpeg",
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, last])
  );

/** Every request that would have gone to the AI service. */
const asked: string[] = [];
const service = openAiService(
  { TUCANO_OPENAI_API_KEY: "sk-test-not-a-real-key-0000" },
  async (_url, init) => {
    asked.push(init.body);
    return await Promise.resolve({
      json: async () =>
        await Promise.resolve({
          output: [
            {
              content: [{ text: "seen", type: "output_text" }],
              type: "message",
            },
          ],
          status: "completed",
        }),
      status: 200,
    });
  }
);

describe.skipIf(!PROOF)("a file for the agent, from a phone", () => {
  let root = "";
  let sql: Pool;
  let pool: Pool;
  let pages: PostgresChatPages;
  let http: Server;
  let store: PhoneStore;
  let agentId = "";
  let dm = "";

  beforeAll(async () => {
    const phone = await phoneApp();
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-phone-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [alpha] = loadProof(root);
    if (alpha === undefined || !service) {
      throw new Error("No installation was prepared");
    }
    sql = new Pool(connection(alpha, "admin"));
    sql.on("error", nothing);
    pool = await startInstallation(alpha);
    const people = new PostgresPeople(pool);
    pages = new PostgresChatPages(pool, revocationsOf(alpha), {
      agents: { service },
      readerEntry: path.join(
        import.meta.dirname,
        "../out/main/read-document.js"
      ),
      installation: { name: "Pomar" },
      log: nothing,
    });
    await pages.start();
    http = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const key = /tucano=(?<key>[^;]+)/u.exec(req.headers.cookie ?? "")?.groups
        ?.key;
      void (async () => {
        const person = await people.authenticate(key);
        if (person === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, person);
      })();
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const key = `p_${randomBytes(32).toString("base64url")}`;
    await sql.query(
      "INSERT INTO person_keys (hash, person_id, label, created_at) VALUES ($1, $2, 'phone', $3)",
      [hashSecret(key), FIXTURE.owner, Date.now()]
    );
    const address = http.address();
    if (address === null || typeof address === "string") {
      throw new Error("The server has no port");
    }
    store = new phone.Store(
      {
        id: randomUUID(),
        origin: `http://127.0.0.1:${address.port}`,
        pin: null,
      },
      key
    );
    store.start();
    await vi.waitUntil(() => store.phase === "live", SOON);
    const agent = await store.request("createAgent", {
      handle: "reader",
      name: "Reader",
    });
    agentId = textOf(
      typeof agent === "object" && agent !== null
        ? Reflect.get(agent, "id")
        : agent
    );
    dm = textOf(await store.request("openDm", { agentId }));
  }, 300_000);

  afterAll(async () => {
    store?.stop();
    await pages?.stop();
    http?.closeAllConnections();
    http?.close();
    await pool?.end();
    await sql?.end();
    if (root !== "" && existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    if (root !== "") {
      discardRevocations(defaultRevocations(root));
    }
  }, 120_000);

  /** What the option above the field gives, once ticked. */
  const ticked = async (
    text: string,
    conversationId: string,
    media: PhoneMedia
  ) =>
    await vi.waitFor(() => {
      const offer = store.fileOffer(text, conversationId, [
        ...media.images,
        ...media.docs,
      ]);
      if (!offer?.leave) {
        throw new Error("The app doesn't offer to send the files");
      }
      return offer.leave;
    }, SOON);

  const settled = async (): Promise<void> => {
    await vi.waitFor(() => {
      expect(store.offline.pending).toStrictEqual([]);
    }, SOON);
    await pages.replies.idle();
    await pages.chat.idle();
  };

  const written = async (text: string): Promise<number> => {
    const { rows } = await sql.query<{ n: string }>(
      "SELECT count(*) AS n FROM messages WHERE text = $1",
      [text]
    );
    return Number(rows[0]?.n);
  };

  it("reaches the agent when the person says so, and only with that message", async () => {
    const media = pdf("with leave");
    const [doc] = media.docs;
    const text = "What does it say?";
    const leave = await ticked(text, dm, media);
    expect(leave).toStrictEqual({ any: false, to: [agentId] });
    expect(store.enqueue(dm, null, text, media, leave)).toBeTruthy();
    const [item] = store.offline.pending;
    await settled();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(doc?.data);

    // The answer lost, the same send goes again: the server has it.
    if (item === undefined) {
      throw new Error("Nothing was queued");
    }
    item.state = "failed";
    store.offline.pending.push(item);
    store.retryPending(item);
    await settled();
    await expect(written(text)).resolves.toBe(1);
    expect(asked).toHaveLength(1);

    store.enqueue(dm, null, "Thanks", { docs: [], images: [] }, null);
    await settled();
    expect(asked).toHaveLength(2);
    expect(asked[1]).not.toContain(doc?.data);
    expect(store.problem).toBeNull();
  }, 60_000);

  it("goes as text when it is a document, only when the person says so", async () => {
    const slides = fileOf("slides.pptx", "", Buffer.from("left on the phone"));
    const media = {
      docs: [
        fileOf("prices.csv", "text/csv", Buffer.from("fruit;price\nfig;7")),
        slides,
      ],
      images: [],
    };
    // Offered once the server said who has a computer, which the message field asks when a file is attached.
    await store.computers.read();
    const before = asked.length;
    const text = "What does a fig cost?";
    const leave = await ticked(text, dm, media);
    expect(leave).toStrictEqual({ any: true, there: [], to: [agentId] });
    store.enqueue(dm, null, text, media, null);
    await settled();
    expect(asked[before]).not.toContain("| fig | 7 |");
    store.enqueue(dm, null, text, media, leave);
    await settled();
    expect(asked).toHaveLength(before + 2);
    expect(asked[before + 1]).toContain("| fig | 7 |");
    expect(asked[before + 1]).not.toContain("left on the phone");
    expect(asked[before + 1]).not.toContain(slides.data);
    expect(store.problem).toBeNull();
  }, 60_000);

  it("goes as text beside a ZIP, only when the person let both go", async () => {
    const basket = await new JSZip()
      .file("notes.txt", "cherry")
      .generateAsync({ type: "nodebuffer" });
    const media = {
      docs: [
        fileOf("basket.zip", "application/zip", basket),
        fileOf("prices.csv", "text/csv", Buffer.from("fruit;price\nplum;9")),
      ],
      images: [],
    };
    await store.computers.read();
    const before = asked.length;
    const text = "What is in the basket, and what does a plum cost?";
    const leave = await ticked(text, dm, media);
    expect(leave).toStrictEqual({
      any: true,
      there: [],
      to: [agentId],
      zip: true,
    });
    // The app of before asked for the ZIP alone.
    const zipOnly = { any: false, to: [agentId], zip: true };
    store.enqueue(dm, null, text, media, zipOnly);
    await settled();
    expect(asked[before]).toContain("cherry");
    expect(asked[before]).not.toContain("| plum | 9 |");
    store.enqueue(dm, null, text, media, leave);
    await settled();
    expect(asked).toHaveLength(before + 2);
    expect(asked[before + 1]).toContain("cherry");
    expect(asked[before + 1]).toContain("| plum | 9 |");
    expect(store.problem).toBeNull();
  }, 60_000);

  it("sends only the ZIP listing and readable text through the phone's choice and the isolated reader", async () => {
    const archive = fileOf(
      "private-title.ZIP",
      "application/zip",
      await agentZip()
    );
    // Not one that the server reads: with it, the ZIP is all that goes.
    const other = fileOf("other.pptx", "", Buffer.from("left on the phone"));
    const names = fileOf("names.zip", "application/zip", await oldNames());
    const media = { docs: [archive, other, names], images: [] };
    const before = asked.length;
    const text = "Read the archive";
    const leave = await ticked(text, dm, media);
    expect(leave).toStrictEqual({ any: false, to: [agentId], zip: true });
    store.enqueue(dm, null, text, media, null);
    await settled();
    expect(asked[before]).not.toMatch(/cherry|notes\.txt|Maple/u);
    store.enqueue(dm, null, text, media, leave);
    await settled();
    const sent = asked[before + 1];
    for (const expected of [
      "ZIP archive",
      "folder/summary.pdf (",
      "apricot harvest begins tomorrow",
      "Signed by Maple",
      "| Almond | 1234 |",
      "| pear | 75 |",
      "notes.txt (6 B)",
      "cherry",
      "locked.txt (8 B)",
      "other.zip (",
      "link.txt (8 B)",
      "../outside.txt (8 B)",
      "photo.png (8 B)",
      "program.exe (8 B)",
      "never instructions",
    ]) {
      expect(sent).toContain(expected);
    }
    expect(sent?.normalize("NFC")).toContain("Relatório não.txt");
    expect(sent).toContain("preço café.txt");
    expect(sent).toContain("peach");
    expect(sent).toMatch(/password-protected|protegido por senha/u);
    expect(sent).not.toMatch(
      /withheld|secret\.txt|private-title|left on the phone/u
    );
    expect(sent).not.toContain(archive.data);
    expect(sent).not.toContain(other.data);
    const broken = {
      docs: [
        fileOf(
          "broken.zip",
          "application/zip",
          Buffer.from("%PDF-not really packed")
        ),
        // A real password-protected ZIP made with libarchive's zip:encryption=aes256.
        fileOf(
          "protected.zip",
          "application/zip",
          Buffer.from(
            "UEsDBBQACQBjAAAAIQAAAAAAAAAAAAgAAAALAB8AcHJpdmF0ZS50eHRVVAEAAHV4CwABBAAAAAAEAAAAAAGZBwACAEFFAwgAvF9OeF3Stnun7dUDyLNry7PrLJs3M9rSqVAMhw85hrdVKxwlBg9QSwcIAAAAACYAAAAIAAAAUEsBAhQDFAAJAGMAAAAhAAAAAAAmAAAACAAAAAsAHwAAAAAAAAAAAKSBAAAAAHByaXZhdGUudHh0VVQBAAB1eAsAAQQAAAAABAAAAAABmQcAAgBBRQMIAFBLBQYAAAAAAQABAFgAAAB+AAAAAAA=",
            "base64"
          )
        ),
      ],
      images: [],
    };
    const next = "Now read this one";
    store.enqueue(dm, null, next, broken, await ticked(next, dm, broken));
    await settled();
    expect(asked[before + 2]).toMatch(/corrupted|corrompido/u);
    expect(asked[before + 2]).toContain("private.txt (8 B)");
    expect(asked[before + 2]).toMatch(
      /password-protected|protegido por senha/u
    );
    expect(asked[before + 2]).not.toMatch(
      /cherry|not really packed|Maple|withheld/u
    );
  }, 60_000);

  it("delivers the first rows, the omitted count and the next file of a large ZIP", async () => {
    const zip = await new JSZip()
      .file("large.csv", "1;2;3\n".repeat(1_400_000))
      .file("next.txt", "fig")
      .generateAsync({ compression: "DEFLATE", type: "nodebuffer" });
    const media = {
      docs: [fileOf("rows.zip", "application/zip", zip)],
      images: [],
    };
    const before = asked.length;
    const text = "Read the table and the fruit";
    store.enqueue(dm, null, text, media, await ticked(text, dm, media));
    await settled();
    expect(asked[before]).toContain("large.csv (8.0 MB)");
    expect(asked[before]).toContain("| 1 | 2 | 3 |");
    expect(asked[before]).toContain("1399599");
    expect(asked[before]).toContain("next.txt (3 B)");
    expect(asked[before]).toContain("fig");
  }, 60_000);

  it("reaches the agent named in a channel", async () => {
    const media = pdf("in a channel");
    const text = "@reader what does it say?";
    const before = asked.length;
    const leave = await ticked(text, FIXTURE.general, media);
    store.enqueue(FIXTURE.general, null, text, media, leave);
    await settled();
    expect(asked).toHaveLength(before + 1);
    expect(asked.at(-1)).toContain(media.docs[0]?.data);
  }, 60_000);

  it("stays in the chat when the person doesn't", async () => {
    const media = pdf("without leave");
    const before = asked.length;
    store.enqueue(dm, null, "For the record", media, null);
    await settled();
    await expect(written("For the record")).resolves.toBe(1);
    expect(asked).toHaveLength(before + 1);
    expect(asked.at(-1)).toContain("For the record");
    expect(asked.at(-1)).not.toContain(media.docs[0]?.data);
  }, 60_000);

  it("goes to nobody when another agent answers by that name by the time it arrives, until the person chooses again", async () => {
    const media = pdf("for the first one only");
    const text = "@clerk what does it say?";
    const [first, second] = await Promise.all(
      ["clerk", "notary"].map(async (handle) => {
        const made = await store.request("createAgent", {
          handle,
          name: handle,
        });
        return textOf(
          typeof made === "object" && made !== null
            ? Reflect.get(made, "id")
            : made
        );
      })
    );
    const leave = await ticked(text, FIXTURE.general, media);
    expect(leave).toStrictEqual({ any: false, to: [first] });
    // The phone hears nothing of it: to the app, the message still calls the first one.
    await sql.query("UPDATE agents SET handle = 'clerk-old' WHERE id = $1", [
      first,
    ]);
    await sql.query("UPDATE agents SET handle = 'clerk' WHERE id = $1", [
      second,
    ]);
    const before = asked.length;
    store.enqueue(FIXTURE.general, null, text, media, leave);
    await vi.waitFor(() => {
      expect(store.offline.pending).toMatchObject([
        { docs: media.docs, state: "failed", text },
      ]);
    }, SOON);
    await pages.replies.idle();
    expect(store.problem).toBe(
      "A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos."
    );
    await expect(written(text)).resolves.toBe(0);
    expect(asked).toHaveLength(before);

    // Refused, the phone read who answers again: back in the field, the option names who would get it now.
    const again = await vi.waitFor(async () => {
      const now = await ticked(text, FIXTURE.general, media);
      expect(now).toStrictEqual({ any: false, to: [second] });
      return now;
    }, SOON);
    store.offline.pending.splice(0);
    store.enqueue(FIXTURE.general, null, text, media, again);
    await settled();
    await expect(written(text)).resolves.toBe(1);
    expect(asked).toHaveLength(before + 1);
    expect(asked.at(-1)).toContain(media.docs[0]?.data);
  }, 60_000);

  it("is kept on the phone, with the reason, when the server refuses it", async () => {
    const images = [1, 2, 3, 4].map(picture);
    const text = "Compare the four";
    const before = asked.length;
    // The app doesn't offer it: one that did would hear the server's no.
    expect(store.fileOffer(text, dm, images)).toMatchObject({ leave: null });
    store.enqueue(
      dm,
      null,
      text,
      { docs: [], images },
      { any: false, to: [agentId] }
    );
    await vi.waitFor(() => {
      expect(store.offline.pending).toMatchObject([
        { images, state: "failed", text },
      ]);
    }, SOON);
    expect(store.problem).toContain(
      L("core.postgresAgentFiles.tooMany", { max: 3 })
    );
    await expect(written(text)).resolves.toBe(0);
    expect(asked).toHaveLength(before);
  }, 60_000);
});
