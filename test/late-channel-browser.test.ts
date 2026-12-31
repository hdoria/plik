// A new channel's answer may come once its window is gone. It changes nothing of what the person is on by then: neither
// the page nor the window opened since. In the app itself (test/fixtures/held-esc.ts) and in a real browser: Playwright's
// Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { HeldEsc } from "./fixtures/held-esc";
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
  testTimeout: 60_000,
});

const MESSAGE = ".composer textarea";
const WINDOW = '[role="dialog"][aria-modal="true"]';
const NAME = `${WINDOW} input`;

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;

const open = async (search: string): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  await page.addInitScript(() => {
    // The shortcuts of the app with Ctrl, wherever this runs.
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
  });
  page.setDefaultTimeout(20_000);
  await serve(page.context());
  await untilReady(page, MESSAGE, async () => {
    await page.goto(`${FIXTURE_PAGE}${search}#/c/sales`);
    await page.locator(MESSAGE).first().waitFor();
  });
};
// Asks for the channel, and the core doesn't answer yet.
const create = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.holds = "createChannel";
  });
  await page.keyboard.press("Control+n");
  await page.locator(NAME).first().fill("harvest");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.heldEsc!.held.length === 1);
};
const answer = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.held[0]!();
  });
};
// What must stay is looked at only once the page had the time to do something with the answer.
const settle = async (): Promise<void> => {
  await page.waitForTimeout(400);
};
const leave = async (): Promise<void> => {
  await page.keyboard.press("Escape");
  await page.locator(WINDOW).waitFor({ state: "detached" });
};
const title = async (): Promise<string | null> =>
  await page.locator(WINDOW).getAttribute("aria-label");

describe.skipIf(!browser)("the answer to a new channel", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/held-esc.ts",
      (code) =>
        `<!doctype html><html><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("opens the channel and who is in it, with its window still there", async () => {
    await open("?sqlite&harvest");
    await create();
    await answer();
    await expect.poll(title).toContain("#harvest");
    expect(page.url()).toContain("#/c/harvest");
  });

  it("opens them also when that window was asked for again meanwhile", async () => {
    await open("?sqlite&harvest");
    await create();
    await page.keyboard.press("Control+n");
    await answer();
    await expect.poll(title).toContain("#harvest");
  });

  // The second page has no window of agents: the answer only closed the one that was open.
  it.each(["?sqlite", ""])(
    "leaves alone the window opened since (%s)",
    async (search) => {
      await open(search);
      await create();
      await leave();
      await page.keyboard.press("Control+/");
      await page.locator(WINDOW).waitFor();
      await expect(title()).resolves.toBe("Keyboard shortcuts");
      await answer();
      await settle();
      await expect(title()).resolves.toBe("Keyboard shortcuts");
      expect(page.url()).toContain("#/c/sales");
    }
  );

  it("leaves alone the window of one more channel, with the name typed in it", async () => {
    await open("");
    await create();
    await leave();
    await page.keyboard.press("Control+n");
    await page.locator(NAME).first().fill("suppliers");
    await answer();
    await settle();
    await expect(title()).resolves.toBe("New channel");
    await expect(page.locator(NAME).first().inputValue()).resolves.toBe(
      "suppliers"
    );
  });

  it("leaves the person where they are once its window was closed", async () => {
    await open("?sqlite&harvest");
    await create();
    await leave();
    await page.locator(MESSAGE).fill("On my way");
    await answer();
    await settle();
    await expect(page.locator(WINDOW).count()).resolves.toBe(0);
    expect(page.url()).toContain("#/c/sales");
    await expect(page.locator(MESSAGE).inputValue()).resolves.toBe("On my way");
  });
});
