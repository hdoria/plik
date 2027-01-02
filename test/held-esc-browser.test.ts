// Esc held down a little longer than a press, in the app itself and in a real browser: only there does the key go on
// to what is behind once something closed. It closes one thing, and a new one closes the next. The page is the whole
// app (test/fixtures/held-esc.ts), so what hears the key first is what does in the product. Playwright's Chromium when
// this machine has it, otherwise the Chrome installed; with neither, skipped, and test/held-esc.test.ts has the rule.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";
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

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let keys: CDPSession;
let errors: string[] = [];

// The app on this screen, and the element that says it is there.
const open = async (
  screen: string,
  there: string,
  search = ""
): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(60_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  keys = await page.context().newCDPSession(page);
  await serve(page.context());
  await untilReady(page, there, async () => {
    await page.goto(`${FIXTURE_PAGE}${search}#/${screen}`);
    await page.locator(there).first().waitFor();
  });
};

// What must still be there is looked at only once a window that closes, which is on the page for a moment more, would be
// gone.
const settle = async (): Promise<void> => {
  await page.waitForTimeout(400);
};
// Esc as a keyboard sends it: once as it goes down, and again and again while it is held.
const goDown = async (): Promise<void> => {
  await page.keyboard.down("Escape");
};
const holdOn = async (): Promise<void> => {
  for (let times = 0; times < 4; times += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.keyboard.down("Escape");
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.waitForTimeout(40);
  }
  await settle();
};
const letGo = async (): Promise<void> => {
  await page.keyboard.up("Escape");
};
// Pressed again, where the page never knew that it was let go: that was in another program.
const goDownAgain = async (windowsVirtualKeyCode = 27): Promise<void> => {
  await keys.send("Input.dispatchKeyEvent", {
    code: "Escape",
    key: "Escape",
    type: "rawKeyDown",
    windowsVirtualKeyCode,
  });
};
// What is being composed in the field that has the focus: an accent waiting for its letter.
const compose = async (text: string): Promise<void> => {
  await keys.send("Input.imeSetComposition", {
    selectionEnd: text.length,
    selectionStart: text.length,
    text,
  });
};

// That only gives up on an accent, and is held down a little longer.
const giveUp = async (): Promise<void> => {
  await compose("´");
  await goDown();
  await compose("");
  await holdOn();
  await letGo();
};

// How many times what is behind everything heard it.
const heard = async (): Promise<number | undefined> =>
  await page.evaluate(() => window.heldEsc?.heard);
const isThere = async (what: string): Promise<boolean> =>
  await page.locator(what).isVisible();
const isGone = async (what: string): Promise<void> => {
  await expect.poll(async () => await isThere(what)).toBeFalsy();
};

const QUESTION = '[role="dialog"][aria-modal="true"]';
const PANEL = ".wk-panel";
const WIDE = ".wk-panel.is-wide";
const AGENT = ".org-side";
const LIST = ".select__menu";
const SEARCH = ".wk-palette";
const MENU = '[role="menu"]';
const TO_DO = ".bd-side";
// A page of the wiki over the whole map, and the question before it goes.
const read = async (): Promise<void> => {
  await open("wiki/page/Prices", ".wk-page");
  await page.locator(PANEL).getByTitle("Expand").click();
  await page.locator(WIDE).waitFor();
};
const ask = async (): Promise<void> => {
  await page.locator(".wk-page__tools").getByTitle("Delete").click();
  await page.locator(QUESTION).waitFor();
};

describe.skipIf(!browser)("an Esc held down", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><body><div id="root"></div>${code}</body></html>`
    );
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

  describe("over a page of the wiki, in the whole width", () => {
    it("closes the question asked over it, then one thing each time", async () => {
      await read();
      await ask();
      await goDown();
      await isGone(QUESTION);
      await holdOn();
      await expect(isThere(WIDE)).resolves.toBeTruthy();
      await expect(heard()).resolves.toBe(0);
      await letGo();
      await goDown();
      await isGone(WIDE);
      await holdOn();
      await expect(isThere(PANEL)).resolves.toBeTruthy();
      await letGo();
      await goDown();
      await isGone(PANEL);
      await expect(heard()).resolves.toBe(2);
    });

    it("is another one when it was let go in another program", async () => {
      await read();
      await ask();
      await goDown();
      await holdOn();
      await goDownAgain();
      await isGone(WIDE);
      await holdOn();
      await expect(isThere(PANEL)).resolves.toBeTruthy();
      await goDownAgain();
      await isGone(PANEL);
    });

    it("answers no question that opened with it down, nor closes the page once a click did", async () => {
      await read();
      await goDown();
      await isGone(WIDE);
      await ask();
      await holdOn();
      await expect(isThere(QUESTION)).resolves.toBeTruthy();
      await page.locator(QUESTION).getByText("Cancel").click();
      await settle();
      await holdOn();
      await expect(isThere(PANEL)).resolves.toBeTruthy();
      await letGo();
      await goDown();
      await isGone(PANEL);
    });

    it("closes the search over it alone, and not with the one that gives up on an accent", async () => {
      await read();
      await page.keyboard.press("/");
      await page.locator(`${SEARCH} input`).waitFor();
      await compose("´");
      await goDownAgain();
      await settle();
      await expect(isThere(SEARCH)).resolves.toBeTruthy();
      await compose("");
      await letGo();
      await goDown();
      await isGone(SEARCH);
      await holdOn();
      await expect(isThere(WIDE)).resolves.toBeTruthy();
    });
  });

  it("leaves a search as it is when it only gives up on an accent", async () => {
    await open("settings", ".settings-search", "?sqlite");
    const search = page.locator(".settings-search input");
    await search.fill("caf");
    await compose("´");
    await goDown();
    await compose("");
    await holdOn();
    await expect(search.inputValue()).resolves.toBe("caf");
    await letGo();
    await goDown();
    await expect.poll(async () => await search.inputValue()).toBe("");
  });

  describe("on the board, when it only gives up on an accent", () => {
    it("leaves the search as it is", async () => {
      await open("board", ".bd-field");
      const search = page.locator(".bd-field input");
      await search.fill("caf");
      await giveUp();
      await expect(search.inputValue()).resolves.toBe("caf");
      await page.locator(".bd-field input:focus").waitFor();
      await goDown();
      await expect.poll(async () => await search.inputValue()).toBe("");
    });

    it("leaves the person in the new to-do", async () => {
      await open("board", ".bd-add");
      const field = page.locator(".bd-add input");
      await field.fill("caf");
      await giveUp();
      await page.locator(".bd-add input:focus").waitFor();
      await expect(field.inputValue()).resolves.toBe("caf");
      await goDown();
      await isGone(".bd-add input:focus");
      await expect(field.inputValue()).resolves.toBe("caf");
    });

    it("leaves the to-do open", async () => {
      await open("board", '[data-card="t:water"]');
      await page.locator('[data-card="t:water"] .bd-c-title').click();
      const title = page.locator(`${TO_DO} .title-in`);
      await title.fill("caf");
      await giveUp();
      await expect(title.inputValue()).resolves.toBe("caf");
      await page.locator(`${TO_DO} .title-in:focus`).waitFor();
      await goDown();
      await isGone(TO_DO);
    });
  });

  it("closes a menu over a search, which stays as it is, and not with the one that gives up on an accent", async () => {
    await open("settings", ".settings-search", "?sqlite");
    const search = page.locator(".settings-search input");
    await search.fill("caf");
    await page.locator(".channel-row").click({ button: "right" });
    await page.locator(MENU).waitFor();
    await search.focus();
    await compose("´");
    await goDown();
    await compose("");
    await holdOn();
    await expect(isThere(MENU)).resolves.toBeTruthy();
    await expect(search.inputValue()).resolves.toBe("caf");
    await letGo();
    await goDown();
    await isGone(MENU);
    await holdOn();
    await expect(search.inputValue()).resolves.toBe("caf");
    await letGo();
    await goDown();
    await expect.poll(async () => await search.inputValue()).toBe("");
  });

  it("leaves a search and what is behind it as they are when a Mac says that Esc twice", async () => {
    await open("settings", ".settings-search", "?sqlite");
    const search = page.locator(".settings-search input");
    await search.fill("caf");
    await compose("´");
    await goDownAgain(229);
    // There, the accent stays: it is written as it is.
    await keys.send("Input.insertText", { text: "´" });
    // The second is the same press, at the very same time.
    await page.evaluate(() => {
      window.heldEsc!.copies = true;
    });
    await goDownAgain();
    await settle();
    await expect(search.inputValue()).resolves.toBe("caf´");
    await expect(heard()).resolves.toBe(1);
    await letGo();
    await goDown();
    await expect.poll(async () => await search.inputValue()).toBe("");
  });

  it("closes the list of who an agent answers to, and then its panel", async () => {
    await open("wiki", ".wk-stage", "?sqlite");
    await page.getByRole("button", { exact: true, name: "Org chart" }).click();
    await page.locator(".org-card", { hasText: "Fern" }).click();
    await page.locator(`${AGENT} [role="combobox"]`).focus();
    await page.keyboard.press("Enter");
    await page.locator(LIST).waitFor();
    // The keyboard goes into the list a moment after the list is there. Before that, Esc is the org chart's.
    await expect
      .poll(
        async () =>
          await page.evaluate(
            (list) =>
              document.querySelector(list)?.contains(document.activeElement) ??
              false,
            LIST
          )
      )
      .toBeTruthy();
    await goDown();
    await isGone(LIST);
    await holdOn();
    await expect(isThere(AGENT)).resolves.toBeTruthy();
    await expect(heard()).resolves.toBe(0);
    await letGo();
    await goDown();
    await isGone(AGENT);
  });
});
