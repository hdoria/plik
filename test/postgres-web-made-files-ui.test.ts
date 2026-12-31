// A file an agent makes, in the app's real page on the built server (out/), on
// PostgreSQL, in Chromium: it is under the answer, opens and downloads as what
// it says it is, and fits wide and on a phone. The AI is the test's own
// (test/helpers/fake-ai-with-file.ts). Needs `npm run build`, Chromium
// (Playwright) and Docker: runs only with POSTGRES_PROOF=1. MADE_FILES_SHOTS=
// <folder> keeps pictures of what it saw.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { agentZip } from "./helpers/agent-zip";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { pageErrors } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";

const LATE = 120_000;
const SHOTS = process.env.MADE_FILES_SHOTS ?? "";
const FIELD = ".composer__field textarea";
const FAKE_AI = path.join(import.meta.dirname, "helpers/fake-ai-with-file.ts");
const ready = builtServerReady && existsSync(chromium.executablePath());

let server: BuiltServer;
let browser: Browser;
const problems: (() => string[])[] = [];

async function shoot(page: Page, name: string): Promise<void> {
  for (const width of [1280, 390]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    await page.setViewportSize({ height: 860, width });
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    const past = await pastTheEdge(page, { parts: ".artifact-card *" });
    expect({ name, past }).toStrictEqual({ name, past: [] });
    if (SHOTS !== "") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
      await page.screenshot({
        animations: "disabled",
        path: path.join(SHOTS, `made-${name}-${width}.png`),
      });
    }
  }
  await page.setViewportSize({ height: 860, width: 1280 });
}

// The file as the browser keeps it: its name and how its bytes begin.
async function downloaded(
  page: Page,
  card: Locator
): Promise<{ begins: string; name: string }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    card.getByRole("button", { exact: true, name: "Baixar" }).click(),
  ]);
  const bytes = readFileSync(await download.path());
  return {
    begins: bytes.subarray(0, 4).toString("latin1"),
    name: download.suggestedFilename(),
  };
}

describe.skipIf(!ready)("a file an agent makes, in the browser", () => {
  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({
      NODE_OPTIONS: `--no-experimental-sqlite --import ${pathToFileURL(FAKE_AI).href}`,
      TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
    });
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch({ headless: true });
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await server?.clean();
  }, LATE);

  it(
    "is under the answer, and downloads as what it says it is",
    async () => {
      const context = await browser.newContext({
        colorScheme: "light",
        locale: "pt-BR",
        serviceWorkers: "block",
        viewport: { height: 860, width: 1280 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      problems.push(pageErrors(page));
      await firstNavigation(
        page,
        /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
      );
      await page.locator("form button").first().click();
      await page.locator(FIELD).waitFor();
      await makeAgent(page, "Lia");

      const say = async (words: string): Promise<void> => {
        const field = page.locator(FIELD).first();
        await field.fill(words);
        await field.press("Enter");
      };
      const card = (name: string): Locator =>
        page.locator(".artifact-card", { hasText: name });

      await say("Faça um PDF com o plano");
      const pdf = card("Plano de exemplo.pdf");
      await pdf.waitFor();
      await page.getByText("Pronto. Reuni o que combinamos aqui.").waitFor();
      await shoot(page, "pdf");
      await expect(downloaded(page, pdf)).resolves.toStrictEqual({
        begins: "%PDF",
        name: "Plano de exemplo.pdf",
      });

      await say("Agora uma planilha com as mudas");
      const sheet = card("Mudas por etapa.xlsx");
      await sheet.waitFor();
      await expect(downloaded(page, sheet)).resolves.toStrictEqual({
        begins: "PK\u0003\u0004",
        name: "Mudas por etapa.xlsx",
      });

      await say("E o plano em Word");
      const word = card("Plano de exemplo.docx");
      await word.waitFor();
      await expect(downloaded(page, word)).resolves.toStrictEqual({
        begins: "PK\u0003\u0004",
        name: "Plano de exemplo.docx",
      });
      await shoot(page, "all");

      // The answer's file is there for who comes back to it.
      await reloadToPrepare(page);
      await word.waitFor();
      await expect(page.locator(".artifact-card").count()).resolves.toBe(3);
      await pdf.getByRole("button", { exact: true, name: "Abrir" }).click();
      await page.locator(".side-panel--artifact").waitFor();
      await shoot(page, "open");
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
      expect(server.log()).not.toContain("made-file");

      // The reverse direction. A fresh choice for each upload, with the real
      // reader and the same server and AI transport that delivered the files.
      await page.locator(".side-panel--artifact").press("Escape");
      const upload = async () => {
        await page.locator('.composer input[type="file"]').setInputFiles({
          buffer: await agentZip(),
          mimeType: "application/zip",
          name: "private-title.zip",
        });
        const consent = page.locator('input[name="shareFiles"]');
        await consent.waitFor();
        await expect(consent.isChecked()).resolves.toBeFalsy();
        return consent;
      };
      await upload();
      await say("Confira o pacote sem permissão");
      await page.getByText("Não recebi as notas.", { exact: true }).waitFor();
      const consent = await upload();
      await consent.check();
      await page.getByText(/Para cada ZIP escolhido/u).waitFor();
      await say("Confira o pacote agora");
      await page.getByText("Li as notas do pacote.", { exact: true }).waitFor();
      expect(server.log()).not.toMatch(/cherry|private-title|notes\.txt/u);
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );
});
