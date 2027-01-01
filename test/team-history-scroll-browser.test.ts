// The team's history, read far down as the team changes, in a real browser: only there does a page scroll, and go back
// up once what is on it gets shorter. On the page's own code (test/fixtures/people-rows.tsx). What leaves the page
// meanwhile, and how long its place is kept: test/team-history-keeps-what-was-chosen-ui.test.tsx. Playwright's Chromium
// when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ACTIVITY_PAGE_SIZE } from "../src/shared/administration";
import type { Rows } from "./fixtures/people-rows";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    // Each row that came with a move, by its list and its place there.
    rose?: string[];
    rows?: Rows;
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
  // A busy machine takes its time to load the page and lay it out; a check that passes ends at once.
  expect: { poll: { timeout: 15_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

const WIDE: BrowserContextOptions = { viewport: { height: 800, width: 1280 } };
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 760, width: 390 },
};
const ACTIVITY = "Atividade";
const WHO_LEFT = "Quem saiu";
const listed = (page: Page, list: string): Locator =>
  page.getByRole("list", { exact: true, name: list }).getByRole("listitem");
const thereAre = async (
  page: Page,
  list: string,
  rows: number
): Promise<void> => {
  await expect.poll(async () => await listed(page, list).count()).toBe(rows);
};
const showOlder = async (page: Page, pages: number): Promise<void> => {
  await page.getByRole("button", { exact: true, name: "Mais antigos" }).click();
  await thereAre(page, ACTIVITY, pages * ACTIVITY_PAGE_SIZE);
};

interface Read {
  list: string;
  // The row being read.
  row: number;
}
// On the third page of the activity.
const PAGES = 3;
const AN_ENTRY: Read = { list: ACTIVITY, row: 2 * ACTIVITY_PAGE_SIZE + 20 };
const SOMEONE = { list: WHO_LEFT, row: 30, rows: 40 };
interface Place {
  onScreen: number;
  scrolled: number;
}
const placeOf = async (page: Page, { list, row }: Read): Promise<Place> => ({
  onScreen: await listed(page, list)
    .nth(row)
    .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
  scrolled: await page
    .locator(".page__scroll")
    .evaluate((el) => Math.round(el.scrollTop)),
});

// How many points the row being read is from where it was. The browser holds the page by whole ones, and may leave it one
// off at each change.
const strayed = async (
  page: Page,
  read: Read,
  { onScreen, scrolled }: Place
): Promise<number> => {
  const now = await placeOf(page, read);
  return Math.max(
    Math.abs(now.onScreen - onScreen),
    Math.abs(now.scrolled - scrolled)
  );
};

// Once both lists are whole and were drawn: how many of their rows are on the move. With `change`, the team changes right
// then, and they are marked: the ones that come back are others.
const onceWhole = async (
  page: Page,
  entries: number,
  change?: { lost: number }
): Promise<number> => {
  const seen = await page.waitForFunction(
    ({ change: next, lists }) => {
      const here = [
        ...document.querySelectorAll<HTMLElement>('[role="list"]'),
      ].filter(
        (el) =>
          lists.some(
            ({ list, rows }) =>
              el.ariaLabel === list && el.children.length === rows
          ) && !("before" in el.dataset)
      );
      const drawn = here.every((el) => "drawn" in el.dataset);
      for (const el of here) {
        el.dataset.drawn = "";
      }
      if (here.length < lists.length || !drawn) {
        return null;
      }
      const moving = here
        .flatMap((el) => el.getAnimations({ subtree: true }))
        .filter((a) => a.playState === "running").length;
      if (next) {
        for (const el of here) {
          el.dataset.before = "";
        }
        window.rows?.changeTeam(next.lost);
      }
      return { moving };
    },
    {
      change,
      lists: [
        { list: ACTIVITY, rows: entries },
        { list: WHO_LEFT, rows: SOMEONE.rows },
      ],
    },
    { polling: "raf" }
  );
  if (!change) {
    await expect(page.getByRole("alert").count()).resolves.toBe(0);
  }
  const { moving } = (await seen.jsonValue()) ?? { moving: -1 };
  return moving;
};

// The team changes, and again the moment the history, back whole, is no longer kept as tall as it was: before the page is
// drawn. The lists that were here by then are marked, as above.
const changeAsItIsLetGo = async (page: Page): Promise<void> => {
  await page.locator(".people-roles__history").evaluate(async (history) => {
    await new Promise<void>((resolve) => {
      const letGo = new MutationObserver(() => {
        if (history.style.minHeight === "") {
          letGo.disconnect();
          for (const el of history.querySelectorAll<HTMLElement>(
            '[role="list"]'
          )) {
            el.dataset.before = "";
          }
          window.rows?.changeTeamAtOnce();
          resolve();
        }
      });
      letGo.observe(history, { attributeFilter: ["style"] });
      window.rows?.changeTeam(0);
    });
  });
};

// The page with the first entries on it, for `look`.
const opened = async (
  options: BrowserContextOptions,
  look: (page: Page) => Promise<void>
): Promise<void> => {
  const context = await browser?.newContext(options);
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.addInitScript(() => {
      window.rose = [];
      document.addEventListener("animationstart", (e) => {
        const list =
          e.target instanceof Element && e.animationName === "rise"
            ? e.target.closest('[role="list"]')
            : null;
        if (list && e.target instanceof Element) {
          window.rose?.push(
            `${list.ariaLabel} ${[...list.children].indexOf(e.target)}`
          );
        }
      });
    });
    await serve(page.context());
    await untilReady(page, "activity", async () => {
      await page.goto(`${FIXTURE_PAGE}?lang=pt&history`);
      await listed(page, ACTIVITY).first().waitFor();
    });
    // A font that comes later gives the rows another height.
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await look(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};
// Three pages of the activity, scrolled to the row that is read.
const readFarDown = async (page: Page, read: Read): Promise<Place> => {
  await showOlder(page, 2);
  await showOlder(page, 3);
  const row = listed(page, read.list).nth(read.row);
  await row.evaluate((el) => {
    el.scrollIntoView({ behavior: "instant", block: "center" });
  });
  // The rows rise as they come, and a browser can't hold on to what moves. Whoever is reading them saw that end. The button
  // eases too as the pointer leaves it, which doesn't move the rows, and may be cut short: that one is never finished.
  await page.locator(".people-roles__history").evaluate(async (history) => {
    await Promise.all(
      history
        .getAnimations({ subtree: true })
        .filter((a) => a instanceof CSSAnimation && a.animationName === "rise")
        .map(async (rise) => await rise.finished)
    );
  });
  const place = await placeOf(page, read);
  expect(place.scrolled).toBeGreaterThan(1000);
  return place;
};
const upTo = (list: string, rows: number): string[] =>
  Array.from({ length: rows }, (_, i) => `${list} ${i}`);

describe.skipIf(!browser)("the team's history, read far down", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/people-rows.tsx",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { how: "at once", lost: 0, options: WIDE, where: "a computer" },
    { how: "after a lost answer", lost: 1, options: WIDE, where: "a computer" },
    { how: "after a lost answer", lost: 1, options: PHONE, where: "a phone" },
  ])(
    "is where it was once the server says who reads it, $how, on $where",
    async ({ lost, options }) => {
      await opened(options, async (page) => {
        const before = await readFarDown(page, AN_ENTRY);
        await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE, { lost });
        await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE);
        await expect
          .poll(async () => await strayed(page, AN_ENTRY, before))
          .toBeLessThanOrEqual(1);
      });
    }
  );

  it.each([
    { options: WIDE, read: AN_ENTRY, where: "a computer" },
    { options: PHONE, read: AN_ENTRY, where: "a phone" },
    { options: WIDE, read: SOMEONE, where: "a computer" },
    { options: PHONE, read: SOMEONE, where: "a phone" },
  ])(
    "is where it was when the team changes again as soon as it is back, $read.list, on $where",
    async ({ options, read }) => {
      await opened(options, async (page) => {
        const before = await readFarDown(page, read);
        await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE, { lost: 0 });
        const moving = await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE, {
          lost: 0,
        });
        await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE);
        await expect
          .poll(async () => await strayed(page, read, before))
          .toBeLessThanOrEqual(2);
        expect(moving).toBe(0);
      });
    }
  );

  it.each([
    { options: WIDE, where: "a computer" },
    { options: PHONE, where: "a phone" },
  ])(
    "is where it was when the team changes again before the page is drawn, on $where",
    async ({ options }) => {
      await opened(options, async (page) => {
        const before = await readFarDown(page, AN_ENTRY);
        await changeAsItIsLetGo(page);
        await onceWhole(page, PAGES * ACTIVITY_PAGE_SIZE);
        await expect
          .poll(async () => await strayed(page, AN_ENTRY, before))
          .toBeLessThanOrEqual(2);
      });
    }
  );

  it("rises as it comes, and not as it comes back", async () => {
    await opened(WIDE, async (page) => {
      // Each row up to here, once.
      const rose = async (entries: number): Promise<void> => {
        await expect
          .poll(async () => await page.evaluate(() => window.rose?.toSorted()))
          .toStrictEqual(
            [
              ...upTo(WHO_LEFT, SOMEONE.rows),
              ...upTo(ACTIVITY, entries),
            ].toSorted()
          );
      };
      await rose(ACTIVITY_PAGE_SIZE);
      await showOlder(page, 2);
      await rose(2 * ACTIVITY_PAGE_SIZE);

      const now = Date.UTC(2026, 0, 2);
      await page.evaluate((at) => window.rows?.happens(at), now);
      await onceWhole(page, 2 * ACTIVITY_PAGE_SIZE, { lost: 0 });
      await onceWhole(page, 2 * ACTIVITY_PAGE_SIZE);
      // What the change itself brought comes with the others, as still as they are.
      await expect(
        listed(page, ACTIVITY).first().locator("time").getAttribute("datetime")
      ).resolves.toBe(new Date(now).toISOString());
      // The oldest page comes with the others just back, which stay as they are.
      await showOlder(page, 3);
      await rose(3 * ACTIVITY_PAGE_SIZE);
    });
  });
});
