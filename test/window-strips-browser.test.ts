// In the Mac app, what moves the window is strips of the page itself, and they take the presses of what is over them
// (test/helpers/window-strips.ts). On pages with each of the strips there are, as the app itself in a real browser
// (test/fixtures/held-esc.ts): what lies or opens over the strip keeps its presses, and beside that the strip still moves
// the window. The pages that aren't here, such as the vault and the people, have the same `.page__drag`; a board's own is
// in test/board-focus-browser.test.ts. Playwright's Chromium when this machine has it, otherwise the Chrome installed;
// with neither, skipped.
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { HeldEsc } from "./fixtures/held-esc";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";
import { lost, moving, onMac, over, settled } from "./helpers/window-strips";
import type { Point } from "./helpers/window-strips";

// Where each page is, and the strip it has: on an installation in SQLite, which shows them all, or where the
// conversation is the first thing on the page, in PostgreSQL.
const PAGES = [
  ["a conversation", "?report#/c/sales", ".topbar"],
  ["an agent", "?sqlite#/agent/cedar", ".page__drag"],
  ["what waits for the person", "?sqlite#/approvals", ".page__drag"],
  ["the connectors", "?sqlite#/connectors", ".page__drag"],
  ["the settings", "?sqlite#/settings", ".page__drag"],
  ["the memory", "?sqlite#/memory", ".hub__drag"],
  ["the wiki", "?sqlite#/wiki", ".hub__drag"],
  ["the skills", "?sqlite#/skills", ".hub__drag"],
  ["the documents", "?sqlite#/documents", ".hub__drag"],
  ["a document", "?sqlite#/documents/deals/contract", ".hub__drag"],
  ["the routines", "?sqlite#/routines", ".hub__drag"],
  ["the report", "?sqlite#/report", ".hub__drag"],
  ["the usage", "?sqlite#/usage", ".hub__drag"],
  ["the store", "?sqlite#/store", ".lj__drag"],
] as const;
// What is fixed over the page and doesn't say that its presses are its own (desktop.css), and why it doesn't have to. What
// is new and isn't here has to say it.
const APART = [
  // Before the page: the strips make way for it.
  "mobile-nav",
  "nav-shade",
  "sidebar",
  // Instead of the page, with a strip of its own or without any.
  "boot-wait",
  "dc-full",
  "first-setup",
  "intro",
  "onb",
  "server-bar",
  "setup-page",
  "splash",
  // What is pressed in it says so, and the rest of it goes on moving the window.
  "in-room",
  "modal",
  "side-panel",
  // Only in focus: out of it, this covers the head of the sidebar.
  "bd-scrim",
  // Nothing is pressed in it, and what it goes around is the page's.
  "coach__hole",
  // Leve's, whose pages have no strip.
  "lv-sheet",
  "lv-side",
];
// What is fixed by its own component and not by the styles, and its class.
const PLACED = { "AccessPill.tsx": "pill-pick__menu" };
const WIDE = { height: 800, width: 1280 };
// Focus has its corner from here on, and below it the menu's button is over the page: a Mac's window, zoomed in.
const LEAST = { height: 600, width: 761 };
const NARROW = { height: 480, width: 720 };
// Zoomed in further: here a dialog comes up over the strip.
const LOW = { height: 300, width: 761 };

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
  strip: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: "reduce",
    viewport: WIDE,
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, strip, async () => {
      await page.goto(`${FIXTURE_PAGE}${at}`);
      await page.locator(strip).waitFor({ state: "attached" });
    });
    await onMac(page);
    // The page comes up from 4 px below its place.
    await untilStill(page);
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
const focus = async (page: Page): Promise<void> => {
  await page.keyboard.press("ControlOrMeta+Shift+F");
};
const STRIPS = ".main :is(.hub__drag, .lj__drag, .page__drag, .topbar)";
// Along the very top of the page's strip, above whatever is in it, from side to side.
const top = async (page: Page): Promise<Point[]> => {
  const { width, x } = (await page.locator(STRIPS).boundingBox())!;
  const points: Point[] = [];
  for (let at = x + 6; at < x + width; at += 20) {
    points.push([at, 4]);
  }
  return points;
};
// All over the strip, down to its bottom.
const strewn = async (page: Page): Promise<Point[]> => {
  const { height, width, x, y } = (await page.locator(STRIPS).boundingBox())!;
  const points: Point[] = [];
  for (let down = y + 2; down < y + height; down += 6) {
    for (let along = x + 2; along < x + width; along += 14) {
      points.push([along, down]);
    }
  }
  return points;
};
// The ones that aren't over a part of the page.
const beside = async (
  page: Page,
  part: string,
  points: Point[]
): Promise<Point[]> => {
  const { height, width, x, y } = (await page.locator(part).boundingBox())!;
  return points.filter(
    ([along, down]) =>
      along < x || along >= x + width || down < y || down >= y + height
  );
};
// Where the top of the page doesn't move the window.
const still = async (page: Page, points: Point[]): Promise<string[]> => {
  const moves = new Set(await moving(page, points));
  return points.map(String).filter((point) => !moves.has(point));
};
// What the page keeps from the window at its very top, and what the window keeps from the page.
const wrong = async (page: Page, inside = ".app"): Promise<string[]> => {
  // Another width, or out of a look at the sidebar: the page may still be on its way.
  await untilStill(page);
  const kept = await still(page, await top(page));
  const taken = await lost(page, inside);
  // The edge of the sidebar, to drag, goes 4 px over the page.
  return [...kept, ...taken.filter((part) => !/separator/u.test(part))];
};

beforeAll(async () => {
  setLang("en");
  serve = await fixturePage(
    "test/fixtures/held-esc.ts",
    (code) =>
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
  );
});

afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browser)("the strip that moves a Mac's window", () => {
  it.each(PAGES)("leaves the buttons over it, on %s", async (_, at, strip) => {
    await visit(at, strip, async (page) => {
      await expect(wrong(page)).resolves.toStrictEqual([]);
      await page.setViewportSize(NARROW);
      await page.locator(".mobile-nav").waitFor();
      await expect(wrong(page)).resolves.toStrictEqual([]);
      await focus(page);
      await page.locator(".app.is-focused").waitFor();
      for (const size of [LEAST, WIDE]) {
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await page.setViewportSize(size);
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await expect(wrong(page)).resolves.toStrictEqual([]);
      }
      // A conversation has the two of focus in its own bar.
      await expect(page.locator(".desk-corner button").count()).resolves.toBe(
        strip === ".topbar" ? 0 : 2
      );
      // Under the page of a server, nothing in this one moves the window.
      const points = await top(page);
      await page.evaluate(() => {
        document.documentElement.dataset.server = "";
      });
      await expect(moving(page, points)).resolves.toStrictEqual([]);
    });
  });

  it("leaves the buttons over it also while the page comes up", async () => {
    await visit("?sqlite#/agent/cedar", ".page__drag", async (page) => {
      // As far as the test goes, it never gets there.
      await page.addStyleTag({
        content: ".main > * { animation-delay: 3600s !important }",
      });
      const taken = async (): Promise<string[]> => {
        const parts = await lost(page, ".app");
        return parts.filter((part) => !/separator/u.test(part));
      };
      await page.setViewportSize(NARROW);
      await page.locator(".mobile-nav").waitFor();
      await expect(taken()).resolves.toStrictEqual([]);
      await focus(page);
      await page.setViewportSize(WIDE);
      await page.locator(".desk-corner").waitFor();
      await expect(taken()).resolves.toStrictEqual([]);
    });
  });

  it.each(PAGES)(
    "leaves the sidebar that opens over it, on %s",
    async (_, at, strip) => {
      await visit(at, strip, async (page) => {
        const open = async (): Promise<void> => {
          const sidebar = page.locator(".sidebar");
          await settled(sidebar);
          const { width, x } = (await sidebar.boundingBox())!;
          await expect(lost(page, ".sidebar")).resolves.toStrictEqual([]);
          // Its own head moves the window, and beside it a press closes it.
          const points = await top(page);
          const own = points.filter(([along]) => along < x + width);
          const app = await page.locator(".app").getAttribute("class");
          expect(
            own,
            `the strip under the sidebar: "${app}", the sidebar from ${x} to ${x + width}, the first point of the strip at ${String(points[0])}`
          ).not.toStrictEqual([]);
          await expect(moving(page, points)).resolves.toStrictEqual(
            own.map(String)
          );
        };
        await focus(page);
        await page.locator(".app.is-focused").waitFor();
        await page.keyboard.press("ControlOrMeta+Shift+B");
        await page.locator(".app.is-peeking").waitFor();
        await open();
        await page.keyboard.press("Escape");
        await page.locator(".app:not(.is-peeking)").waitFor();
        await expect(wrong(page)).resolves.toStrictEqual([]);
        await page.setViewportSize(NARROW);
        await page.locator(".mobile-nav").click();
        await page.locator(".app.is-nav-open").waitFor();
        await open();
      });
    }
  );

  it.each(PAGES)(
    "leaves a call and the word that the program stopped, on %s",
    async (_, at, strip) => {
      await visit(at, strip, async (page) => {
        const comes = async (what: "rings" | "stops"): Promise<void> => {
          await page.evaluate((name) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture puts it there
            (window as unknown as { heldEsc: HeldEsc }).heldEsc[name]();
          }, what);
        };
        // At each width, out of focus and in it.
        const each = async (
          look: (state: string) => Promise<void>
        ): Promise<void> => {
          for (const focused of [false, true]) {
            for (const size of [NARROW, LEAST, WIDE]) {
              /* oxlint-disable no-await-in-loop -- one at a time */
              await page.setViewportSize(size);
              await untilStill(page);
              await look(`${focused} ${size.width}`);
              /* oxlint-enable no-await-in-loop */
            }
            // oxlint-disable-next-line no-await-in-loop -- in focus, and then out of it
            await focus(page);
            // oxlint-disable-next-line no-await-in-loop -- in focus, and then out of it
            await page
              .locator(focused ? ".app:not(.is-focused)" : ".app.is-focused")
              .waitFor();
          }
        };
        const before = new Map<string, Point[]>();
        await each(async (state) => {
          const points = await strewn(page);
          const moves = new Set(await moving(page, points));
          before.set(
            state,
            points.filter((point) => moves.has(String(point)))
          );
        });
        const came: string[] = [];
        const kept = async (part: string): Promise<void> => {
          came.push(part);
          await each(async (state) => {
            await settled(page.locator(part));
            await expect(
              moving(page, await over(page.locator(part)))
            ).resolves.toStrictEqual([]);
            // Everywhere else on the strip the window moves as it did.
            let around = before.get(state)!;
            await expect(beside(page, part, around)).resolves.not.toStrictEqual(
              around
            );
            for (const one of came) {
              // oxlint-disable-next-line no-await-in-loop -- the second comes up with the first still there
              around = await beside(page, one, around);
            }
            expect(around).not.toStrictEqual([]);
            await expect(still(page, around)).resolves.toStrictEqual([]);
          });
        };
        await comes("rings");
        await kept(".call-ring");
        await comes("stops");
        await kept(".core-down");
      });
    }
  );

  it("leaves what fills a narrow window, which its top still moves", async () => {
    await visit("?report#/c/sales/t/offer", ".topbar", async (page) => {
      const fills = async (part: string): Promise<void> => {
        await settled(page.locator(part));
        const box = await page.locator(part).boundingBox();
        expect(box).toStrictEqual({ ...NARROW, x: 0, y: 0 });
        await expect(wrong(page, part)).resolves.toStrictEqual([]);
      };
      await page.setViewportSize(NARROW);
      // The bar behind has its buttons right where the thread has its own, and would keep the presses for them by luck.
      const behind = page.locator(".topbar__actions");
      await behind.evaluate((buttons) => {
        buttons.style.visibility = "hidden";
      });
      await fills(".side-panel");
      await behind.evaluate((buttons) => {
        buttons.style.visibility = "";
      });
      await page
        .getByRole("button", { name: L("ui.conversation.closeTheThread") })
        .click();
      await page.locator(".side-panel").waitFor({ state: "detached" });
      await page.locator(".topbar__who").click();
      await fills(".in-room");
    });
  });

  it("leaves the bar of a document in the whole window, which moves it from side to side", async () => {
    await visit(
      "?sqlite#/documents/deals/contract",
      ".hub__drag",
      async (page) => {
        await focus(page);
        await settled(page.locator(".desk-corner"));
        const corner = await over(page.locator(".desk-corner"));
        await page
          .getByTitle(L("ui.docs.docView.fullScreen"), { exact: true })
          .click();
        await settled(page.locator(".dc-full"));
        await expect(lost(page, ".dc-full")).resolves.toStrictEqual([]);
        await expect(still(page, corner)).resolves.toStrictEqual([]);
      }
    );
  });

  it("leaves whatever else is put over the page", async () => {
    const placed = globSync("src/renderer/src/**/*.{ts,tsx}").filter((file) =>
      /position: ?["']fixed["']/u.test(readFileSync(file, "utf-8"))
    );
    expect(placed.map((file) => path.basename(file))).toStrictEqual(
      Object.keys(PLACED)
    );
    await visit("?report#/c/sales", ".topbar", async (page) => {
      const fixed = await page.evaluate((classes) => {
        const names = new Set(classes);
        const read = (rules: CSSRuleList): void => {
          for (const rule of rules) {
            if (rule instanceof CSSStyleRule) {
              if (rule.style.position === "fixed") {
                for (const selector of rule.selectorText.split(",")) {
                  const last = selector
                    .trim()
                    .split(/[\s>+~]+/u)
                    .at(-1);
                  names.add(/\.(?<name>[\w-]+)/u.exec(last!)!.groups!.name!);
                }
              }
            } else if (rule instanceof CSSGroupingRule) {
              read(rule.cssRules);
            }
          }
        };
        for (const sheet of document.styleSheets) {
          read(sheet.cssRules);
        }
        return [...names].map((name) => {
          const part = document.createElement("div");
          part.className = name;
          document.body.append(part);
          const style = getComputedStyle(part);
          const kept =
            style.pointerEvents === "none" ||
            style.getPropertyValue("-webkit-app-region") === "no-drag";
          part.remove();
          return { kept, name };
        });
      }, Object.values(PLACED));
      expect(
        fixed.flatMap(({ kept, name }) => (kept ? [] : [name])).toSorted()
      ).toStrictEqual(APART.toSorted());
    });
  });

  it("leaves the dialog that a shortcut opens, and still moves around it", async () => {
    await visit("?report#/c/sales", ".topbar", async (page) => {
      await page.setViewportSize(LOW);
      const points = await strewn(page);
      await page.keyboard.press("ControlOrMeta+K");
      const card = page.locator(".modal > *");
      await settled(card);
      await expect(moving(page, await over(card))).resolves.toStrictEqual([]);
      await expect(
        beside(page, ".modal > *", points)
      ).resolves.not.toStrictEqual(points);
      await expect(still(page, await top(page))).resolves.toStrictEqual([]);
    });
  });
});
