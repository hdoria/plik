// The second tap of a double tap, on a page with real touches, places and windows. The browser here counts the taps, so
// the page is told what Safari on an iPhone tells it: that each one is a first click.
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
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

// Playwright's own Chromium, or the Chrome that a CI runner has. With neither, there is nothing to tap.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 });

// Longer than the time between the two taps of a double one.
const PAUSE = 700;
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0 }
  button { display: block; width: 100%; height: 28px; margin: 0 0 8px; border: 0; border-radius: 14px }
  button:active { transform: scale(0.97) }
  dialog { position: fixed; inset: 0 auto auto 0; margin: 0; padding: 0; border: 0; width: 100% }
</style>
<main></main><dialog></dialog>`;

let code: string;
let page: Page;
beforeAll(async () => {
  if (!browser) {
    return;
  }
  const built = await build({
    build: {
      lib: {
        entry: path.resolve("src/renderer/src/repeat-click.ts"),
        formats: ["iife"],
        name: "repeatClick",
      },
      write: false,
    },
    configFile: false,
    logLevel: "error",
  });
  const [output] = [built].flat();
  code = output && "output" in output ? output.output[0].code : "";
});
beforeEach(async () => {
  page = await browser!.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { height: 800, width: 390 },
  });
  await page.setContent(PAGE);
  await page.addScriptTag({
    content: `addEventListener("click", (event) => {
        Object.defineProperty(event, "detail", { value: Math.min(event.detail, 1) });
      }, true);
      ${code}
      window.answered = [];
      // A button that says it was pressed, and then does what it has to.
      window.add = (where, id, then) => {
        const button = document.createElement("button");
        button.textContent = id;
        button.onclick = repeatClick.ownClick(() => { answered.push(id); then?.(button); });
        // As what is dragged does with its presses.
        button.onpointerdown = (event) => { event.stopPropagation(); };
        document.querySelector(where).append(button);
      };`,
  });
  return async () => {
    await page.close();
  };
});

afterAll(async () => {
  await browser?.close();
});

const tap = async (...rows: number[]): Promise<void> => {
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- One tap after the other, as the person's.
    await page.touchscreen.tap(195, row * 36 + 14);
  }
};
const answered = async (): Promise<unknown> =>
  await page.evaluate("window.answered");

describe.skipIf(!browser)("a double tap in a browser", () => {
  it("answers one, and leaves what came up to its place", async () => {
    await page.evaluate(
      `for (const id of ["a", "b", "c"]) add("main", id, (button) => button.remove())`
    );
    await tap(0, 0);
    await expect(answered()).resolves.toStrictEqual(["a"]);
    await wait(PAUSE);
    await tap(0);
    await expect(answered()).resolves.toStrictEqual(["a", "b"]);
  });

  it("answers two rows close to each other, one after the other", async () => {
    await page.evaluate(`for (const id of ["a", "b", "c"]) add("main", id)`);
    await tap(0, 1, 2);
    await expect(answered()).resolves.toStrictEqual(["a", "b", "c"]);
  });

  it("answers the row above, which stays as the one below leaves", async () => {
    await page.evaluate(
      `for (const id of ["a", "b"]) add("main", id, (button) => button.remove())`
    );
    await tap(1, 0);
    await expect(answered()).resolves.toStrictEqual(["b", "a"]);
  });

  it("answers nothing in the window it opened, nor under the one it closed", async () => {
    await page.evaluate(
      `add("main", "open", () => document.querySelector("dialog").showModal());
       add("main", "under");
       add("dialog", "close", () => document.querySelector("dialog").close());
       add("dialog", "sure")`
    );
    await tap(0, 1);
    await expect(answered()).resolves.toStrictEqual(["open"]);
    await wait(PAUSE);
    await tap(0, 1);
    await expect(answered()).resolves.toStrictEqual(["open", "close"]);
    await wait(PAUSE);
    await tap(1);
    await expect(answered()).resolves.toStrictEqual(["open", "close", "under"]);
  });
});
