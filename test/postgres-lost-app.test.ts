// What the page does when the network loses a file the app needs to open
// (src/renderer/public/lost-app.js), in Chromium: only a real browser says how
// it tells of the loss, and what the page's own protection lets run. The page
// is the app's own, with a small app in place of the built one. No database: it
// has this name to run where Chromium is installed
// (.github/workflows/postgres-proof.yml). With the app itself, on the built
// server, it is in test/postgres-web-first-setup-ui.test.ts.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { appFile, versionOf } from "../src/server/app-files";
import { pageIn } from "../src/server/page-language";
import type { Lang } from "../src/shared/lang";
import { firstNavigation } from "./helpers/first-navigation";

const RENDERER = path.join(import.meta.dirname, "../src/renderer");
const PUBLIC = path.join(RENDERER, "public");
const LOST_APP = path.join(PUBLIC, "lost-app.js");
const TRIES = "tucano:opening-tries";
const CALL = "tucano.inCall";
const INDEX = readFileSync(path.join(RENDERER, "index.html"), "utf-8");

// The version of the app the server is in, and the one its page still names.
let version = "a";
let pageVersion = (): string => version;
// The language of whoever opens the page, which the server gives it in.
let language: Lang = "en";
// What the network loses, and how many times each address was asked for.
let lost = (_path: string): boolean => false;
let asked = new Map<string, number>();
// All that was asked for, in order.
let order: string[] = [];
// Whether the page now sends whoever comes to sign in on another site.
let signedOut = false;
// Whether the browser may keep the page's bridge, or asks for it each time.
let keepsBridge = true;
const timesOf = (at: string): number => asked.get(at) ?? 0;

const fileAt = (at: string): [string, string] | undefined => {
  if (at === "/") {
    // As the build leaves it: the app's script, and the files it imports named
    // ahead. The bridge goes where src/server/index.ts puts it.
    const app = `<script type="module" crossorigin src="./assets/index-${pageVersion()}.js"></script>${["part", "more"].map((name) => `<link rel="modulepreload" crossorigin href="./assets/${name}-${pageVersion()}.js">`).join("")}`;
    return [
      "text/html; charset=utf-8",
      pageIn(INDEX, language)
        .replace('<script type="module" src="/src/main.tsx"></script>', "")
        .replace("/lost-app.js", `./lost-app.js?v=${versionOf(LOST_APP) ?? ""}`)
        .replace(
          "<title>",
          `<script src="./tucano-web.js?v=1"></script>${app}<title>`
        ),
    ];
  }
  const code = {
    "/tucano-web.js": "window.bridge = true;",
    [`/assets/deep-${version}.js`]: `export const words = "The app, ${version}";`,
    [`/assets/index-${version}.js`]: `import { words } from "./part-${version}.js"; import "./more-${version}.js"; if (!window.bridge) throw new Error("No bridge"); document.querySelector("#root").textContent = words;`,
    [`/assets/more-${version}.js`]: "export const more = true;",
    [`/assets/part-${version}.js`]: `export { words } from "./deep-${version}.js";`,
  }[at];
  return code === undefined ? undefined : ["text/javascript", code];
};

let origin = "";
const server = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://site");
  order.push(`${req.method ?? ""} ${pathname}`);
  if (req.method === "GET") {
    asked.set(pathname, timesOf(pathname) + 1);
  }
  if (lost(pathname)) {
    // The line drops with nothing answered.
    res.destroy();
    return;
  }
  if (pathname === "/lost-app.js") {
    // As the real server does.
    const { body, headers, status } = appFile(
      LOST_APP,
      PUBLIC,
      "text/javascript",
      { version: searchParams.get("v") ?? undefined }
    );
    res.writeHead(status, headers).end(body);
    return;
  }
  if (pathname === "/sign-in") {
    res.writeHead(200, { "content-type": "text/plain" }).end("Sign in here");
    return;
  }
  if (signedOut && pathname === "/") {
    // Another site to the browser, on this same server.
    res
      .writeHead(302, {
        location: `${origin.replace("127.0.0.1", "localhost")}/sign-in`,
      })
      .end();
    return;
  }
  const file = fileAt(pathname);
  const own = pathname.startsWith("/assets/")
    ? "private, max-age=31536000, immutable"
    : "no-cache";
  res
    .writeHead(file === undefined ? 404 : 200, {
      "cache-control":
        pathname === "/tucano-web.js" && !keepsBridge ? "no-store" : own,
      "content-type": file?.[0] ?? "text/plain",
    })
    .end(req.method === "HEAD" ? undefined : (file?.[1] ?? "not found"));
});
let browser: Browser;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const at = server.address();
  origin =
    at === null || typeof at === "string" ? "" : `http://127.0.0.1:${at.port}`;
});

beforeEach(() => {
  version = "a";
  pageVersion = () => version;
  language = "en";
  lost = () => false;
  asked = new Map();
  order = [];
  signedOut = false;
  keepsBridge = true;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

const root = (page: Page) => page.locator("#root");
const message = (page: Page) => page.getByRole("alert");
const triesOf = async (page: Page): Promise<string | null> =>
  await page.evaluate((key) => sessionStorage.getItem(key), TRIES);

const open = async (options?: BrowserContextOptions): Promise<Page> => {
  const context = await browser.newContext({ locale: "en-US", ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
};

// Long enough for the page to load by itself, which vitest's own second isn't.
const SOON = { timeout: 20_000 };
// Opening a browser can take longer than vitest's 5 s, and all the tries take 31.
const LATE = { timeout: 90_000 };

describe.skipIf(!existsSync(chromium.executablePath()))(
  "a file the app needs to open, lost by the network",
  LATE,
  () => {
    beforeAll(async () => {
      browser = await chromium.launch({ headless: true });
    }, 60_000);

    afterEach(async () => {
      await Promise.all(
        browser.contexts().map(async (context) => {
          await context.close();
        })
      );
    });

    afterAll(async () => {
      await browser.close();
    });

    // What lost-app.js listens for, whichever file was lost.
    it("is told by the browser on the app's own script", async () => {
      lost = (at) => at === "/lost-app.js" || at.startsWith("/assets/deep-");
      const page = await open();
      await page.addInitScript(() => {
        document.addEventListener(
          "error",
          ({ target }) => {
            if (target instanceof HTMLScriptElement) {
              document.documentElement.dataset.lost = `${document.documentElement.dataset.lost ?? ""}${new URL(target.src).pathname} `;
            }
          },
          true
        );
      });
      await firstNavigation(page, origin);
      await expect
        .poll(
          async () =>
            await page.locator("html[data-lost]").getAttribute("data-lost"),
          SOON
        )
        .toBe("/lost-app.js /assets/index-a.js ");
      // Without this file, the page stays as it was.
      expect(timesOf("/")).toBe(1);
    });

    it("opens as always when nothing is lost", async () => {
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, a").waitFor();
      expect(timesOf("/")).toBe(1);
      await expect(triesOf(page)).resolves.toBeNull();
    });

    it.each([
      ["the app's script", "/assets/index-a.js"],
      ["a file it imports", "/assets/part-a.js"],
      ["one that file imports", "/assets/deep-a.js"],
      ["the page's bridge", "/tucano-web.js"],
    ])("opens on its own once %s comes", async (_name, file) => {
      lost = (at) => at === file && timesOf("/") < 3;
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, a").waitFor();
      expect(timesOf("/")).toBe(3);
      await expect(message(page).count()).resolves.toBe(0);
      await expect(triesOf(page)).resolves.toBeNull();
    });

    // WebKit loses it again in each new load without asking the network, if the
    // page doesn't ask first.
    it("asks for the file it lost before it loads again, and not for the others", async () => {
      lost = (at) => at === "/assets/part-a.js" && !order.includes("HEAD /");
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, a").waitFor();
      const after = order.slice(order.indexOf("HEAD /"));
      expect(after.slice(0, 3)).toStrictEqual([
        "HEAD /",
        "GET /assets/part-a.js",
        "GET /",
      ]);
      // The new load finds it in the browser, and asks only for what is new.
      expect(after.filter((what) => what.includes("/assets/"))).toStrictEqual([
        "GET /assets/part-a.js",
        "GET /assets/deep-a.js",
      ]);
    });

    it("shows the sign-in when it ended and is on another site", async () => {
      lost = (at) => {
        signedOut ||= at === "/assets/part-a.js";
        return at === "/assets/part-a.js";
      };
      const page = await open();
      await firstNavigation(page, origin);
      await page.getByText("Sign in here").waitFor();
      expect(new URL(page.url()).hostname).toBe("localhost");
    });

    // Coming back, the browser has the app's files already and asks only for the
    // page and its bridge: the network can still lose that one.
    it("opens on its own when it loses all that the browser didn't keep", async () => {
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, a").waitFor();
      lost = (at) => at !== "/" && timesOf("/") === 2;
      await page.reload();
      await expect.poll(() => timesOf("/"), SOON).toBe(3);
      await root(page).getByText("The app, a").waitFor();
      expect(timesOf("/lost-app.js")).toBe(1);
    });

    // Each load that the page does by itself is a reload to the app too, which
    // then goes back into the call it finds in the tab.
    it.each([
      [
        "leaves the call behind for whoever left the page and pressed Back",
        async (page: Page) => {
          await page.goto("about:blank");
          await page.goBack();
        },
        null,
      ],
      [
        "brings the call to whoever reloaded the page",
        async (page: Page) => {
          await page.reload();
        },
        "c1",
      ],
    ])("%s, once it opens", async (_name, comesBack, call) => {
      keepsBridge = false;
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, a").waitFor();
      await page.evaluate((key) => {
        sessionStorage.setItem(key, "c1");
      }, CALL);
      // Lost until the third time that the page is asked for, which is at least
      // two loads by itself: Back brings the page without asking for it.
      const before = timesOf("/");
      lost = (at) => at === "/tucano-web.js" && timesOf("/") < before + 3;
      await comesBack(page);
      await expect.poll(() => timesOf("/"), SOON).toBe(before + 3);
      await root(page).getByText("The app, a").waitFor();
      await expect(
        page.evaluate((key) => {
          const [opening] = performance.getEntriesByType("navigation");
          return [
            opening instanceof PerformanceNavigationTiming && opening.type,
            sessionStorage.getItem(key),
          ];
        }, CALL)
      ).resolves.toStrictEqual(["reload", call]);
    });

    it("opens the version the server moved to, whose files have other names", async () => {
      version = "b";
      // The page is from just before the server moved.
      pageVersion = () => (timesOf("/") === 1 ? "a" : "b");
      const page = await open();
      await firstNavigation(page, origin);
      await root(page).getByText("The app, b").waitFor();
      expect(timesOf("/")).toBe(2);
    });

    it("stops after five more loads, says so, and opens when asked", async () => {
      lost = (at) => at === "/assets/part-a.js";
      // The message is in the page's language, whatever the browser's is.
      const page = await open({ locale: "pt-BR" });
      await firstNavigation(page, origin);
      await message(page).waitFor({ timeout: 60_000 });
      expect(timesOf("/")).toBe(6);
      await expect(message(page).textContent()).resolves.toContain(
        "Part of it didn't arrive."
      );
      // Another tab counts on its own, and opens while this one waits to be
      // asked. It isn't closed here: closing a tab as it loads may never end.
      const other = await page.context().newPage();
      other.setDefaultTimeout(20_000);
      await firstNavigation(other, origin);
      await expect.poll(() => timesOf("/"), SOON).toBeGreaterThanOrEqual(8);
      lost = () => false;
      await root(other).getByText("The app, a").waitFor();
      const loads = timesOf("/");
      // The first thing the keyboard gets to.
      await page.bringToFront();
      await page.keyboard.press("Tab");
      const button = message(page).getByRole("button", { name: "Reload" });
      await expect(
        button.evaluate((e) => e === document.activeElement)
      ).resolves.toBeTruthy();
      expect(timesOf("/")).toBe(loads);
      await page.keyboard.press("Enter");
      await root(page).getByText("The app, a").waitFor();
      await expect(triesOf(page)).resolves.toBeNull();
    });

    it("never loads by itself in a browser that keeps nothing", async () => {
      lost = (at) => at === "/assets/part-a.js";
      language = "tr";
      const page = await open();
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get: () => {
            throw new DOMException("", "SecurityError");
          },
        });
      });
      await firstNavigation(page, origin);
      await message(page)
        .getByRole("heading", { name: "Sayfa açılmadı." })
        .waitFor();
      await message(page).getByRole("button", { name: "Yenile" }).waitFor();
      expect(timesOf("/")).toBe(1);
    });

    it("waits for a network that is gone, and opens as soon as it is back", async () => {
      // It goes with this file, and takes all that comes after but the one that
      // was asked for first, which another connection may bring later.
      let gone = false;
      lost = (at) => {
        gone ||= at === "/assets/part-a.js";
        return gone && at !== "/lost-app.js";
      };
      language = "pt";
      const page = await open();
      await firstNavigation(page, origin);
      await message(page)
        .getByText("Esperando o servidor responder.")
        .waitFor();
      expect(timesOf("/")).toBe(1);
      await expect(triesOf(page)).resolves.toBe("1");
      await page.context().setOffline(true);
      lost = () => false;
      // Well before the page would ask again by itself.
      await page.context().setOffline(false);
      await root(page).getByText("The app, a").waitFor({ timeout: 5000 });
      expect(timesOf("/")).toBe(2);
    });
  }
);
