import type { Page, Request } from "playwright";
import { expect } from "vitest";

interface Load {
  errors: string[];
  lostFile: boolean;
}

// The network's own reasons. A file that was blocked, or that the page gave up
// as it went, isn't one that the network lost.
const LOST = /^net::ERR_(?:CONNECTION|INTERNET|NETWORK)_/u;
// Without its styles, a screen that loads when it opens fails too.
const NEEDED = new Set(["script", "stylesheet"]);
const lostByNetwork = (request: Request): boolean =>
  NEEDED.has(request.resourceType()) &&
  LOST.test(request.failure()?.errorText ?? "");

// Where the app says that a screen didn't open (ScreenGuard.tsx).
const FAILED_SCREEN = ".screen-failed";
// How many times a page is loaded again for it.
const RELOADS = 2;

const redo = new WeakMap<Page, () => Promise<void>>();
// What to do again on a page that was loaded again for a screen, when the app
// doesn't go back to that screen by itself.
export const onScreenReload = (
  page: Page,
  steps: () => Promise<void>
): void => {
  redo.set(page, steps);
};

interface PageWatch {
  errors: () => string[];
  // Those so far stop counting. The page is still watched.
  forget: () => void;
}

const watchPage = (page: Page): PageWatch => {
  const loads: Load[] = [{ errors: [], lostFile: false }];
  // Going to another #/address says the same as a load, without asking for the
  // page.
  let isComing = false;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      isComing = true;
    }
  });
  page.on("framenavigated", (frame) => {
    if (isComing && frame === page.mainFrame()) {
      isComing = false;
      loads.push({ errors: [], lostFile: false });
    }
  });
  page.on("requestfailed", (request) => {
    const load = loads.at(-1);
    if (
      load !== undefined &&
      lostByNetwork(request) &&
      request.frame() === page.mainFrame()
    ) {
      load.lostFile = true;
    }
  });
  page.on("pageerror", ({ message }) => {
    loads.at(-1)?.errors.push(message);
  });

  // The app asks the person to load the page again, and so does this. For a
  // screen that failed with nothing lost, or that fails every time, it does
  // nothing: the test waits for what doesn't come, and fails.
  let reloads = RELOADS;
  const failed = page.locator(FAILED_SCREEN).first();
  const loadAgain = async (): Promise<void> => {
    if (reloads === 0 || loads.at(-1)?.lostFile !== true) {
      return;
    }
    reloads -= 1;
    await Promise.all([
      page.waitForEvent("load"),
      failed.getByRole("button").click(),
    ]);
    await redo.get(page)?.();
  };
  const handle = async (): Promise<void> => {
    try {
      await page.addLocatorHandler(
        failed,
        async () => {
          try {
            await loadAgain();
          } catch {
            // It didn't load, or the test closed it: the test says what it missed.
          }
        },
        { noWaitAfter: true }
      );
    } catch {
      // Closed before it was used.
    }
  };
  void handle();

  return {
    errors: () =>
      loads.flatMap(({ errors, lostFile }, i) =>
        lostFile && i < loads.length - 1 ? [] : errors
      ),
    forget: () => {
      for (const load of loads) {
        load.errors.length = 0;
      }
    },
  };
};

// The errors of a page, whenever asked. When the network loses a script or a
// style, what runs without it fails, and the page loads again: on its own as it
// opens, or here when it was a screen's. So the errors of a load are left out
// only when a file of that same load was seen lost and another load took its
// place, and never for what they say.
export const pageErrors = (page: Page): (() => string[]) =>
  watchPage(page).errors;

// The same for the pages that the cases of a file open, checked after each one
// (afterEach). An error fails the case it happened in, once: its page may stay
// open into the next, which answers only for its own.
export const errorsByCase = (): {
  check: () => void;
  watch: (page: Page) => void;
} => {
  const pages: PageWatch[] = [];
  return {
    check: () => {
      const found = pages.flatMap(({ errors }) => errors());
      for (const { forget } of pages) {
        forget();
      }
      expect(found).toStrictEqual([]);
    },
    watch: (page) => {
      pages.push(watchPage(page));
    },
  };
};
