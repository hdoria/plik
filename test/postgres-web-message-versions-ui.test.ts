// The built page, server and database. Only the AI provider is local to the test.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import { expect, test } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { openPage } from "./helpers/postgres-page";

test.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "switches saved message versions on the PostgreSQL page",
  async () => {
    const server = await builtServer("Pomar");
    const browser = await chromium.launch({ headless: true });
    try {
      server.command("owner", "Ana Fictícia");
      const fake = new URL("helpers/fake-openai.mjs", import.meta.url);
      await server.start({
        NODE_OPTIONS: `--no-experimental-sqlite --import=${fake.href}`,
        TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
      });
      await withoutFirstSetup(server.admin);
      const page = await browser.newPage({
        locale: "pt-BR",
        serviceWorkers: "block",
      });
      page.setDefaultTimeout(20_000);
      await firstNavigation(
        page,
        /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
      );
      await page.locator('form[action="./pair"] button').click();
      const field = page.locator(".composer__field textarea");
      await field.waitFor();
      // Set up a DM via the real RPC. The agent creation wizard can be
      // dismissed when the first opening finishes on a newly paired page.
      const cookies = await page.context().cookies();
      const key = cookies.find(({ name }) => name === "tucano")?.value;
      const owner = await openPage(server.url, { cookie: `tucano=${key}` });
      try {
        const agent = await owner.call<{ id: string }>("createAgent", {
          handle: "lia",
          name: "Lia",
        });
        const dm = await owner.call<string>("openDm", { agentId: agent.id });
        await page
          .locator(".sidebar")
          .getByText("Lia", { exact: true })
          .first()
          .waitFor({ state: "attached" });
        await page.goto(`${server.url}/#/c/${dm}`);
        await page.locator(".empty--agent", { hasText: "Lia" }).waitFor();
      } finally {
        owner.close();
      }
      await field.fill("Reunião na terça");
      await field.press("Enter");
      const first = page.getByText("Resposta simulada para: Reunião na terça", {
        exact: true,
      });
      await first.waitFor();
      const row = page
        .locator("[data-id]")
        .filter({
          has: page.getByRole("button", { name: "Editar", exact: true }),
        })
        .last();
      await row.getByRole("button", { name: "Editar", exact: true }).focus();
      await page.keyboard.press("Enter");
      await page.locator(".msg__edit textarea").fill("Reunião na quinta");
      const shots = process.env.POSTGRES_UI_SHOTS;
      if (shots !== undefined) {
        await page.screenshot({
          path: path.join(shots, "message-edit.png"),
          animations: "disabled",
        });
      }
      await page
        .getByRole("button", { name: "Salvar e pedir outra resposta" })
        .click();
      const second = page.getByText(
        "Resposta simulada para: Reunião na quinta",
        { exact: true }
      );
      await second.waitFor();
      await expect(first.count()).resolves.toBe(0);
      await page.locator(".msg__versions").getByText("2/2").waitFor();
      if (shots !== undefined) {
        await page.screenshot({
          path: path.join(shots, "message-versions.png"),
          animations: "disabled",
        });
      }
      await page
        .getByRole("button", { name: "Versão anterior", exact: true })
        .click();
      await first.waitFor();
      await expect(second.count()).resolves.toBe(0);
      await page.reload();
      await first.waitFor();
      await page
        .getByRole("button", { name: "Próxima versão", exact: true })
        .click();
      await second.waitFor();
      await expect(first.count()).resolves.toBe(0);
    } finally {
      await browser.close();
      await server.clean();
    }
  },
  180_000
);
