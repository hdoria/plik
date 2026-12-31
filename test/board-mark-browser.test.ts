// The line around the card the person is on, as a real browser draws it on the board: beside the window of that card,
// around the button that has the keyboard, and once, not twice, around the card that has it. In every look, light and
// dark, on every kind of card. On a team's board, around the card whose window is open, seen through what that window
// puts over the board. It is read from the picture of the page (test/fixtures/board-keys.tsx, and for a team's board
// test/fixtures/open-document.ts) and not from the style sheet, where the line was all along with nobody seeing it.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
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

type Serve = Awaited<ReturnType<typeof fixturePage>>;
let serve: Serve;
const html = (code: string): string =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`;

const DONE = "m:q-sown";
const DUG = "m:q-dug";
const ROUTINE = "r:seeds";
const WATER = "t:water";

// The colors of an Omarchy desktop are a look too (App.tsx).
const LOOKS = [...SKINS, "desktop"].flatMap((skin) =>
  ["light", "dark"].map((theme) => ({ skin, theme }))
);

const visit = async (
  check: (page: Page) => Promise<void>,
  { card = WATER, from = serve, search = "", width = 1400 } = {}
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
    await from(page.context());
    await untilReady(page, "to-do", async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}`);
      await page.waitForSelector(`[data-card="${card}"]`);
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
// The line, and not that of the card above.
const AROUND = 5;
// Past the round corner.
const ALONG = 24;
const INSIDE = 6;
// `whole`: read from a picture of the whole page. One of a part of it leaves out the blur of what is over it.
const edgeOf = async (
  page: Page,
  card: string,
  whole = false
): Promise<Edge> => {
  const box = await page.locator(`[data-card="${card}"]`).boundingBox();
  if (!box) {
    throw new Error(`${card} is not on the page`);
  }
  const size = AROUND + ALONG + 2;
  const corner = {
    x: Math.floor(box.x) - AROUND,
    y: Math.floor(box.y) - AROUND,
  };
  const picture = await page.screenshot(
    whole ? {} : { clip: { height: size, width: size, ...corner } }
  );
  return await page.evaluate(
    async ({ across, along, from, png }) => {
      const answer = await fetch(`data:image/png;base64,${png}`);
      const bitmap = await createImageBitmap(await answer.blob());
      const brush = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
        "2d",
        { willReadFrequently: true }
      );
      brush?.drawImage(bitmap, 0, 0);
      const dot = (x: number, y: number): Color => {
        const [red = 0, green = 0, blue = 0] =
          brush?.getImageData(from.x + x, from.y + y, 1, 1).data ?? [];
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
      from: whole ? { x: corner.x * 2, y: corner.y * 2 } : { x: 0, y: 0 },
      png: picture.toString("base64"),
    }
  );
};
const wear = async (
  page: Page,
  look: { skin: string; theme: string }
): Promise<void> => {
  await page.evaluate((to) => {
    Object.assign(document.documentElement.dataset, to);
  }, look);
  await untilStill(page);
};
const inLooks = async (
  page: Page,
  card: string,
  looks: typeof LOOKS,
  whole = false
): Promise<Edge[]> => {
  const edges: Edge[] = [];
  for (const look of looks) {
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    await wear(page, look);
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    edges.push(await edgeOf(page, card, whole));
  }
  return edges;
};
const inEveryLook = async (page: Page, card: string): Promise<Edge[]> =>
  await inLooks(page, card, LOOKS);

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
// How thick each line is, in dots, that the card has now on its way in and had not before. A line is seen both over what
// was there and over the card.
const linesOf = (now: Color[], before: Color[]): number[] => {
  const lines: number[] = [];
  let thick = 0;
  for (const [at, color] of now.entries()) {
    const isLine =
      contrast(color, before[at]!) >= SEEN &&
      contrast(color, before.at(-1)!) >= SEEN;
    if (thick > 0 && !isLine) {
      lines.push(thick);
    }
    thick = isLine ? thick + 1 : 0;
  }
  return thick > 0 ? [...lines, thick] : lines;
};
// Four dots, and one less where it is between two of them.
const WHOLE = 3;
// Where the card has any other number of lines around it than this one, or a line that is cut.
const wrong = (lines: number, now: Edge[], before: Edge[]): string[] =>
  now.flatMap((edge, at) =>
    (["left", "top"] as const).flatMap((side) => {
      const drawn = linesOf(edge[side], before[at]![side]);
      const { skin, theme } = LOOKS[at]!;
      return drawn.length === lines && drawn.every((dots) => dots >= WHOLE)
        ? []
        : [`${skin} ${theme}, ${side}: ${drawn.join(" and ") || "none"}`];
    })
  );

// This card and no other, or none at all.
const isMarked = async (page: Page, ...card: string[]): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("[data-card].focus")].map(
            (el) => el.dataset.card
          )
        )
    )
    .toStrictEqual(card);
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
const click = async (page: Page, card: string): Promise<void> => {
  await page.locator(`[data-card="${card}"] .bd-c-title`).click();
};
// Under the mouse a card is drawn in another way.
const takeMouseAway = async (page: Page): Promise<void> => {
  await page.mouse.move(0, 0);
};
// From the card itself to the first button in it.
const onButtonOf = async (page: Page, card: string): Promise<Edge[]> => {
  await page.keyboard.press("Tab");
  await expect(keyboard(page, card)).resolves.toBe("in it");
  await isMarked(page, card);
  return await inEveryLook(page, card);
};
// With its window open on a team's board: the keyboard goes into it.
const isOpen = async (page: Page, card: string): Promise<void> => {
  await isMarked(page, card);
  await expect
    .poll(
      async () =>
        await page
          .locator(".bd-side")
          .evaluate((el) => el.contains(document.activeElement))
    )
    .toBeTruthy();
};
// And another one after it. The window covers the board, so only the keyboard goes from it to a card.
const openNext = async (page: Page, card: string): Promise<void> => {
  await goTo(page, card, "Shift+Tab");
  await page.keyboard.press("Enter");
  await isOpen(page, card);
};
// How much of its column is in sight around the card.
const room = async (page: Page, card: string): Promise<number> =>
  await page.locator(`[data-card="${card}"]`).evaluate((el) => {
    const [mine, all] = [el, el.closest(".bd-col")!].map((part) =>
      part.getBoundingClientRect()
    );
    return Math.min(mine!.top - all!.top, all!.bottom - mine!.bottom);
  });
// Scrolls the column until only half of the card is in sight at this end of it.
const halfAway = async (
  page: Page,
  card: string,
  end: "bottom" | "top"
): Promise<void> => {
  await page.locator(`[data-card="${card}"]`).evaluate((el, at) => {
    const column = el.closest(".bd-col")!;
    const { height, top } = el.getBoundingClientRect();
    column.scrollTop += top + height / 2 - column.getBoundingClientRect()[at];
  }, end);
  await expect(room(page, card)).resolves.toBeLessThan(-10);
};

describe.skipIf(!browser)("the card the person is on", () => {
  beforeAll(async () => {
    serve = await fixturePage("test/fixtures/board-keys.tsx", html);
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { card: WATER, kind: "a to-do" },
    { card: DUG, kind: "one an agent is on" },
    { card: "m:q-one", kind: "one that waits for the person" },
    { card: DONE, kind: "one that is done" },
  ])(
    "has one line around it with its window open, and with the keyboard on it or on a button in it: $kind",
    async ({ card }) => {
      await visit(
        async (page) => {
          const before = await inEveryLook(page, card);
          await goTo(page, card, "Tab");
          await isMarked(page, card);
          const onIt = await inEveryLook(page, card);
          // What is done has no button.
          const inIt = card === DONE ? [] : await onButtonOf(page, card);
          await click(page, card);
          await takeMouseAway(page);
          await page.locator(".bd-side button").first().focus();
          await expect(keyboard(page, card)).resolves.toBe("elsewhere");
          await isMarked(page, card);
          const beside = await inEveryLook(page, card);
          expect({
            beside: wrong(1, beside, before),
            inIt: wrong(1, inIt, before),
            onIt: wrong(1, onIt, before),
          }).toStrictEqual({ beside: [], inIt: [], onIt: [] });
        },
        // The window opens over the last column, but for the start of it on a page as wide as this.
        { width: card === DONE ? 2700 : 1400 }
      );
    }
  );

  it("has one around a routine, clicked or with the keyboard on it, and none once the person leaves it", async () => {
    await visit(async (page) => {
      const before = await inEveryLook(page, ROUTINE);
      await click(page, ROUTINE);
      await takeMouseAway(page);
      await isMarked(page, ROUTINE);
      const clicked = await inEveryLook(page, ROUTINE);
      await page.keyboard.press("ArrowUp");
      await isMarked(page, WATER);
      const left = await inEveryLook(page, ROUTINE);
      await page.keyboard.press("ArrowDown");
      await isMarked(page, ROUTINE);
      const onIt = await inEveryLook(page, ROUTINE);
      expect({
        clicked: wrong(1, clicked, before),
        left: wrong(0, left, before),
        onIt: wrong(1, onIt, before),
      }).toStrictEqual({ clicked: [], left: [], onIt: [] });
    });
  });

  it("has all of it with the mouse still on the first card of a column", async () => {
    await visit(async (page) => {
      await wear(page, LOOKS[0]!);
      const before = await edgeOf(page, DUG);
      await click(page, DUG);
      await isMarked(page, DUG);
      await untilStill(page);
      const now = await edgeOf(page, DUG);
      expect(wrong(1, [now], [before])).toStrictEqual([]);
    });
  });

  it("has all of it as the arrows take the column along", async () => {
    await visit(
      async (page) => {
        const marked = async (): Promise<string> =>
          await page.evaluate(
            () =>
              document.querySelector<HTMLElement>("[data-card].focus")?.dataset
                .card ?? ""
          );
        // Down to the foot of what is in sight and past it, and then up past the top.
        for (const [key, times] of [
          ["ArrowDown", 16],
          ["ArrowUp", 12],
        ] as const) {
          for (let press = 0; press < times; press += 1) {
            // oxlint-disable-next-line no-await-in-loop -- one key after the other
            await page.keyboard.press(key);
          }
          // oxlint-disable-next-line no-await-in-loop -- one way after the other
          const card = await marked();
          // Two of distance and two of line.
          // oxlint-disable-next-line no-await-in-loop -- one way after the other
          await expect
            .poll(async () => await room(page, card))
            .toBeGreaterThanOrEqual(4);
        }
      },
      { search: "long" }
    );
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

  describe("on a team's board", () => {
    // Below the field for a new one, below that card, and at the top of the last column.
    const FIRST = "card";
    const NEXT = "todo-1";
    const TOP = "done-1";
    let app: Serve;
    const visitTeam = async (
      check: (page: Page) => Promise<void>,
      cards = 1
    ): Promise<void> => {
      await visit(check, {
        card: FIRST,
        from: app,
        search: `cards=${cards}#/board/team/team`,
        // The start of the last column is clear of the window.
        width: 1800,
      });
    };
    const openWith = {
      keyboard: async (page: Page, card: string): Promise<void> => {
        await goTo(page, card, "Tab");
        await page.keyboard.press("Enter");
        await isOpen(page, card);
      },
      mouse: async (page: Page, card: string): Promise<void> => {
        await click(page, card);
        await takeMouseAway(page);
        await isOpen(page, card);
      },
    };

    beforeAll(async () => {
      app = await fixturePage("test/fixtures/open-document.ts", html);
    });

    it.each(["mouse", "keyboard"] as const)(
      "has one line around it with its window open, and none once it is another's: with the %s",
      async (how) => {
        await visitTeam(async (page) => {
          await openWith[how](page, FIRST);
          const first = await inEveryLook(page, FIRST);
          const notTop = await inEveryLook(page, TOP);
          await openNext(page, TOP);
          const notFirst = await inEveryLook(page, FIRST);
          const top = await inEveryLook(page, TOP);
          expect({
            first: wrong(1, first, notFirst),
            top: wrong(1, top, notTop),
          }).toStrictEqual({ first: [], top: [] });
        });
      }
    );

    it("has one as clear through what its window puts over the board, light and dark", async () => {
      await visitTeam(async (page) => {
        const looks = LOOKS.slice(0, 2);
        await openWith.mouse(page, FIRST);
        const first = await inLooks(page, FIRST, looks, true);
        await openNext(page, TOP);
        const notFirst = await inLooks(page, FIRST, looks, true);
        expect(wrong(1, first, notFirst)).toStrictEqual([]);
      });
    });

    it("has one with the keyboard on it too, and keeps it with the keyboard once the window closes, also by the mouse", async () => {
      await visitTeam(async (page) => {
        const before = await inEveryLook(page, TOP);
        await openWith.mouse(page, FIRST);
        const beside = await inEveryLook(page, TOP);
        await openNext(page, TOP);
        await goTo(page, TOP, "Shift+Tab");
        await isMarked(page, TOP);
        const both = await inEveryLook(page, TOP);
        await page.locator(".bd-side").press("Escape");
        await page.locator(".bd-side").waitFor({ state: "detached" });
        await isMarked(page);
        await expect(keyboard(page, TOP)).resolves.toBe("on it");
        const closed = await inEveryLook(page, TOP);
        await openWith.mouse(page, TOP);
        await page.locator(".bd-side-top button").click();
        await page.locator(".bd-side").waitFor({ state: "detached" });
        await takeMouseAway(page);
        await expect(keyboard(page, TOP)).resolves.toBe("on it");
        const byMouse = await inEveryLook(page, TOP);
        await goTo(page, NEXT, "Shift+Tab");
        const left = await inEveryLook(page, TOP);
        expect({
          both: wrong(1, both, beside),
          byMouse: wrong(1, byMouse, before),
          closed: wrong(1, closed, before),
          left: wrong(0, left, before),
        }).toStrictEqual({ both: [], byMouse: [], closed: [], left: [] });
      });
    });

    it("has all of it in a column that scrolls, at its foot and at its top", async () => {
      await visitTeam(async (page) => {
        for (const [beside, card, key] of [
          ["todo-13", "todo-14", "Tab"],
          ["todo-3", "todo-2", "Shift+Tab"],
        ] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await goTo(page, beside, key);
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await halfAway(page, card, key === "Tab" ? "bottom" : "top");
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await page.keyboard.press(key);
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await expect(keyboard(page, card)).resolves.toBe("on it");
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await page.keyboard.press("Enter");
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await isOpen(page, card);
          // Two of distance and two of line.
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await expect
            .poll(async () => await room(page, card))
            .toBeGreaterThanOrEqual(4);
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await page.locator(".bd-side").press("Escape");
          // oxlint-disable-next-line no-await-in-loop -- one card after the other
          await page.locator(".bd-side").waitFor({ state: "detached" });
        }
      }, 24);
    });

    it("has none as it is carried, nor has the place it goes to, also when the press closes the window of either", async () => {
      await visitTeam(async (page) => {
        await untilStill(page);
        // The picture that goes with the pointer is taken once this is over.
        await page.evaluate(() => {
          addEventListener("dragstart", ({ target }) => {
            document.documentElement.dataset.taken =
              target instanceof Element
                ? getComputedStyle(target).outlineStyle
                : "";
          });
        });
        const lines = async (what: string): Promise<string[]> =>
          await page
            .locator(what)
            .evaluateAll((all) =>
              all.map((el) => getComputedStyle(el).outlineStyle)
            );
        const carry = async (): Promise<void> => {
          const [from, to] = await Promise.all(
            [FIRST, NEXT].map(
              async (card) =>
                (await page.locator(`[data-card="${card}"]`).boundingBox())!
            )
          );
          await page.evaluate(() => {
            delete document.documentElement.dataset.taken;
          });
          await page.mouse.move(from!.x + 40, from!.y + 20);
          await page.mouse.down();
          await page.locator(".bd-side").waitFor({ state: "detached" });
          // Before the next one, which is where it is already.
          await page.mouse.move(to!.x + 60, to!.y + 6, { steps: 6 });
          await page.locator(`[data-card="${NEXT}"].tb-before`).waitFor();
          await expect(
            lines(`[data-card="${FIRST}"].ghost, .tb-before`)
          ).resolves.toStrictEqual(["none", "none"]);
          await expect(
            page.evaluate(() => document.documentElement.dataset.taken)
          ).resolves.toBe("none");
          await isMarked(page);
          await page.mouse.up();
          await page.locator(".ghost").waitFor({ state: "detached" });
        };
        await carry();
        // Let go, it has the keyboard.
        await expect(lines(`[data-card="${FIRST}"]`)).resolves.toStrictEqual([
          "solid",
        ]);
        await openWith.mouse(page, FIRST);
        await carry();
        await openWith.mouse(page, NEXT);
        await carry();
      });
    });
  });
});
