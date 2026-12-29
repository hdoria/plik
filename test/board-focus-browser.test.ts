// The top of a board, one's own or a team's, laid out in a real browser and in the app itself
// (test/fixtures/open-document.ts): in focus its title is whole, clear of the buttons in the corner and, on a Mac, of
// the window's own, and there the room above it moves the window, without a press of anybody's lost to it. Out of focus
// and on a phone it stays where it was. Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";
import { lost, moving, onMac, over, settled } from "./helpers/window-strips";
import type { Point } from "./helpers/window-strips";

const LONG = "Relacionamento com os clientes de atendimento e suporte loja";
const BOARDS = [
  ["one's own board", "board", ""],
  ["a team's", "board/team/team", "Loja"],
  ["the one of a team with a long name", "board/team/team", LONG],
  [
    "the one of a team with one long word",
    "board/team/team",
    "loja".repeat(15),
  ],
] as const;
// Focus has its corner from 761 on.
const WIDTHS = [761, 900, 1280];
const PHONES = [320, 390, 760];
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
  at: string,
  team: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: "reduce",
    viewport: { height: 800, width: 1280 },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "board open", async () => {
      const query = new URLSearchParams({ team });
      await page.goto(`${FIXTURE_PAGE}?${query.toString()}#/${at}`);
      await page.locator(".bd").getByText("Medir").waitFor();
    });
    // The page comes up from 4 px below its place.
    await untilStill(page);
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
// Focus, with its two buttons in the corner.
const focusOn = async (page: Page): Promise<void> => {
  await page.keyboard.press("ControlOrMeta+Shift+F");
  await settled(page.locator(".desk-corner"));
};
// What takes a part of the title away at each width: something over it, looked for all over it, or no room for it.
const hidden = async (page: Page): Promise<string[]> => {
  const found: string[] = [];
  for (const width of WIDTHS) {
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    await page.setViewportSize({ height: 800, width });
    found.push(
      // oxlint-disable-next-line no-await-in-loop -- one width at a time
      ...(await page.locator(".bd-head h1").evaluate((title) => {
        const { bottom, left, right, top } = title.getBoundingClientRect();
        const names = new Set<string>();
        if (right === left || title.scrollWidth > title.clientWidth + 1) {
          names.add("no room");
        }
        for (let y = top + 0.5; y < bottom; y += 1) {
          for (let x = left + 0.5; x < right; x += 4) {
            const met = document.elementFromPoint(x, y);
            if (met !== title) {
              names.add(
                met?.closest(".desk-corner, .window-buttons")?.className ??
                  "something else"
              );
            }
          }
        }
        return [...names];
      }))
    );
  }
  return found;
};
// How far the head of the board is from the top of the page at each width.
const tops = async (page: Page, widths: number[]): Promise<number[]> => {
  const found: number[] = [];
  for (const width of widths) {
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    await page.setViewportSize({ height: 800, width });
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    const box = await page.locator(".bd-head").boundingBox();
    found.push(box!.y);
  }
  return found;
};
// The room above the title, from beside the corner's buttons to the other side.
const above = async (page: Page): Promise<Point[]> => {
  const { width, x } = (await page.locator(".desk-corner").boundingBox())!;
  const points: Point[] = [];
  for (let at = x + width + 8; at < page.viewportSize()!.width; at += 40) {
    points.push([at, 1], [at, 25], [at, 49]);
  }
  return points;
};
beforeAll(async () => {
  setLang("en");
  serve = await fixturePage(
    "test/fixtures/open-document.ts",
    (code) =>
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser)("the title of a board in focus", () => {
  it.each(BOARDS)("is whole, on %s", async (_, at, team) => {
    await visit(at, team, async (page) => {
      await focusOn(page);
      await expect(hidden(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(BOARDS)("is whole on a Mac, on %s", async (_, at, team) => {
    await visit(at, team, async (page) => {
      await onMac(page);
      await focusOn(page);
      await expect(hidden(page)).resolves.toStrictEqual([]);
    });
  });

  it("is whole again after a look at the sidebar", async () => {
    await visit("board", "", async (page) => {
      await focusOn(page);
      await page
        .locator(".desk-corner")
        .getByRole("button", { name: L("ui.desktop.expand") })
        .click();
      await page.locator(".app.is-peeking").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".app:not(.is-peeking)").waitFor();
      await expect(hidden(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(BOARDS)(
    "is where it was out of focus, and on a phone also in it, on %s",
    async (_, at, team) => {
      await visit(at, team, async (page) => {
        await expect(tops(page, WIDTHS)).resolves.toStrictEqual([22, 22, 22]);
        await expect(tops(page, PHONES)).resolves.toStrictEqual([56, 56, 56]);
        await page.setViewportSize({ height: 800, width: 1280 });
        await focusOn(page);
        await expect(tops(page, PHONES)).resolves.toStrictEqual([56, 56, 56]);
        await page.setViewportSize({ height: 800, width: 1280 });
        await page.keyboard.press("ControlOrMeta+Shift+F");
        await page.locator(".desk-corner").waitFor({ state: "detached" });
        await expect(tops(page, WIDTHS)).resolves.toStrictEqual([22, 22, 22]);
      });
    }
  );
});

describe.skipIf(!browser)("the window of the Mac app over a board", () => {
  it.each(BOARDS)(
    "moves in focus by the room above the title, on %s",
    async (_, at, team) => {
      await visit(at, team, async (page) => {
        await onMac(page);
        await focusOn(page);
        for (const width of WIDTHS) {
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await page.setViewportSize({ height: 800, width });
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          const points = await above(page);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await expect(moving(page, points)).resolves.toStrictEqual(
            points.map(String)
          );
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await expect(lost(page, ".main")).resolves.toStrictEqual([]);
        }
      });
    }
  );

  it.each(BOARDS)(
    "moves by nothing in it in a browser, on a phone or out of focus, on %s",
    async (_, at, team) => {
      await visit(at, team, async (page) => {
        const strips = async (): Promise<number> =>
          await page.locator(".main *").evaluateAll(
            (parts) =>
              parts.filter((part) => {
                const { height, width } = part.getBoundingClientRect();
                const style = getComputedStyle(part);
                return (
                  height * width > 0 &&
                  style.getPropertyValue("-webkit-app-region") === "drag"
                );
              }).length
          );
        await focusOn(page);
        await expect(strips()).resolves.toBe(0);
        await onMac(page);
        await expect(strips()).resolves.toBe(1);
        await page.setViewportSize({ height: 800, width: 760 });
        await expect(strips()).resolves.toBe(0);
        await page.setViewportSize({ height: 800, width: 1280 });
        await page.keyboard.press("ControlOrMeta+Shift+F");
        await page.locator(".desk-corner").waitFor({ state: "detached" });
        await expect(strips()).resolves.toBe(0);
      });
    }
  );

  it.each(BOARDS.slice(0, 2))(
    "leaves an open card its presses, on %s",
    async (_, at, team) => {
      await visit(at, team, async (page) => {
        await onMac(page);
        await focusOn(page);
        const points = await above(page);
        await page.locator(".bd").getByText("Medir").click();
        const card = page.locator(".bd-side");
        await settled(card);
        await expect(moving(page, await over(card))).resolves.toStrictEqual([]);
        // Around one's own card the window still moves. Around a team's, a press anywhere closes the card.
        const { width, x, y } = (await card.boundingBox())!;
        const around = points.filter(
          ([along, down]) => along < x || along >= x + width || down < y
        );
        expect(around).not.toStrictEqual(points);
        await expect(moving(page, points)).resolves.toStrictEqual(
          team === "" ? around.map(String) : []
        );
        await card.getByRole("button", { name: L("ui.board.close") }).click();
        await card.waitFor({ state: "detached" });
        await expect(moving(page, points)).resolves.toStrictEqual(
          points.map(String)
        );
      });
    }
  );

  it("leaves its presses to the sidebar, at a look at it, and to what closes it", async () => {
    await visit("board", "", async (page) => {
      await onMac(page);
      await focusOn(page);
      const points = await above(page);
      await page
        .locator(".desk-corner")
        .getByRole("button", { name: L("ui.desktop.expand") })
        .click();
      await page.locator(".app.is-peeking").waitFor();
      await expect(lost(page, ".sidebar")).resolves.toStrictEqual([]);
      const { width, x } = (await page.locator(".sidebar").boundingBox())!;
      const beside = points.filter(([along]) => along > x + width);
      expect(beside).not.toStrictEqual([]);
      await expect(moving(page, beside)).resolves.toStrictEqual([]);
    });
  });

  it("leaves its presses to a dialog that opens over it, and still moves around it", async () => {
    await visit("board", "", async (page) => {
      await onMac(page);
      await focusOn(page);
      // Zoomed in: here the dialog comes up over the strip.
      await page.setViewportSize({ height: 300, width: 800 });
      const points = await above(page);
      await page.keyboard.press("ControlOrMeta+K");
      const card = page.locator(".modal > *");
      await settled(card);
      await expect(moving(page, await over(card))).resolves.toStrictEqual([]);
      const { width, x, y } = (await card.boundingBox())!;
      const around = points.filter(
        ([along, down]) => along < x || along >= x + width || down < y
      );
      expect(around).not.toStrictEqual(points);
      await expect(moving(page, points)).resolves.toStrictEqual(
        around.map(String)
      );
    });
  });

  it("moves by nothing in it under the page of a server", async () => {
    await visit("board", "", async (page) => {
      await onMac(page);
      await focusOn(page);
      const points = await above(page);
      await page.evaluate(() => {
        document.documentElement.dataset.server = "";
      });
      await expect(moving(page, points)).resolves.toStrictEqual([]);
    });
  });
});
