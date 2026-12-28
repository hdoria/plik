// An agent's page longer than the window, in a real browser and in the app itself (test/fixtures/agent-page.ts), with
// something to save. When someone else saved the same agent meanwhile, letting theirs stay leaves the page where it was,
// with the keyboard on the note that says so. The keyboard goes along the bar without moving the page, and the line being
// typed stays above the bar. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with
// neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Agent } from "../src/shared/types";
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

const BAR = ".agent-page__save";
// Where Tab stops in the bar: its buttons, and what someone else made of a field.
const STOPS = `${BAR} :is(button, [tabindex="0"])`;
const BARS = ["only its buttons", "a change of theirs", "several of theirs"];
const change = async (page: Page, bar: string): Promise<void> => {
  await page.getByLabel(L("ui.pages.role"), { exact: true }).fill("Sells");
  if (bar === "only its buttons") {
    await page.locator(BAR).waitFor();
    return;
  }
  const theirs: Partial<Agent> = { role: "Buys" };
  // More than the bar shows at once.
  if (bar === "several of theirs") {
    await page.getByLabel(L("ui.pages.name"), { exact: true }).fill("Nia");
    await page.getByLabel("@handle", { exact: true }).fill("nia");
    await page
      .getByLabel(L("ui.postgresAgents.instructions"), { exact: true })
      .press("a");
    theirs.name = "Bia";
    theirs.handle = "bia";
    theirs.instructions = "Say the price.\n".repeat(30);
  }
  await page.evaluate((what) => {
    window.otherSaves(what);
  }, theirs);
  await page
    .getByRole("button", { name: L("ui.agentPage.keepTheirs") })
    .nth(Object.keys(theirs).length - 1)
    .waitFor({ state: "attached" });
};
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.evaluate((to) => {
    document.querySelector(".page__scroll")!.scrollTop = to;
  }, top);
};
// A key, and the frame that shows what it did.
const key = async (page: Page, name: string): Promise<void> => {
  await page.keyboard.press(name);
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      })
  );
};
// Where the page is, which stop of the bar has the keyboard, and whether all of
// that stop shows: the changes of theirs scroll inside the bar.
const stopOf = async (
  page: Page
): Promise<{ at: number; shown: boolean; stop: number }> =>
  await page.evaluate((stops) => {
    const on = document.activeElement!;
    const scroller = document.querySelector(".page__scroll")!;
    const box = on.getBoundingClientRect();
    const around = (on.closest("ul") ?? scroller).getBoundingClientRect();
    return {
      at: scroller.scrollTop,
      shown: box.top >= around.top - 1 && box.bottom <= around.bottom + 1,
      stop: [...document.querySelectorAll(stops)].indexOf(on),
    };
  }, STOPS);
// How far above the bar a row of the instructions ends.
const roomOverBar = async (field: Locator, row: number): Promise<number> =>
  await field.evaluate(
    (text, { bar, rows }) => {
      const { lineHeight, paddingTop } = getComputedStyle(text);
      const end =
        text.getBoundingClientRect().top +
        text.clientTop +
        Number(paddingTop.replace("px", "")) +
        rows * Number(lineHeight.replace("px", ""));
      return document.querySelector(bar)!.getBoundingClientRect().top - end;
    },
    { bar: BAR, rows: row + 1 }
  );

describe.skipIf(!browser)("an agent's page longer than the window", () => {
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
    "stays where it was when theirs stays, from $from at $width, when the bar $bar",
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

  it.each([1280, 390].flatMap((width) => BARS.map((bar) => ({ bar, width }))))(
    "stays where it was as Tab goes along the bar, at $width, with $bar",
    async ({ bar, width }) => {
      await visit(width, async (page) => {
        await change(page, bar);
        const stops = await page.locator(STOPS).count();
        // From the last field, at its first line.
        await page
          .getByLabel(L("ui.postgresAgents.instructions"), { exact: true })
          .evaluate((text: HTMLTextAreaElement) => {
            text.setSelectionRange(0, 0);
            text.focus({ preventScroll: true });
          });
        await scrollTo(page, 300);
        const forth = Array.from({ length: stops }, (_, stop) => stop);
        const back = forth.slice(0, -1).toReversed();
        const went: Awaited<ReturnType<typeof stopOf>>[] = [];
        for (const name of [
          ...forth.map(() => "Tab"),
          ...back.map(() => "Shift+Tab"),
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          await key(page, name);
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          went.push(await stopOf(page));
        }
        expect(went).toStrictEqual(
          [...forth, ...back].map((stop) => ({ at: 300, shown: true, stop }))
        );
      });
    }
  );

  it.each(
    [1280, 390].flatMap((width) =>
      BARS.slice(0, 2).map((bar) => ({ bar, width }))
    )
  )(
    "keeps the line being typed above the bar, at $width, with $bar",
    async ({ bar, width }) => {
      await visit(width, async (page) => {
        await change(page, bar);
        const field = page.getByLabel(L("ui.postgresAgents.instructions"), {
          exact: true,
        });
        await field.evaluate((text: HTMLTextAreaElement) => {
          text.setSelectionRange(0, 0);
          text.focus({ preventScroll: true });
        });
        await scrollTo(page, 0);
        let row = 0;
        const room: number[] = [];
        // Past the end of the window, and then new lines there.
        for (const name of [
          ...Array.from({ length: 40 }, () => "ArrowDown"),
          "Enter",
          "Enter",
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          await key(page, name);
          row += 1;
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          room.push(await roomOverBar(field, row));
        }
        const { at } = await placeOf(page);
        expect(at).toBeGreaterThan(0);

        // Behind the bar, it comes back with the next letter, and with the keyboard
        // on its way back from the bar.
        const behind = async (): Promise<void> => {
          const { at: from } = await placeOf(page);
          await scrollTo(page, from - (await roomOverBar(field, row)) - 20);
          await expect(roomOverBar(field, row)).resolves.toBeLessThan(0);
        };
        await behind();
        await key(page, "a");
        room.push(await roomOverBar(field, row));
        await page
          .locator(STOPS)
          .first()
          .evaluate((stop: HTMLElement) => {
            stop.focus({ preventScroll: true });
          });
        await behind();
        await key(page, "Shift+Tab");
        await field.and(page.locator(":focus")).waitFor();
        room.push(await roomOverBar(field, row));
        expect(Math.min(...room)).toBeGreaterThanOrEqual(0);
      });
    }
  );
});
