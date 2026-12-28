// The board with a column scrolled, in a real browser: only there does a column scroll, and a card move under the
// pointer between the press and the release of a click. Playwright's Chromium when this machine has it, otherwise the
// Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { BoardKeys } from "./fixtures/board-keys";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    board?: BoardKeys;
    // Each slide the cards set off, in order: the card, and how far from its place it starts.
    slides?: { card: string; x: number; y: number }[];
    // The cards that came in as new ones.
    entries?: string[];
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
  expect: { poll: { timeout: 10_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

// Kept as they are set off: a slide is over in less than a second, and a busy machine may look later than that.
const keepSlides = (): void => {
  const slides: NonNullable<Window["slides"]> = [];
  const entries: string[] = [];
  Object.assign(window, { entries, slides });
  // oxlint-disable-next-line typescript/unbound-method -- called below on the element it was asked of
  const { animate: slide } = Element.prototype;
  Element.prototype.animate = function animate(frames, options) {
    const card = this instanceof HTMLElement ? this.dataset.card : undefined;
    const from = Array.isArray(frames) ? frames[0]?.transform : undefined;
    // A card that is new to the board comes in with a scale, and slides from nowhere.
    if (card !== undefined && typeof from === "string") {
      const { m11, m41, m42 } = new DOMMatrix(from);
      if (m11 >= 1) {
        slides.push({ card, x: Math.round(m41), y: Math.round(m42) });
      } else {
        entries.push(card);
      }
    }
    return slide.call(this, frames, options);
  };
};

// Every card is in its place: as the board opens they come in one after the other, and the one under the pointer lifts.
const atRest = async (page: Page): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () =>
            [...document.querySelectorAll("[data-card]")].flatMap((card) =>
              card
                .getAnimations()
                .filter(({ playState }) => playState === "running")
            ).length
        )
    )
    .toBe(0);
};

const COMPUTER: BrowserContextOptions = {
  viewport: { height: 800, width: 1280 },
};
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 800, width: 390 },
};

const visit = async (
  search: string,
  check: (page: Page) => Promise<void>,
  screen = COMPUTER
): Promise<void> => {
  const context = await browser?.newContext(screen);
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.addInitScript(keepSlides);
    await serve(page.context());
    await untilReady(page, "card t:24", async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}`);
      await page.waitForSelector('[data-card="t:24"]');
    });
    await atRest(page);
    await page.evaluate(() => {
      window.slides?.splice(0);
      window.entries?.splice(0);
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};

const cardOf = (id: string): string => `[data-card="${id}"]`;
const topOf = async (page: Page, id: string): Promise<number> =>
  await page
    .locator(cardOf(id))
    .evaluate((card) => Math.round(card.getBoundingClientRect().top));
const scrolledTo = async (page: Page, column: string): Promise<number> =>
  await page
    .locator(`[data-col="${column}"]`)
    .evaluate((el) => Math.round(el.scrollTop));
// Two frames: what was asked of the page is drawn by then, and so is what follows from it.
const drawn = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    for (let frames = 0; frames < 2; frames += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one frame after the other
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
  });
};
// The wheel over the column, and nothing else: no card is touched, and the board is not drawn again.
const wheel = async (
  page: Page,
  column: string,
  far: number
): Promise<void> => {
  const el = page.locator(`[data-col="${column}"]`);
  const box = await el.boundingBox();
  if (!box) {
    throw new Error(`There is no column ${column}`);
  }
  const end = await el.evaluate(
    ({ clientHeight, scrollHeight }) => scrollHeight - clientHeight
  );
  const to = Math.min(far, end);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, far);
  await expect
    .poll(async () => Math.abs((await scrolledTo(page, column)) - to))
    .toBeLessThan(2);
  await drawn(page);
  await atRest(page);
};
const END = 100_000;
// The to-dos that are whole in what the column shows, from the top. How many depends on the letters of the machine.
const inSight = async (page: Page): Promise<string[]> =>
  await page.locator('[data-col="todo"]').evaluate((column) => {
    const shown = column.getBoundingClientRect();
    return [...column.querySelectorAll<HTMLElement>('[data-card^="t:"]')]
      .filter((card) => {
        const { bottom, top } = card.getBoundingClientRect();
        return top >= shown.top && bottom <= shown.bottom;
      })
      .map((card) => card.dataset.card ?? "");
  });
// What slid since the last time it was asked.
const slides = async (page: Page): Promise<Window["slides"]> => {
  await drawn(page);
  return await page.evaluate(() => window.slides?.splice(0));
};
// As a person does: the button stays down for a moment, and the page may be drawn again meanwhile.
const click = async (page: Page, id: string): Promise<void> => {
  const title = await page.locator(`${cardOf(id)} .bd-c-title`).boundingBox();
  if (!title) {
    throw new Error(`There is no card ${id}`);
  }
  await page.mouse.move(title.x + 20, title.y + 5);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();
};
const isOpen = async (page: Page, id: string): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(() =>
          document.querySelector(".bd-side")?.getAttribute("aria-label")
        )
    )
    .toBe(id.replace("t:", "To do: "));
};

describe.skipIf(!browser)("the board, with a column scrolled", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/board-keys.tsx",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each(["long", "long&pg"])(
    "opens a card with the first click, and slides none (%s)",
    async (search) => {
      await visit(search, async (page) => {
        for (const far of [300, END]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one click after the other
          await wheel(page, "todo", far);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one click after the other
          const [, card = ""] = await inSight(page);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one click after the other
          await click(page, card);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one click after the other
          await isOpen(page, card);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one click after the other
          await page.keyboard.press("Escape");
        }
        await expect(slides(page)).resolves.toStrictEqual([]);
      });
    }
  );

  it.each(["long", "long&pg"])(
    "opens a card with the first tap on a phone (%s)",
    async (search) => {
      await visit(
        search,
        async (page) => {
          await page.locator('[data-col="todo"]').evaluate((el) => {
            el.scrollTop = 300;
          });
          await drawn(page);
          const [, card = ""] = await inSight(page);
          await page.locator(`${cardOf(card)} .bd-c-title`).tap();
          await isOpen(page, card);
          await expect(slides(page)).resolves.toStrictEqual([]);
        },
        PHONE
      );
    }
  );

  it("slides none as Tab and the arrows take the column along", async () => {
    await visit("long", async (page) => {
      await page.locator(cardOf("t:3")).focus();
      for (let stops = 0; stops < 8; stops += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one stop after the other
        await page.keyboard.press("Tab");
      }
      await expect(scrolledTo(page, "todo")).resolves.toBeGreaterThan(200);
      for (let cards = 0; cards < 6; cards += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
        await page.keyboard.press("ArrowDown");
      }
      // With the column still on its way there.
      await page.keyboard.press("Enter");
      await isOpen(page, "t:13");
      await expect(slides(page)).resolves.toStrictEqual([]);
    });
  });

  it("slides a card that changes places from where it was seen", async () => {
    await visit("long", async (page) => {
      await wheel(page, "todo", 300);
      const [third, fifth] = [
        await topOf(page, "t:3"),
        await topOf(page, "t:5"),
      ];
      // Before the card "3", which is the fifth of the column.
      await page.evaluate(() => {
        window.board?.move("5", 4);
      });
      await expect
        .poll(async () => (await topOf(page, "t:4")) > third + 20)
        .toBeTruthy();
      const slid = await slides(page);
      const step = Math.round((fifth - third) / 2);
      expect(slid?.map(({ card }) => card)).toStrictEqual([
        "t:5",
        "t:3",
        "t:4",
      ]);
      expect(slid?.[0]?.y).toBeCloseTo(2 * step, -1);
      expect(slid?.[1]?.y).toBeCloseTo(-step, -1);
      expect(slid?.[2]?.y).toBeCloseTo(-step, -1);
    });
  });

  it.each([
    { far: 300, how: "scrolled" },
    // Without the card, this column is shorter and is taken back up.
    { far: END, how: "scrolled to its end" },
  ])(
    "slides a card to another column from where it was seen, $how",
    async ({ far }) => {
      await visit("long", async (page) => {
        await wheel(page, "doing", far);
        const id = far === END ? "job2" : "job19";
        const card = `m:q-${id}`;
        const before = await page.locator(cardOf(card)).boundingBox();
        await page.evaluate((asking) => {
          window.board?.asks(asking);
        }, id);
        await page.locator(`[data-col="you"] ${cardOf(card)}`).waitFor();
        const slid = await slides(page);
        const from = slid?.find((slide) => slide.card === card);
        const after = await page.locator(cardOf(card)).evaluate((el) => {
          for (const slide of el.getAnimations()) {
            slide.finish();
          }
          const { left, top } = el.getBoundingClientRect();
          return { left, top };
        });
        expect(from?.x).toBeCloseTo((before?.x ?? 0) - after.left, -1);
        expect(from?.y).toBeCloseTo((before?.y ?? 0) - after.top, -1);
      });
    }
  );

  it("slides only what moved on the screen, once a card goes from the end of a column", async () => {
    await visit("long", async (page) => {
      await wheel(page, "todo", END);
      const [above, below] = [
        await topOf(page, "t:18"),
        await topOf(page, "t:22"),
      ];
      await page.evaluate(() => {
        window.board?.dropTask("20");
      });
      await page.locator(cardOf("t:20")).waitFor({ state: "detached" });
      const slid = await slides(page);
      const cards = slid?.map(({ card }) => card);
      expect(cards).toContain("t:18");
      expect(cards).toContain("t:19");
      expect(cards).not.toContain("t:21");
      expect(cards).not.toContain("t:22");
      expect(slid?.filter(({ y }) => y > -50)).toStrictEqual([]);
      await atRest(page);
      await expect(topOf(page, "t:18")).resolves.toBeGreaterThan(above + 50);
      await expect(topOf(page, "t:22")).resolves.toBeCloseTo(below, -1);
      await click(page, "t:22");
      await isOpen(page, "t:22");
    });
  });

  it("opens a card with the first click after the window gets narrower", async () => {
    await visit("long", async (page) => {
      await page.setViewportSize({ height: 800, width: 1100 });
      await drawn(page);
      await click(page, "m:q-job23");
      await expect
        .poll(async () => await page.locator(".bd-side").count())
        .toBe(1);
      await expect(slides(page)).resolves.toStrictEqual([]);
    });
  });

  it("makes room for a to-do dragged in the column, and takes it where it is let go", async () => {
    await visit("long", async (page) => {
      await wheel(page, "todo", 300);
      const [first = "", second = "", third = ""] = await inSight(page);
      const from = await page.locator(cardOf(third)).boundingBox();
      const to = await page.locator(cardOf(first)).boundingBox();
      if (!from || !to) {
        throw new Error("Nothing to drag, or nowhere to drop it");
      }
      await page.mouse.move(from.x + 40, from.y + 40);
      await page.mouse.down();
      await page.mouse.move(to.x + 40, to.y + 10, { steps: 10 });
      await expect
        .poll(async () => (await topOf(page, first)) > to.y + 20)
        .toBeTruthy();
      const slid = await slides(page);
      expect(
        [...new Set(slid?.map(({ card }) => card))].toSorted()
      ).toStrictEqual([first, second].toSorted());
      await page.mouse.up();
      await expect
        .poll(async () => await page.evaluate(() => window.entries))
        .toStrictEqual([third]);
      await expect(page.locator(".bd-clone").count()).resolves.toBe(0);
      await atRest(page);
      await expect(topOf(page, third)).resolves.toBeCloseTo(to.y, -1);
      await expect(scrolledTo(page, "todo")).resolves.toBeCloseTo(300, -1);
    });
  });

  it("slides none for a card that comes in above what is seen", async () => {
    await visit("long", async (page) => {
      await wheel(page, "todo", 300);
      const [, card = ""] = await inSight(page);
      const before = await topOf(page, card);
      await page.evaluate(() => {
        window.board?.add("new", 0);
      });
      await page.locator(cardOf("t:new")).waitFor();
      await expect(slides(page)).resolves.toStrictEqual([]);
      await expect(topOf(page, card)).resolves.toBeCloseTo(before, -1);
      await click(page, card);
      await isOpen(page, card);
    });
  });
});
