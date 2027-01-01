// The button that has an AI read a channel to propose changes to the wiki, as someone else takes away the role that shows
// it, in the app itself and in a real browser (test/fixtures/held-esc.ts): only there does a button that goes take the
// keyboard with it. What it asks and saves: test/channel-text-ui.test.tsx.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { HeldEsc } from "./fixtures/held-esc";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    heldEsc?: HeldEsc;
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
  expect: { poll: { timeout: 10_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});
setLang("en");

const FIELD = ".composer textarea";
const NOWHERE = "nowhere";
const PAGE = "the page";
const DRAFT = "Not yet";
const STATES = [
  { capture: "on", label: L("ui.wiki.disable") },
  { capture: "off", label: L("ui.wiki.enable") },
];
const [ON, OFF] = STATES.map(({ capture }) => capture);

let serve: Awaited<ReturnType<typeof fixturePage>>;

const button = (page: Page): Locator =>
  page.getByRole("button", {
    name: new RegExp(STATES.map(({ label }) => label).join("|"), "u"),
  });

// The channel, with something already written in its field.
const visit = async (
  capture: string | undefined,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    viewport: { height: 900, width: 1200 },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "button", async () => {
      await page.goto(`${FIXTURE_PAGE}?capture=${capture}#/c/sales`);
      await button(page).waitFor();
    });
    await page.locator(FIELD).fill(DRAFT);
    await page.evaluate(() => {
      window.heldEsc!.holds = "setWikiCapture";
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

const asking = (page: Page): Locator => page.getByRole("dialog");
// With a key before it, as whoever goes through the page with Tab.
const goTo = async (page: Page, what: Locator): Promise<void> => {
  await page.keyboard.press("Tab");
  await what.focus();
  await expect(
    what.evaluate((el) => el.matches(":focus-visible"))
  ).resolves.toBeTruthy();
};
// Someone else makes a member of who is here.
const demote = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.tells({
      people: [{ about: "", id: "raven", name: "Raven", role: "member" }],
      type: "people",
    });
  });
  await button(page).waitFor({ state: "detached" });
  await expect.poll(async () => await asking(page).count()).toBe(0);
  // For all there is to draw.
  await page.waitForTimeout(150);
};
const keyboardOn = async (page: Page): Promise<string> =>
  await page.evaluate(
    ([field, nowhere, main]) => {
      const on = document.activeElement;
      if (on === null || on === document.body) {
        return nowhere;
      }
      if (on.matches("main")) {
        return main;
      }
      return on.matches(field) ? field : on.outerHTML;
    },
    [FIELD, NOWHERE, PAGE] as const
  );
const changes = async (page: Page): Promise<number> =>
  await page.evaluate(() => window.heldEsc!.held.length);
// On the page Enter does nothing, and Tab goes on in the conversation. What was written is still there, and unsent.
const goesOnFromThePage = async (page: Page): Promise<void> => {
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await page.keyboard.press("Enter");
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await expect(page.locator(FIELD).inputValue()).resolves.toBe(DRAFT);
  await page.keyboard.press("Tab");
  await expect(
    page.evaluate(() => document.activeElement?.matches("main *"))
  ).resolves.toBeTruthy();
};

describe.skipIf(!browser)(
  "the keyboard, once whoever had it on the button of the wiki's proposals no longer manages",
  () => {
    beforeAll(async () => {
      serve = await fixturePage(
        "test/fixtures/held-esc.ts",
        (code) =>
          `<!doctype html><html lang="en"><head></head><body><div id="root"></div>${code}</body></html>`
      );
    });

    afterAll(async () => {
      await closeBrowser(browser);
    });

    it.each(STATES)(
      "goes on from the page with them $capture",
      async ({ capture }) => {
        await visit(capture, async (page) => {
          await goTo(page, button(page));
          await demote(page);
          await expect(
            page.getByText(L("ui.wiki.capture")).count()
          ).resolves.toBe(capture === ON ? 1 : 0);
          await goesOnFromThePage(page);
        });
      }
    );

    it("goes on from there while a change is saved", async () => {
      await visit(ON, async (page) => {
        await goTo(page, button(page));
        await page.keyboard.press("Enter");
        await expect.poll(async () => await changes(page)).toBe(1);
        await demote(page);
        await goesOnFromThePage(page);
      });
    });

    it("goes on from there as what was asked first closes, and nothing is saved", async () => {
      await visit(OFF, async (page) => {
        await goTo(page, button(page));
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await expect(
          asking(page).evaluate((el) => el.contains(document.activeElement))
        ).resolves.toBeTruthy();
        await demote(page);
        await goesOnFromThePage(page);
        await expect(changes(page)).resolves.toBe(0);
      });
    });

    it.each(STATES)(
      "stays in the field with them $capture",
      async ({ capture }) => {
        await visit(capture, async (page) => {
          await goTo(page, page.locator(FIELD));
          await demote(page);
          await expect(keyboardOn(page)).resolves.toBe(FIELD);
        });
      }
    );

    it("isn't brought to the page by the mouse, not even from what was asked", async () => {
      await visit(OFF, async (page) => {
        await button(page).click();
        await asking(page).waitFor();
        await demote(page);
        await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
        await expect(changes(page)).resolves.toBe(0);
      });
    });
  }
);
