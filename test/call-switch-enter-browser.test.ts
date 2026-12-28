// The keys on the buttons that turn the camera on and show the screen in a call, on the screens' own code and in a real
// browser (test/fixtures/call-switch-enter.tsx). The desktop app may answer them with a question outside the page, one of
// its buttons already chosen: "Don't allow" for the camera, and "Open settings" on a Mac that hides the screen. An Enter
// still down as it opens would answer it, so the page asks only as the key is let go. Playwright's Chromium when this
// machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { CallEnter } from "./fixtures/call-switch-enter";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    call?: CallEnter;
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

const visit = async (
  kind: string,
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
    const button = page.locator(".call-switch");
    await untilReady(page, "button of the call", async () => {
      await page.goto(`${FIXTURE_PAGE}?kind=${kind}`);
      await button.waitFor();
    });
    await check(page, button);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.context().close();
  }
};

// What the page asked of the call: a key has done all it does by the time the page answers this.
const asked = async (page: Page): Promise<boolean[] | undefined> =>
  await page.evaluate(() => window.call?.asked);
const lose = async (page: Page, lost: boolean): Promise<void> => {
  await page.evaluate((said) => {
    window.call?.lose(said);
  }, lost);
};

beforeAll(async () => {
  serve = await fixturePage(
    "test/fixtures/call-switch-enter.tsx",
    (code) =>
      `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await browser?.close();
});

const ASKING = ["camera", "screen"];
describe.skipIf(!browser).each(ASKING)("the %s button of a call", (kind) => {
  it("asks once for an Enter held down, and only as it is let go", async () => {
    await visit(kind, async (page, button) => {
      await button.focus();
      // The first is the press, and the others repeat it.
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await expect(asked(page)).resolves.toStrictEqual([]);
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true]);
    });
  });

  it("asks once for a short Enter, for Space, for a click and for what reads the page aloud", async () => {
    await visit(kind, async (page, button) => {
      await button.press("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true]);
      await button.press("Space");
      await expect(asked(page)).resolves.toStrictEqual([true, false]);
      await button.click();
      await expect(asked(page)).resolves.toStrictEqual([true, false, true]);
      // A screen reader presses it with no key at all.
      await button.evaluate((one: HTMLElement) => {
        one.click();
      });
      await expect(asked(page)).resolves.toHaveLength(4);
    });
  });

  // Without it, the browser refuses to bring up the choice of screen.
  it("still asks as something the person did", async () => {
    await visit(kind, async (page, button) => {
      await button.press("Enter");
      await expect(
        page.evaluate(() => window.call?.byThePerson)
      ).resolves.toStrictEqual([true]);
    });
  });

  it("asks for an Enter pressed with the Tab that came to it still down", async () => {
    await visit(kind, async (page) => {
      await page.locator("#before").focus();
      await page.keyboard.down("Tab");
      await page.keyboard.down("Enter");
      await page.keyboard.up("Tab");
      await expect(asked(page)).resolves.toStrictEqual([]);
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true]);
    });
  });

  it("asks nothing for the Enter that answered the question, or for one pressed elsewhere", async () => {
    await visit(kind, async (page, button) => {
      await page.locator("#before").focus();
      await page.keyboard.down("Enter");
      await button.focus();
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([]);
    });
  });

  it("asks nothing for an Enter that the keyboard left before it was let go", async () => {
    await visit(kind, async (page, button) => {
      await button.focus();
      await page.keyboard.down("Enter");
      await page.locator("#before").focus();
      await button.focus();
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([]);
    });
  });

  it("asks nothing when the call lost its line with the key down", async () => {
    await visit(kind, async (page, button) => {
      await button.focus();
      await page.keyboard.down("Enter");
      await lose(page, true);
      await page.locator(".call-switch:disabled").waitFor();
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([]);
    });
  });

  // A Mac never says that Enter was let go with Cmd down.
  it("leaves an Enter with Cmd down to the browser, once", async () => {
    await visit(kind, async (page, button) => {
      await button.focus();
      await page.evaluate(() => {
        window.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            window.call?.asked.push(!event.defaultPrevented);
          }
        });
      });
      await page.keyboard.down("Meta");
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.up("Meta");
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true, false]);
    });
  });
});

// The app asks nothing for it, and muting doesn't wait.
describe.skipIf(!browser)("the microphone button of a call", () => {
  it("mutes on the press, not as the key is let go", async () => {
    await visit("microphone", async (page, button) => {
      await button.press("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true]);
      await page.keyboard.down("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true, false]);
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toStrictEqual([true, false]);
    });
  });
});
