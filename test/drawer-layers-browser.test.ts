// In a narrow window the sidebar is a drawer over the page, and what opens from it comes up over it, with nothing of it
// covered. The list of the bell is drawn outside the app's element, and the menus and the windows inside it. The fade that
// brings the app in gives that element a layer of its own, which stays, under all that is outside. With reduced motion
// there is no fade and no layer, and the order is the one of the styles. So each is looked at with the motion and without
// it, as the app itself in a real browser (test/fixtures/held-esc.ts). Playwright's Chromium when this machine has it,
// otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

const BELL = ".desk-bell";
const LIST = ".notices";
const MENU = ".menu";
const SEARCH = ".search";
const WINDOW = '[role="dialog"][aria-modal="true"]';
const CHANNEL = ".channel-row";
const IS_OPEN = ".app.is-nav-open";

const MOTIONS = [
  { motion: "no-preference", which: "with the motion" },
  { motion: "reduce", which: "with reduced motion" },
] as const;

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

let serve: Awaited<ReturnType<typeof fixturePage>>;

const visit = async (
  motion: (typeof MOTIONS)[number]["motion"],
  width: number,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: motion,
    viewport: { height: 700, width },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "conversation", async () => {
      await page.goto(`${FIXTURE_PAGE}?report#/c/sales`);
      await page.locator(".composer textarea").first().waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
const openDrawer = async (page: Page): Promise<void> => {
  await page.locator(".mobile-nav").click();
  await page.locator(IS_OPEN).waitFor();
  await untilStill(page);
};
// What is over it, or the edge of the window, and where: looked at from one edge of it to the other, both ways. Its
// corners are round, and what shows there isn't its own.
const covered = async (page: Page, what: string): Promise<string[]> => {
  await page.locator(what).waitFor();
  await untilStill(page);
  return await page.locator(what).evaluate((one) => {
    const { height, width, x, y } = one.getBoundingClientRect();
    const parts = [0, 0.25, 0.5, 0.75, 1];
    const found: string[] = [];
    for (const across of parts) {
      for (const down of parts) {
        if (across % 1 !== 0 || down % 1 !== 0) {
          const left = x + 1 + (width - 2) * across;
          const top = y + 1 + (height - 2) * down;
          const over = document.elementFromPoint(left, top);
          if (!one.contains(over)) {
            found.push(
              `${over?.getAttribute("class") ?? "the edge of the window"} at ${Math.round(left)}, ${Math.round(top)}`
            );
          }
        }
      }
    }
    return found;
  });
};

beforeAll(async () => {
  serve = await fixturePage(
    "test/fixtures/held-esc.ts",
    (code) =>
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser).each(MOTIONS)(
  "what opens from the drawer of a narrow window, $which,",
  ({ motion }) => {
    it.each([320, 390, 560, 561, 760])(
      "is over it: the list of the bell, in %i pixels",
      async (width) => {
        await visit(motion, width, async (page) => {
          await openDrawer(page);
          await page.locator(BELL).click();
          await expect(covered(page, LIST)).resolves.toStrictEqual([]);
          // The drawer is still there, under it.
          await expect(page.locator(IS_OPEN).count()).resolves.toBe(1);
        });
      }
    );

    it.each([
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(".workspace-picker__button").click();
        },
        what: ".workspace-picker__menu",
        which: "the menu of the workspace",
      },
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(".rail__me").click();
        },
        what: MENU,
        which: "the menu of the account",
      },
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(CHANNEL).hover();
          await page.locator(".channel-row__more").click();
        },
        what: MENU,
        which: "the menu of a channel",
      },
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(CHANNEL).click({ button: "right" });
        },
        what: MENU,
        which: "the menu of a channel, from the right button",
      },
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(".agent-row").first().click({ button: "right" });
        },
        what: MENU,
        which: "the menu of an agent, from the right button",
      },
      {
        opens: async (page: Page): Promise<void> => {
          await page.locator(CHANNEL).click({ button: "right" });
          await page.getByText("Delete channel").click();
        },
        what: WINDOW,
        which: "the question before a channel is deleted",
      },
    ])("is over it: $which", async ({ opens, what }) => {
      await visit(motion, 700, async (page) => {
        await openDrawer(page);
        await opens(page);
        await expect(covered(page, what)).resolves.toStrictEqual([]);
        await expect(page.locator(IS_OPEN).count()).resolves.toBe(1);
      });
    });

    it.each([
      {
        at: '.sidebar [title^="New channel"]',
        what: WINDOW,
        which: "the window of a new channel",
      },
      {
        at: `.rail__item:has(+ ${BELL})`,
        what: SEARCH,
        which: "the search",
      },
    ])("closes it and is whole: $which", async ({ at, what }) => {
      await visit(motion, 700, async (page) => {
        await openDrawer(page);
        await page.locator(at).click();
        await expect(covered(page, what)).resolves.toStrictEqual([]);
        await expect(page.locator(IS_OPEN).count()).resolves.toBe(0);
      });
    });

    it("leaves the list of the bell as it was from 761 pixels on", async () => {
      await visit(motion, 761, async (page) => {
        await page.locator(BELL).click();
        await expect(covered(page, LIST)).resolves.toStrictEqual([]);
        await expect(
          page.locator(LIST).evaluate((list) => getComputedStyle(list).zIndex)
        ).resolves.toBe("40");
      });
    });
  }
);

// Only with reduced motion: otherwise the list stays over all that is in the app's element, in a window of any width.
describe.skipIf(!browser)("the search, with reduced motion,", () => {
  it.each([390, 700])(
    "comes up over the list of the bell, in %i pixels",
    async (width) => {
      await visit("reduce", width, async (page) => {
        await openDrawer(page);
        await page.locator(BELL).click();
        await page.locator(LIST).waitFor();
        await page.keyboard.press("ControlOrMeta+K");
        await expect(covered(page, SEARCH)).resolves.toStrictEqual([]);
        await expect(page.locator(LIST).count()).resolves.toBe(1);
      });
    }
  );
});
