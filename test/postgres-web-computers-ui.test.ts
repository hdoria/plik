// The agents' computer in the app's real page on the built server (out/), on
// PostgreSQL, in Chromium: the owner connects one, its link comes in with the
// lines the page showed, a test runs, an agent is let in, and it is removed.
// The link is the real one, and its boxes only objects (helpers/fake-box.ts).
// Needs `npm run build`, Chromium (Playwright) and Docker: runs only with
// POSTGRES_PROOF=1. COMPUTERS_SHOTS=<folder> keeps pictures of what it saw.
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openingFor } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { serve } from "../src/runner/serve.ts";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import {
  allowStreamLoss,
  changeInBrowser,
  nextVersion,
  noteOnLongFile,
  releaseComparedPicture,
  salesChart,
} from "./helpers/change-in-browser";
import { FakeBox } from "./helpers/fake-box";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { pageErrors } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";
import { phoneApp } from "./helpers/phone-app";
import { waitFor } from "./helpers/postgres-page";

const LATE = 120_000;
const SHOTS = process.env.COMPUTERS_SHOTS ?? "";
const FIELD = ".composer__field textarea";
const FAKE_AI = path.join(import.meta.dirname, "helpers/fake-ai-with-file.ts");
const ready = builtServerReady && existsSync(chromium.executablePath());

let server: BuiltServer;
let browser: Browser;
const stop = new AbortController();
let link: Promise<void> | undefined;
const problems: (() => string[])[] = [];
const say = (): void => {};

async function shoot(page: Page, name: string, at?: Locator): Promise<void> {
  for (const width of [1280, 390]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    await page.setViewportSize({ height: 860, width });
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    await at?.scrollIntoViewIfNeeded();
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    const [past, clipped] = await Promise.all([
      pastTheEdge(page),
      page
        .locator(".reply-result")
        .evaluateAll((els) =>
          els.some((el) => el.scrollWidth > el.clientWidth)
        ),
    ]);
    expect(clipped).toBeFalsy();
    expect({ name, past }).toStrictEqual({ name, past: [] });
    if (SHOTS !== "") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
      await page.screenshot({
        animations: "disabled",
        path: path.join(SHOTS, `computers-${name}-${width}.png`),
      });
    }
  }
  await page.setViewportSize({ height: 860, width: 1280 });
}

// What the option in the composer looks like on a phone: its words and the file
// have the room they need, whole.
async function shootConsent(page: Page): Promise<void> {
  for (const width of [1280, 375, 320]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    await page.setViewportSize({ height: 720, width });
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    const [composer, file, words] = await Promise.all(
      [
        ".composer",
        ".composer__file",
        ".composer__consent .composer__hint",
      ].map(async (what) => await page.locator(what).first().boundingBox())
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
    const past = await pastTheEdge(page);
    const right = (at: typeof file): number =>
      at ? at.x + at.width : Number.NaN;
    expect({
      file: right(file ?? null) <= right(composer ?? null),
      lines: Math.round((words?.height ?? 0) / 16),
      past,
      width,
    }).toStrictEqual({ file: true, lines: 1, past: [], width });
    if (SHOTS !== "") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one width, then the other
      await page.screenshot({
        animations: "disabled",
        path: path.join(SHOTS, `computers-consent-${width}.png`),
      });
    }
  }
  await page.setViewportSize({ height: 860, width: 1280 });
}

const asOwner = async (check: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 860, width: 1280 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors = pageErrors(page);
    await firstNavigation(
      page,
      /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
    );
    await page.locator("form button").first().click();
    await page.locator(FIELD).waitFor();
    await check(page);
    return errors();
  } finally {
    await context.close();
  }
};

async function checkPhone(chart: Buffer): Promise<void> {
  const { rows } = await server.admin.query<{ id: string }>(
    "SELECT id FROM people WHERE role = 'owner'"
  );
  const id = rows[0]?.id ?? "";
  const opening = await openingFor(server.admin, { id });
  const answer = opening.messages.find((m) => m.result !== undefined);
  expect(answer?.result?.status).toBe("checked");
  if (SHOTS !== "") {
    writeFileSync(path.join(SHOTS, "answer.json"), JSON.stringify(answer));
  }
  const key = await new PostgresPeople(server.admin).deviceKey(id, "phone");
  const app = await phoneApp();
  const phone = new app.Store(
    { id: randomUUID(), origin: server.url, pin: null },
    key?.key ?? ""
  );
  phone.start();
  try {
    await waitFor("the result on Android", () => phone.phase === "live");
    const result = phone.messageById(answer?.id ?? "")?.result;
    expect(result).toMatchObject({
      status: "checked",
      run: 1,
      passed: true,
      image: answer?.result?.image,
      link: "https://example.org/vendas",
      needs: "Confira os totais antes de enviar.",
    });
    const files = phone.artifactsOf(answer?.id ?? "");
    const picture = files.find((f) => f.id === result?.image);
    expect(picture).toMatchObject({
      kind: "image",
      name: "Vendas por cidade.png",
    });
    expect(files.map((f) => f.name)).toContain("Vendas por cidade.csv");
    const bytes = await phone.fetch(picture?.path ?? "");
    expect(Buffer.from(bytes).equals(chart)).toBeTruthy();
  } finally {
    phone.stop();
  }
}

describe.skipIf(!ready)("the agents' computer, in the browser", () => {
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
    stop.abort();
    await link;
    await browser?.close();
    await server?.clean();
  }, LATE);

  it(
    "is connected with what the page shows, tested, given to an agent and removed",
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

      await page.getByRole("button", { name: "Pessoas e papéis" }).click();
      const card = page.locator(".card").filter({
        has: page.getByRole("heading", { name: "Computador dos agentes" }),
      });
      await card.getByText("Nenhum computador está conectado").waitFor();
      await shoot(page, "none", card);

      await card.getByRole("button", { name: "Conectar computador" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Nome aqui").fill("Servidor principal");
      await shoot(page, "name");
      await page.keyboard.press("Enter");
      const lines = await dialog.locator("textarea").inputValue();
      await shoot(page, "key");
      const { address = "", key = "" } =
        /^POPOS_SERVER_URL=(?<address>\S+)\nPOPOS_RUNNER_KEY=(?<key>\S+)$/u.exec(
          lines
        )?.groups ?? {};
      expect(new URL(address).origin).toBe(server.url);
      await dialog.getByRole("button", { name: "Concluir" }).click();

      const row = card.locator("[data-runner]");
      await row.getByText("Sem conexão").waitFor();
      await shoot(page, "away", row);
      const boxes = [new FakeBox("1"), new FakeBox("2")];
      for (const box of boxes) {
        box.writes = "42\n";
      }
      const { signal } = stop;
      link = serve({ boxes, key, say, signal, url: new URL(address) });
      // Nothing asked again: the server says it came.
      await row.getByText("2 ambientes prontos").waitFor();
      await row.getByRole("button", { name: "Testar" }).click();
      await page.getByText("Servidor principal executou o teste.").waitFor();
      const allow = card.getByRole("switch", { name: "Lia" });
      await allow.click();
      await expect
        .poll(async () => await allow.getAttribute("aria-checked"))
        .toBe("true");
      await shoot(page, "ready", allow);

      const log = page.locator(".card").filter({
        has: page.getByRole("heading", { name: "Atividade" }),
      });
      await log.getByLabel("Tipo").selectOption("computer");
      await log.getByText("deixou Lia usar o computador").waitFor();
      await log.getByText("conectou o computador Servidor principal").waitFor();

      // In its conversation, any file may go now, and what that means is said
      // once it is chosen, with no pointer.
      await page.locator(".sidebar").getByText("Lia").first().click();
      await page.locator('.composer input[type="file"]').setInputFiles({
        buffer: Buffer.from("cidade;total\nCuritiba;7\nPelotas;5\n"),
        mimeType: "text/csv",
        name: "vendas de março de todas as lojas da região sul.csv",
      });
      const consent = page.getByRole("checkbox", {
        name: "Enviar os arquivos para Lia",
      });
      await consent.waitFor();
      await expect(consent.isChecked()).resolves.toBeFalsy();
      await consent.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect
        .poll(
          async () =>
            await consent.evaluate((e) => getComputedStyle(e).boxShadow)
        )
        .toContain("0px 0px 0px 1px");
      await page.keyboard.press("Space");
      await page
        .getByText("Vão para o computador do agente só com esta mensagem.")
        .waitFor();
      await page
        .getByText("Servidor principal executou o teste.")
        .waitFor({ state: "detached" });
      await shootConsent(page);

      // What it makes there comes with its answer.
      const chart = await salesChart(page);
      for (const box of boxes) {
        box.makes.set("/work/Vendas por cidade.png", chart);
        box.makes.set(
          "/work/somar.py.txt",
          Buffer.from("def somar(valores):\n    return sum(valores)\n")
        );
        box.makes.set(
          "/work/Vendas por cidade.csv",
          Buffer.from("cidade,total\nCuritiba,7\nPelotas,5\n")
        );
      }
      const field = page.locator(FIELD).first();
      await field.fill("Some as vendas por cidade");
      await field.press("Enter");
      await page.getByText("O gráfico e a tabela estão aqui.").waitFor();
      const sheet = page.locator(".artifact-card", {
        hasText: "Vendas por cidade.csv",
      });
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        sheet.getByRole("button", { exact: true, name: "Baixar" }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("Vendas por cidade.csv");
      const picture = page.getByRole("img", { name: "Vendas por cidade.png" });
      await expect
        .poll(
          async () =>
            await picture.evaluate(
              (e) => e instanceof HTMLImageElement && e.naturalWidth > 0
            )
        )
        .toBeTruthy();
      const result = page.locator(".reply-result");
      await result.getByText("Conferido", { exact: true }).waitFor();
      await result.getByText("Execução 1 concluída com sucesso").waitFor();
      await result
        .getByText("Confira os totais antes de enviar.", { exact: false })
        .waitFor();
      await expect(result.getByRole("link").getAttribute("href")).resolves.toBe(
        "https://example.org/vendas"
      );
      await expect(result.getByRole("img").count()).resolves.toBe(1);
      await shoot(page, "made", sheet);
      await checkPhone(chart);
      // A file beside a picture isn't as tall as it, and one with a long name is
      // whole on a phone.
      const { height = 0 } = (await sheet.boundingBox()) ?? {};
      expect(height).toBeGreaterThan(0);
      expect(height).toBeLessThan(90);
      await page.setViewportSize({ height: 860, width: 390 });
      const sent = await page
        .locator(".artifact-card", { hasText: "vendas de março" })
        .boundingBox();
      expect(sent?.x).toBeGreaterThanOrEqual(0);
      await page.setViewportSize({ height: 860, width: 1280 });
      // The same real delivery, aged past the single-stage threshold.
      // Its panel must contain the result only, never the CSV sent to Lia.
      await expect(page.locator(".reply-work").count()).resolves.toBe(0);
      const updated = await server.admin.query<{ work_stages: unknown }>(
        "UPDATE agent_replies SET created_at = created_at - 121000 WHERE answer_id IS NOT NULL RETURNING work_stages"
      );
      expect(updated.rows).toStrictEqual([
        {
          work_stages: [
            {
              at: expect.any(Number) as unknown,
              kinds: ["computer"],
              went: "done",
            },
          ],
        },
      ]);
      const runs = boxes.map((box) => box.ran.length);
      await page.reload();
      await result.getByText("Conferido", { exact: true }).waitFor();
      const work = page.locator(".reply-work");
      await work.locator("button[aria-expanded]").click();
      await work.getByText("Vendas por cidade.csv", { exact: true }).waitFor();
      await work.getByText("somar.py.txt", { exact: true }).waitFor();
      await expect
        .poll(
          async () =>
            await work
              .getByRole("img", { name: "Vendas por cidade.png" })
              .evaluate(
                (e) => e instanceof HTMLImageElement && e.naturalWidth > 0
              )
        )
        .toBeTruthy();
      await expect(work.textContent()).resolves.not.toMatch(
        /vendas de março|python3/u
      );
      await shoot(page, "work", work);
      expect(boxes.map((box) => box.ran.length)).toStrictEqual(runs);
      await page.getByRole("button", { name: "Pessoas e papéis" }).click();

      await page.locator(".sidebar").getByText("Lia").first().click();
      const next = await salesChart(page, true);
      for (const box of boxes) {
        box.makes.set("/work/Vendas por cidade.png", next);
      }
      await nextVersion(page);
      await sheet.nth(1).waitFor();
      await page.getByRole("button", { name: "Pessoas e papéis" }).click();
      await allow.click();
      await expect
        .poll(async () => await allow.getAttribute("aria-checked"))
        .toBe("false");
      await page.locator(".sidebar").getByText("Lia").first().click();
      await allowStreamLoss(page);
      await page.reload();
      await changeInBrowser(page, server.admin, chart, SHOTS);
      await page.getByRole("button", { name: "Pessoas e papéis" }).click();
      await row.getByRole("button", { name: "Remover" }).click();
      await dialog.getByRole("button", { name: "Remover" }).click();
      await card.getByText("Nenhum computador está conectado").waitFor();
      const answer = await fetch(`${server.url}/runner/next`, {
        body: '{"boxes":[],"hold":[]}',
        headers: { authorization: `Bearer ${key}`, "x-popos-link": "x" },
        method: "POST",
      });
      expect(answer.status).toBe(401);
      expect(server.log()).not.toContain(key);
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it.each([0, 150])(
    "returns to the annotated picture after releasing another version with %i messages between them",
    async (gap) => {
      const errors = await asOwner(async (page) => {
        await releaseComparedPicture(page, server.admin, gap);
      });
      expect(errors).toStrictEqual([]);
    },
    LATE
  );

  it(
    "keeps a keyboard note visible in a long file",
    async () => {
      const errors = await asOwner(async (page) => {
        await noteOnLongFile(page, server.admin);
      });
      expect(errors).toStrictEqual([]);
    },
    LATE
  );
});
