// The keys on the buttons that open the window before a call, on the screens' own code and in a real browser
// (test/fixtures/call-open-enter.tsx). With the camera left on, that window asks for it as it opens, and the desktop app may
// answer with a question outside the page, "Don't allow" already chosen: an Enter still down would answer it, so the window
// opens only as the key is let go. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with
// neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { CallOpenEnter } from "./fixtures/call-open-enter";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    opening?: CallOpenEnter;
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
vi.setConfig({ hookTimeout: 120_000, testTimeout: 60_000 });

let serve: Awaited<ReturnType<typeof fixturePage>>;

// How many times the window opened and asked for the camera, and whether it is open now: a key has done all it does by the
// time the page answers this.
const opened = async (
  page: Page
): Promise<{ asked: number | undefined; open: number }> => ({
  asked: await page.evaluate(() => window.opening?.asked),
  open: await page.getByRole("dialog").count(),
});

const visit = async (
  name: string,
  query: string,
  check: (page: Page, button: Locator) => Promise<void>
): Promise<void> => {
  const page = await browser?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    // Not the one inside the window, which has the same name on the card.
    const button = page.locator(".topbar__call, .call-card button");
    await untilReady(page, `button ${name}`, async () => {
      await page.goto(`${FIXTURE_PAGE}${query}`);
      await button.waitFor();
    });
    await expect(button.textContent()).resolves.toContain(name);
    await check(page, button);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.context().close();
  }
};

beforeAll(async () => {
  serve = await fixturePage(
    "test/fixtures/call-open-enter.tsx",
    (code) =>
      `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser).each([
  ["Meet", ""],
  ["Join", "?card"],
])("the button %s, which opens the window before a call", (name, query) => {
  it("opens it once for an Enter held down, and only as it is let go", async () => {
    await visit(name, query, async (page, button) => {
      await button.focus();
      // The first is the press, and the others repeat it.
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await expect(opened(page)).resolves.toStrictEqual({ asked: 0, open: 0 });
      await page.keyboard.up("Enter");
      await expect(opened(page)).resolves.toStrictEqual({ asked: 1, open: 1 });
    });
  });

  it("opens it once for a short Enter, for Space, for a click and for what reads the page aloud", async () => {
    await visit(name, query, async (page, button) => {
      const presses = [
        async () => {
          await button.press("Enter");
        },
        async () => {
          await button.press("Space");
        },
        async () => {
          await button.click();
        },
        // A screen reader presses it with no key at all.
        async () => {
          await button.evaluate((one: HTMLElement) => {
            one.click();
          });
        },
      ];
      for (const [before, press] of presses.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one press after the other
        await press();
        // oxlint-disable-next-line no-await-in-loop -- the same
        await expect(opened(page)).resolves.toStrictEqual({
          asked: before + 1,
          open: 1,
        });
        // oxlint-disable-next-line no-await-in-loop -- the same
        await page.keyboard.press("Escape");
        // oxlint-disable-next-line no-await-in-loop -- the same
        await page.getByRole("dialog").waitFor({ state: "detached" });
      }
    });
  });

  it("takes the next Enter in the window, and doesn't open it again for the one that closes it", async () => {
    await visit(name, query, async (page, button) => {
      await button.press("Enter");
      await page.getByRole("dialog").waitFor();
      // The keyboard is on the button that closes the window.
      await page.keyboard.down("Enter");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await expect(
        button.evaluate((one) => one === document.activeElement)
      ).resolves.toBeTruthy();
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await expect(opened(page)).resolves.toStrictEqual({ asked: 1, open: 0 });
      await button.press("Enter");
      await expect(opened(page)).resolves.toStrictEqual({ asked: 2, open: 1 });
    });
  });
});
