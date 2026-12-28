// The keys on the buttons that restart the desktop app into its new version, on the screens' own code and in a real
// browser (test/fixtures/restart-enter.tsx). The app answers with a question outside the page, "Restart now" already chosen,
// so an Enter still down as it opens would answer it: the page asks only as the key is let go. Playwright's Chromium when
// this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { UpdateState } from "../src/shared/types";
import type { RestartEnter } from "./fixtures/restart-enter";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    restart?: RestartEnter;
  }
}

const READY: UpdateState = {
  next: "2.0.0",
  status: "ready",
  version: "1.0.0",
};
const FIXTURE = "test/fixtures/restart-enter.tsx";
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

const visit = async (
  place: string,
  check: (page: Page, restart: Locator) => Promise<void>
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
    const restart = page.getByRole("button", { name: /^Restart/u });
    await untilReady(page, "button to restart", async () => {
      await page.goto(`${FIXTURE_PAGE}?at=${place}`);
      await restart.waitFor();
    });
    await check(page, restart);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.context().close();
  }
};

// How many times the page asked the app to restart: a key has done all it does by the time the page answers this.
const asked = async (page: Page): Promise<number | undefined> =>
  await page.evaluate(() => window.restart?.asked);
const tell = async (page: Page, state: UpdateState): Promise<void> => {
  await page.evaluate((said) => {
    window.restart?.tell(said);
  }, state);
};

describe.skipIf(!browser)("the button that restarts the desktop app", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  describe.each(["note", "settings", "leve-card", "leve-settings"])(
    "in %s",
    (place) => {
      it("asks once for an Enter held down, and only as it is let go", async () => {
        await visit(place, async (page, restart) => {
          await restart.focus();
          // The first is the press, and the others repeat it.
          await page.keyboard.down("Enter");
          await page.keyboard.down("Enter");
          await page.keyboard.down("Enter");
          await expect(asked(page)).resolves.toBe(0);
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(1);
        });
      });

      it("asks once for a short Enter, for Space, for a click and for what reads the page aloud", async () => {
        await visit(place, async (page, restart) => {
          await restart.press("Enter");
          await expect(asked(page)).resolves.toBe(1);
          await restart.press("Space");
          await expect(asked(page)).resolves.toBe(2);
          await restart.click();
          await expect(asked(page)).resolves.toBe(3);
          // A screen reader presses it with no key at all.
          await restart.evaluate((button: HTMLElement) => {
            button.click();
          });
          await expect(asked(page)).resolves.toBe(4);
        });
      });

      it("asks for an Enter pressed with the Tab that came to it still down", async () => {
        await visit(place, async (page, restart) => {
          await restart.focus();
          await page.keyboard.press("Shift+Tab");
          await page.keyboard.down("Tab");
          await page.keyboard.down("Enter");
          await page.keyboard.up("Tab");
          await expect(asked(page)).resolves.toBe(0);
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(1);
        });
      });

      it("asks nothing more for the Enter that answered the question", async () => {
        await visit(place, async (page, restart) => {
          await restart.press("Enter");
          await expect(asked(page)).resolves.toBe(1);
          // It went down on the question, which closed: only its end comes to the page.
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(1);
        });
      });

      it("asks nothing for an Enter pressed elsewhere", async () => {
        await visit(place, async (page, restart) => {
          await page.locator("#before").focus();
          await page.keyboard.down("Enter");
          await restart.focus();
          await page.keyboard.down("Enter");
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(0);
        });
      });

      it("asks nothing for an Enter that the keyboard left before it was let go", async () => {
        await visit(place, async (page, restart) => {
          await restart.focus();
          await page.keyboard.down("Enter");
          await page.locator("#before").focus();
          await restart.focus();
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(0);
        });
      });

      it("asks once though a newer version comes with the key down", async () => {
        await visit(place, async (page, restart) => {
          await restart.focus();
          await page.keyboard.down("Enter");
          await tell(page, { ...READY, next: "2.1.0" });
          await page.getByText("2.1.0").first().waitFor();
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(1);
        });
      });

      it("asks nothing when there was no version for a moment with the key down", async () => {
        await visit(place, async (page, restart) => {
          await restart.focus();
          await page.keyboard.down("Enter");
          await tell(page, { status: "latest", version: "1.0.0" });
          await restart.waitFor({ state: "detached" });
          await tell(page, READY);
          await restart.focus();
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toBe(0);
        });
      });
    }
  );
});
