// The second tap of a double tap, on a page with real touches, places and windows. The browser here counts the taps, so
// the page is told what Safari on an iPhone tells it: that each one is a first click.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";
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

// How long after the last tap each one comes: soon, as in a double tap, or after a pause. The browser is told, so that
// a slow machine doesn't make two taps of a double one.
const SOON_MS = 100;
const PAUSE_MS = 700;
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
let touches: CDPSession;
let clock = 0;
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
  touches = await page.context().newCDPSession(page);
  clock = Date.now();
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

const tapAt = async (...places: [across: number, row: number][]) => {
  for (const [across, row] of places) {
    clock += SOON_MS;
    const timestamp = clock / 1000;
    const touchPoints = [{ x: across, y: row * 36 + 14 }];
    // oxlint-disable-next-line no-await-in-loop -- One tap after the other, as the person's.
    await touches.send("Input.dispatchTouchEvent", {
      timestamp,
      touchPoints,
      type: "touchStart",
    });
    // oxlint-disable-next-line no-await-in-loop -- The finger goes up after it went down.
    await touches.send("Input.dispatchTouchEvent", {
      timestamp,
      touchPoints: [],
      type: "touchEnd",
    });
  }
};
const tap = async (...rows: number[]): Promise<void> => {
  await tapAt(...rows.map((row): [number, number] => [195, row]));
};
const pause = (): void => {
  clock += PAUSE_MS;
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
    pause();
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
    pause();
    await tap(0, 1);
    await expect(answered()).resolves.toStrictEqual(["open", "close"]);
    pause();
    await tap(1);
    await expect(answered()).resolves.toStrictEqual(["open", "close", "under"]);
  });

  it("answers nothing under a menu that closed, which left an end of it in sight", async () => {
    await page.evaluate(
      `add("main", "over");
       add("main", "under");
       document.querySelector("main").insertAdjacentHTML("afterend", '<nav style="position: fixed; inset: 0 auto auto 0; width: 200px"></nav>');
       add("nav", "pick", () => document.querySelector("nav").remove());
       add("nav", "other")`
    );
    await tapAt([170, 0], [170, 1]);
    await expect(answered()).resolves.toStrictEqual(["pick"]);
    pause();
    await tapAt([170, 1]);
    await expect(answered()).resolves.toStrictEqual(["pick", "under"]);
  });

  it("takes a box and its words for one thing", async () => {
    await page.evaluate(
      `document.querySelector("main").innerHTML = '<label style="display: flex; height: 28px; align-items: center; gap: 8px"><input type="checkbox" style="margin: 0 0 0 4px; width: 16px; height: 16px">Keep it for the team</label>';
       document.querySelector("label").onclick = repeatClick.ownSubmit`
    );
    const box = page.locator("input");
    await tapAt([44, 0], [12, 0]);
    await expect(box.isChecked()).resolves.toBeTruthy();
    pause();
    await tapAt([12, 0]);
    await expect(box.isChecked()).resolves.toBeFalsy();
  });
});
