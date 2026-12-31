// The team's history, read far down as the team changes, in a real browser: only there does a page scroll, and go back
// up once what is on it gets shorter. On the page's own code (test/fixtures/people-rows.tsx). What leaves the page
// meanwhile, and how long its place is kept: test/team-history-keeps-what-was-chosen-ui.test.tsx. Playwright's Chromium
// when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ACTIVITY_PAGE_SIZE } from "../src/shared/administration";
import type { Rows } from "./fixtures/people-rows";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    rows?: Rows;
  }
}

const launch = async (): Promise<Browser | undefined> => {
  try {
    return await chromium.launch(
      existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }
    );
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({
  // A busy machine takes its time to load the page and lay it out; a check that passes ends at once.
  expect: { poll: { timeout: 15_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

const WIDE: BrowserContextOptions = { viewport: { height: 800, width: 1280 } };
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 760, width: 390 },
};
const entries = (page: Page): Locator =>
  page.locator('.activity-list [role="listitem"]');
const thereAre = async (page: Page, pages: number): Promise<void> => {
  await expect
    .poll(async () => await entries(page).count())
    .toBe(pages * ACTIVITY_PAGE_SIZE);
};
// The entry being read, on the third page.
const READ = 2 * ACTIVITY_PAGE_SIZE + 20;
const reading = async (
  page: Page
): Promise<{ onScreen: number; scrolled: number }> => ({
  onScreen: await entries(page)
    .nth(READ)
    .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
  scrolled: await page
    .locator(".page__scroll")
    .evaluate((el) => Math.round(el.scrollTop)),
});

describe.skipIf(!browser)("the team's history, read far down", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/people-rows.tsx",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { how: "at once", lost: 0, options: WIDE, where: "a computer" },
    { how: "after a lost answer", lost: 1, options: WIDE, where: "a computer" },
    { how: "after a lost answer", lost: 1, options: PHONE, where: "a phone" },
  ])(
    "is where it was once the server says who reads it, $how, on $where",
    async ({ lost, options }) => {
      const context = await browser?.newContext(options);
      const page = await context?.newPage();
      if (!page) {
        throw new Error("There is no browser");
      }
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await serve(page.context());
        await untilReady(page, "activity", async () => {
          await page.goto(`${FIXTURE_PAGE}?lang=pt&history`);
          await entries(page).first().waitFor();
        });
        // A font that comes later gives the rows another height.
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const older = page.getByRole("button", {
          exact: true,
          name: "Mais antigos",
        });
        await older.click();
        await thereAre(page, 2);
        await older.click();
        await thereAre(page, 3);
        await entries(page)
          .nth(READ)
          .evaluate((el) => {
            el.scrollIntoView({ behavior: "instant", block: "center" });
          });
        // The entries rise as they come, and a browser can't hold on to what moves. Whoever is reading them saw that end.
        await page.locator(".activity-list").evaluate(async (list) => {
          await Promise.all(
            list
              .getAnimations({ subtree: true })
              .map(async (rise) => await rise.finished)
          );
        });
        const before = await reading(page);
        expect(before.scrolled).toBeGreaterThan(3000);

        await page.evaluate((times) => {
          // The list that comes back is another one.
          const list = document.querySelector<HTMLElement>(".activity-list");
          if (list) {
            list.dataset.before = "";
          }
          window.rows?.changeTeam(times);
        }, lost);
        await page.locator(".activity-list:not([data-before])").waitFor();
        await thereAre(page, 3);
        await expect(page.getByRole("alert").count()).resolves.toBe(0);
        // The browser makes up for what left the page above only as it draws the next frame.
        await expect
          .poll(async () => await reading(page))
          .toStrictEqual(before);
        expect(errors).toStrictEqual([]);
      } finally {
        await context?.close();
      }
    }
  );
});
