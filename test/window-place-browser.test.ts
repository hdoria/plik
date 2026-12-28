// A window of the app that takes the place of another, by its shortcut: it starts with nothing of the one before, has the
// keyboard, and gives it back to where it was before the first. In the app itself and in a real browser, since only there
// does what has the keyboard lose it as it leaves the page. The page is the whole app (test/fixtures/held-esc.ts).
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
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

const FIXTURE = "test/fixtures/held-esc.ts";
const INSIDE = "test/fixtures/window-in-window.tsx";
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

const MESSAGE = ".composer textarea";
// Of the conversation: it opens the channel's settings.
const NAME = ".topbar__name";
const WINDOW = '[role="dialog"][aria-modal="true"]';
const FIELDS = `${WINDOW} input`;
const SEARCH = ".search";

let serve: Awaited<ReturnType<typeof fixturePage>>;
let serveInside: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let errors: string[] = [];

const newPage = async (): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(60_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
};
// The app in a conversation, with the keyboard in its message.
const open = async (): Promise<void> => {
  await newPage();
  await page.addInitScript(() => {
    // The shortcuts of the app with Ctrl, wherever this runs.
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
  });
  await serve(page.context());
  await untilReady(page, MESSAGE, async () => {
    await page.goto(`${FIXTURE_PAGE}#/c/sales`);
    await page.locator(MESSAGE).first().waitFor();
  });
  await page.locator(MESSAGE).focus();
};

// The name of each window open, the search too.
const windows = async (): Promise<(string | null)[]> =>
  await page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)].map((one) =>
        one.getAttribute("aria-label")
      ),
    `${WINDOW}, ${SEARCH}`
  );
const typed = async (): Promise<string[]> =>
  await page
    .locator(FIELDS)
    .evaluateAll((all) =>
      all.map((one) => (one instanceof HTMLInputElement ? one.value : ""))
    );
// What has the keyboard, once whatever a key sets off is done.
const hasFocus = async (what: string): Promise<boolean> => {
  await page.waitForTimeout(200);
  return await page.evaluate(
    (selector) => document.activeElement?.matches(selector) ?? false,
    what
  );
};
const opens = async (name: string, how: () => Promise<void>): Promise<void> => {
  await how();
  await expect.poll(windows).toStrictEqual([name]);
};
const press = (keys: string) => async (): Promise<void> => {
  await page.keyboard.press(keys);
};

const SETTINGS = async (): Promise<void> => {
  await opens("#sales settings", async () => {
    await page.locator(NAME).click();
  });
};
const CHANNEL = async (): Promise<void> => {
  await opens("New channel", press("Control+n"));
};
const KEYS = async (): Promise<void> => {
  await opens("Keyboard shortcuts", press("Control+/"));
};
const GO_TO = async (): Promise<void> => {
  await opens("Go to", press("Control+k"));
};

const pageOf = (code: string): string =>
  `<!doctype html><html><head></head><body><div id="root"></div>${code}</body></html>`;

beforeAll(async () => {
  serve = await fixturePage(FIXTURE, pageOf, true);
  serveInside = await fixturePage(INSIDE, pageOf, true);
});

afterEach(async () => {
  await page.close();
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser)("a window in the place of another", () => {
  it("is a new channel with nothing of what was typed in the settings of one", async () => {
    await open();
    await SETTINGS();
    const fields = page.locator(FIELDS);
    await expect(typed()).resolves.toStrictEqual(["sales", "", ""]);
    await fields.nth(0).fill("harvest");
    await fields.nth(1).fill("Autumn");
    await fields.nth(2).fill("What is ripe");
    await CHANNEL();
    await expect(typed()).resolves.toStrictEqual(["", "", ""]);
  });

  it.each([
    { back: MESSAGE, before: [], what: "no other" },
    { back: MESSAGE, before: [KEYS], what: "the shortcuts" },
    { back: MESSAGE, before: [GO_TO], what: "the search" },
    { back: NAME, before: [SETTINGS], what: "the settings of a channel" },
    { back: MESSAGE, before: [GO_TO, KEYS], what: "the search and shortcuts" },
    { back: MESSAGE, before: [KEYS, GO_TO], what: "the shortcuts and search" },
    { back: NAME, before: [SETTINGS, KEYS], what: "settings and shortcuts" },
    {
      back: MESSAGE,
      before: [CHANNEL, KEYS],
      what: "itself and the shortcuts",
    },
  ])(
    "is a new channel with the keyboard in its name, after $what, and gives it back",
    async ({ back, before }) => {
      await open();
      for (const opened of before) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await opened();
      }
      await CHANNEL();
      await expect(hasFocus(FIELDS)).resolves.toBeTruthy();
      await page.keyboard.type("seeds");
      // Asked for again, it is the same one.
      await CHANNEL();
      await expect(hasFocus(FIELDS)).resolves.toBeTruthy();
      await expect(typed()).resolves.toStrictEqual(["seeds", "", ""]);
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
      await expect(hasFocus(back)).resolves.toBeTruthy();
    }
  );

  it.each([
    { back: MESSAGE, before: KEYS, last: GO_TO, what: "search, the shortcuts" },
    { back: NAME, before: SETTINGS, last: GO_TO, what: "search, settings" },
    { back: MESSAGE, before: CHANNEL, last: GO_TO, what: "search, a channel" },
    { back: MESSAGE, before: GO_TO, last: KEYS, what: "shortcuts, the search" },
    { back: NAME, before: SETTINGS, last: KEYS, what: "shortcuts, settings" },
    {
      back: MESSAGE,
      before: CHANNEL,
      last: KEYS,
      what: "shortcuts, a channel",
    },
  ])(
    "has the keyboard and gives it back: the $what before",
    async ({ back, before, last }) => {
      await open();
      await before();
      await last();
      await expect(
        hasFocus(last === GO_TO ? `${SEARCH} input` : `${WINDOW} *`)
      ).resolves.toBeTruthy();
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
      await expect(hasFocus(back)).resolves.toBeTruthy();
    }
  );

  it("gets the keyboard back in its name from a question over it", async () => {
    await open();
    await KEYS();
    await CHANNEL();
    await page.locator(".channel-row").dispatchEvent("contextmenu");
    await page.getByText("Delete channel").dispatchEvent("click");
    await expect.poll(windows).toStrictEqual(["New channel", "Delete #sales?"]);
    await page.keyboard.press("Escape");
    await expect.poll(windows).toStrictEqual(["New channel"]);
    await expect(hasFocus(FIELDS)).resolves.toBeTruthy();
    await page.keyboard.press("Escape");
    await expect.poll(windows).toStrictEqual([]);
    await expect(hasFocus(MESSAGE)).resolves.toBeTruthy();
  });

  it("stays, with what is typed, when the one before is answered late", async () => {
    await open();
    await page.evaluate(() => {
      window.heldEsc!.holds = "renameChannel";
    });
    await SETTINGS();
    await page.locator(FIELDS).first().fill("harvest");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.heldEsc?.held.length === 1);
    await CHANNEL();
    await page.keyboard.type("seeds");
    await page.evaluate(() => {
      window.heldEsc!.held[0]!();
    });
    await page.waitForTimeout(400);
    await expect(windows()).resolves.toStrictEqual(["New channel"]);
    await expect(typed()).resolves.toStrictEqual(["seeds", "", ""]);
  });
});

describe.skipIf(!browser)("a window opened from inside another", () => {
  it("gives the keyboard back to what opened it, also after a click on its words", async () => {
    await newPage();
    await serveInside(page.context());
    await page.goto(FIXTURE_PAGE);
    await page.locator("#access").click();
    await expect.poll(windows).toStrictEqual(["Team", "Access"]);
    await page.locator("#words").click();
    await expect(hasFocus('[tabindex="-1"]')).resolves.toBeTruthy();
    await page.keyboard.press("Escape");
    await expect.poll(windows).toStrictEqual(["Team"]);
    await expect(hasFocus("#access")).resolves.toBeTruthy();
  });
});
