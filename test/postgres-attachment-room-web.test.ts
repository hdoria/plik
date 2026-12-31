// The files of a conversation on the built server, in a whole Chromium (the
// one with a PDF viewer): a PDF opens beside the conversation under the sandbox
// it is served with, and once someone's room is taken (attachment-room.ts) the
// page says so, keeps what was written and picked, and sends it after a message
// with files is deleted. Needs `npm run build`, Chromium (Playwright) and
// Docker: runs only with POSTGRES_PROOF=1. ATTACHMENTS_SHOTS=<folder> keeps
// pictures of the screens.
import { randomBytes } from "node:crypto";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blocksOf } from "../src/core/made-files/blocks";
import { pdfOf } from "../src/core/made-files/pdf";
import { hashSecret } from "../src/core/people-rules";
import { ATTACHMENT_ROOM } from "../src/core/postgres/attachment-room";
import { MESSAGE_ATTACHMENTS } from "../src/shared/message-attachments";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { pageErrors } from "./helpers/page-errors";

const SHOTS = process.env.ATTACHMENTS_SHOTS ?? "";
const FIELD = ".composer__field textarea";
const LATE = 90_000;
const about = { lang: "pt-BR", title: "Contrato" } as const;
const PDF =
  pdfOf(blocksOf("# Contrato\n\nVale a partir de segunda.").blocks, about) ??
  Buffer.alloc(0);
const NOTES = Buffer.from("linha 1 das notas\n");

describe.skipIf(!builtServerReady)("the files of a conversation", () => {
  let server: BuiltServer;
  let browser: Browser;
  let page: Page;
  let errors: () => string[];

  const shot = async (name: string): Promise<void> => {
    if (SHOTS !== "") {
      await page.screenshot({
        animations: "disabled",
        path: path.join(SHOTS, `${name}.png`),
      });
    }
  };
  // Files of the owner's from before, until all but `left` bytes are taken. Says
  // the last message of them.
  const fill = async (left: number): Promise<string> => {
    const { rows } = await server.admin.query<{ taken: number }>(
      "SELECT coalesce(sum(size), 0)::float8 AS taken FROM message_attachments"
    );
    let more = ATTACHMENT_ROOM.person - left - (rows[0]?.taken ?? 0);
    let last = "";
    for (let nth = 1; more > 0; nth += 1) {
      last = `Arquivos de antes ${nth}`;
      const sizes: number[] = [];
      while (more > 0 && sizes.length < MESSAGE_ATTACHMENTS.count) {
        const size = Math.min(more, MESSAGE_ATTACHMENTS.bytes);
        sizes.push(size);
        more -= size;
      }
      // oxlint-disable-next-line no-await-in-loop -- in the order they were sent
      await server.admin.query(
        `WITH sent AS (
           INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
           SELECT $1, c.id, 'person', p.id, $1, $3 FROM conversations c, people p WHERE c.kind = 'channel' AND p.role = 'owner'
           RETURNING id
         )
         INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         SELECT $1 || ' ' || f.nth, sent.id, f.nth - 1, 'file', 'planilha-' || f.nth || '.xlsx', 'application/octet-stream', f.size, decode(repeat('00', f.size), 'hex'), $3
         FROM sent, unnest($2::int[]) WITH ORDINALITY AS f (size, nth)`,
        [last, sizes, Date.now()]
      );
    }
    return last;
  };
  const sent = async (text: string): Promise<number | null> => {
    const { rowCount } = await server.admin.query(
      "SELECT 1 FROM messages WHERE text = $1",
      [text]
    );
    return rowCount;
  };

  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    const key = `p_${randomBytes(32).toString("base64url")}`;
    await server.admin.query(
      "INSERT INTO person_keys (hash, person_id, created_at) SELECT $1, id, $2 FROM people WHERE role = 'owner'",
      [hashSecret(key), Date.now()]
    );
    browser = await chromium.launch({ channel: "chromium" });
    const context = await browser.newContext({
      locale: "pt-BR",
      serviceWorkers: "block",
      viewport: { height: 800, width: 1280 },
    });
    await context.addCookies([
      { httpOnly: true, name: "tucano", url: server.url, value: key },
    ]);
    page = await context.newPage();
    page.setDefaultTimeout(20_000);
    errors = pageErrors(page);
    await firstNavigation(page, server.url);
    await page.locator(FIELD).waitFor();
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await server?.clean();
  }, 120_000);

  it(
    "shows a PDF beside it, under the sandbox it is served with",
    async () => {
      await page.locator('.composer input[type="file"]').setInputFiles({
        buffer: PDF,
        mimeType: "application/pdf",
        name: "contrato.pdf",
      });
      await page.locator(".composer__file-name").waitFor();
      await page.locator(FIELD).press("Enter");
      const card = page.locator(".artifact-card", { hasText: "contrato.pdf" });
      await card.getByRole("button", { name: "Abrir" }).click();
      const shown = page.locator(".side-panel iframe");
      // Asked again here: to the page, the viewer answers in the file's place.
      const address = new URL(
        (await shown.getAttribute("src")) ?? "",
        server.url
      );
      const answer = await page.request.get(address.href);
      expect(answer.headers()["content-security-policy"]).toMatch(/^sandbox;/u);
      // The browser's own viewer. A page it refuses to show is a chrome-error.
      await expect
        .poll(
          () =>
            page
              .frames()
              .map((frame) => new URL(frame.url()).protocol)
              .filter((from) => from.startsWith("chrome")),
          { timeout: 20_000 }
        )
        .toStrictEqual(["chrome-extension:"]);
      await page.keyboard.press("Escape");
    },
    LATE
  );

  it(
    "says that the room is taken, keeps what was written and picked, and sends it once some is free",
    async () => {
      const old = await fill(NOTES.length - 1);
      await reloadToPrepare(page);
      await page.locator(FIELD).waitFor();
      await page.getByText(old, { exact: true }).waitFor();

      const text = "Seguem as notas de hoje.";
      await page.locator('.composer input[type="file"]').setInputFiles({
        buffer: NOTES,
        mimeType: "text/plain",
        name: "notas.txt",
      });
      const picked = page.locator(".composer__file-name", {
        hasText: "notas.txt",
      });
      await picked.waitFor();
      await page.locator(FIELD).fill(text);
      const refused = async (width: number): Promise<void> => {
        await page.setViewportSize({ height: 800, width });
        await page.locator(FIELD).press("Enter");
        const said = page.locator(".toast__text").last();
        await expect
          .poll(async () => await said.textContent())
          .toMatch(/até 512 MB.*apague mensagens suas/u);
        await shot(`room-taken-${width}`);
        await expect(page.locator(FIELD).inputValue()).resolves.toBe(text);
        await expect(picked.count()).resolves.toBe(1);
        await page.locator(".toast__close").last().click();
        await page.locator(".toast").waitFor({ state: "detached" });
      };
      await refused(1280);
      await refused(390);
      await expect(sent(text)).resolves.toBe(0);
      await page.setViewportSize({ height: 800, width: 1280 });

      // What the notice says to do.
      const message = page.locator(".msg", { hasText: old });
      await message.hover();
      await message.getByRole("button", { name: "Apagar" }).click();
      await page.locator(".modal__foot .btn--danger").click();
      await expect.poll(async () => await sent(old)).toBe(0);
      await page.locator(FIELD).press("Enter");
      await page.locator(".artifact-card", { hasText: "notas.txt" }).waitFor();
      await expect(sent(text)).resolves.toBe(1);
      expect(errors()).toStrictEqual([]);
    },
    LATE
  );
});
