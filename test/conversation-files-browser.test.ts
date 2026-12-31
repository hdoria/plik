// The mention menu and the files a person chooses for an agent, laid out in the app itself
// (test/fixtures/conversation-files.ts). Playwright's Chromium when this machine has it,
// otherwise the Chrome installed. With neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const FIXTURE = "test/fixtures/conversation-files.ts";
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

// The channel in a window this wide.
const visit = async (
  width: number,
  lang: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({ viewport: { height: 800, width } });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "the message field", async () => {
      await page.goto(`${FIXTURE_PAGE}?lang=${lang}#/c/planejamento`);
      await page.locator(".composer textarea").waitFor();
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
// What of the choice isn't inside the message field, and the words of the list
// that aren't whole inside their line.
const outside = async (page: Page): Promise<string[]> =>
  await page.locator(".composer").evaluate((field) => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- the page has only what is in here
    const isIn = (el: Element, where: Element): boolean => {
      const [a, b] = [
        el.getBoundingClientRect(),
        where.getBoundingClientRect(),
      ];
      return (
        a.width > 0 &&
        a.left >= b.left &&
        a.right <= b.right &&
        a.top >= b.top - 1 &&
        a.bottom <= b.bottom + 1
      );
    };
    const parts = field.querySelectorAll(
      ".composer__files > button, fieldset, fieldset > *, [data-hint='chosen-files'], .composer__send"
    );
    const words = [...field.querySelectorAll("fieldset label")].flatMap(
      (line) =>
        [...line.querySelectorAll("input, span")]
          .filter((el) => !isIn(el, line) || el.scrollWidth > el.clientWidth)
          .map((el) => `in its line: ${el.textContent}`)
    );
    return [
      ...[...parts]
        .filter((el) => !isIn(el, field))
        .map((el) => el.className || el.tagName),
      ...words,
      ...(document.documentElement.scrollWidth > innerWidth ? ["page"] : []),
    ];
  });

describe.skipIf(!browser)("the message field in a channel", () => {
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

  it.each([1280, 320])(
    "keeps long names, handles and roles on one line in the @ menu at %i",
    async (width) => {
      await visit(width, "pt", async (page) => {
        const field = page.locator(".composer textarea");
        await field.fill("@");
        const menu = page.locator(".mention-menu");
        await menu.waitFor();
        const rows = menu.locator(".mention-menu__item");
        const sizes = await rows.evaluateAll((items) =>
          items.map((item) => ({
            height: item.clientHeight,
            spills: item.scrollWidth > item.clientWidth,
          }))
        );
        expect(new Set(sizes.map((row) => row.height)).size).toBe(1);
        expect(sizes.some((row) => row.spills)).toBeFalsy();
        await expect(
          menu.evaluate((el) => el.getBoundingClientRect().right)
        ).resolves.toBeLessThanOrEqual(width);

        const clipped = await rows
          .locator("strong, .muted, .mention-menu__role")
          .evaluateAll((parts) =>
            parts
              .filter((part) => part.scrollWidth > part.clientWidth)
              .map((part) => ({
                ellipsis: getComputedStyle(part).textOverflow === "ellipsis",
                full: part.getAttribute("title") === part.textContent,
              }))
          );
        expect(clipped.length).toBeGreaterThan(0);
        expect(
          clipped.every((part) => part.ellipsis && part.full)
        ).toBeTruthy();

        const bia = rows.filter({ hasText: "Bia Inventada" });
        await expect(
          bia
            .locator("strong, .muted")
            .evaluateAll((parts) =>
              parts.map((part) => part.clientWidth >= part.scrollWidth)
            )
        ).resolves.toStrictEqual([true, true]);
        await rows.filter({ hasText: "Rui" }).click();
        await expect(field.inputValue()).resolves.toBe(`@${"rui".repeat(16)} `);
      });
    }
  );

  it.each([1280, 390, 320])(
    "keeps the file picker inside the message field, a file to a line, at %i",
    async (width) => {
      for (const lang of ["en", "pt", "tr"]) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await visit(width, lang, async (page) => {
          await page.locator(".composer textarea").fill("@lia compare the two");
          await page.locator(".composer__files > button").waitFor();
          await expect(outside(page)).resolves.toStrictEqual([]);
          await page.locator(".composer__files > button").click();
          const lines = page.locator(".composer fieldset label");
          await expect(lines.count()).resolves.toBe(4);
          await expect(outside(page)).resolves.toStrictEqual([]);
          const tops = await lines.evaluateAll((all) =>
            all.map((line) => line.getBoundingClientRect().top)
          );
          expect(new Set(tops).size).toBe(4);

          await page.getByRole("checkbox").nth(2).check();
          await page.getByRole("checkbox").first().check();
          await page.locator(".composer__files > button").click();
          await page.locator("[data-hint='chosen-files']").waitFor();
          await expect(outside(page)).resolves.toStrictEqual([]);
        });
      }
    }
  );
});
