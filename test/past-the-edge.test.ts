// What a proof says when a page is wider than its window (helpers/past-the-edge.ts), in a real browser: Playwright's
// Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page, Request } from "playwright";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { pastTheEdge, stylesCame } from "./helpers/past-the-edge";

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

// Nobody has this address: the test answers for it, and what it doesn't answer is lost.
const HOME = "https://page.test/";
const STYLES = "body { margin: 0 } .bar { width: 500px }";
const NARROW = `${STYLES} .bar { max-width: 100% }`;

describe.skipIf(!browser)("what goes past the edge of the window", () => {
  let page: Page;
  // `styles`: those of its file, while the network has it.
  const open = async (
    body: string,
    styles: () => string | null = () => STYLES
  ): Promise<void> => {
    page = await browser!.newPage({ viewport: { height: 800, width: 390 } });
    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/") {
        await route.fulfill({
          body: `<!doctype html><link rel="stylesheet" href="/app.css"><body>${body}</body>`,
          contentType: "text/html; charset=utf-8",
        });
        return;
      }
      const css = pathname === "/app.css" ? styles() : null;
      await (css === null
        ? route.abort("failed")
        : route.fulfill({ body: css, contentType: "text/css" }));
    });
    await page.goto(HOME);
  };

  afterEach(async () => {
    await page.close();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("says nothing of a page that fits", async () => {
    await open('<div class="bar">Contas</div>', () => NARROW);
    await expect(pastTheEdge(page)).resolves.toStrictEqual([]);
  });

  it("names what makes the page wider, up to where it goes and the window it is in", async () => {
    await open(
      '<main><p>Contas</p><div class="bar">Largo de propósito</div></main>'
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([
      "the page: 500 in 390",
      'DIV bar "Largo de propósito": 500 in 390',
    ]);
  });

  it("names the words that don't break, in a box that fits", async () => {
    await open(
      `<p class="word" style="font: 20px monospace">${"w".repeat(60)}</p>`
    );
    const [wide, word, ...others] = await pastTheEdge(page);
    expect(wide).toMatch(/^the page: \d{3} in 390$/u);
    expect(word).toMatch(/^P word "w{40}": \d{3} in 390$/u);
    expect(others).toStrictEqual([]);
  });

  it("leaves out what makes no page wider: what scrolls by itself and what is over the page", async () => {
    await open(
      '<nav style="overflow-x: auto"><div class="bar">Abas</div></nav><aside style="position: fixed" class="bar">Aviso</aside><div class="bar">Largo</div>'
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([
      "the page: 500 in 390",
      'DIV bar "Largo": 500 in 390',
    ]);
  });

  it("names it even inside something that seems to cut it", async () => {
    await open(
      '<main style="overflow: hidden"><div class="bar" style="position: absolute">Solto</div></main>'
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([
      "the page: 500 in 390",
      'DIV bar "Solto": 500 in 390',
    ]);
  });

  it("counts from where the page begins, even scrolled sideways", async () => {
    await open(
      '<div style="height: 10px; width: 700px"><button style="margin-left: 600px; width: 100px">Fim</button></div>'
    );
    await page.locator("button").evaluate((e) => {
      e.scrollIntoView();
    });
    await expect(page.evaluate(() => window.scrollX)).resolves.toBeGreaterThan(
      0
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([
      "the page: 700 in 390",
      'DIV  "Fim": 700 in 390',
      'BUTTON  "Fim": 700 in 390',
    ]);
  });

  it("says so when what makes it wider has no element", async () => {
    await open(
      '<div class="bare">Contas</div>',
      () =>
        `${STYLES} .bare::after { content: ""; display: block; height: 1px; width: 500px }`
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([
      "the page: 500 in 390",
      "by something with no element of its own, as a ::before",
    ]);
  });

  it("says how many more there are than it names", async () => {
    await open(
      Array.from(
        { length: 42 },
        (_, i) => `<div class="bar">Largo ${String(i)}</div>`
      ).join("")
    );
    const said = await pastTheEdge(page);
    expect(said).toHaveLength(42);
    expect(said.at(-2)).toBe('DIV bar "Largo 39": 500 in 390');
    expect(said.at(-1)).toBe("and 2 more");
  });

  it("looks into what is over the page only when asked", async () => {
    await open(
      '<div role="dialog" style="position: fixed; left: 0; top: 0" class="bar">Janela</div>'
    );
    await expect(pastTheEdge(page)).resolves.toStrictEqual([]);
    await expect(
      pastTheEdge(page, { parts: "[role=dialog]" })
    ).resolves.toStrictEqual(['DIV bar "Janela": 500 in 390']);
  });

  it("waits for the styles that the network lost, and measures the page with them", async () => {
    let styles: string | null = null;
    await open(
      '<div style="width: 500px" class="bar">Contas</div>',
      () => styles
    );
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth)
    ).resolves.toBeGreaterThan(391);
    styles = NARROW;
    // As src/renderer/src/lost-styles.ts asks again.
    const askAgain = async (): Promise<void> => {
      await page.evaluate(() => {
        const lost = document.querySelector("link")!;
        const link = document.createElement("link");
        link.href = lost.href;
        link.rel = "stylesheet";
        lost.after(link);
      });
    };
    const [said] = await Promise.all([pastTheEdge(page), askAgain()]);
    expect(said).toStrictEqual([]);
  });

  it("says which styles never came, and doesn't wait for them for ever", async () => {
    await open("<p>Contas</p>", () => null);
    await expect(stylesCame(page, { timeout: 500 })).rejects.toThrow(
      "the styles that the page still doesn't have"
    );
  });

  describe("while the test holds the app back", () => {
    const WIDE = '<div style="width: 500px" class="bar">Contas</div>';
    // The file doesn't come the first times, and how many times it is asked for.
    // Playwright loses none as the network that changes does: it is told so here.
    const opensLosing = async (
      times: number,
      { as, styles = NARROW }: { as?: string; styles?: string }
    ): Promise<() => number> => {
      let asked = 0;
      await open(WIDE, () => {
        asked += 1;
        return asked > times ? styles : null;
      });
      const answers = (request: Request): void => {
        if (as !== undefined && request.failure() !== null) {
          vi.spyOn(request, "failure").mockReturnValue({ errorText: as });
        }
      };
      page.on("requestfailed", answers);
      for (const request of await page.requests()) {
        answers(request);
      }
      return () => asked;
    };
    const CHANGED = "net::ERR_NETWORK_CHANGED";

    it("asks once more for what the network lost, and measures the page with it", async () => {
      const asked = await opensLosing(1, { as: CHANGED });
      await expect(pastTheEdge(page, { held: true })).resolves.toStrictEqual(
        []
      );
      expect(asked()).toBe(2);
    });

    it("still says what goes past the edge with the styles that came late", async () => {
      await opensLosing(1, { as: CHANGED, styles: STYLES });
      await expect(pastTheEdge(page, { held: true })).resolves.toStrictEqual([
        "the page: 500 in 390",
        'DIV bar "Contas": 500 in 390',
      ]);
    });

    it.each([
      ["a second loss", 2, { as: CHANGED }, true, 2],
      ["one lost for another reason", 1, {}, true, 1],
      [
        "one that the app itself is there to ask for",
        1,
        { as: CHANGED },
        false,
        1,
      ],
    ])("doesn't make up for %s", async (_what, times, how, held, total) => {
      const asked = await opensLosing(times, how);
      await expect(stylesCame(page, { held, timeout: 2000 })).rejects.toThrow(
        "the styles that the page still doesn't have"
      );
      expect(asked()).toBe(total);
    });
  });

  it("doesn't wait for the styles that the test itself loses", async () => {
    await open('<div style="width: 500px">Contas</div>', () => null);
    const [wide] = await pastTheEdge(page, { lost: /^\/app\.css$/u });
    expect(wide).toMatch(/^the page: \d{3} in 390$/u);
  });
});
