// The board with a column scrolled, and with cards that come above the one the person is on, in a real browser: only
// there does a column scroll, and a card move under the pointer between the press and the release of a click.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SKINS } from "../src/shared/skins";
import type { BoardKeys } from "./fixtures/board-keys";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

declare global {
  interface Window {
    board?: BoardKeys;
    // Each slide the cards set off, in order: the card, and how far from its place it starts.
    slides?: { card: string; x: number; y: number }[];
    // The cards that came in as new ones.
    entries?: string[];
    // Where the card that is watched was in each frame.
    tops?: number[];
    // The cards still in the air in the frame after one is let go.
    flying?: number;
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
  screen = COMPUTER,
  prepare?: (page: Page) => Promise<void>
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
    await prepare?.(page);
    await page.addInitScript(keepSlides);
    await serve(page.context());
    const last = search.includes("long") ? "t:24" : "t:water";
    await untilReady(page, `card ${last}`, async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}`);
      await page.waitForSelector(`[data-card="${last}"]`);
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

const html = (code: string): string =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`;
beforeAll(async () => {
  serve = await fixturePage("test/fixtures/board-keys.tsx", html);
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser)("the board, with a column scrolled", () => {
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

  it("asks who does a to-do inside the window, with its card far above it", async () => {
    await visit("long", async (page) => {
      await free(page, ["water"]);
      await click(page, "t:water");
      await isOpen(page, "t:water");
      await wheel(page, "todo", END);
      await expect(topOf(page, "t:water")).resolves.toBeLessThan(-200);
      await page.locator(".bd-side-foot .ink").press("Enter");
      const answer = page.locator(".bd-pop [role=menuitem]:focus");
      await answer.waitFor();
      const box = await answer.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(0);
    });
  });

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

// By agent, Cedar's lane is above the one of the to-dos that nobody has. By sector too, with one sector.
const group = async (page: Page, by: string): Promise<void> => {
  await page.getByRole("button", { exact: true, name: by }).click();
  await page.locator(".bd-lane").first().waitFor();
  await atRest(page);
};
const free = async (page: Page, ids: string[]): Promise<void> => {
  await page.evaluate((all) => {
    for (const id of all) {
      window.board?.free(id);
    }
  }, ids);
  await drawn(page);
  await atRest(page);
};
// The middle of the title: no button is there.
const pointAt = async (page: Page, id: string): Promise<void> => {
  const title = await page.locator(`${cardOf(id)} .bd-c-title`).boundingBox();
  if (!title) {
    throw new Error(`There is no card ${id}`);
  }
  await page.mouse.move(title.x + 20, title.y + 5);
  await page.mouse.move(title.x + 24, title.y + 7);
  await drawn(page);
  await atRest(page);
};
const leaveBoard = async (page: Page): Promise<void> => {
  await page.locator(".bd-date").hover();
  await drawn(page);
  await atRest(page);
};
const lanesAt = async (page: Page): Promise<number> =>
  await page
    .locator(".bd-wrap")
    .evaluate(({ scrollTop }) => Math.round(scrollTop));
// The card has the keyboard, and all of it is in what the board shows.
const isWhole = async (page: Page, id: string): Promise<boolean> =>
  await page.locator(cardOf(id)).evaluate((card) => {
    const { bottom, top } = card.getBoundingClientRect();
    const board = card.closest(".bd-wrap")?.getBoundingClientRect();
    return (
      card === document.activeElement &&
      top > (board?.top ?? 0) &&
      bottom < (board?.bottom ?? 0)
    );
  });
// From the first card of the second lane to one far below, with the board still on its way there.
const goDown = async (page: Page): Promise<void> => {
  await page.locator(cardOf("t:down1")).focus();
  for (let cards = 0; cards < 6; cards += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
    await page.keyboard.press("ArrowDown");
  }
};
// The board stopped scrolling.
const rested = async (page: Page): Promise<void> => {
  await expect
    .poll(async () => {
      const was = await lanesAt(page);
      await page.waitForTimeout(300);
      return (await lanesAt(page)) - was;
    })
    .toBe(0);
};
// Where the card was in each frame, from right before something happens until all is at rest. One pixel is the lift of
// the card under the mouse, which the browser may drop for a frame.
const farthest = async (
  page: Page,
  id: string,
  happens: () => Promise<void>
): Promise<number> => {
  await page.evaluate((card) => {
    const tops: number[] = [];
    window.tops = tops;
    const look = (): void => {
      if (window.tops === tops) {
        const top = document
          .querySelector(`[data-card="${card}"]`)
          ?.getBoundingClientRect().top;
        tops.push(top ?? Number.NaN);
        requestAnimationFrame(look);
      }
    };
    look();
  }, id);
  await drawn(page);
  await happens();
  await drawn(page);
  await atRest(page);
  await drawn(page);
  return await page.evaluate(() => {
    const tops = window.tops ?? [];
    window.tops = undefined;
    const [first = Number.NaN] = tops;
    return Math.max(...tops.map((top) => Math.abs(top - first)));
  });
};
const add = async (page: Page, ids: string[], place = 0): Promise<void> => {
  for (const id of ids) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
    await page.evaluate(
      ([card, at]) => {
        window.board?.add(card, at);
      },
      [id, place] as const
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
    await page.locator(cardOf(`t:${id}`)).waitFor();
  }
};
const STILL = 1.5;
// What was owed for a card to stay is given back: nothing is left of it on the page.
const isAsItWas = async (page: Page): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(() => ({
          over: document.querySelector("[data-over]") !== null,
          rooms: [
            ...document.querySelectorAll<HTMLElement>(
              ".bd-wrap, .bd-cols, .bd-lane"
            ),
          ]
            .map(({ style }) => style.marginTop + style.paddingBottom)
            .join(""),
        }))
    )
    .toStrictEqual({ over: false, rooms: "" });
};
const NEWS = ["n1", "n2", "n3", "n4", "n5"];

describe.skipIf(!browser)("the card that the person is on", () => {
  // Without `long`, everything fits in this window: there is nowhere to scroll to.
  const TALL: BrowserContextOptions = {
    viewport: { height: 1100, width: 1280 },
  };
  const TALLER: BrowserContextOptions = {
    viewport: { height: 1500, width: 1280 },
  };

  it.each([
    { by: "By agent", hand: "mouse", search: "" },
    { by: "By agent", hand: "keyboard", search: "pg" },
    { by: "By sector", hand: "mouse", search: "pg&sectors" },
    { by: "By sector", hand: "keyboard", search: "sectors" },
  ])(
    "stays in its place as others come in a lane above, $by, with the $hand ($search)",
    async ({ by, hand, search }) => {
      await visit(
        search,
        async (page) => {
          await free(page, ["water"]);
          await group(page, by);
          if (hand === "mouse") {
            await pointAt(page, "t:water");
          } else {
            await page.locator(cardOf("t:water")).focus();
            await page.keyboard.press("Shift");
          }
          await expect(
            farthest(page, "t:water", async () => {
              // Enough for a part of a pixel with each one to be seen.
              await add(page, [...NEWS, "n6", "n7", "n8", "n9"]);
            })
          ).resolves.toBeLessThan(STILL);
          // They did make the lane above taller.
          await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
          if (hand === "mouse") {
            await page.mouse.down();
            await page.waitForTimeout(80);
            await page.mouse.up();
          } else {
            await page.keyboard.press("Enter");
          }
          await isOpen(page, "t:water");
        },
        TALL
      );
    }
  );

  it("takes the click on its button after others come", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        await pointAt(page, "t:water");
        const box = await page
          .locator(`${cardOf("t:water")} .bd-go`)
          .boundingBox();
        await page.mouse.move((box?.x ?? 0) + 10, (box?.y ?? 0) + 10);
        await page.evaluate((ids) => {
          for (const id of ids) {
            window.board?.add(id, 0);
          }
        }, NEWS);
        await page.locator(cardOf("t:n5")).waitFor();
        await atRest(page);
        await page.mouse.down();
        await page.mouse.up();
        await page.locator(".bd-pop").waitFor();
        await expect(page.locator(".bd-side").count()).resolves.toBe(0);
      },
      TALL
    );
  });

  it("stays in its place as the keyboard goes to the question asked about it, and back", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        await page.locator(cardOf("t:water")).focus();
        await page.keyboard.press("Shift");
        await add(page, NEWS);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
        await expect(
          farthest(page, "t:water", async () => {
            await page.keyboard.press("s");
            await page.locator(".bd-pop [role=menuitem]:focus").waitFor();
            await add(page, ["n6", "n7"]);
            await page.keyboard.press("Escape");
            await page.locator(`${cardOf("t:water")}:focus`).waitFor();
          })
        ).resolves.toBeLessThan(STILL);
      },
      TALL
    );
  });

  it.each(["no-preference", "reduce"] as const)(
    "goes to where the board has it once the person leaves (motion: %s)",
    async (reducedMotion) => {
      await visit(
        "pg",
        async (page) => {
          await free(page, ["water"]);
          await group(page, "By agent");
          const before = await topOf(page, "t:water");
          await pointAt(page, "t:water");
          await add(page, NEWS);
          await atRest(page);
          await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
          await slides(page);
          await page.locator(".bd-date").hover();
          await expect.poll(async () => await lanesAt(page)).toBe(0);
          const slid = await slides(page);
          expect(slid?.some(({ card }) => card === "t:water")).toBe(
            reducedMotion === "no-preference"
          );
          await atRest(page);
          await isAsItWas(page);
          await expect(topOf(page, "t:water")).resolves.toBeGreaterThan(
            before + 100
          );
          // And the same when it is the keyboard that leaves.
          await page.locator(cardOf("t:water")).focus();
          await page.keyboard.press("Shift");
          await add(page, ["last"]);
          await expect(lanesAt(page)).resolves.toBeGreaterThan(50);
          await page.keyboard.press("/");
          await expect.poll(async () => await lanesAt(page)).toBe(0);
          await isAsItWas(page);
        },
        { ...TALLER, reducedMotion }
      );
    }
  );

  it("stays in its place when a lane above gets shorter, with the board at its top", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await add(page, NEWS);
        await group(page, "By agent");
        const before = await topOf(page, "t:water");
        await pointAt(page, "t:water");
        await expect(
          farthest(page, "t:water", async () => {
            await page.evaluate(() => {
              window.board?.dropTask("n1");
              window.board?.dropTask("n2");
            });
            await page.locator(cardOf("t:n2")).waitFor({ state: "detached" });
          })
        ).resolves.toBeLessThan(STILL);
        await leaveBoard(page);
        await isAsItWas(page);
        await expect(topOf(page, "t:water")).resolves.toBeLessThan(
          before - 100
        );
      },
      TALLER
    );
  });

  const UP = Array.from({ length: 12 }, (_, n) => `up${n + 1}`);
  const DOWN = Array.from({ length: 8 }, (_, n) => `down${n + 1}`);
  // Two lanes with more than the window has room for, and the board scrolled for the second to be in the middle of it.
  const scrolled = async (page: Page, id: string): Promise<void> => {
    await add(page, UP, 100);
    await add(page, DOWN, 200);
    await free(page, DOWN);
    await group(page, "By agent");
    await page.locator(cardOf(`t:${id}`)).evaluate((card) => {
      card.scrollIntoView({ block: "center" });
    });
    await drawn(page);
  };

  it.each([
    { how: "in the middle", id: "down2" },
    { how: "at the end", id: "down8" },
  ])(
    "stays in its place as the lane above changes, with the board $how",
    async ({ id }) => {
      await visit("pg", async (page) => {
        await scrolled(page, id);
        const at = await lanesAt(page);
        expect(at).toBeGreaterThan(300);
        await pointAt(page, `t:${id}`);
        await expect(
          farthest(page, `t:${id}`, async () => {
            // The last of the lane above, in sight for the second card below it.
            await add(page, ["new", "newer"], 150);
          })
        ).resolves.toBeLessThan(STILL);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(at + 100);
        await expect(
          farthest(page, `t:${id}`, async () => {
            await page.evaluate(() => {
              for (const gone of ["new", "newer", "up12", "up11"]) {
                window.board?.dropTask(gone);
              }
            });
            await page.locator(cardOf("t:up11")).waitFor({ state: "detached" });
          })
        ).resolves.toBeLessThan(STILL);
        // The board was not at its top, and stays where it is.
        const top = await topOf(page, `t:${id}`);
        await leaveBoard(page);
        await isAsItWas(page);
        await expect(topOf(page, `t:${id}`)).resolves.toBeCloseTo(top, -1);
      });
    }
  );

  it.each([
    { how: "right away", late: 0 },
    // As on a busy computer, which takes seconds to get there.
    { how: "seconds later", late: 5000 },
  ])(
    "is in sight at the end of the arrows' way, with others coming $how",
    async ({ late }) => {
      await visit("pg", async (page) => {
        await scrolled(page, "down1");
        await goDown(page);
        await page.evaluate((ms) => {
          const now = performance.now.bind(performance);
          performance.now = () => now() + ms;
          window.board?.add("new", 150);
          window.board?.add("newer", 150);
        }, late);
        await page.locator(cardOf("t:newer")).waitFor();
        await expect
          .poll(async () => await isWhole(page, "t:down7"))
          .toBeTruthy();
      });
    }
  );

  it("reaches the card after its own lane changes without a scrollend event", async () => {
    await visit("pg", async (page) => {
      await scrolled(page, "down1");
      await page.evaluate(() => {
        document.addEventListener(
          "scrollend",
          (event) => {
            event.stopPropagation();
          },
          { capture: true }
        );
        // oxlint-disable-next-line typescript/unbound-method -- called below on the element it was asked of
        const { scrollIntoView: nativeScroll } = HTMLElement.prototype;
        HTMLElement.prototype.scrollIntoView = function scrollIntoView(
          options
        ) {
          // Keep the initial arrow scroll in progress until the new cards arrive.
          if (document.querySelector('[data-card="t:own1"]')) {
            nativeScroll.call(this, options);
          }
        };
      });
      await goDown(page);
      await expect(isWhole(page, "t:down7")).resolves.toBeFalsy();
      const position = async (): Promise<{
        card: number;
        lane: number | undefined;
      }> =>
        await page.locator(cardOf("t:down7")).evaluate((card: HTMLElement) => ({
          card: card.offsetTop,
          lane: card.closest<HTMLElement>(".bd-col")?.offsetTop,
        }));
      const before = await position();
      await page.evaluate(() => {
        for (const id of ["own1", "own2", "own3"]) {
          window.board?.add(id, 160);
          window.board?.free(id);
        }
      });
      await page.locator(cardOf("t:own3")).waitFor();
      const after = await position();
      expect(after.lane).toBe(before.lane);
      expect(after.card).toBeGreaterThan(before.card);
      await expect
        .poll(async () => await isWhole(page, "t:down7"))
        .toBeTruthy();
    });
  });

  // Said to the page, and not done: the browser may keep a real wheel waiting until the board is there.
  it.each(["the wheel", "the scroll bar", "a key"])(
    "doesn't take the board back once the person scrolls away on the arrows' way, with %s",
    async (by) => {
      await visit("pg", async (page) => {
        await scrolled(page, "down1");
        await goDown(page);
        await page.locator(".bd-wrap").evaluate((board, used) => {
          const told = { bubbles: true };
          board.dispatchEvent(
            {
              "a key": new KeyboardEvent("keydown", { ...told, key: "PageUp" }),
              "the scroll bar": new PointerEvent("pointerdown", told),
              "the wheel": new WheelEvent("wheel", told),
            }[used] ?? new Event("none")
          );
          board.scrollTo({ behavior: "instant", top: 0 });
        }, by);
        // The browser may still draw some frames of the way it was on.
        await rested(page);
        const at = await lanesAt(page);
        await expect(isWhole(page, "t:down7")).resolves.toBeFalsy();
        await add(page, ["new"], 150);
        await expect(lanesAt(page)).resolves.toBe(at);
      });
    }
  );

  it("is let go below the window, once the arrows' way is done and others come right above it", async () => {
    await visit("pg", async (page) => {
      await scrolled(page, "down1");
      await goDown(page);
      await expect
        .poll(async () => await isWhole(page, "t:down7"))
        .toBeTruthy();
      await drawn(page);
      const more = Array.from({ length: 6 }, (_, n) => `more${n + 1}`);
      await add(page, more, 160);
      await free(page, more);
      await expect(isWhole(page, "t:down7")).resolves.toBeFalsy();
      await expect(
        farthest(page, "t:down7", async () => {
          await add(page, ["new"], 150);
        })
      ).resolves.toBeLessThan(STILL);
    });
  });

  it("is the one of the mouse or of the keyboard, whichever was used last", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        await page.locator(cardOf("t:buy")).focus();
        await pointAt(page, "t:water");
        await expect(
          farthest(page, "t:water", async () => {
            await add(page, NEWS, 50);
          })
        ).resolves.toBeLessThan(STILL);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
        // And the other way around, with the mouse in the lane that gets taller.
        await page.locator(".bd-field input").focus();
        await leaveBoard(page);
        await isAsItWas(page);
        await pointAt(page, "t:buy");
        await page.locator(cardOf("t:water")).focus();
        await page.keyboard.press("Shift");
        await expect(
          farthest(page, "t:water", async () => {
            await add(page, ["more", "still"], 50);
          })
        ).resolves.toBeLessThan(STILL);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
      },
      TALLER
    );
  });

  it("is the field that adds a to-do too, until the keyboard leaves it", async () => {
    await visit("long&pg", async (page) => {
      const field = page.locator(".bd-add input");
      await field.focus();
      await page.keyboard.type("Buy");
      const top = async (): Promise<number> =>
        await field.evaluate((el) => el.getBoundingClientRect().top);
      const before = await top();
      await page.evaluate(() => {
        window.board?.stops("job1");
      });
      await page.locator(".bd-stuck-row").first().waitFor();
      await atRest(page);
      await expect(top()).resolves.toBeCloseTo(before, 0);
      await page.locator(".bd-field input").focus();
      await isAsItWas(page);
      await expect(top()).resolves.toBeGreaterThan(before + 40);
    });
  });

  it("goes where the person takes it by choosing what to see", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        const before = await topOf(page, "t:water");
        await pointAt(page, "t:water");
        await page.keyboard.press("/");
        await page.keyboard.type("water");
        await page.locator(cardOf("t:buy")).waitFor({ state: "detached" });
        await atRest(page);
        await expect(topOf(page, "t:water")).resolves.toBeLessThan(
          before - 100
        );
        await isAsItWas(page);
      },
      TALL
    );
  });

  it("lets the board back to its top as the person searches, also with a long list left", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        await pointAt(page, "t:water");
        await add(page, [...NEWS, "n6", "n7", "n8", "n9"]);
        await atRest(page);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
        await page.keyboard.press("/");
        // All the to-dos, and not the routine that is with them.
        await page.keyboard.type("to do");
        await page
          .locator('[data-card^="r:"]')
          .first()
          .waitFor({ state: "detached" });
        await atRest(page);
        await expect(page.locator(cardOf("t:n9")).count()).resolves.toBe(1);
        await expect(lanesAt(page)).resolves.toBe(0);
        await isAsItWas(page);
      },
      TALL
    );
  });

  it("isn't covered by what stopped as the person scrolls the board", async () => {
    await visit("long&pg", async (page) => {
      await group(page, "By agent");
      await pointAt(page, "t:buy");
      await page.evaluate(() => {
        window.board?.stops("job1");
      });
      await page.locator(".bd-stuck-row").first().waitFor();
      await atRest(page);
      const underTitles = async (): Promise<string | undefined> =>
        await page.evaluate(() => {
          const title = document.querySelector(".bd-ch");
          const { bottom = 0, left = 0 } = title?.getBoundingClientRect() ?? {};
          const under = document.elementFromPoint(left + 60, bottom + 4);
          return under?.closest(".bd-stuck, .bd-wrap")?.className;
        });
      await expect(underTitles()).resolves.toBe("bd-wrap");
      await page.mouse.wheel(0, 200);
      await expect
        .poll(async () => await lanesAt(page))
        .toBeGreaterThanOrEqual(200);
      await drawn(page);
      await expect(underTitles()).resolves.toBe("bd-wrap");
    });
  });

  it("goes back after a minute with nobody there, and is let go from then on", async () => {
    await visit(
      "pg",
      async (page) => {
        await free(page, ["water"]);
        await group(page, "By agent");
        await pointAt(page, "t:water");
        await expect(
          farthest(page, "t:water", async () => {
            await add(page, NEWS);
          })
        ).resolves.toBeLessThan(STILL);
        await expect(lanesAt(page)).resolves.toBeGreaterThan(100);
        await page.clock.fastForward(61_000);
        await expect.poll(async () => await lanesAt(page)).toBe(0);
        await isAsItWas(page);
        const before = await topOf(page, "t:water");
        await add(page, ["later", "latest"]);
        await atRest(page);
        await expect(lanesAt(page)).resolves.toBe(0);
        await isAsItWas(page);
        await expect(topOf(page, "t:water")).resolves.toBeGreaterThan(
          before + 100
        );
      },
      TALLER,
      async (page) => {
        await page.clock.install();
      }
    );
  });

  it("stays in its place as the files of what is done are found, after the cards", async () => {
    await visit("long", async (page) => {
      await free(page, ["water"]);
      // The tallest column of the lane above is the one of what is done.
      await page.evaluate(() => {
        for (let n = 1; n <= 24; n += 1) {
          window.board?.dropTask(String(n));
        }
      });
      await page.locator(cardOf("t:24")).waitFor({ state: "detached" });
      await group(page, "By agent");
      await page.locator(cardOf("t:water")).evaluate((card) => {
        card.scrollIntoView({ block: "center" });
      });
      await drawn(page);
      await pointAt(page, "t:water");
      const done = Array.from({ length: 24 }, (_, n) => `job${n + 1}`);
      const files = page.locator(".dc-board-doc");
      await expect(
        farthest(page, "t:water", async () => {
          await page.evaluate((ids) => {
            window.board?.hold("docByArtifact");
            for (const id of ids) {
              window.board?.delivers(id);
            }
          }, done);
          await expect
            .poll(
              async () => await page.evaluate(() => window.board?.waits() ?? 0)
            )
            .toBe(1);
          await atRest(page);
          const before = await lanesAt(page);
          await expect(files.count()).resolves.toBe(0);
          await page.evaluate(() => {
            window.board?.letGo();
          });
          await expect.poll(async () => await files.count()).toBe(24);
          await expect(lanesAt(page)).resolves.toBeGreaterThan(before + 300);
        })
      ).resolves.toBeLessThan(STILL);
    });
  });

  const JOBS = ["job1", "job2", "job3"];

  it.each([
    { hand: "mouse", search: "long" },
    { hand: "keyboard", search: "long&pg" },
  ])(
    "lets all that stopped be seen once the person goes to it, with the $hand ($search)",
    async ({ hand, search }) => {
      await visit(search, async (page) => {
        const card = "t:buy";
        // It was opened, and closed: the keyboard is still there.
        await pointAt(page, card);
        await page.mouse.down();
        await page.mouse.up();
        await isOpen(page, card);
        await page.keyboard.press("Escape");
        await page.locator(".bd-side").waitFor({ state: "detached" });
        await atRest(page);
        await expect(
          farthest(page, card, async () => {
            await page.evaluate((ids) => {
              for (const id of ids) {
                window.board?.stops(id);
              }
            }, JOBS);
            await page.locator(".bd-stuck-more").waitFor();
          })
        ).resolves.toBeLessThan(STILL);
        const more = page.locator(".bd-stuck-more");
        const isSeen = async (): Promise<boolean> =>
          await more.evaluate((el) => {
            const { left, top } = el.getBoundingClientRect();
            return document.elementFromPoint(left + 5, top + 5) === el;
          });
        await expect(isSeen()).resolves.toBeFalsy();
        await (hand === "mouse"
          ? page.locator(".bd-stuck-row .bd-stuck-msg").first().hover()
          : more.focus());
        await isAsItWas(page);
        await atRest(page);
        await expect(isSeen()).resolves.toBeTruthy();
      });
    }
  );

  it.each([
    { by: "All", hand: "mouse", search: "long" },
    { by: "All", hand: "keyboard", search: "long&pg" },
    { by: "By agent", hand: "mouse", search: "long&pg" },
    { by: "By sector", hand: "keyboard", search: "long&sectors" },
  ])(
    "stays in its place as what stopped comes and goes, $by, with the $hand ($search)",
    async ({ by, hand, search }) => {
      await visit(search, async (page) => {
        if (by !== "All") {
          await group(page, by);
        }
        // The first of its column: what comes over the columns is right above it.
        const card = search.includes("pg")
          ? "reply:q-job24:cedar"
          : "m:q-job24";
        if (hand === "mouse") {
          await pointAt(page, card);
        } else {
          await page.locator(cardOf(card)).focus();
          await page.keyboard.press("Shift");
        }
        const rows = page.locator(".bd-stuck-row");
        await expect(rows.count()).resolves.toBeLessThan(2);
        for (const id of JOBS) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
          await expect(
            farthest(page, card, async () => {
              await page.evaluate((job) => {
                window.board?.stops(job);
              }, id);
              await page
                .locator(cardOf(card.replace("job24", id)))
                .waitFor({ state: "detached" });
            })
          ).resolves.toBeLessThan(STILL);
        }
        await expect(rows.count()).resolves.toBe(2);
        // It is seen, over the titles, and the card below them can be pressed.
        const seen = await page.evaluate((id) => {
          const row = document
            .querySelector(".bd-stuck-row")
            ?.getBoundingClientRect();
          const first = document
            .querySelector(`[data-card="${id}"]`)
            ?.getBoundingClientRect();
          return {
            card: document
              .elementFromPoint((first?.left ?? 0) + 30, (first?.top ?? 0) + 3)
              ?.closest<HTMLElement>("[data-card]")?.dataset.card,
            stopped:
              document
                .elementFromPoint((row?.left ?? 0) + 60, (row?.top ?? 0) + 25)
                ?.closest(".bd-stuck-row") !== null,
          };
        }, card);
        expect(seen).toStrictEqual({ card, stopped: true });
        for (const id of ["lost", ...JOBS]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
          await expect(
            farthest(page, card, async () => {
              await page.evaluate((job) => {
                window.board?.goesAgain(job);
              }, id);
              await drawn(page);
            })
          ).resolves.toBeLessThan(STILL);
        }
        await expect(rows.count()).resolves.toBe(0);
        await page.evaluate(() => {
          window.board?.stops("job1");
        });
        await rows.first().waitFor();
        await (hand === "mouse"
          ? leaveBoard(page)
          : page.locator(".bd-field input").focus());
        await isAsItWas(page);
        const [stopped, columns] = await page.evaluate(() => [
          document.querySelector(".bd-stuck")?.getBoundingClientRect().bottom,
          document.querySelector(".bd-wrap")?.getBoundingClientRect().top,
        ]);
        expect(columns).toBeCloseTo(stopped ?? 0, 0);
      });
    }
  );
});

// The cards that slid since the last time it was asked, each of them once.
const slidOf = async (page: Page): Promise<string[]> => {
  const slid = await slides(page);
  return [...new Set(slid?.map(({ card }) => card))];
};

describe.skipIf(!browser)("the cards and less motion", () => {
  const BY_MOTION = ["All", "By agent", "By sector"].flatMap((view) =>
    (["no-preference", "reduce"] as const).map((reducedMotion) => ({
      reducedMotion,
      view,
    }))
  );
  // Everything fits in this window.
  const TALL: BrowserContextOptions = {
    viewport: { height: 1100, width: 1280 },
  };

  it.each(BY_MOTION)(
    "move on their way only for who didn't ask for less ($view, motion: $reducedMotion)",
    async ({ reducedMotion, view }) => {
      await visit(
        "sectors",
        async (page) => {
          const isStill = reducedMotion === "reduce";
          if (view !== "All") {
            await group(page, view);
          }
          const regrouped = await slidOf(page);
          // One comes above the others.
          await add(page, ["new"]);
          const came = await slidOf(page);
          // One goes to another column.
          await page.evaluate(() => {
            window.board?.asks("dug");
          });
          await page.locator(`[data-col="you"] ${cardOf("m:q-dug")}`).waitFor();
          const changed = await slidOf(page);
          // And one goes away.
          await page.evaluate(() => {
            window.board?.dropTask("new");
          });
          await page.locator(cardOf("t:new")).waitFor({ state: "detached" });
          const left = await slidOf(page);
          const entered = await page.evaluate(() => window.entries);
          const todos = ["t:buy", "t:water"];
          // Without motion, no card at all. With it, these do, whatever the others make room for.
          const among = (cards: string[], ids: string[]): string[] =>
            isStill ? cards : cards.filter((card) => ids.includes(card));
          expect({
            came: among(came, todos),
            changed: among(changed, ["m:q-dug"]),
            entered,
            left: among(left, todos),
            regrouped: regrouped.length > 0,
          }).toStrictEqual(
            isStill
              ? {
                  came: [],
                  changed: [],
                  entered: [],
                  left: [],
                  regrouped: false,
                }
              : {
                  came: todos,
                  changed: ["m:q-dug"],
                  entered: ["t:new"],
                  left: todos,
                  regrouped: view !== "All",
                }
          );
        },
        { ...TALL, reducedMotion }
      );
    }
  );

  it.each(BY_MOTION)(
    "are taken where they are let go ($view, motion: $reducedMotion)",
    async ({ reducedMotion, view }) => {
      await visit(
        "sectors",
        async (page) => {
          const isStill = reducedMotion === "reduce";
          if (view !== "All") {
            await group(page, view);
            await slides(page);
          }
          const from = await page.locator(cardOf("t:water")).boundingBox();
          const to = await page.locator(cardOf("t:buy")).boundingBox();
          if (!from || !to) {
            throw new Error("Nothing to drag, or nowhere to drop it");
          }
          await page.mouse.move(from.x + 40, from.y + 40);
          await page.mouse.down();
          await page.mouse.move(to.x + 40, to.y + 10, { steps: 10 });
          await expect
            .poll(async () => (await topOf(page, "t:buy")) > to.y + 20)
            .toBeTruthy();
          // It tilts as it is picked up, and stays like that in the air.
          const tilts = await page
            .locator(".bd-clone")
            .evaluate((card) => card.getAnimations().length);
          await page.evaluate(() => {
            addEventListener(
              "pointerup",
              () => {
                requestAnimationFrame(() => {
                  window.flying = document.querySelectorAll(".bd-clone").length;
                });
              },
              { once: true }
            );
          });
          await page.mouse.up();
          await expect
            .poll(async () => await page.evaluate(() => window.flying))
            .toBeDefined();
          await expect
            .poll(
              async () =>
                await page.locator(".bd-clone, .bd-card.ghost").count()
            )
            .toBe(0);
          await atRest(page);
          const slid = await slidOf(page);
          expect({
            ...(await page.evaluate(() => ({
              entered: window.entries,
              flying: window.flying,
            }))),
            slid,
            tilts,
          }).toStrictEqual(
            isStill
              ? { entered: [], flying: 0, slid: [], tilts: 0 }
              : {
                  entered: ["t:water"],
                  flying: 1,
                  slid: ["t:buy"],
                  tilts: 1,
                }
          );
          // In its new place on the page, and for the core too.
          await expect
            .poll(
              async () =>
                await page.evaluate(() => ({
                  isAbove:
                    (window.board?.kept("water")?.position ?? 0) <
                    (window.board?.kept("buy")?.position ?? 0),
                  order: [
                    ...document.querySelectorAll<HTMLElement>(
                      '[data-card^="t:"]'
                    ),
                  ].map(({ dataset }) => dataset.card),
                }))
            )
            .toStrictEqual({ isAbove: true, order: ["t:water", "t:buy"] });
        },
        { ...TALL, reducedMotion }
      );
    }
  );

  it("slide from where they are once the person takes motion back", async () => {
    await visit(
      "",
      async (page) => {
        await add(page, ["new"]);
        const before = await topOf(page, "t:new");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await add(page, ["newer"], -1);
        const slid = await slides(page);
        await atRest(page);
        const after = await topOf(page, "t:new");
        expect(after).toBeGreaterThan(before + 20);
        expect(slid?.find(({ card }) => card === "t:new")?.y).toBeCloseTo(
          before - after,
          -1
        );
        await expect(
          page.evaluate(() => window.entries)
        ).resolves.toStrictEqual(["t:newer"]);
      },
      { ...TALL, reducedMotion: "reduce" }
    );
  });
});

// Every color in the picture of the page, on the lines that are asked for: from one place to the right, a dot at a time.
interface Line {
  length: number;
  x: number;
  y: number;
}
const colorsOf = async (page: Page, lines: Line[]): Promise<string[][]> => {
  const picture = await page.screenshot();
  return await page.evaluate(
    async ({ asked, png }) => {
      const answer = await fetch(`data:image/png;base64,${png}`);
      const bitmap = await createImageBitmap(await answer.blob());
      const brush = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
        "2d",
        { willReadFrequently: true }
      );
      brush?.drawImage(bitmap, 0, 0);
      return asked.map(({ length, x, y }) => {
        const dots = brush?.getImageData(x, y, length, 1).data ?? [];
        const colors = Array.from({ length }, (_, n) =>
          dots.slice(n * 4, n * 4 + 3).join(" ")
        );
        return [...new Set(colors)];
      });
    },
    { asked: lines, png: picture.toString("base64") }
  );
};
// The colors of an Omarchy desktop are a look too (App.tsx), and a page may have none.
const LOOKS = [...SKINS, "desktop", ""].flatMap((skin) =>
  ["light", "dark"].map((theme) => ({ skin, theme }))
);
const wear = async (
  page: Page,
  look: (typeof LOOKS)[number]
): Promise<void> => {
  await page.evaluate(({ skin, theme }) => {
    const { dataset } = document.documentElement;
    dataset.theme = theme;
    if (skin === "") {
      delete dataset.skin;
    } else {
      dataset.skin = skin;
    }
  }, look);
};
// What is wrong in the page in each look, by the name of the look.
const wrongInLooks = async (
  page: Page,
  wrongs: () => Promise<string[]>
): Promise<string[]> => {
  const found: string[] = [];
  for (const look of LOOKS) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
    await wear(page, look);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
    await untilStill(page);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
    const wrong = await wrongs();
    found.push(...wrong.map((what) => `${look.skin} ${look.theme}: ${what}`));
  }
  return found;
};

describe.skipIf(!browser)("what passes for the page of the board", () => {
  it.each([
    { by: "By agent", screen: COMPUTER, search: "long", where: "a computer" },
    {
      by: "By sector",
      screen: COMPUTER,
      search: "long&sectors",
      where: "a computer",
    },
    { by: "By agent", screen: PHONE, search: "long&pg", where: "a phone" },
  ])(
    "is of its color in every look, with cards under the titles, $by on $where",
    async ({ by, screen, search }) => {
      await visit(
        search,
        async (page) => {
          await group(page, by);
          // The cards go under the titles, which stay.
          await page.locator(".bd-wrap").evaluate((el) => {
            el.scrollTop = 400;
          });
          await rested(page);
          // Without the words of the titles, all that is left there is what is behind them.
          await page.addStyleTag({
            content: ".bd-ch > * { visibility: hidden; }",
          });
          const { face, titles, under } = await page.evaluate(() => {
            const { innerWidth } = window;
            // Above the words, behind them, and right before the title starts to fade.
            const heights = [0.1, 0.5, 0.75];
            const shown = [...document.querySelectorAll(".bd-ch")]
              .map((title) => title.getBoundingClientRect())
              .filter(({ left }) => left < innerWidth);
            const [first] = document.querySelectorAll(".bd-now-faces button");
            const { left = 0, top = 0 } = first?.getBoundingClientRect() ?? {};
            return {
              face: {
                length: 2,
                x: Math.round(left) - 2,
                y: Math.round(top) + 12,
              },
              titles: shown.flatMap((title) =>
                heights.map((part) => {
                  const x = Math.ceil(title.left);
                  const end = Math.min(innerWidth, Math.floor(title.right));
                  return {
                    length: end - x,
                    x,
                    y: Math.floor(title.top + title.height * part),
                  };
                })
              ),
              // The room between two cards isn't at all of them.
              under: shown.map((title) =>
                heights.some((part) =>
                  document
                    .elementsFromPoint(
                      title.left + 20,
                      title.top + title.height * part
                    )
                    .some((el) => el.closest("[data-card]"))
                )
              ),
            };
          });
          expect(under.slice(0, 2)).toStrictEqual([true, true]);
          const wrong: string[] = [];
          for (const { skin, theme } of LOOKS) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
            await wear(page, { skin, theme });
            // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
            await untilStill(page);
            // At the edge, beside the faces, there is nothing but the page. On a phone the titles reach the edge.
            const beside = { length: 4, x: 4, y: face.y };
            // oxlint-disable-next-line eslint/no-await-in-loop -- one look at a time
            const [[color] = [], ...seen] = await colorsOf(page, [
              beside,
              face,
              ...titles,
            ]);
            if (seen.some((colors) => colors.join(" | ") !== color)) {
              wrong.push(`${skin} ${theme}: ${color}, and ${seen.join(" | ")}`);
            }
          }
          expect(wrong).toStrictEqual([]);
        },
        screen
      );
    }
  );

  it("is of its color around the face that is chosen, and around the one a to-do is taken to", async () => {
    await visit("long", async (page) => {
      const face = page.locator('.bd-now-faces [data-who="cedar"]');
      // The line that passes for the page, and the one that is seen around it.
      const lines = async (): Promise<string[]> =>
        await face.evaluate((el) => {
          const board = el.closest(".bd");
          const color = board ? getComputedStyle(board).backgroundColor : "";
          return getComputedStyle(el)
            .boxShadow.split(/, (?=rgb)/u)
            .map((line) => (line.startsWith(`${color} `) ? "page" : "seen"));
        });
      await expect(lines()).resolves.toStrictEqual(["page"]);
      await face.click();
      await expect.poll(lines).toStrictEqual(["page", "seen"]);
      await face.click();
      await expect.poll(lines).toStrictEqual(["page"]);
      const from = await page.locator(cardOf("t:2")).boundingBox();
      const to = await face.boundingBox();
      if (!from || !to) {
        throw new Error("Nothing to drag, or no face to take it to");
      }
      await page.mouse.move(from.x + 40, from.y + 40);
      await page.mouse.down();
      await page.mouse.move(to.x + 10, to.y + 10, { steps: 10 });
      await expect.poll(lines).toStrictEqual(["page", "seen"]);
      await page.mouse.up();
      await expect.poll(lines).toStrictEqual(["page"]);
    });
  });
});

describe.skipIf(!browser)("the faces together on a task", () => {
  it("have around them and between them the color of the card they are on, in every look", async () => {
    // The line around a small face is a dot and a half wide: with two dots for each, some are all of it.
    const dots = 2;
    await visit(
      "",
      async (page) => {
        // Two agents are on it: they are together on its card, and larger in the card open beside the board.
        await click(page, "m:q-dug");
        await page.locator(".bd-side .bd-crew.big").waitFor();
        await untilStill(page);
        // From the card to the edge of the first face, and right before the second one, which is over the first.
        const [small = [], large = []] = await page.evaluate(
          (scale) =>
            ["[data-card]", ".bd-side"].map((card) =>
              [...document.querySelectorAll(`${card} .bd-crew-face`)].map(
                (face, n) => {
                  const { height, left, top } = face.getBoundingClientRect();
                  const length = n === 0 ? 10 : 2;
                  return {
                    length,
                    x: Math.floor(left * scale) - length,
                    y: Math.round((top + height / 2) * scale),
                  };
                }
              )
            ),
          dots
        );
        expect([small.length, large.length]).toStrictEqual([2, 2]);
        const wrong = await wrongInLooks(page, async () => {
          const seen = await colorsOf(page, [...small, ...large]);
          return [seen.slice(0, 2), seen.slice(2)].flatMap((card) =>
            new Set(card.flat()).size === 1
              ? []
              : [card.map((colors) => colors.join(" | ")).join(", and ")]
          );
        });
        expect(wrong).toStrictEqual([]);
      },
      { ...COMPUTER, deviceScaleFactor: dots }
    );
  });
});

describe.skipIf(!browser)("the titles of the board's columns", () => {
  it.each([
    { by: "", view: "all together" },
    { by: "By agent", view: "by agent" },
  ])(
    "have what is said beside them on their own line, in every look, $view",
    async ({ by }) => {
      await visit("", async (page) => {
        if (by) {
          await group(page, by);
        }
        await expect(page.locator(".bd-ch .hint").count()).resolves.toBe(2);
        const wrong = await wrongInLooks(
          page,
          async () =>
            await page.evaluate(() =>
              [...document.querySelectorAll(".bd-ch")].flatMap((head) => {
                const [title, words] = ["h2", ".hint"].map((part) =>
                  head.querySelector(part)?.getBoundingClientRect()
                );
                if (!title || !words) {
                  return [];
                }
                const away =
                  (words.top + words.bottom - title.top - title.bottom) / 2;
                return Math.abs(away) < 1
                  ? []
                  : [`${head.textContent} is ${away} away`];
              })
            )
        );
        expect(wrong).toStrictEqual([]);
      });
    }
  );
});

describe.skipIf(!browser)("the faces at the top of the board", () => {
  it("have around them and between them the color of the page, in every look", async () => {
    // With two dots for each, the line around a face is four of them wide.
    const dots = 2;
    await visit(
      "both",
      async (page) => {
        const faces = page.locator(".bd-now-faces button");
        await expect(faces.count()).resolves.toBe(2);
        // Beside the board there is only the page. Then right before each face: the second one is over the first.
        const lines = await faces.evaluateAll(
          (all, scale) =>
            all.flatMap((face, n) => {
              const { height, left, top } = face.getBoundingClientRect();
              const y = Math.round((top + height / 2) * scale);
              const before = {
                length: 2,
                x: Math.floor(left * scale) - 3,
                y,
              };
              return n === 0 ? [{ length: 4, x: 8, y }, before] : [before];
            }),
          dots
        );
        const wrong = await wrongInLooks(page, async () => {
          const seen = await colorsOf(page, lines);
          return new Set(seen.flat()).size === 1
            ? []
            : [seen.map((colors) => colors.join(" | ")).join(", and ")];
        });
        expect(wrong).toStrictEqual([]);
      },
      { ...COMPUTER, deviceScaleFactor: dots }
    );
  });
});

// Each quiet button that shares its line, with the button beside it, or the words when there is none, and how far its
// middle is from theirs. Two buttons of one height have the top and the foot as far from each other.
const besideQuiet = async (page: Page): Promise<string[]> =>
  await page.evaluate(() =>
    [...document.querySelectorAll(".bd .bd-btn.quiet")].flatMap((button) => {
      const line = button.closest(".bd-acts, .bd-stuck-row, .bd-side-foot");
      const other =
        line?.querySelector(".bd-btn:not(.quiet)") ??
        line?.querySelector(".cost");
      if (!other) {
        return [];
      }
      const [mine, its] = [button, other].map((el) =>
        el.getBoundingClientRect()
      );
      const away = mine && its && mine.top + mine.bottom - its.top - its.bottom;
      return [
        `${button.textContent}, ${other.textContent}: ${Math.round(Number(away) / 2)}`,
      ];
    })
  );
// The looks in which they aren't these, each level with what is beside it, and what is seen instead.
const notLevel = async (page: Page, lines: string[]): Promise<string[]> => {
  const level = lines.map((line) => `${line}: 0`).join("; ");
  return await wrongInLooks(page, async () => {
    const seen = await besideQuiet(page);
    return seen.join("; ") === level ? [] : [seen.join("; ")];
  });
};

describe.skipIf(!browser)("the quiet buttons of a board", () => {
  const ON_CARDS = [
    "See, Try again",
    "Refuse, Approve",
    "Refuse, Approve",
    "Cancel, Answer",
  ];

  it("are level with the button beside them, on the cards and in the line of what stopped", async () => {
    await visit("", async (page) => {
      await expect(notLevel(page, ON_CARDS)).resolves.toStrictEqual([]);
    });
  });

  it("are level with the button beside them in the open card", async () => {
    await visit("", async (page) => {
      await click(page, "m:q-dug");
      await page.locator(".bd-side-foot").waitFor();
      await expect(
        notLevel(page, [...ON_CARDS, "Stop, Open in the conversation"])
      ).resolves.toStrictEqual([]);
      // The part that was handed on, which the person may cancel.
      await page.locator(".bd-story button").click();
      await page.locator(".bd-side .bd-close-actions").waitFor();
      await expect(
        notLevel(page, [
          ...ON_CARDS,
          "Cancel request, Open in the conversation",
        ])
      ).resolves.toStrictEqual([]);
      await click(page, "t:water");
      await isOpen(page, "t:water");
      await expect(
        notLevel(page, [...ON_CARDS, "Delete, Start"])
      ).resolves.toStrictEqual([]);
    });
  });
});

describe.skipIf(!browser)("what is quiet outside the person's board", () => {
  let serveQuiet: typeof serve;
  beforeAll(async () => {
    serveQuiet = await fixturePage("test/fixtures/quiet-words.tsx", html);
  });
  const see = async (
    search: string,
    what: string,
    check: (page: Page) => Promise<void>
  ): Promise<void> => {
    const context = await browser?.newContext(COMPUTER);
    const page = await context?.newPage();
    if (!page) {
      throw new Error("There is no browser");
    }
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await serveQuiet(page.context());
      await untilReady(page, what, async () => {
        await page.goto(`${FIXTURE_PAGE}?${search}`);
        await page.locator(what).first().waitFor();
      });
      await check(page);
      expect(errors).toStrictEqual([]);
    } finally {
      await context?.close();
    }
  };

  it("is level with what is beside it on a team's board", async () => {
    await see("", ".tb-said-acts", async (page) => {
      await page.getByRole("button", { exact: true, name: "Edit" }).click();
      await page.locator("[data-comment] .bd-acts").waitFor();
      await expect(
        notLevel(page, ["Cancel, Save", "Delete, Created by Raven"])
      ).resolves.toStrictEqual([]);
    });
  });

  it("keeps the hours when the routines wait apart from the words above them", async () => {
    await see("hours", '[role="tab"]', async (page) => {
      await page.getByRole("tab", { exact: true, name: "Agents" }).click();
      const from = page.locator('input[type="time"]').first();
      await from.waitFor();
      const { apart, room, wide } = await from.evaluate((field) => {
        const line = field.parentElement;
        const above = line?.previousElementSibling;
        if (!line || !above) {
          throw new Error("The hours are not under their words");
        }
        return {
          // Besides the room that the words leave under them, as any paragraph does.
          apart:
            line.getBoundingClientRect().top -
            above.getBoundingClientRect().bottom -
            Number(getComputedStyle(above).marginBottom.replace("px", "")),
          room: line.getBoundingClientRect().width,
          wide: field.getBoundingClientRect().width,
        };
      });
      expect(Math.round(apart)).toBe(6);
      // A field is as wide as its hour. With all of the line for each, the two would share it in halves.
      expect(wide).toBeLessThan(room / 3);
    });
  });
});
