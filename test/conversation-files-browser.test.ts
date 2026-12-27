// The files already in a channel that a person chooses for an agent, by the message field, laid out in a real browser and
// in the app itself (test/fixtures/conversation-files.ts): the list and what goes with it stay inside the field, one file
// to a line, each with its whole name and who sent it. Playwright's Chromium when this machine has it, otherwise the
// Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

let server: ViteDevServer;
let address = "";

// The channel in a window this wide, with a message that calls an agent.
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
    await page.goto(`${address}?lang=${lang}#/c/planejamento`);
    await page.locator(".composer textarea").fill("@lia compare the two");
    await page.locator(".composer__files > button").waitFor();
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

describe.skipIf(!browser)("choosing files of a channel for an agent", () => {
  beforeAll(async () => {
    server = await createServer({
      appType: "custom",
      cacheDir: path.join(tmpdir(), "conversation-files-vite"),
      configFile: false,
      optimizeDeps: {
        entries: [FIXTURE],
        include: ["react/jsx-runtime", "react/jsx-dev-runtime"],
      },
      oxc: { jsx: { runtime: "automatic" } },
      resolve: { dedupe: ["react", "react-dom"] },
      server: { hmr: false, host: "127.0.0.1", port: 0 },
    });
    server.middlewares.use((request, response, next) => {
      if (!/^\/(?:\?.*)?$/u.test(request.url ?? "")) {
        next();
        return;
      }
      response.setHeader("Content-Type", "text/html");
      response.end(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${FIXTURE}"></script></body></html>`
      );
    });
    await server.listen();
    address = server.resolvedUrls?.local[0] ?? "";
  });

  afterAll(async () => {
    await browser?.close();
    await server.close();
  });

  it.each([1280, 390, 320])(
    "stays inside the message field, a file to a line, at %i",
    async (width) => {
      for (const lang of ["en", "pt", "tr"]) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await visit(width, lang, async (page) => {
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
