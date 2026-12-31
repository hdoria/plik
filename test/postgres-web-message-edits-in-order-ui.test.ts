// A message changed twice in a row in Chromium, on the built server (out/) and
// its database, with the first change late on the way: the message ends with the
// last words saved. Reloading loses a draft that was still waiting in memory.
// Legacy servers are covered in test/message-edits-in-order-ui.test.tsx.
// Needs `npm run build`, Chromium and Docker: runs only with POSTGRES_PROOF=1.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page, Route } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { L } from "../src/shared/lang";
import { TAB_TEXTS } from "../src/shared/tab-texts";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { skipFirstSetup } from "./helpers/first-setup";
import { latch } from "./helpers/latch";

const FIELD = ".composer__field textarea";
const EDITING = ".msg__edit textarea";

const say = async (page: Page, text: string): Promise<Locator> => {
  await page.locator(FIELD).fill(text);
  await page.locator(".composer__send").click();
  const row = page.locator("[data-id]").filter({ hasText: text });
  await row.waitFor();
  const id = await row.getAttribute("data-id");
  return page.locator(`[data-id="${id}"]`);
};
const edit = async (page: Page, message: Locator): Promise<void> => {
  await message
    .getByRole("button", { exact: true, name: L("ui.ownMessage.edit") })
    .focus();
  await page.keyboard.press("Enter");
  await page.locator(EDITING).waitFor();
};
// Saved, and the field left with no answer yet.
const saveAndLeave = async (
  page: Page,
  message: Locator,
  text: string
): Promise<void> => {
  await edit(page, message);
  await page.locator(EDITING).fill(text);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.locator(EDITING).waitFor({ state: "detached" });
};
// What comes of the next change that a page sends, when it doesn't just go on.
const nextChange = new WeakMap<Page, (route: Route) => Promise<void>>();
// What the page asks for passes by here from before it opens until it closes,
// and a case only changes what comes of a change. An interceptor put in place in
// the middle of a case may miss the very next request.
const passByHere = async (page: Page): Promise<void> => {
  await page.route("**/rpc?*", async (route) => {
    const comes = nextChange.get(page);
    if (
      comes === undefined ||
      route.request().postData()?.includes('"editMessage"') !== true
    ) {
      await route.continue();
      return;
    }
    nextChange.delete(page);
    await comes(route);
  });
};
// The first change on its way stays there until it is let go.
const holdFirstChange = async (
  page: Page
): Promise<ReturnType<typeof latch> & { isHeld: () => boolean }> => {
  const held = latch();
  let isHeld = false;
  nextChange.set(page, async (route) => {
    isHeld = true;
    await held.opened;
    // The page that asked may be gone by now, and then nothing is sent.
    await route.continue();
  });
  return { ...held, isHeld: () => isHeld };
};

describe.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "a message changed twice in a row on PostgreSQL",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let page: Page;

    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Fictícia");
      await server.start({});
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ locale: "pt-BR" });
      page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await passByHere(page);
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
    }, 300_000);

    // A case that stopped halfway leaves no change of the next one to be held.
    beforeEach(() => {
      nextChange.delete(page);
    });

    afterAll(async () => {
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("ends with the last words saved, with the first change late on the way", async () => {
      const message = await say(page, "Que sementes chegaram?");
      const first = await holdFirstChange(page);
      await saveAndLeave(page, message, "Que sementes chegaram hoje?");
      await expect.poll(first.isHeld).toBeTruthy();
      await saveAndLeave(page, message, "Que sementes chegaram na semana?");
      // Written in the same conversation after both: what left before it, and was not held, is made by now.
      await say(page, "Pergunto por causa do canteiro.");
      first.open();
      await say(page, "É para plantar amanhã.");
      const last = message.getByText("Que sementes chegaram na semana?");
      await last.waitFor();
      // What the database has, and not only this page.
      await reloadToPrepare(page);
      await last.waitFor();
      await expect(message.textContent()).resolves.toContain("(editada)");
    }, 120_000);

    it("keeps queued text out of tab storage and drops the old key on reload", async () => {
      const message = await say(page, "Quem rega na sexta?");
      const first = await holdFirstChange(page);
      await saveAndLeave(page, message, "Quem rega na sexta à tarde?");
      await expect.poll(first.isHeld).toBeTruthy();
      await saveAndLeave(page, message, "Quem rega na sexta à noite?");
      const key = TAB_TEXTS.unsavedEdits;
      await expect(
        page.evaluate((name) => sessionStorage.getItem(name), key)
      ).resolves.toBeNull();
      // Simulates a tab that previously connected to an older server.
      await page.evaluate((name) => {
        sessionStorage.setItem(name, "legacy draft");
      }, key);
      await page.reload();
      await page.locator(FIELD).waitFor();
      await expect
        .poll(
          async () =>
            await page.evaluate((name) => sessionStorage.getItem(name), key)
        )
        .toBeNull();
      // The first change went with the page that asked for it.
      first.open();
      await edit(page, message);
      await expect(page.locator(EDITING).inputValue()).resolves.toBe(
        "Quem rega na sexta?"
      );
    }, 120_000);
  }
);
