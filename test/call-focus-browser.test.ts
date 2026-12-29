// The bar of the call this person is in, laid out in a real browser and in the app itself
// (test/fixtures/open-document.ts): in focus the name of the call is whole, clear of the buttons in the corner and, on a
// Mac, of the window's own, and all of them can be pressed. In a conversation, out of focus, on a phone and with the
// call expanded the name stays where it was. Nothing carries the call's sound here: it goes on connecting, or drops.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";
import { onMac, settled } from "./helpers/window-strips";

const PAGES = [
  ["one's own board", "board"],
  ["a team's board", "board/team/team"],
  ["Documents", "documents"],
  ["an open document", "documents/folder/doc"],
  ["Settings", "settings"],
] as const;
const SHORT = "atendimento";
const LONG = "relacionamento-com-os-clientes-de-atendimento-e-suporte-loja";
// Focus has its corner from 761 on.
const WIDTHS = [761, 900, 1280];
const PHONES = [320, 390, 760];
// The call's client gives up on a line that says nothing after 5 s, or after what is left of them.
const GIVES_UP_MS = 4000;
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

interface Opening {
  at: string;
  call?: string;
  // The line of the call dropped: it says so, at length, and offers to come back.
  dropped?: boolean;
  lang?: string;
}
const visit = async (
  { at, call = SHORT, dropped = false, lang = "en" }: Opening,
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
    await page.routeWebSocket(/\/calls\//u, async (line) => {
      if (dropped) {
        await line.close();
      }
    });
    if (!dropped) {
      // Its client would give up after some seconds, and other buttons take the place of the call's. However long the
      // test takes, it doesn't.
      await page.addInitScript((givesUp) => {
        const later = window.setTimeout.bind(window);
        Object.assign(window, {
          setTimeout: (work: () => void, ms = 0): number =>
            ms >= givesUp ? 0 : later(work, ms),
        });
      }, GIVES_UP_MS);
    }
    await page.route(/\/calls\//u, async (route) => {
      await route.fulfill({ status: 503 });
    });
    await untilReady(page, "call", async () => {
      const query = new URLSearchParams({ call, lang });
      await page.goto(`${FIXTURE_PAGE}?${query.toString()}#/${at}`);
      await page.locator(".call-stage").waitFor();
      if (dropped) {
        await page.locator(".call-stage__bar > .btn").waitFor();
      }
    });
    expect(new URL(page.url()).hash).toBe(`#/${at}`);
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
const inCorner = (page: Page, name: string): Locator =>
  page.locator(".desk-corner").getByRole("button", { name: L(name) });

// What is wrong at each width with the name of the call, its light, and the buttons beside it: something over them,
// looked for all over the name and across each button, or no room.
const wrong = async (page: Page, widths = WIDTHS): Promise<string[]> => {
  const found: string[] = [];
  for (const width of widths) {
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    await page.setViewportSize({ height: 800, width });
    found.push(
      // oxlint-disable-next-line no-await-in-loop -- one width at a time
      ...(await page.evaluate(() => {
        const said = new Set<string>();
        const look = (part: Element, what: string, all: boolean): void => {
          const { bottom, left, right, top } = part.getBoundingClientRect();
          if (right === left) {
            said.add(`nothing of ${what}`);
          } else if (part.scrollWidth > part.clientWidth + 1) {
            said.add(`not all of ${what}`);
          }
          const [across, down] = [(left + right) / 2, (top + bottom) / 2];
          for (let y = top + 0.5; y < bottom; y += 1) {
            for (let x = left + 0.5; x < right; x += 1) {
              // The corners of a button are round.
              const isLooked =
                all || Math.abs(x - across) < 1 || Math.abs(y - down) < 1;
              const met = isLooked ? document.elementFromPoint(x, y) : part;
              if (!part.contains(met)) {
                const over = met?.closest(".desk-corner, .window-buttons");
                said.add(`${over?.className ?? "something else"} over ${what}`);
              }
            }
          }
        };
        const bar = document.querySelector(".call-stage__bar")!;
        look(
          bar.querySelector(".call-stage__name > strong")!,
          "the name",
          true
        );
        look(bar.querySelector(".call-stage__live")!, "its light", false);
        const corner = document.querySelector(".desk-corner");
        for (const one of [bar, corner].flatMap((part) => [
          ...(part?.querySelectorAll("button:not(.call-stage__name)") ?? []),
        ])) {
          look(one, one.ariaLabel ?? one.textContent, false);
        }
        // Lower than the bar, it would be over the people in the call.
        if (
          corner &&
          corner.getBoundingClientRect().bottom >
            bar.getBoundingClientRect().bottom
        ) {
          said.add("the corner lower than the bar");
        }
        return [...said];
      }))
    );
  }
  return found;
};
// Where the name starts in the call at each width.
const starts = async (page: Page, widths: number[]): Promise<number[]> => {
  const found: number[] = [];
  for (const width of widths) {
    // oxlint-disable-next-line no-await-in-loop -- one width at a time
    await page.setViewportSize({ height: 800, width });
    found.push(
      // oxlint-disable-next-line no-await-in-loop -- one width at a time
      await page.locator(".call-stage").evaluate((stage) => {
        const name = stage.querySelector(".call-stage__name")!;
        return (
          name.getBoundingClientRect().left - stage.getBoundingClientRect().left
        );
      })
    );
  }
  return found;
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

describe.skipIf(!browser)("the name of a call in focus", () => {
  it.each(PAGES)("is whole, on %s", async (_, at) => {
    await visit({ at }, async (page) => {
      await focusOn(page);
      await expect(wrong(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(PAGES)("is whole on a Mac, on %s", async (_, at) => {
    await visit({ at }, async (page) => {
      await onMac(page);
      await focusOn(page);
      await expect(wrong(page)).resolves.toStrictEqual([]);
    });
  });

  it("is whole on a Mac with the page zoomed out", async () => {
    await visit({ at: "board" }, async (page) => {
      await onMac(page);
      await focusOn(page);
      // The window's own buttons don't shrink with it, and take more of it (Workspaces.tsx).
      await page.evaluate(() => {
        document.documentElement.style.setProperty("--buttons-w", "180px");
      });
      const corner = await page.locator(".desk-corner").boundingBox();
      expect(corner?.x).toBe(172);
      await expect(wrong(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(["in a browser", "on a Mac"])(
    "is cut only for want of room, with a long one and the words beside it, %s",
    async (where) => {
      for (const lang of ["en", "pt"]) {
        for (const dropped of [false, true]) {
          // oxlint-disable-next-line no-await-in-loop -- one page at a time
          await visit(
            { at: "board", call: LONG, dropped, lang },
            async (page) => {
              if (where === "on a Mac") {
                await onMac(page);
              }
              await focusOn(page);
              // How much fits depends on the letters of the machine: here everything does, and there it can't.
              await expect(wrong(page, [1600])).resolves.toStrictEqual([]);
              await expect(wrong(page, [761])).resolves.toStrictEqual([
                "not all of the name",
              ]);
            }
          );
        }
      }
    }
  );

  it.each(["in a browser", "on a Mac"])(
    "is in line with the corner's buttons, %s",
    async (where) => {
      await visit({ at: "board" }, async (page) => {
        if (where === "on a Mac") {
          await onMac(page);
        }
        await focusOn(page);
        const middles = await page
          .locator(".desk-corner, .call-stage__name")
          .evaluateAll((parts) =>
            parts.map((part) => {
              const { bottom, top } = part.getBoundingClientRect();
              return Math.round((top + bottom) / 2);
            })
          );
        expect(middles).toHaveLength(2);
        expect(middles[0]).toBe(middles[1]);
      });
    }
  );

  it("is whole beside the corner's buttons, which do what they say", async () => {
    await visit({ at: "board" }, async (page) => {
      await focusOn(page);
      await inCorner(page, "ui.desktop.expand").click();
      await page.locator(".app.is-peeking").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".app:not(.is-peeking)").waitFor();
      await expect(wrong(page)).resolves.toStrictEqual([]);
      await inCorner(page, "ui.desktop.leaveFocus").click();
      await page.locator(".app:not(.is-focused)").waitFor();
    });
  });

  it.each(["in a browser", "on a Mac"])(
    "starts where it did with the call expanded, in a conversation, on a phone and out of focus, %s",
    async (where) => {
      const isMac = where === "on a Mac";
      const start = isMac ? 96 : 20;
      await visit({ at: "board" }, async (page) => {
        if (isMac) {
          await onMac(page);
        }
        await expect(
          starts(page, [...WIDTHS, ...PHONES])
        ).resolves.toStrictEqual([20, 20, 20, 52, 52, 52]);
        await page.setViewportSize({ height: 800, width: 1280 });
        await focusOn(page);
        await expect(starts(page, PHONES)).resolves.toStrictEqual(
          isMac ? [88, 88, 88] : [52, 52, 52]
        );
        await page
          .locator(".call-stage")
          .getByRole("button", { name: L("ui.calls.expand") })
          .click();
        await expect(starts(page, WIDTHS)).resolves.toStrictEqual([
          start,
          start,
          start,
        ]);
        // Alone on the page, it hides the corner's buttons too.
        await page.locator(".desk-corner").waitFor({ state: "hidden" });
        await page.locator(".call-stage__name").click();
        await page.locator(".conversation").waitFor();
        await expect(starts(page, WIDTHS)).resolves.toStrictEqual([
          start,
          start,
          start,
        ]);
      });
    }
  );
});
