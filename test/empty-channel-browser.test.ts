// What a channel with nothing said yet says, laid out in a real browser and in the app itself
// (test/fixtures/conversation-files.ts): on a phone it keeps the sides of the message field under it, in every
// language, and so do an agent's first steps and a panel with nothing to show. On a computer they stay as they were.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
vi.setConfig({ hookTimeout: 120_000, testTimeout: 120_000 });

let serve: Awaited<ReturnType<typeof fixturePage>>;

const NO_AGENTS = "front-desk";
const WITH_AGENTS = "buying";
// Its message has a word that no line of a phone holds.
const LONG_NAME = "growth";
// The conversation with an agent, whose first steps say its long name.
const WITH_AN_AGENT = "care-direct";
const MESSAGE = ".messages--empty > .empty";
const FIRST_STEPS = ".messages--empty > .agent-first";

const visit = async (
  channel: string,
  lang: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "channel with nothing said yet", async () => {
      await page.goto(`${FIXTURE_PAGE}?lang=${lang}#/c/${channel}`);
      await page.locator(MESSAGE).waitFor();
      await page.locator(".composer").waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

interface Sides {
  left: number;
  right: number;
}
// Where the last of these, with every word of it, and the message field begin and end in a window this wide.
const sides = async (
  page: Page,
  width: number,
  what = MESSAGE
): Promise<{ field: Sides; message: Sides }> => {
  await page.setViewportSize({ height: 800, width });
  await untilStill(page);
  return await page.evaluate((selector) => {
    const message = [...document.querySelectorAll(selector)].at(-1)!;
    const words = document.createRange();
    words.selectNodeContents(message);
    const all = [message.getBoundingClientRect(), ...words.getClientRects()];
    const field = document.querySelector(".composer")!.getBoundingClientRect();
    return {
      field: { left: Math.round(field.left), right: Math.round(field.right) },
      message: {
        left: Math.round(Math.min(...all.map(({ left }) => left))),
        right: Math.round(Math.max(...all.map(({ right }) => right))),
      },
    };
  }, what);
};

const GONE = `<p class="empty">${"This file no longer exists. ".repeat(4)}</p>`;
const back = (name: string): string =>
  `<div class="empty"><p>It no longer exists.</p><button class="btn btn--primary btn--sm">Back to #${name}</button></div>`;
// A file's panel with that inside, as Panel.tsx draws it.
const openPanel = async (page: Page, inside: string): Promise<void> => {
  await page.evaluate((html) => {
    document.querySelector(".side-panel")?.remove();
    document
      .querySelector(".split")!
      .insertAdjacentHTML(
        "beforeend",
        `<aside class="side-panel side-panel--artifact"><div class="side-panel__body">${html}</div></aside>`
      );
  }, inside);
};
const PANEL = ".side-panel .empty";

describe.skipIf(!browser)("what a channel with nothing said yet says", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/conversation-files.ts",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  const said: [where: string, what: string][] = [
    [NO_AGENTS, MESSAGE],
    [WITH_AGENTS, MESSAGE],
    [LONG_NAME, MESSAGE],
    [WITH_AN_AGENT, MESSAGE],
    [WITH_AN_AGENT, FIRST_STEPS],
  ];

  it.each(
    said.flatMap(([where, what]) =>
      ["en", "pt", "tr"].map((lang) => [where, what, lang])
    )
  )(
    "keeps the sides of the message field on a phone: %s, %s, %s",
    async (where, what, lang) => {
      await visit(where, lang, async (page) => {
        const wider = await sides(page, 390, what);
        const narrower = await sides(page, 320, what);
        for (const { field, message } of [wider, narrower]) {
          expect(message.left).toBeGreaterThanOrEqual(field.left);
          expect(message.right).toBeLessThanOrEqual(field.right);
        }
      });
    }
  );

  // Each of these goes on to a second line in the letters of any system, so it takes all the room there is.
  it.each([
    [WITH_AGENTS, MESSAGE],
    [LONG_NAME, MESSAGE],
    [WITH_AN_AGENT, FIRST_STEPS],
  ])("takes all the room between them: %s, %s", async (where, what) => {
    await visit(where, "en", async (page) => {
      const { field, message } = await sides(page, 320, what);
      expect(message).toStrictEqual(field);
    });
  });

  it("is as wide as on a computer where a narrow window has the room", async () => {
    await visit(WITH_AGENTS, "en", async (page) => {
      const { message } = await sides(page, 600);
      expect(message.right - message.left).toBe(440);
    });
  });

  it("keeps them in a panel too, once, also where the panel has sides of its own", async () => {
    await visit(NO_AGENTS, "en", async (page) => {
      await openPanel(page, GONE);
      const bare = await sides(page, 390, PANEL);
      expect(bare.message).toStrictEqual(bare.field);
      await openPanel(page, `<div class="side-panel__empty">${GONE}</div>`);
      const inside = await sides(page, 390, PANEL);
      expect(inside.message).toStrictEqual(inside.field);
    });
  });

  it("keeps a button with a long name between them too, as high as before with a short one", async () => {
    await visit(NO_AGENTS, "en", async (page) => {
      await openPanel(page, back("desenvolvimentoorganizacionaleatendimento"));
      const long = await sides(page, 320, PANEL);
      expect(long.message.left).toBeGreaterThanOrEqual(long.field.left);
      expect(long.message.right).toBeLessThanOrEqual(long.field.right);
      // As tall as its lines, with the button's border and some room above and below them.
      const button = page.locator(`${PANEL} .btn`);
      const room = await button.evaluate((el) => {
        const words = document.createRange();
        words.selectNodeContents(el);
        const text = words.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return Math.min(text.top - box.top, box.bottom - text.bottom);
      });
      expect(room).toBeGreaterThanOrEqual(4);
      await openPanel(page, back("sales"));
      const short = await button.boundingBox();
      expect(short?.height).toBe(28);
    });
  });

  it.each([
    [NO_AGENTS, 380],
    [WITH_AGENTS, 440],
  ])("stays as it was on a computer: %s", async (channel, wide) => {
    await visit(channel, "en", async (page) => {
      // Said twice, it fills its width in the letters of any system.
      await page
        .locator(`${MESSAGE} > p`)
        .last()
        .evaluate((p) => {
          p.textContent = `${p.textContent} ${p.textContent}`;
        });
      const { message } = await sides(page, 1280);
      expect(message.right - message.left).toBe(wide);
      const list = page.locator(".messages--empty");
      await expect(
        list.evaluate((el) => getComputedStyle(el).scrollbarGutter)
      ).resolves.toBe("stable");
      // A panel beside the conversation leaves each less than that, and both fill what they have.
      await openPanel(page, GONE);
      await sides(page, 900);
      const room = await page
        .locator(`${MESSAGE}, ${PANEL}`)
        .evaluateAll((all) =>
          all.map((el) => ({
            has: el.parentElement!.clientWidth,
            takes: Math.round(el.getBoundingClientRect().width),
          }))
        );
      expect(room.map(({ has }) => has < 380)).toStrictEqual([true, true]);
      expect(room.map(({ takes }) => takes)).toStrictEqual(
        room.map(({ has }) => has)
      );
    });
  });
});
