// A skill and a routine being written in Chromium as the built server (out/)
// goes down and comes up again, which starts the page over by itself: their
// windows open again with every word, also with a save on its way that never got
// there, and stay closed when it did. When someone else changed the same one
// meanwhile, the window says so, from the keyboard's reach and at 390 px
// (test/form-drafts-ui.test.tsx has the other ways it may end).
// Needs `npm run build`, Chromium and Docker: runs only with POSTGRES_PROOF=1.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { skipFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { errorsByCase } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";

const FIELD = ".composer__field textarea";
const COMPUTER = { height: 860, width: 1280 };
const PHONE = { height: 844, width: 390 };
// An AI is connected, or no routine can be made. None is ever asked.
const SETTINGS = { TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key" };
// Where the pictures go, when asked; nothing is written otherwise.
const SHOTS = process.env.FORM_DRAFTS_SHOTS ?? "";

const shoot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one look after the other
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same
    await page.waitForTimeout(400);
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same
    await page.screenshot({
      path: path.join(SHOTS, `${name}-${colorScheme}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
};

const form = (page: Page): Locator => page.locator(".agent-form");
const words = (page: Page): Locator => form(page).locator("textarea");
const press = async (page: Page, name: string): Promise<void> => {
  await form(page).getByRole("button", { exact: true, name }).press("Enter");
};
const closed = async (page: Page): Promise<void> => {
  await form(page).waitFor({ state: "detached" });
};

// The next save is answered to nobody. It never gets to the server, or the page
// hears that the network failed and only then is it done: what the line brings
// after that is for a request that the page gave up on.
const loseSave = async (page: Page, arrives: boolean) => {
  let isLost = false;
  await page.route("**/rpc*", async (route) => {
    const body = route.request().postData() ?? "";
    if (isLost || !/"save(?:Routine|Skill)"/u.test(body)) {
      await route.fallback();
      return;
    }
    if (arrives) {
      await route.abort("connectionreset");
      await form(page)
        .getByText("O servidor não confirmou a mudança.")
        .waitFor();
      await route.fetch();
    }
    isLost = true;
  });
  return () => isLost;
};

describe.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "a skill and a routine being written as the server restarts, on PostgreSQL",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let page: Page;
    const errors = errorsByCase();

    // Down and up again, which starts the open page over by itself.
    const restart = async (whileDown?: () => Promise<unknown>) => {
      await Promise.all([
        page.waitForEvent("load", { timeout: 90_000 }),
        (async () => {
          await server.stop();
          await whileDown?.();
          await server.start(SETTINGS);
        })(),
      ]);
    };
    const kept = async (table: "routines" | "skills", column: string) => {
      const { rows } = await server.admin.query<{ text: string }>(
        `SELECT ${column} AS text FROM ${table} ORDER BY created_at`
      );
      return rows.map((row) => row.text);
    };
    const open = async (tab: "routines" | "skills"): Promise<void> => {
      await page.goto(`${server.url}/#/${tab}`);
      await page.locator(`.hub__tab.is-active[data-tab="${tab}"]`).waitFor();
    };

    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Fictícia");
      await server.start(SETTINGS);
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({
        locale: "pt-BR",
        viewport: COMPUTER,
      });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      errors.watch(page);
      await firstNavigation(
        page,
        /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
      );
      await page.locator('form[action="./pair"] button').click();
      const setup = page.locator(".first-setup");
      await setup.or(page.locator(FIELD)).first().waitFor();
      if ((await setup.count()) > 0) {
        await skipFirstSetup(page);
      }
      await page.locator(FIELD).waitFor();
      await makeAgent(page, "Lia");
    }, 300_000);

    afterEach(() => {
      errors.check();
    });

    afterAll(async () => {
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("opens a skill again with every word, saved once, and says who else changed it", async () => {
      await open("skills");
      await page.getByRole("button", { name: "Nova skill" }).click();
      await form(page).getByLabel("Nome").fill("ata");
      await form(page).getByLabel("Quando usar").fill("Depois da reunião");
      await words(page).fill("Liste as decisões.");
      const never = await loseSave(page, false);
      await press(page, "Criar skill");
      await expect.poll(never).toBeTruthy();
      await restart();
      await form(page).waitFor();
      await expect(words(page).inputValue()).resolves.toBe(
        "Liste as decisões."
      );
      await expect(kept("skills", "body")).resolves.toStrictEqual([]);

      const got = await loseSave(page, true);
      await press(page, "Criar skill");
      await expect.poll(got).toBeTruthy();
      await restart();
      const row = page.locator(".skill-line", { hasText: "ata" });
      await row.waitFor();
      await expect(form(page).count()).resolves.toBe(0);
      await expect(kept("skills", "body")).resolves.toStrictEqual([
        "Liste as decisões.",
      ]);

      await row.click();
      await page.getByRole("button", { exact: true, name: "Editar" }).click();
      await words(page).fill("Liste as dúvidas.");
      await restart(
        async () =>
          await server.admin.query(
            "UPDATE skills SET body = 'Liste os prazos.', updated_at = updated_at + 1"
          )
      );
      await form(page).getByText("Esta skill mudou").waitFor();
      await expect(words(page).inputValue()).resolves.toBe("Liste as dúvidas.");
      await shoot(page, "skill-1280");
      await page.setViewportSize(PHONE);
      await expect(pastTheEdge(page)).resolves.toStrictEqual([]);
      await shoot(page, "skill-390");
      await page.setViewportSize(COMPUTER);
      await press(page, "Salvar");
      await closed(page);
      await expect(kept("skills", "body")).resolves.toStrictEqual([
        "Liste as dúvidas.",
      ]);
      await page.reload();
      await row.waitFor();
      await expect(form(page).count()).resolves.toBe(0);
    }, 240_000);

    it("opens a routine again with every word, saved once, and says who else changed it", async () => {
      await open("routines");
      await page.getByRole("button", { name: "Nova rotina" }).click();
      await form(page).getByLabel("Nome", { exact: true }).fill("Regar");
      await words(page).fill("Diga o que está seco.");
      await form(page).locator("input[type=time]").fill("10:30");
      const got = await loseSave(page, true);
      await press(page, "Criar rotina");
      await expect.poll(got).toBeTruthy();
      // They went on writing while they waited.
      await words(page).fill("Diga o que está seco e onde.");
      // Another tab made one just like it, after this one.
      await restart(
        async () =>
          await server.admin.query(
            `INSERT INTO routines SELECT (jsonb_populate_record(r, jsonb_build_object(
               'id', 'of-another-tab', 'created_at', r.created_at + 1))).* FROM routines r`
          )
      );
      await form(page).waitFor();
      await expect(words(page).inputValue()).resolves.toBe(
        "Diga o que está seco e onde."
      );
      await expect(
        form(page).locator("input[type=time]").inputValue()
      ).resolves.toBe("10:30");
      await expect(
        form(page).getByText("Esta rotina mudou").count()
      ).resolves.toBe(0);
      await restart(
        async () =>
          await server.admin.query(
            "UPDATE routines SET prompt = 'Diga o que floriu.'"
          )
      );
      await form(page).getByText("Esta rotina mudou").waitFor();
      await shoot(page, "routine-1280");
      await page.setViewportSize(PHONE);
      await expect(pastTheEdge(page)).resolves.toStrictEqual([]);
      await shoot(page, "routine-390");
      await page.setViewportSize(COMPUTER);
      await press(page, "Salvar");
      await closed(page);
      await expect(kept("routines", "prompt")).resolves.toStrictEqual([
        "Diga o que está seco e onde.",
        "Diga o que floriu.",
      ]);
      await expect(
        page.evaluate(() => sessionStorage.getItem("tucano-form-drafts"))
      ).resolves.toBeNull();
    }, 240_000);
  }
);
