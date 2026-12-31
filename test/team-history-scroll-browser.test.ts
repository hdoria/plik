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
  // The row being read, and how many the list has.
  row: number;
  rows: number;
}
// An entry on the third page.
const AN_ENTRY: Read = {
  list: ACTIVITY,
  row: 2 * ACTIVITY_PAGE_SIZE + 20,
  rows: 3 * ACTIVITY_PAGE_SIZE,
};
const SOMEONE: Read = { list: WHO_LEFT, row: 30, rows: 40 };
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

// Changes the team once the list is whole and was drawn. How many of its rows were on the move then, and it is marked:
// the one that comes back is another.
const changeTeam = async (
  page: Page,
  { list, rows }: Read,
  lost = 0
): Promise<number> => {
  const changed = await page.waitForFunction(
    (of) => {
      const here = [
        ...document.querySelectorAll<HTMLElement>('[role="list"]'),
      ].find((el) => el.ariaLabel === of.list);
      if (here?.children.length !== of.rows || "before" in here.dataset) {
        return null;
      }
      if (!("drawn" in here.dataset)) {
        here.dataset.drawn = "";
        return null;
      }
      here.dataset.before = "";
      const moving = here
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === "running").length;
      window.rows?.changeTeam(of.lost);
      return { moving };
    },
    { list, lost, rows },
    { polling: "raf" }
  );
  const { moving } = (await changed.jsonValue()) ?? { moving: -1 };
  return moving;
};
const isBack = async (page: Page, { list, rows }: Read): Promise<void> => {
  await page
    .locator(`[role="list"][aria-label="${list}"]:not([data-before])`)
    .waitFor();
  await thereAre(page, list, rows);
  await expect(page.getByRole("alert").count()).resolves.toBe(0);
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
  // The rows rise as they come, and a browser can't hold on to what moves. Whoever is reading them saw that end.
  await page.locator(".people-roles__history").evaluate(async (history) => {
    await Promise.all(
      history
        .getAnimations({ subtree: true })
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
        await changeTeam(page, AN_ENTRY, lost);
        await isBack(page, AN_ENTRY);
        // The browser makes up for what left the page above only as it draws the next frame.
        await expect
          .poll(async () => await placeOf(page, AN_ENTRY))
          .toStrictEqual(before);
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
        await changeTeam(page, read);
        const moving = await changeTeam(page, read);
        await isBack(page, read);
        // Until all is back, its place is as tall as it was.
        await thereAre(page, ACTIVITY, AN_ENTRY.rows);
        await expect
          .poll(async () => ({ ...(await placeOf(page, read)), moving }))
          .toStrictEqual({ ...before, moving: 0 });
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

      const two = { ...AN_ENTRY, rows: 2 * ACTIVITY_PAGE_SIZE };
      const now = Date.UTC(2026, 0, 2);
      await page.evaluate((at) => window.rows?.happens(at), now);
      await changeTeam(page, two);
      await isBack(page, two);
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
