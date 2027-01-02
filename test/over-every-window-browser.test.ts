// What comes up over every page by itself (a note, someone calling, and the word that the program stopped) is over an open
// window too, and is used from there: a window drawn at the end of the page is outside the app's element, whose fade keeps
// a layer of its own with all that is in it. Pressing it isn't a press outside what is open: the window stays with what was
// typed in it, and so does the card it came from. With the motion and without it, as the app itself in a real browser
// (test/fixtures/over-every-window.ts). Playwright's Chromium when this machine has it, otherwise the Chrome installed;
// with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { OverEvery } from "./fixtures/over-every-window";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

declare global {
  interface Window {
    overEvery?: OverEvery;
  }
}

const NOTE = ".toast";
const CALL = ".call-ring";
const STOPPED = ".core-down";
const BAR = ".server-bar";
const CARD = ".cal-pop";
const WINDOW = '[role="dialog"][aria-modal="true"]';
const TYPED = "garden/seeds";

// Each of the two windows, how it opens and the field it has.
const openWebhook = async (page: Page): Promise<void> => {
  // The list, which has each routine in sight at any hour and in any width.
  await page.locator(".rt-bar__views [role=radio]").nth(1).click();
  await page.locator(".rt-open").first().click();
  await page
    .locator(CARD)
    .getByRole("button", { name: L("ui.routineWebhook.title") })
    .click();
};
const openAgain = async (page: Page): Promise<void> => {
  await page
    .locator(".agent-status__line")
    .getByRole("button", { name: L("ui.conversation.tryAgain") })
    .click();
};
interface Opened {
  at: string;
  cards: number;
  field: "input" | "textarea";
  opens: (page: Page) => Promise<void>;
  which: string;
}
const WEBHOOK: Opened = {
  at: "routines",
  cards: 1,
  field: "input",
  opens: openWebhook,
  which: "the webhook of a routine",
};
const AGAIN: Opened = {
  at: "c/dm",
  cards: 0,
  field: "textarea",
  opens: openAgain,
  which: "an answer to ask for again",
};
interface Screen {
  motion: "no-preference" | "reduce";
  width: number;
}
const WIDE: Screen = { motion: "no-preference", width: 1280 };
const STILL: Screen = { motion: "reduce", width: 1280 };
const SCREENS = [
  WIDE,
  { motion: "no-preference", width: 760 },
  { motion: "no-preference", width: 390 },
  STILL,
  { motion: "reduce", width: 390 },
] satisfies Screen[];
const CASES = [WEBHOOK, AGAIN].flatMap((opened) =>
  SCREENS.map((screen) => ({ ...screen, opened, which: opened.which }))
);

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

// The page with the window open and something typed in it.
const visit = async (
  { at, field, opens }: Opened,
  { motion, width }: Screen,
  check: (page: Page) => Promise<void>,
  search = ""
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: motion,
    viewport: { height: 760, width },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "window", async () => {
      await page.goto(`${FIXTURE_PAGE}${search}#/${at}`);
      await opens(page);
      await page.locator(WINDOW).locator(field).fill(TYPED);
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
const comes = async (
  page: Page,
  what: "rings" | "says" | "stops"
): Promise<void> => {
  await page.evaluate((name) => {
    window.overEvery![name]();
  }, what);
};
const counted = async (
  page: Page,
  what: "declined" | "pressed"
): Promise<number> =>
  await page.evaluate((name) => window.overEvery![name], what);
// What is over it, or the edge of the window, looked at from one side of it to the other, both ways. Not at its corners,
// which are round.
const covered = async (part: Locator): Promise<string[]> => {
  await part.waitFor();
  await untilStill(part.page());
  return await part.evaluate((one) => {
    const { height, width, x, y } = one.getBoundingClientRect();
    const parts = [0, 0.25, 0.5, 0.75, 1];
    return parts.flatMap((across) =>
      parts.flatMap((down) => {
        if (across % 1 === 0 && down % 1 === 0) {
          return [];
        }
        const over = document.elementFromPoint(
          x + 1 + (width - 2) * across,
          y + 1 + (height - 2) * down
        );
        return one.contains(over)
          ? []
          : [over?.getAttribute("class") ?? "the edge of the window"];
      })
    );
  });
};
// What is open, and what was typed in it.
const open = async (
  page: Page,
  { field }: Opened
): Promise<{ cards: number; typed: string[] }> => ({
  cards: await page.locator(CARD).count(),
  typed: await page
    .locator(WINDOW)
    .locator(field)
    .evaluateAll((all) =>
      all.map((one) =>
        one instanceof HTMLInputElement || one instanceof HTMLTextAreaElement
          ? one.value
          : ""
      )
    ),
});
const inWindow = async (page: Page): Promise<boolean> =>
  await page.evaluate(
    (selector) =>
      document.activeElement !== null &&
      document.activeElement.closest(selector) !== null,
    WINDOW
  );

beforeAll(async () => {
  serve = await fixturePage(
    "test/fixtures/over-every-window.ts",
    (code) =>
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await closeBrowser(browser);
});

describe.skipIf(!browser)("over an open window", () => {
  it.each(CASES)(
    "a note is used and the window stays: $which, in $width pixels, motion: $motion",
    async ({ opened, ...screen }) => {
      await visit(opened, screen, async (page) => {
        const before = { cards: opened.cards, typed: [TYPED] };
        const note = page.locator(NOTE);
        await comes(page, "says");
        await expect(covered(note)).resolves.toStrictEqual([]);
        await note.getByText("The seeds are in.").click();
        await expect(open(page, opened)).resolves.toStrictEqual(before);
        await note.getByRole("button", { name: "See them" }).click();
        await note.waitFor({ state: "detached" });
        await expect(counted(page, "pressed")).resolves.toBe(1);
        await expect(open(page, opened)).resolves.toStrictEqual(before);
        await comes(page, "says");
        await note.getByRole("button", { name: L("ui.toast.close") }).click();
        await note.waitFor({ state: "detached" });
        await expect(open(page, opened)).resolves.toStrictEqual(before);
        // The button that had the keyboard went with the note: Tab goes on in the window, and Esc is the window's.
        await page.keyboard.press("Tab");
        await expect(inWindow(page)).resolves.toBeTruthy();
        await page.keyboard.press("Escape");
        await page.locator(WINDOW).waitFor({ state: "detached" });
        await expect(open(page, opened)).resolves.toStrictEqual({
          cards: opened.cards,
          typed: [],
        });
      });
    }
  );

  it.each(CASES)(
    "a call is there to answer, and the window stays as it is turned down: $which, in $width pixels, motion: $motion",
    async ({ opened, ...screen }) => {
      await visit(opened, screen, async (page) => {
        const before = { cards: opened.cards, typed: [TYPED] };
        const call = page.locator(CALL);
        await comes(page, "rings");
        await expect(covered(call)).resolves.toStrictEqual([]);
        await call.locator(".call-ring__title").click();
        await expect(open(page, opened)).resolves.toStrictEqual(before);
        // Only as far as pressing it: what comes next is the call's own (test/calls-ui.test.tsx).
        await call
          .getByRole("button", { name: L("ui.calls.answer") })
          .click({ trial: true });
        await call.getByRole("button", { name: L("ui.calls.decline") }).click();
        await call.waitFor({ state: "detached" });
        await expect(counted(page, "declined")).resolves.toBe(1);
        await expect(open(page, opened)).resolves.toStrictEqual(before);
      });
    }
  );

  it.each(SCREENS)(
    "the word that the program stopped is there to press, in $width pixels, motion: $motion",
    async (screen) => {
      await visit(AGAIN, screen, async (page) => {
        const stopped = page.locator(STOPPED);
        await comes(page, "stops");
        await expect(covered(stopped)).resolves.toStrictEqual([]);
        // Only as far as pressing it: it opens the whole page again.
        await stopped
          .getByRole("button", { name: L("ui.toast.reopen") })
          .click({ trial: true });
        await stopped.locator("span").first().click();
        await expect(open(page, AGAIN)).resolves.toStrictEqual({
          cards: 0,
          typed: [TYPED],
        });
      });
    }
  );
});

describe.skipIf(!browser)("with no window open", () => {
  it("the card of a routine stays as what comes up over the page is pressed, and goes with a press anywhere else", async () => {
    await visit(WEBHOOK, WIDE, async (page) => {
      const pressed = async (words: string): Promise<number> => {
        await page.locator(words).first().click();
        return await page.locator(CARD).count();
      };
      await page.keyboard.press("Escape");
      await page.locator(WINDOW).waitFor({ state: "detached" });
      await comes(page, "says");
      await expect(pressed(".toast__text")).resolves.toBe(1);
      await comes(page, "rings");
      await expect(pressed(".call-ring__title")).resolves.toBe(1);
      await comes(page, "stops");
      await expect(pressed(`${STOPPED} span`)).resolves.toBe(1);
      await expect(pressed(".cal-pop__top .truncate")).resolves.toBe(1);
      await page.mouse.click(1279, 400);
      await page.locator(CARD).waitFor({ state: "detached" });
    });
  });

  it("the bar over the page of a server stays whole as the program stops", async () => {
    await visit(
      AGAIN,
      WIDE,
      async (page) => {
        await page.keyboard.press("Escape");
        await page.locator(WINDOW).waitFor({ state: "detached" });
        await comes(page, "rings");
        await comes(page, "stops");
        await page.locator(STOPPED).waitFor();
        await expect(covered(page.locator(BAR))).resolves.toStrictEqual([]);
      },
      "?server"
    );
  });

  it("nothing moves in what comes up over the page, with reduced motion", async () => {
    await visit(AGAIN, STILL, async (page) => {
      await comes(page, "says");
      await comes(page, "rings");
      await comes(page, "stops");
      await page.locator(STOPPED).waitFor();
      await expect(
        page
          .locator(`:is(${NOTE}, ${CALL}, ${STOPPED}) button`)
          .evaluateAll((all) =>
            all.map((one) => getComputedStyle(one).transitionDuration)
          )
      ).resolves.toStrictEqual(["0s", "0s", "0s", "0s", "0s"]);
    });
  });
});
