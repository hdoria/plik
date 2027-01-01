// Where the keyboard is once a change proposed to the wiki is decided, in a real browser: only there does a button that
// goes take the focus with it, a card that moves down its list keep it, and the page scroll to what has it. On the
// wiki's own screen (test/fixtures/wiki-waiting.tsx). What each decision says: test/wiki-waiting-ui.test.tsx.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Waiting } from "./fixtures/wiki-waiting";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

declare global {
  interface Window {
    waiting?: Waiting;
  }
}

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
  // A busy machine takes its time; a check that passes ends at once.
  expect: { poll: { timeout: 15_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

const visit = async (
  check: (page: Page) => Promise<void>,
  asked = ""
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: "reduce",
    viewport: { height: 700, width: 1280 },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "change waiting", async () => {
      await page.goto(`${FIXTURE_PAGE}?${asked}`);
      await page.locator(".wiki-change, .wk-read").first().waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await untilStill(page);
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

setLang("en");
// A card by what a screen reader says of it as it gets there.
const card = (page: Page, state: string, name: string): Locator =>
  page.getByRole("group", { exact: true, name: `${state}, ${name}` });
const CONFLICT = L("ui.wiki.pageChangedSince");
const PENDING = L("ui.wiki.waitingForYou");
const calm = (page: Page): Locator => page.locator(".wk-calm");
const button = (page: Page, name: string, words: string): Locator =>
  page
    .locator(".wiki-change", { has: page.getByRole("button", { name }) })
    .getByRole("button", { name: words });
const hasFocus = async (what: Locator): Promise<boolean> =>
  await what.evaluate((el) => el === document.activeElement);
const isOnScreen = async (what: Locator): Promise<boolean> =>
  await what.evaluate((el) => {
    const { bottom, top } = el.getBoundingClientRect();
    const panel = el.closest(".wk-panel")!.getBoundingClientRect();
    return top >= panel.top && bottom <= panel.bottom;
  });
const inSight = async (one: Locator): Promise<void> => {
  const says = one.locator(".wiki-change__state");
  await expect.poll(async () => await isOnScreen(says)).toBeTruthy();
};
const moves = async (page: Page, name: string): Promise<void> => {
  await page.evaluate((id) => {
    window.waiting?.moves(id);
  }, name);
};
const holds = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.waiting!.holds = true;
  });
};
const answers = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    for (const answer of window.waiting!.held.splice(0)) {
      answer();
    }
  });
};
const isAsked = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => window.waiting?.held.length);
};
const asked = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.waiting?.asked);

const approvesAll = (page: Page): Locator =>
  page.getByRole("button", {
    name: L("ui.wiki.approveAllListcount", { listCount: 4 }),
  });
const staysOn = async (one: Locator): Promise<void> => {
  await expect(one.getAttribute("aria-disabled")).resolves.toBe("true");
  await expect(hasFocus(one)).resolves.toBeTruthy();
};
const gets = async (one: Locator): Promise<void> => {
  await one.waitFor();
  await expect.poll(async () => await hasFocus(one)).toBeTruthy();
};

beforeAll(async () => {
  if (browser) {
    serve = await fixturePage(
      "test/fixtures/wiki-waiting.tsx",
      (code) =>
        `<!doctype html><html><head></head><body><div id="root"></div>${code}</body></html>`
    );
  }
});

afterAll(async () => {
  await closeBrowser(browser);
});

describe.skipIf(!browser)("a change to the wiki decided by keyboard", () => {
  it.each([
    // It goes down the list, after the ones that still wait.
    { asked: "", among: "the first of many", name: "Returns" },
    { asked: "", among: "the last of many", name: "Deliveries" },
    { asked: "only", among: "alone", name: "Returns" },
  ])(
    "keeps the keyboard on its card, $among, when its page changed since",
    async ({ asked: query, name }) => {
      await visit(async (page) => {
        await moves(page, name);
        const approve = button(page, name, "Approve");
        await approve.focus();
        // Held down: what has the keyboard next isn't to be pressed.
        await page.keyboard.down("Enter");
        const there = card(page, CONFLICT, name);
        await there.waitFor();
        await expect.poll(async () => await hasFocus(there)).toBeTruthy();
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        await page.keyboard.press("Enter");
        await expect(asked(page)).resolves.toStrictEqual([`approve ${name}`]);
        // What it says now is in sight, and Tab goes on in the same card.
        await inSight(there);
        await page.keyboard.press("Tab");
        await expect(
          hasFocus(there.getByRole("button").first())
        ).resolves.toBeTruthy();
      }, query);
    }
  );

  it("keeps it there too when the page changes before they decide", async () => {
    await visit(async (page) => {
      await button(page, "Returns", "Approve").focus();
      // Only what the keyboard focused shows it.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.evaluate(() => {
        window.waiting?.changes("Returns");
      });
      const there = card(page, CONFLICT, "Returns");
      await there.waitFor();
      await expect.poll(async () => await hasFocus(there)).toBeTruthy();
      await inSight(there);
      await expect(asked(page)).resolves.toStrictEqual([]);
    });
  });

  it("leaves whoever went on elsewhere before the answer where they are", async () => {
    await visit(async (page) => {
      await moves(page, "Returns");
      await holds(page);
      await button(page, "Returns", "Approve").focus();
      await page.keyboard.press("Enter");
      await isAsked(page);
      await page.keyboard.press("Tab");
      const reject = button(page, "Returns", "Reject");
      await expect(hasFocus(reject)).resolves.toBeTruthy();
      await answers(page);
      await card(page, CONFLICT, "Returns").waitFor();
      await expect(hasFocus(reject)).resolves.toBeTruthy();
    });
  });

  it("doesn't scroll for the mouse", async () => {
    await visit(async (page) => {
      // The last one that waits, which stays where it is in the list, read to its end: its top is out of sight.
      await page.setViewportSize({ height: 600, width: 1280 });
      await page.evaluate(() => {
        window.waiting?.changes("Deliveries");
      });
      await card(page, CONFLICT, "Deliveries").waitFor();
      await moves(page, "Holidays");
      const reject = button(page, "Holidays", "Reject");
      await reject.evaluate((el) => {
        const panel = el.closest(".wk-panel")!;
        panel.scrollTop +=
          el.getBoundingClientRect().top -
          panel.getBoundingClientRect().top -
          90;
      });
      const top = card(page, PENDING, "Holidays").locator("header");
      await expect(isOnScreen(top)).resolves.toBeFalsy();
      // By the text it proposes: the buttons go down in the card, for it to say over them that the page has changed.
      const words = page.locator(".wiki-op", {
        has: page.getByRole("button", { name: "Holidays" }),
      });
      const height = async (): Promise<number> =>
        await words.evaluate((el) => el.getBoundingClientRect().bottom);
      const before = await height();
      await button(page, "Holidays", "Approve").click();
      const there = card(page, CONFLICT, "Holidays");
      await there.waitFor();
      await expect.poll(async () => await hasFocus(there)).toBeTruthy();
      // What the card now says above is made up for as the next frame is drawn.
      await expect
        .poll(async () => Math.abs((await height()) - before))
        .toBeLessThan(1);
    });
  });

  it("goes on from the next one when it is approved, as before", async () => {
    await visit(async (page) => {
      await button(page, "Returns", "Approve").focus();
      await page.keyboard.press("Enter");
      const next = card(page, PENDING, "Opening hours");
      await expect.poll(async () => await hasFocus(next)).toBeTruthy();
      await expect(card(page, PENDING, "Returns").count()).resolves.toBe(0);
    });
  });

  it("stays on one decided before as it is undone", async () => {
    await visit(async (page) => {
      await button(page, "Returns", "Approve").click();
      await page
        .getByRole("button", { name: L("ui.wiki.recentlyDecided") })
        .click();
      await button(page, "Returns", "Undo").focus();
      await page.keyboard.press("Enter");
      const there = card(page, "Undone", "Returns");
      await there.waitFor();
      await expect.poll(async () => await hasFocus(there)).toBeTruthy();
    });
  });
});

// It works for a while, with the keyboard on it.
describe.skipIf(!browser)("a button of the wiki that takes its time", () => {
  it.each([
    { changed: ["Holidays"], next: "the one whose page changed" },
    { changed: [], next: "the word that nothing waits" },
  ])(
    "approving all keeps the keyboard, asks once, and goes on from $next",
    async ({ changed }) => {
      await visit(async (page) => {
        await Promise.all(
          changed.map(async (name) => {
            await moves(page, name);
          })
        );
        await holds(page);
        const all = approvesAll(page);
        await all.focus();
        // Held down all the way: neither the button nor what has the keyboard next is to be pressed by it.
        await page.keyboard.down("Enter");
        await isAsked(page);
        await page.keyboard.down("Enter");
        await staysOn(all);
        await page.keyboard.up("Enter");
        await page.keyboard.down("Enter");
        await page.keyboard.down("Enter");
        await staysOn(all);
        await answers(page);
        await gets(
          changed.length > 0 ? card(page, CONFLICT, "Holidays") : calm(page)
        );
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        await expect(asked(page)).resolves.toStrictEqual(["approve all 4"]);
      });
    }
  );

  it("approving all leaves whoever went on elsewhere before the answer where they are", async () => {
    await visit(async (page) => {
      await holds(page);
      await approvesAll(page).focus();
      await page.keyboard.press("Enter");
      await isAsked(page);
      await page.keyboard.press("Shift+Tab");
      const closes = page.getByTitle(L("ui.wiki.closeEsc"));
      await expect(hasFocus(closes)).resolves.toBeTruthy();
      await answers(page);
      await calm(page).waitFor();
      await expect(hasFocus(closes)).resolves.toBeTruthy();
    });
  });

  it("approving all doesn't scroll for the mouse", async () => {
    await visit(async (page) => {
      // The one left is longer than the window.
      await page.setViewportSize({ height: 420, width: 1280 });
      await moves(page, "Returns");
      await approvesAll(page).click();
      const left = card(page, CONFLICT, "Returns");
      await gets(left);
      await expect(isOnScreen(left)).resolves.toBeFalsy();
      await expect(
        left.evaluate((el) => el.closest(".wk-panel")!.scrollTop)
      ).resolves.toBe(0);
    });
  });

  it.each([
    { asked: "only", name: "Returns", next: "the new one" },
    { asked: "", name: "Deliveries", next: "the nearest one" },
  ])(
    "a change made again keeps the keyboard, also for whoever gives up, and goes on from $next",
    async ({ asked: query, name }) => {
      await visit(async (page) => {
        await page.evaluate(() => {
          window.waiting?.changes("Returns");
        });
        const redo = page.getByRole("button", {
          name: L("ui.wiki.regenerateChange"),
        });
        const sending = page.getByRole("button", {
          name: L("ui.wiki.sendingSource"),
        });
        const question = page.getByRole("dialog");
        await redo.focus();
        await page.keyboard.press("Enter");
        await question.waitFor();
        await page.keyboard.press("Escape");
        await question.waitFor({ state: "detached" });
        await gets(redo);
        await expect(asked(page)).resolves.toStrictEqual([]);

        await holds(page);
        await page.keyboard.press("Enter");
        await question.waitFor();
        await page.keyboard.down("Enter");
        await isAsked(page);
        await question.waitFor({ state: "detached" });
        await gets(sending);
        await staysOn(sending);
        await page.keyboard.down("Enter");
        await answers(page);
        await gets(card(page, PENDING, name));
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        await expect(asked(page)).resolves.toStrictEqual([
          "make Returns again",
        ]);
      }, query);
    }
  );

  it.each([
    { asked: "source&none", next: "Refunds", waiting: "nothing" },
    { asked: "source", next: "Returns", waiting: "others" },
  ])(
    "a page suggested with $waiting waiting keeps the keyboard, and goes on from a card of the list",
    async ({ asked: query, next }) => {
      await visit(async (page) => {
        await holds(page);
        const suggest = page.getByRole("button", {
          name: L("ui.wiki.suggestPage"),
        });
        await suggest.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("dialog").waitFor();
        await page.keyboard.press("Enter");
        await isAsked(page);
        await staysOn(
          page.getByRole("button", { name: L("ui.wiki.sendingSource") })
        );
        await answers(page);
        await card(page, PENDING, "Refunds").waitFor();
        await gets(card(page, PENDING, next));
        await expect(asked(page)).resolves.toStrictEqual([
          "suggest from manual",
        ]);
      }, query);
    }
  );
});
