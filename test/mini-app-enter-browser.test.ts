// Enter held down as a question of a mini app closes, in a real browser: only there does the page of the app, a document
// of its own, get the keys once it has the focus. What the page does with them: test/mini-app-enter.test.ts.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { build } from "vite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { wrapMiniApp } from "../src/shared/mini-app-kit";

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
vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 });

// The page's code, in one piece.
const bundled = async (): Promise<string> => {
  const made = await build({
    build: {
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: path.join(import.meta.dirname, "fixtures/mini-app-enter.tsx"),
        output: { codeSplitting: false },
      },
      target: "esnext",
      write: false,
    },
    configFile: false,
    logLevel: "error",
    oxc: { jsx: { runtime: "automatic" } },
  });
  const code = (Array.isArray(made) ? made : [made])
    .flatMap((o) => ("output" in o ? o.output : []))
    .find((o) => o.type === "chunk")?.code;
  if (code === undefined) {
    throw new Error("nothing was built");
  }
  return code;
};

const HOME = "http://mini-app.test/";
const WINDOW = `<!doctype html><div id="root"></div><script>
  window.__TUCANO_WEB__ = true;
  window.tucano = {};
  window.asked = 0;
  addEventListener("message", ({ data }) => {
    if (data.kind === "call" || data.kind === "open") asked += 1;
  });
</script>`;
// A browser forgets which button had the focus in the page as the question takes it. An app that minds the keyboard goes
// back to it after the answer, as these do. In the Firefox that comes with Playwright the page never loses the focus.
const APP = wrapMiniApp(`
  <button onclick="tucano.call('send', {}).catch(() => {}).finally(() => this.focus())">Cobrar</button>
  <button onclick="tucano.open('https://a.example/').finally(() => this.focus())">Ver</button>`);

// What each page hears of the keyboard, the window and the app apart: what, where and when, from the moment it opened.
const EARS = `window.heard = ["open " + Date.now()];
  for (const kind of ["blur", "click", "focus", "keydown"]) {
    addEventListener(kind, ({ key = "", repeat, target }) => {
      heard.push([kind + key + (repeat ? " held" : ""), target.tagName ?? "PAGE", Date.now()].join(" "));
    }, true);
  }`;

describe.skipIf(!browser)("a question of a mini app", () => {
  let code: string;
  let page: Page;
  const openWindow = async (timeout: number): Promise<void> => {
    page = await browser!.newPage();
    page.setDefaultTimeout(timeout);
    await page.addInitScript(EARS);
    await page.route(`${HOME}**`, async (route) => {
      await route.fulfill({
        body: route.request().url() === HOME ? WINDOW : APP,
        contentType: "text/html",
      });
    });
    await page.goto(HOME);
    await page.addScriptTag({ content: code, type: "module" });
  };
  beforeAll(async () => {
    code = await bundled();
    // The first question in a browser waits for what is read from the disk only once, like the fonts of its words. On a
    // busy Windows one opened over 5 seconds after an Enter that got everywhere it should. In Tucano the window has had
    // words long before a question; here it has none. So one opens before the cases, which count the presses.
    await openWindow(30_000);
    await inApp("text=Cobrar").press("Enter");
    await opens(page.getByRole("dialog"));
    await page.close();
  });
  beforeEach(async () => {
    await openWindow(5000);
    return async () => {
      await page.close();
    };
  });

  afterAll(async () => {
    await browser?.close();
  });

  const asked = async (): Promise<unknown> =>
    await page.evaluate("window.asked");
  const inApp = (selector: string): Locator =>
    page.frameLocator("iframe").locator(selector);
  const pressDown = async (): Promise<void> => {
    await page.keyboard.down("Enter");
    // The page asks the window, and the window the core, before it opens.
    await wait(100);
  };
  // When none opens, says how far the Enter got: the window, the app, or a request from the app to the window.
  const opens = async (question: Locator): Promise<void> => {
    try {
      await question.waitFor();
    } catch (error) {
      const got = JSON.stringify({
        app: await inApp("body").evaluate("window.heard").catch(String),
        requests: await asked(),
        window: await page.evaluate("window.heard"),
      });
      throw new Error(`no question opened: ${got}`, { cause: error });
    }
  };

  it.each([
    { answer: "Cancelar", from: "Cobrar" },
    { answer: "Confirmar", from: "Cobrar" },
    { answer: "Cancelar", from: "Ver" },
  ])(
    "from $from, answered $answer with Enter, isn't asked again until it is let go",
    async ({ answer, from }) => {
      const question = page.getByRole("dialog");
      await inApp(`text=${from}`).focus();
      await pressDown();
      await opens(question);
      await page.keyboard.up("Enter");
      // The yes waits a little before it can be pressed.
      await question
        .locator("button:enabled", { hasText: new RegExp(`^${answer}$`, "u") })
        .focus();
      await pressDown();
      await pressDown();
      await pressDown();
      await pressDown();
      await expect(asked()).resolves.toBe(1);
      await expect(question.count()).resolves.toBe(0);
      await page.keyboard.up("Enter");
      await expect(inApp(":focus").textContent()).resolves.toBe(from);
      await pressDown();
      await opens(question);
      await expect(asked()).resolves.toBe(2);
    }
  );
});
