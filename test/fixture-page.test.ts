// What a test hears when its page doesn't get ready (test/helpers/fixture-page.ts), in a real browser: the file that is
// missing, the page's own error, or a page that stopped. Playwright's Chromium when this machine has it, otherwise the
// Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Route } from "playwright";
import { afterAll, describe, expect, it, vi } from "vitest";

import { FIXTURE_PAGE, untilReady } from "./helpers/fixture-page";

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
vi.setConfig({ testTimeout: 60_000 });

const READY = "document.body.dataset.ready = 'yes';";
const code =
  (body: string) =>
  async (route: Route): Promise<void> => {
    await route.fulfill({ body, contentType: "text/javascript" });
  };
// How long the page has to get ready, and then to answer, when a test waits for it to give up: a busy machine may keep a
// page still for seconds.
const SHORT = 5000;

// Opens a page whose code comes from `script`, and waits for it as a test does.
const visit = async (
  script: (route: Route) => Promise<void>,
  timeout: number
): Promise<void> => {
  const context = await browser?.newContext();
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  try {
    await page.route("**/*", async (route) => {
      await (new URL(route.request().url()).pathname === "/page.js"
        ? script(route)
        : route.fulfill({
            body: '<!doctype html><html><body><script type="module" src="/page.js"></script></body></html>',
            contentType: "text/html",
          }));
    });
    await untilReady(
      page,
      "sign of life",
      async () => {
        await page.goto(FIXTURE_PAGE, { waitUntil: "commit" });
        await page.waitForSelector("body[data-ready]", {
          state: "attached",
          timeout,
        });
      },
      SHORT
    );
  } finally {
    await context?.close();
  }
};

describe.skipIf(!browser)("a page that a test waits for", () => {
  afterAll(async () => {
    await browser?.close();
  });

  it("goes on once it is ready", async () => {
    await expect(visit(code(READY), 30_000)).resolves.toBeUndefined();
  });

  // Told as it happens: waiting it out would take the 30 s.
  it.each([
    {
      script: async (route: Route): Promise<void> => {
        await route.abort("connectionreset");
      },
      why: "/page.js didn't come (net::ERR_CONNECTION_RESET)",
    },
    {
      script: async (route: Route): Promise<void> => {
        await route.fulfill({ body: "", status: 504 });
      },
      why: "/page.js came with 504",
    },
    {
      script: code('throw new Error("No garden");'),
      why: 'the page failed with "No garden"',
    },
  ])("says at once that $why", async ({ script, why }) => {
    const from = Date.now();
    await expect(visit(script, 30_000)).rejects.toThrow(
      `The page has no sign of life: ${why}`
    );
    expect(Date.now() - from).toBeLessThan(20_000);
  });

  it.each([
    {
      script: async (): Promise<void> => {},
      why: "/page.js is still on its way",
    },
    {
      script: code(
        "for (const from = Date.now(); Date.now() - from < 30_000; );"
      ),
      why: "the page doesn't answer",
    },
    {
      script: code(""),
      why: "all it asked for came, and it answers",
    },
  ])("says, once the time is over, that $why", async ({ script, why }) => {
    await expect(visit(script, SHORT)).rejects.toThrow(
      `The page has no sign of life: ${why}`
    );
  });
});
