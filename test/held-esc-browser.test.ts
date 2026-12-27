// Esc held down a little longer than a press, in the app itself and in a real browser: only there does the key go on
// to what is behind once something closed. It closes one thing, and a new one closes the next. The page is the whole
// app (test/fixtures/held-esc.ts), so what hears the key first is what does in the product. Playwright's Chromium when
// this machine has it, otherwise the Chrome installed; with neither, skipped, and test/held-esc.test.ts has the rule.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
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

let server: ViteDevServer;
let address = "";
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
  await page.goto(`${address}${search}#/${screen}`);
  await page.locator(there).first().waitFor();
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
const goDownAgain = async (
  as: { timestamp?: number; windowsVirtualKeyCode?: number } = {}
): Promise<void> => {
  await keys.send("Input.dispatchKeyEvent", {
    code: "Escape",
    key: "Escape",
    type: "rawKeyDown",
    windowsVirtualKeyCode: 27,
    ...as,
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
    server = await createServer({
      appType: "custom",
      cacheDir: path.join(tmpdir(), "held-esc-vite"),
      configFile: false,
      optimizeDeps: {
        entries: [FIXTURE],
        include: ["react/jsx-runtime", "react/jsx-dev-runtime"],
      },
      oxc: { jsx: { runtime: "automatic" } },
      resolve: { dedupe: ["react", "react-dom"] },
      server: { hmr: false, host: "127.0.0.1", port: 0 },
    });
    server.middlewares.use((request, response, next) => {
      if (!/^\/(?:\?.*)?$/u.test(request.url ?? "")) {
        next();
        return;
      }
      response.setHeader("Content-Type", "text/html");
      response.end(
        `<!doctype html><html><body><div id="root"></div><script type="module" src="/${FIXTURE}"></script></body></html>`
      );
    });
    await server.listen();
    address = server.resolvedUrls?.local[0] ?? "";
  });

  afterEach(async () => {
    await page.close();
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
  });

  afterAll(async () => {
    await browser?.close();
    await server.close();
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

  it("leaves a search and what is behind it as they are when a Mac says that Esc twice", async () => {
    await open("settings", ".settings-search", "?sqlite");
    const search = page.locator(".settings-search input");
    await search.fill("caf");
    await compose("´");
    const timestamp = Date.now() / 1000;
    await goDownAgain({ timestamp, windowsVirtualKeyCode: 229 });
    // There, the accent stays: it is written as it is.
    await keys.send("Input.insertText", { text: "´" });
    await goDownAgain({ timestamp });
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
