// The bar over an open document, laid out in a real browser and in the app itself (test/fixtures/open-document.ts): all
// its buttons are whole and can be pressed however narrow it is and however long the folder's name, clear of the menu's
// button on a phone. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither,
// skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const FIXTURE = "test/fixtures/open-document.ts";
const SHORT = "Contratos";
const LONG = "Contratos assinados dos clientes de atendimento e suporte";
const FOLDERS = [SHORT, LONG, LONG.replaceAll(" ", "")];
const LANGS = ["en", "pt", "tr"];
// The menu's button shows up to 760; the details go below the document up to 900.
const WIDTHS = [320, 390, 760, 761, 900, 901, 1280];
const PHONE = 390;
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
  folder?: string;
  lang?: string;
  width: number;
}
const visit = async (
  { folder = SHORT, lang = "en", width }: Opening,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: "reduce",
    viewport: { height: 800, width },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  setLang(lang);
  try {
    await serve(page.context());
    await untilReady(page, "document open", async () => {
      const query = new URLSearchParams({ folder, lang }).toString();
      await page.goto(`${FIXTURE_PAGE}?${query}#/documents/folder/doc`);
      await page.locator(".dc-viewer li").first().waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    setLang("en");
    await page.close();
  }
};
// Back to the top of the page, where the bar is, in a window this wide.
const widen = async (page: Page, width: number): Promise<void> => {
  await page.setViewportSize({ height: 800, width });
  await page.evaluate(() => {
    document.querySelector(".dc-doc")!.scrollTop = 0;
  });
};
// The buttons of a bar, and the menu's, that aren't whole or can't be pressed all over: one is squeezed or its words
// spill, or a part of it is out of the column it is in or under something else.
const lost = async (page: Page, bar: string): Promise<string[]> =>
  await page.evaluate((at) => {
    const held = document.querySelector(at)!;
    const column = held.getBoundingClientRect();
    const buttons = [
      ...held.querySelectorAll("button"),
      ...document.querySelectorAll(".mobile-nav"),
    ].filter((button) => button.checkVisibility());
    return buttons
      .filter((button) => {
        const { bottom, left, right, top } = button.getBoundingClientRect();
        const middle = [(left + right) / 2, (top + bottom) / 2] as const;
        const points = [
          middle,
          [left + 2, middle[1]],
          [right - 2, middle[1]],
          [middle[0], top + 2],
          [middle[0], bottom - 2],
        ] as const;
        return (
          right - left < 26 ||
          button.scrollWidth > button.clientWidth ||
          left < column.left ||
          right > column.right ||
          points.some(
            ([x, y]) => !button.contains(document.elementFromPoint(x, y))
          )
        );
      })
      .map((button) => button.ariaLabel ?? button.textContent.trim());
  }, bar);
// How big each button is and how much room its words take, by its name.
interface Shown {
  height: number;
  width: number;
  words: number;
}
const buttonsOf = async (page: Page): Promise<Record<string, Shown>> =>
  await page.locator(".dc-doc__bar > button").evaluateAll((all) =>
    Object.fromEntries(
      all.map((button) => {
        const { height, width } = button.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(button.lastChild!);
        return [
          button.ariaLabel ?? button.textContent.trim(),
          { height, width, words: words.getBoundingClientRect().width },
        ];
      })
    )
  );
const namesOf = (): string[] =>
  (["details", "fullScreen", "download"] as const).map((name) =>
    L(`ui.docs.docView.${name}`)
  );
// Whether the folder's name is on one line, and whether it is all there.
const nameOf = async (page: Page): Promise<{ line: boolean; whole: boolean }> =>
  await page.locator(".dc-back").evaluate((back) => ({
    line: back.getBoundingClientRect().height < 40,
    whole: [back, ...back.querySelectorAll("span")].every(
      (part) => part.scrollWidth <= part.clientWidth
    ),
  }));
// How far the page is, once whatever was going to move it has begun to.
const scrolled = async (page: Page): Promise<number> =>
  await page.locator(".dc-doc").evaluate(async (doc) => {
    for (let frame = 0; frame < 10; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    }
    return doc.scrollTop;
  });

describe.skipIf(!browser)("the bar over an open document", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each(LANGS)(
    "has every button whole and within reach at any width, in %s",
    async (lang) => {
      for (const folder of FOLDERS) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await visit({ folder, lang, width: PHONE }, async (page) => {
          await expect(
            page.locator(".dc-doc__bar button").count()
          ).resolves.toBe(5);
          for (const width of WIDTHS) {
            // oxlint-disable-next-line no-await-in-loop -- one width at a time
            await widen(page, width);
            // oxlint-disable-next-line no-await-in-loop -- one width at a time
            const out = await lost(page, ".dc-doc__bar");
            expect({ folder, out, width }).toStrictEqual({
              folder,
              out: [],
              width,
            });
          }
        });
      }
    }
  );

  it.each([320, PHONE])(
    "is easy to press with a finger at %i, and a short folder name is whole",
    async (width) => {
      // Short in the wider letters of other systems too.
      await visit({ folder: "Vendas", width }, async (page) => {
        for (const { height, width: wide } of Object.values(
          await buttonsOf(page)
        ).slice(1)) {
          expect(height).toBeGreaterThanOrEqual(36);
          expect(wide).toBeGreaterThanOrEqual(36);
        }
        await expect(nameOf(page)).resolves.toStrictEqual({
          line: true,
          whole: true,
        });
      });
    }
  );

  it("cuts a long folder name to one line, and says all of it to who points at it", async () => {
    for (const folder of FOLDERS.slice(1)) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await visit({ folder, width: PHONE }, async (page) => {
        await expect(nameOf(page)).resolves.toStrictEqual({
          line: true,
          whole: false,
        });
        await page.getByRole("button", { name: folder }).waitFor();
        await page.getByTitle(folder, { exact: true }).waitFor();
      });
    }
  });

  it.each(LANGS)(
    "keeps the icons where the words don't fit, each with its name, in %s",
    async (lang) => {
      await visit({ lang, width: PHONE }, async (page) => {
        const names = namesOf();
        for (const width of [PHONE, 761, 901]) {
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await widen(page, width);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          const shown = await buttonsOf(page);
          expect(names.map((name) => shown[name]?.words)).toStrictEqual([
            0, 0, 0,
          ]);
        }
        for (const name of names) {
          // oxlint-disable-next-line no-await-in-loop -- one button at a time
          await page
            .getByRole("button", { exact: true, name })
            .and(page.getByTitle(name, { exact: true }))
            .waitFor();
        }
      });
    }
  );

  it("keeps the words where they fit, on a computer and on a tablet", async () => {
    await visit({ width: 1280 }, async (page) => {
      for (const [width, height] of [
        [1280, 28],
        [900, 28],
        [760, 36],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await widen(page, width);
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        const shown = await buttonsOf(page);
        for (const name of namesOf()) {
          expect(shown[name]!.words).toBeGreaterThan(20);
          expect(shown[name]!.height).toBe(height);
        }
      }
    });
  });

  it("leaves room for the window's buttons on a Mac as narrow as a phone", async () => {
    await visit({ width: 430 }, async (page) => {
      await page.evaluate(() => {
        Object.assign(document.documentElement.dataset, { os: "mac" });
      });
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);
      const [menu, back] = await Promise.all(
        [".mobile-nav", ".dc-back"].map(
          async (at) => (await page.locator(at).boundingBox())!
        )
      );
      expect(menu!.x).toBeGreaterThanOrEqual(90);
      expect(back!.x).toBeGreaterThanOrEqual(menu!.x + menu!.width);
    });
  });

  it("is in view when a document opens on a phone, and goes to the details when asked", async () => {
    await visit({ width: PHONE }, async (page) => {
      const details = page.getByRole("button", {
        exact: true,
        name: L("ui.docs.docView.details"),
      });
      const side = page.locator(".dc-side");
      await side.waitFor();
      await expect(scrolled(page)).resolves.toBe(0);
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);

      // They are open already, below the document: the first press shows them.
      await details.click();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);
      await expect(side.count()).resolves.toBe(1);

      await widen(page, PHONE);
      await details.click();
      await side.waitFor({ state: "detached" });
      await expect(scrolled(page)).resolves.toBe(0);

      await details.click();
      await side.waitFor();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);

      await widen(page, PHONE);
      await page
        .getByTitle(L("ui.docs.docView.seeVersionsAndWhoSeesIt"))
        .click();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);
    });
  });

  it.each([
    {
      at: "their own button on a phone",
      name: "docAbout.closeDetails",
      width: PHONE,
    },
    { at: "the bar on a computer", name: "docView.details", width: 1280 },
  ] as const)(
    "closes the details at the first press of $at",
    async ({ name, width }) => {
      await visit({ width }, async (page) => {
        await page
          .getByRole("button", { exact: true, name: L(`ui.docs.${name}`) })
          .click();
        const side = page.locator(".dc-side");
        await side.waitFor({ state: "detached" });
        await expect(side.count()).resolves.toBe(0);
      });
    }
  );

  it.each(LANGS)("fits in full screen on a phone too, in %s", async (lang) => {
    await visit({ lang, width: PHONE }, async (page) => {
      await page
        .getByRole("button", { exact: true, name: namesOf()[1]! })
        .click();
      const bar = page.locator(".dc-full__bar");
      await bar.waitFor();
      for (const width of [PHONE, 320]) {
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await page.setViewportSize({ height: 800, width });
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        const { inside, title } = await bar.evaluate((held) => {
          const { bottom, right, top } = held.getBoundingClientRect();
          const strong = held.querySelector("strong")!;
          return {
            inside: [...held.children].every((part) => {
              const box = part.getBoundingClientRect();
              return (
                box.top >= top && box.bottom <= bottom && box.right <= right
              );
            }),
            title: strong.scrollWidth <= strong.clientWidth,
          };
        });
        expect({ inside, title }).toStrictEqual({ inside: true, title: true });
      }
    });
  });
});
