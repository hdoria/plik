// A page whose first state the server failed to read, on the built server with
// a PostgreSQL of its own, in Chromium: it starts over by itself, waiting a
// little longer each time, and opens once the database answers. And a page
// whose line of events is refused, or taken by a proxy that passes nothing of
// it: it asks for the line again. And one whose app is slow to come: it asks for its state meanwhile. And one whose bridge is
// slower still: its opening screen says so from the start. And one that Back
// brings from before an update: it loads the server's page. Needs
// `npm run build`, Chromium (Playwright) and Docker: runs only with
// POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, request as onward } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { BOOT_SLOW_MS } from "../src/shared/boot-screen";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { Gate } from "./helpers/gate";
import { pageErrors } from "./helpers/page-errors";
import { waitFor } from "./helpers/postgres-page";
import { freePort } from "./helpers/postgres-proof";

const LATE = 120_000;
const APP = ".composer__field textarea";

let server: BuiltServer;
let browser: Browser;
let broken = false;
// What went wrong on the pages.
const problems: (() => string[])[] = [];

// A table that, on these pages, only the first state reads: out of its place
// and back in it.
const breaks = async (): Promise<void> => {
  broken = true;
  await server.admin.query(
    "ALTER TABLE workspace_picture RENAME TO workspace_picture_away"
  );
};
const mends = async (): Promise<void> => {
  if (!broken) {
    return;
  }
  await server.admin.query(
    "ALTER TABLE workspace_picture_away RENAME TO workspace_picture"
  );
  broken = false;
};
// How many times the server failed to read a first state.
const failures = (): number =>
  server.log().split("[server] postgres snapshot failed").length - 1;

// The owner's page, open, and when it asked for its first state since then.
async function ownerPage(): Promise<{ asked: number[]; page: Page }> {
  const link = /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? "";
  const context = await browser.newContext({
    locale: "pt-BR",
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  problems.push(pageErrors(page));
  await firstNavigation(page, link);
  await page.locator("form button").first().click();
  await page.locator(APP).waitFor();
  const asked: number[] = [];
  page.on("request", (request) => {
    if (/"method":"snapshot"/u.test(request.postData() ?? "")) {
      asked.push(Date.now());
    }
  });
  return { asked, page };
}

const tries = async (page: Page): Promise<string | null> =>
  await page.evaluate(() => sessionStorage.getItem("tucano:first-state-tries"));

// The page's app is on its way until this opens.
const holdsTheApp = async (page: Page): Promise<Gate> => {
  const comes = new Gate();
  await page.route(/\/assets\/[^/]+\.js$/u, async (route) => {
    await comes.passed();
    await route.continue();
  });
  return comes;
};

// The page's line of events, whatever it asks for with it.
const LINE = /\/events(?:\?|$)/u;

// A proxy in front of the server that takes the first line, says that it is one
// and passes nothing of it. Everything else goes through.
async function silentProxy() {
  const lines = { asked: 0, held: 0 };
  const proxy = createServer((req, res) => {
    if (LINE.test(req.url ?? "")) {
      lines.asked += 1;
      if (lines.asked === 1) {
        lines.held = 1;
        res.once("close", () => {
          lines.held = 0;
        });
        res
          .writeHead(200, { "content-type": "text/event-stream" })
          .flushHeaders();
        return;
      }
    }
    const { headers, method } = req;
    const passed = onward(
      new URL(req.url ?? "/", server.url),
      { headers, method },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      }
    );
    passed.once("error", () => {
      res.destroy();
    });
    res.once("close", () => {
      passed.destroy();
    });
    req.pipe(passed);
  });
  const port = await freePort();
  proxy.listen(port, "127.0.0.1");
  await once(proxy, "listening");
  return {
    close: () => {
      proxy.closeAllConnections();
      proxy.close();
    },
    lines,
    url: `http://127.0.0.1:${port}/`,
  };
}

const ready = builtServerReady && existsSync(chromium.executablePath());

describe.skipIf(!ready)("a page that can't open at first", () => {
  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch({ headless: true });
  }, 300_000);

  // Also when a case fails while the table is away: its page would go on
  // starting over, and what went wrong on it would count for the next one.
  afterEach(async () => {
    await mends();
    await Promise.all(
      browser.contexts().map(async (context) => {
        await context.close();
      })
    );
    problems.length = 0;
  });

  afterAll(async () => {
    await browser?.close();
    await server?.clean();
  }, LATE);

  it(
    "opens by itself when only the first read failed",
    async () => {
      const { asked, page } = await ownerPage();
      const before = failures();
      await breaks();
      await page.reload();
      await waitFor("the failed read", () => failures() > before);
      await mends();
      await page.locator(APP).waitFor();
      expect(asked.length).toBeGreaterThan(1);
      await expect(tries(page)).resolves.toBeNull();
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "waits longer each time while the reads go on failing, and opens after them",
    async () => {
      const { asked, page } = await ownerPage();
      await breaks();
      await page.reload();
      await waitFor("a fourth request", () => asked.length > 3, 60_000);
      await mends();
      await page.locator(APP).waitFor();
      const waits = asked.slice(1, 4).map((at, n) => at - (asked[n] ?? at));
      // At least half of 1 s, 2 s and 4 s, less what a busy machine takes to tell
      // of a request.
      expect(waits[0]).toBeGreaterThan(450);
      expect(waits[1]).toBeGreaterThan(900);
      expect(waits[2]).toBeGreaterThan(1800);
      await expect(tries(page)).resolves.toBeNull();
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "asks for its state while the app is on its way, once, and opens with it",
    async () => {
      const { asked, page } = await ownerPage();
      const comes = await holdsTheApp(page);
      const taken = page.waitForResponse(
        (answer) =>
          /"method":"snapshot"/u.test(answer.request().postData() ?? "") &&
          answer.status() === 204
      );
      await page.reload({ waitUntil: "commit" });
      await taken;
      await expect(page.locator(APP).count()).resolves.toBe(0);
      comes.open();
      await page.locator(APP).waitFor();
      expect(asked).toHaveLength(1);
      await expect(tries(page)).resolves.toBeNull();
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "says that it's slow before the app is there, when the bridge took eight seconds to come",
    async () => {
      const { page } = await ownerPage();
      const comes = await holdsTheApp(page);
      await page.route(/\/tucano-web\.js/u, async (route) => {
        await sleep(BOOT_SLOW_MS);
        await route.continue();
      });
      await page.reload({ waitUntil: "commit" });
      await page.locator(".boot-wait.is-slow").waitFor();
      // Counted from when the bridge ran, it would be eight seconds later.
      await expect(
        page.evaluate(() => performance.now())
      ).resolves.toBeLessThan(2 * BOOT_SLOW_MS);
      comes.open();
      await page.locator(APP).waitFor();
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "says that the device was signed out before the app is there, and the app doesn't start over it",
    async () => {
      const { page } = await ownerPage();
      await page.evaluate(() => {
        sessionStorage.setItem("tucano-drafts", "not sent yet");
      });
      const comes = await holdsTheApp(page);
      // As the server answers once the device is disconnected.
      await page.route(LINE, async (route) => {
        await route.fulfill({ status: 401 });
      });
      await page.route(/\/tucano-web\.js/u, async (route) => {
        await (route.request().method() === "HEAD"
          ? route.fulfill({ status: 401 })
          : route.continue());
      });
      await page.reload({ waitUntil: "commit" });
      const said = page.getByRole("heading", { name: "desconectado" });
      await said.waitFor();
      await expect(
        page.evaluate(() => sessionStorage.getItem("tucano-drafts"))
      ).resolves.toBeNull();
      const app = page.waitForEvent("load");
      comes.open();
      await app;
      await said.waitFor();
      await expect(page.locator("#root").count()).resolves.toBe(0);
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "opens by itself once its line of events is let through, without loading again",
    async () => {
      const { page } = await ownerPage();
      // As the server answers while its database is away.
      let lines = 0;
      await page.route(LINE, async (route) => {
        lines += 1;
        await (lines > 4 ? route.continue() : route.fulfill({ status: 503 }));
      });
      let loads = 0;
      page.on("request", (request) => {
        loads += request.isNavigationRequest() ? 1 : 0;
      });
      await page.reload();
      // The fifth line comes 7.5 to 15 s after the first.
      await page.locator(APP).waitFor({ timeout: 60_000 });
      expect(lines).toBe(5);
      expect(loads).toBe(1);
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );

  it(
    "opens by itself behind a proxy that passes nothing of its first line, without loading again",
    async () => {
      const { page } = await ownerPage();
      const proxy = await silentProxy();
      try {
        let loads = 0;
        page.on("request", (request) => {
          loads += request.isNavigationRequest() ? 1 : 0;
        });
        await page.clock.install();
        await page.goto(proxy.url);
        await waitFor("the first line", () => proxy.lines.held === 1);
        // An hour asleep isn't counted: what came meanwhile may not be read yet.
        await page.clock.fastForward(3_600_000);
        await page.clock.runFor(2000);
        // The proxy takes a moment to hear of a line that closed.
        await sleep(500);
        expect(proxy.lines).toStrictEqual({ asked: 1, held: 1 });
        // What a line has to say hello.
        await page.clock.runFor(30_000);
        await page.locator(APP).waitFor({ timeout: 60_000 });
        expect(proxy.lines).toStrictEqual({ asked: 2, held: 0 });
        expect(loads).toBe(1);
        expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
      } finally {
        proxy.close();
      }
    },
    LATE
  );

  // The address gives a page that says it is another, as many times as `older`
  // says, to one that Back brings after something was written in it.
  it.each([
    ["loads the server's page", 1, 2],
    ["stays with the older page that a proxy keeps giving", Infinity, 3],
  ])(
    "%s when the browser brings an older one, with what was written still there",
    async (_what, older, most) => {
      const { asked, page } = await ownerPage();
      const field = page.locator(APP);
      await field.fill("not sent yet");
      await page.goto("about:blank");
      let loads = 0;
      await page.route(
        ({ pathname }) => pathname === "/",
        async (route) => {
          if (route.request().method() !== "GET") {
            await route.continue();
            return;
          }
          loads += 1;
          const answer = await route.fetch();
          const html = await answer.text();
          const given = html.replace(/data-page="[^"]+"/u, 'data-page="older"');
          expect(given).not.toBe(html);
          await route.fulfill({
            body: loads > older ? html : given,
            response: answer,
          });
        }
      );
      asked.length = 0;
      await page.goBack();
      await waitFor("the last load", () => loads === most, 60_000);
      await field.waitFor();
      await expect(field.inputValue()).resolves.toBe("not sent yet");
      // Only the page that stays asks for the workspace.
      expect(asked).toHaveLength(1);
      await field.press("End");
      await field.pressSequentially(", nor lost");
      await expect(field.inputValue()).resolves.toBe("not sent yet, nor lost");
      expect(loads).toBe(most);
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );
});
