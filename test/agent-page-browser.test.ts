// An agent's page longer than the window, in a real browser and in the app itself (test/fixtures/agent-page.ts), when
// someone else saved the same agent meanwhile: letting theirs stay leaves the page where it was, with the keyboard on the
// note that says so. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither,
// skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { OtherSaves } from "./fixtures/agent-page";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    otherSaves: OtherSaves;
  }
}

const FIXTURE = "test/fixtures/agent-page.ts";
// As long as the page takes a change for unread (READ_MS in src/renderer/src/components/AgentChanged.tsx).
const READ_MS = 500;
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
vi.setConfig({ hookTimeout: 120_000, testTimeout: 120_000 });
setLang("en");

let serve: Awaited<ReturnType<typeof fixturePage>>;

const visit = async (
  width: number,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({ viewport: { height: 800, width } });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "agent to change", async () => {
      await page.goto(`${FIXTURE_PAGE}#/agent/lia`);
      await page.getByLabel(L("ui.pages.role"), { exact: true }).waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
// How far the page is scrolled, and what holds it: that one has no bar, so
// whoever is there can't bring it back.
const placeOf = async (
  page: Page
): Promise<{ at: number; held: { at: number; more: number } }> =>
  await page.evaluate(() => {
    const [holder, scroller] = [".main", ".page__scroll"].map((at) =>
      document.querySelector(at)!
    );
    return {
      at: scroller!.scrollTop,
      held: {
        at: holder!.scrollTop,
        more: holder!.scrollHeight - holder!.clientHeight,
      },
    };
  });

// With the mouse, right where it is. Playwright's own click scrolls to it first,
// though the bar it is in is always in view, and that alone moves the page.
const press = async (page: Page, button: Locator): Promise<void> => {
  const { height, width, x, y } = (await button.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
};

describe.skipIf(!browser)("letting what someone else saved stay", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { bar: "goes", from: "the top", width: 1280 },
    { bar: "stays", from: "the top", width: 1280 },
    { bar: "goes", from: "further down", width: 1280 },
    { bar: "goes", from: "the top", width: 390 },
    { bar: "stays", from: "the top", width: 390 },
    { bar: "goes", from: "further down", width: 390 },
  ])(
    "leaves the page where it was from $from at $width, when the bar $bar",
    async ({ bar, from, width }) => {
      await visit(width, async (page) => {
        await page
          .getByLabel(L("ui.pages.role"), { exact: true })
          .fill("Sells");
        if (bar === "stays") {
          await page
            .getByLabel(L("ui.pages.name"), { exact: true })
            .fill("Bia");
        }
        await page.evaluate(() => {
          window.otherSaves({ role: "Buys" });
        });
        const keep = page.getByRole("button", {
          name: L("ui.agentPage.keepTheirs"),
        });
        await keep.waitFor();
        const shown = await page.evaluate(() => performance.now());
        const at = from === "the top" ? 0 : 300;
        await page.evaluate((top) => {
          document.querySelector(".page__scroll")!.scrollTop = top;
        }, at);
        await page.waitForFunction(
          ({ ms, since }) => performance.now() - since >= ms,
          { ms: READ_MS, since: shown }
        );
        const held = { at: 0, more: 0 };
        await expect(placeOf(page)).resolves.toStrictEqual({ at, held });

        await press(page, keep);
        // The note has the keyboard, and is there for a screen reader to say.
        const said = page.getByRole("status").filter({
          hasText: L("ui.agentPage.keptTheirs", { field: L("ui.pages.role") }),
        });
        await said.and(page.locator(":focus")).waitFor({ state: "attached" });
        await expect(page.locator(".agent-page__save").count()).resolves.toBe(
          bar === "stays" ? 1 : 0
        );
        await expect(placeOf(page)).resolves.toStrictEqual({ at, held });

        // A screen reader brings it into view: what moves is what can be scrolled back.
        await said.evaluate((note) => {
          note.scrollIntoView();
        });
        const brought = await placeOf(page);
        expect(brought.held).toStrictEqual(held);
        expect(brought.at).toBeGreaterThan(at);
      });
    }
  );
});
