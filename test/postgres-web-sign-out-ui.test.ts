// Signing out from my picture's menu in Chromium, on the built server (out/):
// the page ends at the way in with nothing unsent left in the tab, its key opens
// nothing any more, and the person's other device goes on. From the keyboard,
// with a finger at 390 px, and with the request or its answer lost on the way.
// Needs `npm run build`, Chromium and Docker: runs only with POSTGRES_PROOF=1.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type {
  Browser,
  BrowserContextOptions,
  Locator,
  Page,
  Route,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { TAB_TEXTS } from "../src/shared/tab-texts";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { skipFirstSetup } from "./helpers/first-setup";
import { errorsByCase } from "./helpers/page-errors";

const FIELD = ".composer__field textarea";
const COMPUTER = { viewport: { height: 860, width: 1280 } };
const PHONE = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 780, width: 390 },
};
// Where the pictures go, when asked; nothing is written otherwise.
const SHOTS = process.env.SIGN_OUT_SHOTS ?? "";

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

const face = (page: Page): Locator => page.locator(".rail__me");
const menu = (page: Page): Locator => page.getByRole("menu");
const item = (page: Page, name: string): Locator =>
  page.getByRole("menuitem", { exact: true, name });
const asked = (page: Page): Locator =>
  page.getByRole("dialog", { name: "Sair da conta?" });
const answer = (page: Page, name: string): Locator =>
  asked(page).getByRole("button", { exact: true, name });
// The page the server gives to a browser nobody is signed in on. The one that says
// this device was signed out has a title and no rail either, and is not it.
const wayIn = async (page: Page): Promise<void> => {
  await page.locator(".rail").waitFor({ state: "detached" });
  await page.locator("#root").waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Entrar no" }).waitFor();
};
const keyOf = async (page: Page): Promise<string> => {
  const cookies = await page.context().cookies();
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
};
const inside = async (page: Page, at: Locator): Promise<boolean> => {
  const box = await at.boundingBox();
  const { height = 0, width = 0 } = page.viewportSize() ?? {};
  return (
    box !== null &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= width &&
    box.y + box.height <= height
  );
};

describe.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "signing out from my picture on PostgreSQL",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    const errors = errorsByCase();

    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Fictícia");
      await server.start({});
      browser = await chromium.launch({ headless: true });
    }, 300_000);

    afterEach(() => {
      errors.check();
    });

    afterAll(async () => {
      await browser?.close();
      await server?.clean();
    }, 120_000);

    // Another device of the same person, each with a key of its own. What it asks
    // for passes by `onItsWay`, when given, from before its page opens until it
    // closes: an interceptor put in place in the middle of a case may miss the
    // very next request.
    const device = async (
      options: BrowserContextOptions,
      onItsWay?: (route: Route) => Promise<void>
    ): Promise<Page> => {
      const context = await browser.newContext({ locale: "pt-BR", ...options });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      errors.watch(page);
      if (onItsWay !== undefined) {
        await page.route("**/rpc?*", onItsWay);
      }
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
      return page;
    };
    const opens = async (cookie: string): Promise<number[]> => {
      const { origin } = new URL(server.url);
      const answers = await Promise.all(
        ["/session", "/events", "/tucano-web.js", "/"].map(async (at) => {
          const { body, status } = await fetch(server.url + at, {
            headers: { cookie, origin },
            signal: AbortSignal.timeout(20_000),
          });
          await body?.cancel();
          return status;
        })
      );
      return answers;
    };

    it("ends this device alone, at the way in", async () => {
      const computer = await device(COMPUTER);
      const phone = await device(PHONE);
      const key = await keyOf(computer);
      const removals: string[] = [];
      computer.on("request", (r) => {
        if (r.postData()?.includes('"removeDevice"') === true) {
          removals.push(r.url());
        }
      });
      await computer.locator(FIELD).fill("Rascunho que ninguém recebeu");

      await face(computer).focus();
      await computer.keyboard.press("Enter");
      await expect(menu(computer).textContent()).resolves.toContain(
        `Ana FictíciaPomar${new URL(server.url).host}`
      );
      const active = async (): Promise<string> =>
        await computer.evaluate(
          () => document.activeElement?.textContent ?? ""
        );
      await expect(active()).resolves.toBe("Seu perfil");
      await computer.keyboard.press("ArrowDown");
      await expect(active()).resolves.toBe("Sair");
      await expect(inside(computer, menu(computer))).resolves.toBeTruthy();
      await shoot(computer, "computer-menu");
      await computer.keyboard.press("Escape");
      await menu(computer).waitFor({ state: "detached" });
      await expect(
        face(computer).evaluate((el) => el === document.activeElement)
      ).resolves.toBeTruthy();

      // Another click on the picture closes what the first opened.
      await face(computer).click();
      await menu(computer).waitFor();
      await face(computer).click();
      await menu(computer).waitFor({ state: "detached" });

      await computer.keyboard.press("Space");
      await item(computer, "Sair").click();
      await asked(computer).waitFor();
      await shoot(computer, "computer-question");
      await answer(computer, "Cancelar").click();
      await asked(computer).waitFor({ state: "detached" });
      expect(removals).toStrictEqual([]);
      await expect(opens(key)).resolves.toStrictEqual([200, 200, 200, 200]);

      await face(computer).click();
      await item(computer, "Sair").click();
      await answer(computer, "Sair").dblclick();
      await wayIn(computer);
      await shoot(computer, "computer-way-in");
      expect(removals).toHaveLength(1);
      const kept = await computer.evaluate(() => Object.keys(sessionStorage));
      expect(
        kept.filter((k) => Object.values<string>(TAB_TEXTS).includes(k))
      ).toStrictEqual([]);
      await expect(opens(key)).resolves.toStrictEqual([401, 401, 401, 401]);

      // The other device never left: its page answers, and so does a new one.
      await expect(opens(await keyOf(phone))).resolves.toStrictEqual([
        200, 200, 200, 200,
      ]);
      await phone.locator(FIELD).fill("Continuo aqui");
      await phone.locator(".composer__send").tap();
      const sent = phone.locator(".msg").getByText("Continuo aqui");
      await sent.waitFor();
      await reloadToPrepare(phone);
      await sent.waitFor();
      await computer.context().close();
      await phone.context().close();
    }, 180_000);

    it("says so when the request is lost, at 390 px, and tries again", async () => {
      type Loss = "lose the answer" | "lose the request";
      let how: Loss = "lose the request";
      const lost: Loss[] = [];
      const phone = await device(PHONE, async (route) => {
        if (route.request().postData()?.includes('"removeDevice"') !== true) {
          await route.continue();
          return;
        }
        lost.push(how);
        if (how === "lose the answer") {
          await route.fetch();
        }
        await route.abort();
      });
      const key = await keyOf(phone);
      await phone.locator(".mobile-nav").tap();
      await face(phone).tap();
      await menu(phone).waitFor();
      await shoot(phone, "phone-menu");
      await expect(inside(phone, menu(phone))).resolves.toBeTruthy();
      await item(phone, "Sair").tap();
      await asked(phone).waitFor();
      await expect(inside(phone, asked(phone))).resolves.toBeTruthy();
      await shoot(phone, "phone-question");

      await answer(phone, "Sair").tap();
      await phone.getByText("O servidor não confirmou a saída").waitFor();
      await shoot(phone, "phone-not-confirmed");
      await expect(phone.locator(".rail").count()).resolves.toBe(1);
      await expect(opens(key)).resolves.toStrictEqual([200, 200, 200, 200]);

      how = "lose the answer";
      if (!(await face(phone).isVisible())) {
        await phone.locator(".mobile-nav").tap();
      }
      await face(phone).tap();
      await item(phone, "Sair").tap();
      await answer(phone, "Sair").tap();
      // Out, and the page finds out by itself.
      await wayIn(phone);
      await shoot(phone, "phone-way-in");
      await expect(opens(key)).resolves.toStrictEqual([401, 401, 401, 401]);
      // It would end here too with an answer that was never lost.
      expect(lost).toStrictEqual(["lose the request", "lose the answer"]);
      await phone.context().close();
    }, 180_000);
  }
);
