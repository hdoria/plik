/* oxlint-disable vitest/no-disabled-tests -- a probe, never to merge */
// What a page in a browser runs after the server moves to another version, in
// Chromium: the bridge is the server's own (WEB in src/server/index.ts), and
// only a real browser says when a line of events comes back by itself and when
// it ends for good. A small app stands in for the built one, and says which
// version it came from and which one its opening did. No database: it has this
// name to run where Chromium is installed
// (.github/workflows/postgres-proof.yml). A page whose files the new server no
// longer has is in test/postgres-lost-app.test.ts.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { ACCESS_SHIM, RELOAD_SHIM } from "../src/server/web-shim";
import { firstNavigation } from "./helpers/first-navigation";
import { freePort } from "./helpers/postgres-proof";

const SOURCE = readFileSync(
  path.join(import.meta.dirname, "../src/server/index.ts"),
  "utf-8"
);
const OPENS = "const WEB = `";
const FROM = SOURCE.indexOf(OPENS) + OPENS.length;
const BRIDGE = String(
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- reads the template as the server does
  new Function(
    "INSECURE_CONTEXT_SHIM",
    "ACCESS_SHIM",
    "RELOAD_SHIM",
    "version",
    "BOOT_SLOW_MS",
    "changeSpaceUrl",
    `return \`${SOURCE.slice(FROM, SOURCE.indexOf("\n`\n", FROM))}\``
  )("", ACCESS_SHIM, RELOAD_SHIM, "0.0.0", 8000, "")
);

// What brings the page back when the network loses the bridge or the app, as the
// real page has it. Here it comes in the page itself, as to a browser that kept
// it from before, so that the network can't lose it too.
const LOST_APP = readFileSync(
  path.join(import.meta.dirname, "../src/renderer/public/lost-app.js"),
  "utf-8"
);

// The bridge's requests to /rpc reach the server by `askServer`, where the
// network can't lose them: without its opening, the bridge loads the page again
// (startOver in WEB), and one of the version before comes back in the next. Not
// by page.route, which turns off the browser's cache: the last case needs it.
const ASKS = `(() => {
  const overNetwork = window.fetch;
  window.fetch = async (to, init) => {
    if (!to.startsWith("./rpc?")) return await overNetwork(to, init);
    await window.askServer(init.body);
    return new Response(null, { status: 204 });
  };
})();`;

// As src/renderer/src/rpc.ts does: once all its files are here it asks the
// bridge for its port, and gets it once the line is up, to ask for the opening.
// The bridge asks for the line by itself, so only the words on the page say that
// the app is here, and last, for they say that the bridge is too.
const appOf = (version: string): string => `
  window.addEventListener("message", ({ data, ports }) => {
    if (data !== "core:port") return;
    const [port] = ports;
    port.onmessage = ({ data: { result } }) => {
      document.querySelector("#root").textContent = "page ${version}, opening " + result;
    };
    port.postMessage({ id: 1, method: "snapshot", params: {} });
  });
  window.tucano.connect();
  document.querySelector("#root").textContent = "page ${version}";`;

// What answers at the address, how many times it was asked for the line, how
// many times the page was loaded, whoever answered, and in which of these loads
// each opening that the server in this version read was asked for.
let server: Server | undefined;
let port = 0;
let lines = 0;
let loads = 0;
let openings: number[] = [];
// Which of these loads the network left without the bridge or the app: the page
// makes up for each with one more, which says nothing about the update.
const cut = new Set<number>();
// Which of these loads lost the opening: the page makes up for it with one more
// too, and the case waits for that one. When the app is lost in the same load,
// a single one makes up for both, and it counts.
const unopened = new Set<number>();
let PLAN: [string, number][] = [];
const scripts: string[] = [];
const wholeLoads = (): number =>
  loads - [...cut].filter((load) => !unopened.has(load)).length;
// The bridge asks for the opening by itself, so a load that lost the app has one
// too, and the load that makes up for it asks for another.
const wholeOpenings = (): number =>
  openings.filter((load) => !cut.has(load)).length;

// What the server does with what the page asks it for.
const nobody = (): void => {
  throw new Error("Nobody is at the address");
};
let take: (asked: unknown) => void = nobody;
// Whether the network loses the next opening that the page asks for.
let losesOpening = false;

const listen = async (
  answer: (at: string, res: ServerResponse) => void
): Promise<void> => {
  const next = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://site");
    if (req.method === "GET" && pathname === "/") {
      loads += 1;
    }
    if (pathname === "/events") {
      lines += 1;
    }
    if (req.method === "GET" && pathname.endsWith(".js")) {
      const falls = PLAN.some(
        ([at, load]) => at === pathname && load === loads
      );
      scripts.push(
        `${path.basename(pathname, ".js").replace("index-", "")}@${loads}${falls ? "!" : ""}`
      );
      if (falls) {
        req.socket.destroy();
        return;
      }
    }
    answer(pathname, res);
  });
  // The next version opens at the same address.
  if (port === 0) {
    port = await freePort();
  }
  await new Promise<void>((resolve, reject) => {
    next.once("error", reject);
    next.listen(port, "127.0.0.1", resolve);
  });
  lines = 0;
  server = next;
};

const stop = async (): Promise<void> => {
  const last = server;
  server = undefined;
  take = nobody;
  if (last !== undefined) {
    const closed = new Promise((resolve) => {
      last.close(resolve);
    });
    last.closeAllConnections();
    await closed;
  }
};

// The server in a version. `gives`: the version of the page that comes from the
// address, another one behind a proxy that keeps it. `stopping`: it still gives
// the page and its files, and answers the line as it does from when it is told
// to stop (src/server/postgres-chat.ts).
const serve = async (
  version: string,
  { gives = version, stopping = false } = {}
): Promise<void> => {
  let line: ServerResponse | undefined;
  const files = new Map([
    [
      "/",
      `<!doctype html><script>${LOST_APP}</script><script>${ASKS}</script><script src="./tucano-web.js" data-page="${gives}"></script><script type="module" src="./assets/index-${gives}.js"></script><div id="root"></div>`,
    ],
    ["/tucano-web.js", BRIDGE],
    [`/assets/index-${gives}.js`, appOf(gives)],
  ]);
  openings = [];
  // Whatever the page asks, by the number it gave it.
  take = (asked) => {
    if (typeof asked === "object" && asked !== null && "id" in asked) {
      openings.push(loads);
      line?.write(
        `data: ${JSON.stringify({ id: asked.id, result: version })}\n\n`
      );
    }
  };
  await listen((at, res) => {
    if (at === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (stopping) {
        res.end("retry: 1000\n\n");
        return;
      }
      line = res;
      res.write(
        `event: page\ndata: ${version}\n\nevent: hello\ndata: line\n\n`
      );
      return;
    }
    const file = files.get(at);
    // What the browser may keep, as the real server says it (appPage).
    res
      .writeHead(file === undefined ? 404 : 200, {
        "cache-control": at.startsWith("/assets/")
          ? "private, max-age=31536000, immutable"
          : "no-cache",
        "content-type": at === "/" ? "text/html" : "text/javascript",
      })
      .end(file);
  });
};

// Long enough for the page to ask by itself, which vitest's own second isn't:
// Chromium asks for a line again 3 s after it dropped.
const SOON = { timeout: 30_000 };
const isAsked = async (): Promise<void> => {
  await expect.poll(() => lines, SOON).toBeGreaterThan(0);
};

// The server away until the page has asked for its line and heard that it is,
// and then in another version.
const update = async (
  page: Page,
  version: string,
  behindProxy: boolean,
  gives = version
): Promise<void> => {
  if (behindProxy) {
    await stop();
    await listen((_at, res) => {
      res.writeHead(502).end();
    });
    await isAsked();
  } else {
    const refused = page.waitForEvent("requestfailed", (request) =>
      Boolean(request.failure()?.errorText.includes("CONNECTION_REFUSED"))
    );
    await stop();
    await refused;
  }
  await stop();
  await serve(version, { gives });
};

// The page goes, the server moves to another version, and the browser brings the
// page back. It has the page and its files, and asks the server only for the
// line: that one is the first too.
const comesBack = async (
  page: Page,
  version: string,
  gives = version
): Promise<void> => {
  await page.goto("about:blank");
  await stop();
  await serve(version, { gives });
  await page.goBack();
};

const says = async (page: Page, words: string): Promise<void> => {
  await page.locator("#root").getByText(words, { exact: true }).waitFor();
};

// Opening a browser can take longer than vitest's 5 s.
const LATE = { timeout: 90_000 };

describe.skipIf(!existsSync(chromium.executablePath()))(
  "a page of the version before, once the server is in the next one",
  LATE,
  () => {
    let browser: Browser;

    beforeAll(async () => {
      browser = await chromium.launch({ headless: true });
    }, 60_000);

    afterEach(async ({ task }) => {
      // oxlint-disable-next-line no-console -- it is what the probe is for
      console.log(
        `PROBE fix-table-b | ${task.suite?.name} > ${task.name} | loads ${loads} cut ${[...cut].join(",")} unopened ${[...unopened].join(",")} openings ${openings.join(",")} whole ${wholeLoads()} | ${scripts.join(" ")}`
      );
      scripts.length = 0;
      await Promise.all(
        browser.contexts().map(async (context) => {
          await context.close();
        })
      );
      await stop();
      port = 0;
      losesOpening = false;
      loads = 0;
      cut.clear();
      unopened.clear();
    });

    afterAll(async () => {
      await browser.close();
    });

    // What the network loses the first time that the page asks for it.
    const open = async ({
      files = [],
      opening = false,
    }: { files?: string[]; opening?: boolean } = {}): Promise<Page> => {
      const page = await browser.newPage();
      page.setDefaultTimeout(30_000);
      page.on("requestfailed", (request) => {
        // Aborted is by the page, as it goes: that load counts.
        if (
          request.resourceType() === "script" &&
          request.failure()?.errorText !== "net::ERR_ABORTED"
        ) {
          cut.add(loads);
        }
      });
      await Promise.all(
        files.map(async (file) => {
          await page.route(
            `**${file}`,
            async (route) => {
              await route.abort("connectionreset");
            },
            { times: 1 }
          );
        })
      );
      losesOpening = opening;
      await page.exposeFunction("askServer", (asked: string) => {
        if (losesOpening) {
          losesOpening = false;
          unopened.add(loads);
          throw new Error("Lost by the network");
        }
        take(JSON.parse(asked));
      });
      const goto: Page["goto"] = async (url) => {
        // A first try that the network lost isn't a load.
        loads = 0;
        cut.clear();
        unopened.clear();
        return await page.goto(url);
      };
      const waitForURL = page.waitForURL.bind(page);
      await firstNavigation({ goto, waitForURL }, `http://127.0.0.1:${port}`);
      return page;
    };

    describe.each([
      ["with nothing at the address meanwhile", false],
      ["behind a proxy that answers 502 meanwhile", true],
    ])("%s", (_name, behindProxy) => {
      it.skip("loads itself again when it was open", async () => {
        await serve("old");
        const page = await open();
        await says(page, "page old, opening old");
        await update(page, "new", behindProxy);
        await says(page, "page new, opening new");
        expect(wholeLoads()).toBe(2);
      });

      // Its first line is the new server's, and to the page nothing dropped: it
      // knows by what the server says of its own page. It asks for no opening
      // before it goes, so the server reads the workspace once.
      it.skip("loads itself again when it had its files and not its line", async () => {
        await serve("old", { stopping: true });
        const page = await open();
        await says(page, "page old");
        await isAsked();
        await update(page, "new", behindProxy);
        await says(page, "page new, opening new");
        expect(wholeLoads()).toBe(2);
        expect(wholeOpenings()).toBe(1);
      });

      it.skip("does the same when the network loses the app once in each version", async () => {
        await serve("old", { stopping: true });
        const page = await open({
          files: ["/assets/index-old.js", "/assets/index-new.js"],
        });
        await says(page, "page old");
        await isAsked();
        await update(page, "new", behindProxy);
        await says(page, "page new, opening new");
        expect(wholeLoads()).toBe(2);
        expect(wholeOpenings()).toBe(1);
        // With the one that made up for each loss, and any that CI added.
        expect(loads).toBeGreaterThanOrEqual(4);
      });

      it.each([
        ["the bridge after the opening", [["/tucano-web.js", 3]], 4] as [
          string,
          [string, number][],
          number,
        ],
        [
          "the older app and the new one with the opening",
          [
            ["/assets/index-old.js", 1],
            ["/assets/index-new.js", 3],
          ],
          4,
        ] as [string, [string, number][], number],
        [
          "the new app twice in a row",
          [
            ["/assets/index-new.js", 2],
            ["/assets/index-new.js", 3],
          ],
          4,
        ] as [string, [string, number][], number],
        [
          "two away from the opening",
          [
            ["/assets/index-old.js", 1],
            ["/tucano-web.js", 4],
          ],
          5,
        ] as [string, [string, number][], number],
      ])("loses %s", async (_what, plan, all) => {
        PLAN = plan;
        await serve("old", { stopping: true });
        const page = await open({ opening: true });
        await says(page, "page old");
        await isAsked();
        await update(page, "new", behindProxy);
        await says(page, "page new, opening new");
        // One for the new page, which is the one that asks for the opening, and
        // one for the opening that it lost.
        expect.soft(loads).toBe(all);
        expect(wholeLoads()).toBe(3);
      });

      it.skip("does the same when the network loses the app too, once in each version", async () => {
        await serve("old", { stopping: true });
        const page = await open({
          files: ["/assets/index-old.js", "/assets/index-new.js"],
          opening: true,
        });
        await says(page, "page old");
        await isAsked();
        await update(page, "new", behindProxy);
        await says(page, "page new, opening new");
        // The new page lost its app and its opening in one load, and one more
        // made up for both.
        expect(wholeLoads()).toBe(3);
        // The one in each version, and any that CI added.
        expect(cut.size).toBeGreaterThanOrEqual(2);
      });
    });

    it.skip("loads itself again when the browser brings it back", async () => {
      await serve("old");
      const page = await open();
      await says(page, "page old, opening old");
      await comesBack(page, "new");
      await says(page, "page new, opening new");
      expect(wholeLoads()).toBe(2);
      expect(wholeOpenings()).toBe(1);
    });

    // The app goes back into the call that it finds in the tab when the page was
    // loaded by a reload, and to it these loads are reloads too: the bridge's
    // for a new version, and its other one for an opening that was lost.
    describe("in a tab that was in a call", () => {
      const CALL = "tucano.inCall";

      const openInCall = async (): Promise<Page> => {
        await serve("old");
        const page = await open();
        await says(page, "page old, opening old");
        await page.evaluate((key) => {
          sessionStorage.setItem(key, "c1");
        }, CALL);
        return page;
      };
      const callIn = async (page: Page): Promise<string | null> =>
        await page.evaluate((key) => sessionStorage.getItem(key), CALL);

      it.skip("leaves the call behind when Back brings the page of the version before", async () => {
        const page = await openInCall();
        await comesBack(page, "new");
        await says(page, "page new, opening new");
        expect(wholeLoads()).toBe(2);
        await expect(callIn(page)).resolves.toBeNull();
      });

      it.skip("leaves the call behind when Back brings the page and its opening is lost", async () => {
        const page = await openInCall();
        losesOpening = true;
        await comesBack(page, "old");
        await expect.poll(wholeLoads, SOON).toBe(2);
        await says(page, "page old, opening old");
        await expect(callIn(page)).resolves.toBeNull();
      });

      it.skip("brings the call to whoever reloaded the page, with its opening lost on the way", async () => {
        const page = await openInCall();
        losesOpening = true;
        await page.reload({ waitUntil: "commit" });
        await expect.poll(wholeLoads, SOON).toBe(3);
        await says(page, "page old, opening old");
        await expect(callIn(page)).resolves.toBe("c1");
      });

      it.skip("brings the call to whoever reloaded the page, behind a proxy that keeps the older one", async () => {
        const page = await openInCall();
        await stop();
        await serve("new", { gives: "old" });
        await page.reload({ waitUntil: "commit" });
        await says(page, "page old, opening new");
        // The first one, theirs, and the two by the page itself, with one more
        // if its line came back before they reloaded it.
        expect(wholeLoads()).toBeGreaterThanOrEqual(4);
        await expect(callIn(page)).resolves.toBe("c1");
      });
    });

    it.skip("stays as it came when the browser brings it back and the server only started again", async () => {
      await serve("old");
      const page = await open();
      await says(page, "page old, opening old");
      await comesBack(page, "old");
      await expect.poll(wholeOpenings, SOON).toBe(1);
      await says(page, "page old, opening old");
      expect(wholeLoads()).toBe(1);
    });

    it.skip("stays with the older page that a proxy keeps giving, and works", async () => {
      await serve("old");
      const page = await open();
      await says(page, "page old, opening old");
      await comesBack(page, "new", "old");
      await says(page, "page old, opening new");
      expect(wholeLoads()).toBe(3);
      expect(wholeOpenings()).toBe(1);
      // Its line drops: once, as any page does, and no more for the version.
      await update(page, "new", false, "old");
      await expect.poll(wholeOpenings, SOON).toBe(1);
      await says(page, "page old, opening new");
      expect(wholeLoads()).toBe(4);
      // The proxy gives the server's own again.
      await update(page, "new", false);
      await says(page, "page new, opening new");
      expect(wholeLoads()).toBe(5);
    });
  }
);
