// The line around the card the person is on, as a real browser draws it on the board: beside the window of that card,
// around the button that has the keyboard, and once, not twice, around the card that has it. In every look, light and
// dark, on every kind of card. It is read from the picture of the page (test/fixtures/board-keys.tsx) and not from the
// style sheet, where the line was all along with nobody seeing it. Playwright's Chromium when this machine has it,
// otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SKINS } from "../src/shared/skins";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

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

// The colors of an Omarchy desktop are a look too (App.tsx).
const LOOKS = [...SKINS, "desktop"].flatMap((skin) =>
  ["light", "dark"].map((theme) => ({ skin, theme }))
);

const visit = async (
  check: (page: Page) => Promise<void>,
  width = 1400
): Promise<void> => {
  const page = await browser!.newPage({
    // Two dots to a pixel: half a pixel of a line is one of them.
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    viewport: { height: 700, width },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "to-do", async () => {
      await page.goto(FIXTURE_PAGE);
      await page.waitForSelector('[data-card="t:water"]');
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

type Color = [red: number, green: number, blue: number];
// From outside the card to inside it, a dot at a time, through its left side and through its top.
interface Edge {
  left: Color[];
  top: Color[];
}
const AROUND = 8;
// Past the round corner.
const ALONG = 24;
const INSIDE = 6;
const edgeOf = async (page: Page, card: string): Promise<Edge> => {
  const box = await page.locator(`[data-card="${card}"]`).boundingBox();
  if (!box) {
    throw new Error(`${card} is not on the page`);
  }
  const size = AROUND + ALONG + 2;
  const picture = await page.screenshot({
    clip: {
      height: size,
      width: size,
      x: Math.floor(box.x) - AROUND,
      y: Math.floor(box.y) - AROUND,
    },
  });
  return await page.evaluate(
    async ({ across, along, png }) => {
      const answer = await fetch(`data:image/png;base64,${png}`);
      const bitmap = await createImageBitmap(await answer.blob());
      const brush = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
        "2d",
        { willReadFrequently: true }
      );
      brush?.drawImage(bitmap, 0, 0);
      const dot = (x: number, y: number): Color => {
        const [red = 0, green = 0, blue = 0] =
          brush?.getImageData(x, y, 1, 1).data ?? [];
        return [red, green, blue];
      };
      const way = Array.from({ length: across }, (_, n) => n);
      return {
        left: way.map((x) => dot(x, along)),
        top: way.map((y) => dot(along, y)),
      };
    },
    {
      across: (AROUND + INSIDE) * 2,
      along: (AROUND + ALONG) * 2,
      png: picture.toString("base64"),
    }
  );
};
const inEveryLook = async (page: Page, card: string): Promise<Edge[]> => {
  const edges: Edge[] = [];
  for (const look of LOOKS) {
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    await page.evaluate(({ skin, theme }) => {
      Object.assign(document.documentElement.dataset, { skin, theme });
    }, look);
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    await untilStill(page);
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    edges.push(await edgeOf(page, card));
  }
  return edges;
};

const light = (part: number): number => {
  const v = part / 255;
  return v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = ([red, green, blue]: Color): number =>
  0.2126 * light(red) + 0.7152 * light(green) + 0.0722 * light(blue);
const contrast = (one: Color, other: Color): number => {
  const [a, b] = [luminance(one), luminance(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
// What can be told apart from what is beside it, by who sees less (WCAG 1.4.11).
const SEEN = 3;
// How many lines the card has now, on its way in, that it had not before. A line is seen both over what was there and
// over the card.
const linesOf = (now: Color[], before: Color[]): number =>
  now
    .map(
      (color, at) =>
        contrast(color, before[at]!) >= SEEN &&
        contrast(color, before.at(-1)!) >= SEEN
    )
    .filter((isLine, at, all) => isLine && all[at - 1] !== true).length;
// The looks in which the card has any other number of lines around it than this one.
const without = (lines: number, now: Edge[], before: Edge[]): string[] =>
  LOOKS.flatMap(({ skin, theme }, at) =>
    (["left", "top"] as const).flatMap((side) => {
      const drawn = linesOf(now[at]![side], before[at]![side]);
      return drawn === lines ? [] : [`${skin} ${theme}, ${side}: ${drawn}`];
    })
  );

const isMarked = async (page: Page, card: string): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("[data-card].focus")].map(
            (el) => el.dataset.card
          )
        )
    )
    .toStrictEqual([card]);
};
// Whether the keyboard is on the card itself, on something in it, or somewhere else.
const keyboard = async (page: Page, card: string): Promise<string> =>
  await page.locator(`[data-card="${card}"]`).evaluate((el) => {
    if (el === document.activeElement) {
      return "on it";
    }
    return el.contains(document.activeElement) ? "in it" : "elsewhere";
  });
const goTo = async (page: Page, card: string, key: string): Promise<void> => {
  for (let steps = 0; steps < 60; steps += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one step after the other
    if ((await keyboard(page, card)) === "on it") {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one step after the other
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never got to ${card}`);
};
// A click with the mouse, which then goes away: under it a card is drawn in another way.
const click = async (page: Page, card: string): Promise<void> => {
  await page.locator(`[data-card="${card}"] .bd-c-title`).click();
  await page.mouse.move(0, 0);
};

const DONE = "m:q-sown";
const ROUTINE = "r:seeds";
const WATER = "t:water";
const KINDS = [
  { card: WATER, kind: "a to-do" },
  { card: "m:q-dug", kind: "one an agent is on" },
  { card: "m:q-one", kind: "one that waits for the person" },
  { card: DONE, kind: "one that is done" },
];

describe.skipIf(!browser)("the card the person is on", () => {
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

  it.each(KINDS)(
    "has a line around it while its window is open: $kind",
    async ({ card }) => {
      await visit(
        async (page) => {
          const before = await inEveryLook(page, card);
          await click(page, card);
          await page.locator(".bd-side").waitFor();
          await isMarked(page, card);
          await expect(keyboard(page, card)).resolves.toBe("elsewhere");
          const now = await inEveryLook(page, card);
          expect(without(1, now, before)).toStrictEqual([]);
        },
        // The window opens over the last column, but for the start of it on a page as wide as this.
        card === DONE ? 2700 : undefined
      );
    }
  );

  it.each(KINDS.filter(({ card }) => card !== DONE))(
    "has a line around it with the keyboard on a button in it: $kind",
    async ({ card }) => {
      await visit(async (page) => {
        const before = await inEveryLook(page, card);
        await goTo(page, card, "Tab");
        await page.keyboard.press("Tab");
        await expect(keyboard(page, card)).resolves.toBe("in it");
        await isMarked(page, card);
        const now = await inEveryLook(page, card);
        expect(without(1, now, before)).toStrictEqual([]);
      });
    }
  );

  it.each([...KINDS, { card: ROUTINE, kind: "a routine" }])(
    "has one line, and not two, with the keyboard on it: $kind",
    async ({ card }) => {
      await visit(async (page) => {
        const before = await inEveryLook(page, card);
        // Tab goes past a routine.
        await goTo(page, card, card === ROUTINE ? "ArrowDown" : "Tab");
        await isMarked(page, card);
        const now = await inEveryLook(page, card);
        expect(without(1, now, before)).toStrictEqual([]);
      });
    }
  );

  it("has a line around it after a click that opens nothing, and none once the person leaves it", async () => {
    await visit(async (page) => {
      const before = await inEveryLook(page, ROUTINE);
      await click(page, ROUTINE);
      await isMarked(page, ROUTINE);
      const now = await inEveryLook(page, ROUTINE);
      expect(without(1, now, before)).toStrictEqual([]);
      await page.keyboard.press("ArrowUp");
      await isMarked(page, WATER);
      const after = await inEveryLook(page, ROUTINE);
      expect(without(0, after, before)).toStrictEqual([]);
    });
  });

  it("has none on its way with the pointer, nor in the place it left, and has it again once let go", async () => {
    await visit(async (page) => {
      // The cards slide to their places as the board opens.
      await untilStill(page);
      const line = async (what: string): Promise<string> =>
        await page
          .locator(what)
          .evaluate((el) => getComputedStyle(el).outlineStyle);
      const title = await page
        .locator(`[data-card="${WATER}"] .bd-c-title`)
        .boundingBox();
      await page.mouse.move(title!.x + 20, title!.y + 8);
      await page.mouse.down();
      await isMarked(page, WATER);
      await page.mouse.move(title!.x + 60, title!.y + 12, { steps: 4 });
      await page.locator(".bd-clone").waitFor();
      await expect(line(".bd-clone")).resolves.toBe("none");
      await expect(line(`[data-card="${WATER}"].ghost`)).resolves.toBe("none");
      await page.mouse.up();
      await page.locator(".bd-clone").waitFor({ state: "detached" });
      await isMarked(page, WATER);
      await expect(line(`[data-card="${WATER}"]`)).resolves.toBe("solid");
    });
  });
});
