// What the browser tests forgive when the network loses something as a page or
// one of its screens opens (test/helpers/first-navigation.ts and page-errors.ts), in Chromium:
// only a real browser says when its error page comes, and what fails without a
// file. No database: it has this name to run where Chromium is installed
// (.github/workflows/postgres-proof.yml).
import { existsSync } from "node:fs";
import { createServer } from "node:http";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import {
  errorsByCase,
  onScreenReload,
  pageErrors,
} from "./helpers/page-errors";

// Chromium's own address for a network that changed: it says the same of it,
// and goes to the same error page, as when it happens on the way to a server.
const NETWORK_CHANGED = "chrome://network-error/-21";

const BRIDGE = "window.bridge = true;";
// What the server sends as the bridge, and whether the page loads again, by load.
let bridge = (_load: number): string => BRIDGE;
let reloads = (_load: number): boolean => false;
let loads = 0;
// While it does, whatever is asked for gets no answer.
let drops = false;
// A screen that loads when it opens, as the app's do.
let screen = (): string => "export default () => 'The screen';";

const APP = `
  const show = async () => {
    try {
      const style = document.createElement("link");
      await new Promise((resolve, reject) => {
        style.rel = "stylesheet";
        style.onload = resolve;
        style.onerror = () => reject(new Error("No style"));
        style.href = "/screen.css";
        document.head.append(style);
      });
      const { default: words } = await import("/screen.js");
      document.querySelector("main").textContent = words();
    } catch (error) {
      document.querySelector("main").innerHTML =
        '<div class="screen-failed"><button onclick="location.reload()">Reload</button></div>';
      reportError(new Error("No screen"));
    }
  };
  document.querySelector("nav button").onclick = () => {
    location.hash = "#/screen";
    show();
  };
  if (location.hash === "#/screen") show();`;

const server = createServer((req, res) => {
  if (drops) {
    req.socket.destroy();
    return;
  }
  if (req.url === "/bridge.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(bridge(loads));
    return;
  }
  if (req.url === "/screen.js") {
    res.writeHead(200, {
      "cache-control": "no-store",
      "content-type": "text/javascript",
    });
    res.end(screen());
    return;
  }
  if (req.url === "/screen.css") {
    res.writeHead(200, {
      "cache-control": "no-store",
      "content-type": "text/css",
    });
    res.end("main { color: teal }");
    return;
  }
  if (req.url !== "/") {
    res.writeHead(404).end();
    return;
  }
  loads += 1;
  res.writeHead(200, {
    "cache-control": "no-store",
    "content-type": "text/html",
  });
  res.end(
    `<h1>Load ${String(loads)}</h1>
    <script>addEventListener("load", () => { if (${String(reloads(loads))}) location.reload(); });</script>
    <script src="/bridge.js"></script>
    <script>if (!window.bridge) throw new Error("No bridge");</script>
    <nav><button>Open the screen</button></nav><main></main>
    <script>${APP}</script>`
  );
});

let origin = "";
let browser: Browser;
let page: Page;

const shows = async (load: number): Promise<void> => {
  await page.getByRole("heading", { name: `Load ${String(load)}` }).waitFor();
};
// A file doesn't come the first times: lost by the network, if not said. The
// route stays after them, and not with Playwright's `times`: that turns off the
// interception of the page as the last one is lost, and the page that loads
// again just then may come with no "request" event, which pageErrors goes by.
const lose = async (
  file: string,
  times: number,
  reason = "connectionreset"
): Promise<void> => {
  let left = times;
  await page.route(`**/${file}`, async (route) => {
    left -= 1;
    await (left < 0 ? route.continue() : route.abort(reason));
  });
};
const loseBridge = async (times: number, reason?: string): Promise<void> => {
  await lose("bridge.js", times, reason);
};
const openScreen = async (): Promise<void> => {
  await firstNavigation(page, origin);
  await page.getByRole("button", { name: "Open the screen" }).click();
};
// A page whose first tries, as many as said, the network loses.
const losing = (times: number): Parameters<typeof firstNavigation>[0] => {
  let left = times;
  return {
    goto: async (url, options) => {
      const isLost = left > 0;
      left -= 1;
      return await page.goto(isLost ? NETWORK_CHANGED : url, options);
    },
    waitForURL: page.waitForURL.bind(page),
  };
};

// The server drops the first reloads, as many as said: Chromium does the same
// as for a network that changed, and only the reason is another.
const droppingReloads = (
  times: number
): Parameters<typeof reloadToPrepare>[0] & { asked: () => number } => {
  let asked = 0;
  return {
    asked: () => asked,
    reload: async () => {
      asked += 1;
      drops = asked <= times;
      try {
        return await page.reload();
      } catch (error) {
        throw new Error(
          String(error).replace(
            /^Error: page\.reload: net::ERR_EMPTY_RESPONSE/u,
            "page.reload: net::ERR_NETWORK_CHANGED"
          ),
          { cause: error }
        );
      }
    },
    waitForURL: page.waitForURL.bind(page),
  };
};

describe.skipIf(!existsSync(chromium.executablePath()))(
  "a page that the network lost something of as it opened",
  // Opening a browser can take longer than vitest's 5 s.
  { timeout: 30_000 },
  () => {
    beforeAll(async () => {
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const at = server.address();
      origin =
        at === null || typeof at === "string"
          ? ""
          : `http://127.0.0.1:${String(at.port)}/`;
      browser = await chromium.launch({ headless: true });
    }, 60_000);

    beforeEach(async () => {
      bridge = () => BRIDGE;
      reloads = () => false;
      screen = () => "export default () => 'The screen';";
      loads = 0;
      drops = false;
      page = await browser.newPage();
      page.setDefaultTimeout(20_000);
    });

    afterEach(async () => {
      await page.close();
    });

    afterAll(async () => {
      await browser.close();
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    });

    it("opens on the second try, which the browser's error page doesn't stop", async () => {
      await firstNavigation(losing(1), origin);
      await shows(1);
      expect(page.url()).toBe(origin);
    });

    it.each([0, 1])(
      "gives what the page answered, after %i lost tries",
      async (times) => {
        const answer = await firstNavigation(losing(times), origin);
        expect(answer?.status()).toBe(200);
      }
    );

    it("comes back on the second reload, at the same address and with what the tab keeps", async () => {
      const address = `${origin}#/people`;
      await firstNavigation(page, address);
      await page.evaluate(() => {
        sessionStorage.setItem("draft", "Half a word");
      });
      const answer = await reloadToPrepare(droppingReloads(1));
      expect(answer?.status()).toBe(200);
      await shows(2);
      expect(page.url()).toBe(address);
      await expect(
        page.evaluate(() => sessionStorage.getItem("draft"))
      ).resolves.toBe("Half a word");
      // Why a test of what the app does only on a reload doesn't come this way.
      await expect(
        page.evaluate(() =>
          performance
            .getEntriesByType("navigation")
            .map((e) => e instanceof PerformanceNavigationTiming && e.type)
        )
      ).resolves.toStrictEqual(["navigate"]);
    });

    it("isn't reloaded a third time", async () => {
      await firstNavigation(page, origin);
      const lost = droppingReloads(9);
      await expect(reloadToPrepare(lost)).rejects.toThrow(
        "page.reload: net::ERR_NETWORK_CHANGED"
      );
      expect(lost.asked()).toBe(2);
    });

    it("hears of a reload that the network lost in the words it looks for", async () => {
      await expect(page.goto(NETWORK_CHANGED)).rejects.toThrow(
        "net::ERR_NETWORK_CHANGED"
      );
      await page.waitForURL("chrome-error://chromewebdata/");
      await expect(page.reload()).rejects.toThrow(
        /^page\.reload: net::ERR_NETWORK_CHANGED/u
      );
    });

    it("isn't tried a third time", async () => {
      await expect(firstNavigation(losing(2), origin)).rejects.toThrow(
        "page.goto: net::ERR_NETWORK_CHANGED at "
      );
      expect(loads).toBe(0);
    });

    it("leaves out the errors of the loads without their script, once another took their place", async () => {
      reloads = (load) => load < 3;
      const errors = pageErrors(page);
      await loseBridge(2);
      await firstNavigation(page, origin);
      await shows(3);
      expect(errors()).toStrictEqual([]);
    });

    it("keeps the same error when nothing was lost, though the page loads again", async () => {
      bridge = (load) => (load === 1 ? "" : BRIDGE);
      reloads = (load) => load === 1;
      const errors = pageErrors(page);
      await firstNavigation(page, origin);
      await shows(2);
      expect(errors()).toStrictEqual(["No bridge"]);
    });

    // "failed": how a test loses a file when it looks at the errors without it.
    it.each(["blockedbyclient", "failed"])(
      "keeps the same error when the script didn't come as %s, and not lost",
      async (reason) => {
        reloads = (load) => load === 1;
        const errors = pageErrors(page);
        await loseBridge(1, reason);
        await firstNavigation(page, origin);
        await shows(2);
        expect(errors()).toStrictEqual(["No bridge"]);
      }
    );

    it("keeps the errors of the load that stays, though it lost its script", async () => {
      const errors = pageErrors(page);
      await loseBridge(1);
      await firstNavigation(page, origin);
      await shows(1);
      // Another address within the page isn't another load.
      await page.goto(`${origin}#/people`);
      expect(errors()).toStrictEqual(["No bridge"]);
    });

    it("keeps the errors of the load after the one that lost its script", async () => {
      bridge = () => "";
      reloads = (load) => load === 1;
      const errors = pageErrors(page);
      await loseBridge(1);
      await firstNavigation(page, origin);
      await shows(2);
      // Its script comes after its title.
      await page.waitForLoadState();
      expect(errors()).toStrictEqual(["No bridge"]);
    });

    it.each(["screen.js", "screen.css"])(
      "loads again for a screen whose %s the network lost, as it asks",
      async (file) => {
        const errors = pageErrors(page);
        await lose(file, 1);
        await openScreen();
        await page.getByText("The screen", { exact: true }).waitFor();
        expect(loads).toBe(2);
        expect(errors()).toStrictEqual([]);
      }
    );

    it("takes again the steps to a screen that the page doesn't go back to", async () => {
      const steps = async (): Promise<void> => {
        await page.getByRole("button", { name: "Open the screen" }).click();
      };
      let taken = 0;
      pageErrors(page);
      onScreenReload(page, async () => {
        taken += 1;
        await steps();
      });
      await lose("screen.js", 1);
      await firstNavigation(page, origin);
      await page.evaluate(() => {
        // The address of the screen isn't kept.
        addEventListener("hashchange", () => {
          history.replaceState(null, "", "/");
        });
      });
      await steps();
      await page.getByText("The screen", { exact: true }).waitFor();
      expect({ loads, taken }).toStrictEqual({ loads: 2, taken: 1 });
    });

    it.each([
      ["was lost every time", 9, undefined, 3],
      ["didn't come, and not lost", 1, "failed", 1],
    ])(
      "leaves a screen that %s as it is, with its error",
      async (_what, times, reason, loaded) => {
        const errors = pageErrors(page);
        await lose("screen.js", times, reason);
        await openScreen();
        await expect(
          page
            .getByText("The screen", { exact: true })
            .waitFor({ timeout: 3000 })
        ).rejects.toThrow("Timeout 3000ms exceeded");
        expect(loads).toBe(loaded);
        expect(errors()).toStrictEqual(["No screen"]);
      }
    );

    it("hides no mistake of the screen's own behind a file that was lost", async () => {
      screen = () => "throw new Error('Ours');";
      const errors = pageErrors(page);
      await lose("screen.css", 1);
      await openScreen();
      await expect(
        page.getByText("The screen", { exact: true }).waitFor({ timeout: 3000 })
      ).rejects.toThrow("Timeout 3000ms exceeded");
      expect(loads).toBe(2);
      expect(errors()).toStrictEqual(["No screen"]);
    });

    it("gives each error to one case, and goes on with a page that stays open", async () => {
      bridge = () => "";
      const errors = errorsByCase();
      errors.watch(page);
      await firstNavigation(page, origin);
      expect(errors.check).toThrow("No bridge");
      expect(errors.check).not.toThrow();
      const heard = page.waitForEvent("pageerror");
      await page.evaluate(() => {
        setTimeout(() => {
          throw new Error("Later");
        }, 0);
      });
      await heard;
      expect(errors.check).toThrow("Later");
    });
  }
);
