// A page of test/fixtures, for a real browser to open and use. Its code comes in one piece and the browser gets it from
// here, with no network on the way: Vite's development server gives each file of the app by itself, and one that is lost
// out of so many leaves the page blank without a word.
import path from "node:path";

import type { BrowserContext, Page, Request, Response } from "playwright";
import { build } from "vite";

// Nobody has this address: whatever isn't answered here goes nowhere. https, for the browser to take it as a safe page,
// as it takes one of this machine's.
export const FIXTURE_PAGE = "https://fixture.test/";

const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

// What answers for the page in a browser's context. `html` puts the tags that bring the page's code where they go.
// `asShipped`: with the React people get. The one of development runs each effect of the app twice as something opens
// (StrictMode), and the second time may put right what the first left wrong.
export const fixturePage = async (
  fixture: string,
  html: (code: string) => string,
  asShipped = false,
  plugins: import("vite").Plugin[] = []
): Promise<(context: BrowserContext) => Promise<void>> => {
  const made = await build({
    build: {
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: path.resolve(fixture),
        output: { codeSplitting: false },
      },
      write: false,
    },
    configFile: false,
    ...(asShipped
      ? { define: { "process.env.NODE_ENV": JSON.stringify("production") } }
      : {}),
    logLevel: "error",
    plugins,
    oxc: { jsx: { development: !asShipped, runtime: "automatic" } },
  });
  const files = new Map<string, Buffer>();
  const tags: string[] = [];
  for (const o of Array.isArray(made) ? made : [made]) {
    for (const file of "output" in o ? o.output : []) {
      const at = `/${file.fileName}`;
      files.set(
        at,
        Buffer.from(file.type === "chunk" ? file.code : file.source)
      );
      if (file.type === "chunk") {
        tags.push(`<script type="module" src="${at}"></script>`);
      } else if (at.endsWith(".css")) {
        tags.unshift(`<link rel="stylesheet" href="${at}">`);
      }
    }
  }
  files.set("/", Buffer.from(html(tags.join(""))));
  return async (context) => {
    await context.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      const body = files.get(pathname);
      await route.fulfill(
        body
          ? {
              body,
              contentType:
                TYPES[pathname === "/" ? ".html" : path.extname(pathname)] ??
                "application/octet-stream",
            }
          : { body: "", status: 404 }
      );
    });
  };
};

// Without one of these, the page isn't the one the test is about.
const NEEDED = new Set(["document", "font", "script", "stylesheet"]);
const ANSWER_MS = 10_000;

const nameOf = (request: Request): string => {
  const { pathname } = new URL(request.url());
  return pathname === "/" ? "the page itself" : pathname;
};
const answers = async (page: Page, within: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      page.evaluate(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, within);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

// Opens a page and waits for what the test needs of it (`what`). When that doesn't come, tells why: the file that is
// missing, the page's own error, or a page that doesn't answer. For a file and an error, at once.
export const untilReady = async (
  page: Page,
  what: string,
  open: () => Promise<unknown>,
  answerWithin = ANSWER_MS
): Promise<void> => {
  const wrong: string[] = [];
  const onTheWay = new Set<Request>();
  let stop: ((why: Error) => void) | undefined;
  const broken = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  const breaks = (why: string): void => {
    wrong.push(why);
    stop?.(new Error(why));
  };
  const watch = {
    asked: (request: Request): void => {
      onTheWay.add(request);
    },
    came: (request: Request): void => {
      onTheWay.delete(request);
    },
    failed: (request: Request): void => {
      // Not one of the page that was there before, which gives up what it asked for as it goes.
      if (onTheWay.delete(request) && NEEDED.has(request.resourceType())) {
        breaks(
          `${nameOf(request)} didn't come (${request.failure()?.errorText})`
        );
      }
    },
    refused: (response: Response): void => {
      if (
        response.status() >= 400 &&
        NEEDED.has(response.request().resourceType())
      ) {
        breaks(`${nameOf(response.request())} came with ${response.status()}`);
      }
    },
    said: ({ message }: Error): void => {
      breaks(`the page failed with "${message}"`);
    },
  };
  page.on("request", watch.asked);
  page.on("requestfinished", watch.came);
  page.on("requestfailed", watch.failed);
  page.on("response", watch.refused);
  page.on("pageerror", watch.said);
  try {
    await Promise.race([open(), broken]);
  } catch (error) {
    if (wrong.length === 0) {
      wrong.push(
        ...[...onTheWay].map(
          (request) => `${nameOf(request)} is still on its way`
        )
      );
      if (!(await answers(page, answerWithin))) {
        wrong.push("the page doesn't answer");
      }
    }
    throw new Error(
      `The page has no ${what}: ${wrong.join(", ") || "all it asked for came, and it answers"}`,
      { cause: error }
    );
  } finally {
    page.off("request", watch.asked);
    page.off("requestfinished", watch.came);
    page.off("requestfailed", watch.failed);
    page.off("response", watch.refused);
    page.off("pageerror", watch.said);
  }
};
