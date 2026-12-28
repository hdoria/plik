// The keys of the routines' screen, N, T and the arrows, with something over it and with nothing, in the app itself and in
// a real browser: a window takes only some keys for itself, and the others go on to what is behind it. The page is the
// whole app (test/fixtures/held-esc.ts). Playwright's Chromium when this machine has it, otherwise the Chrome installed;
// with neither, skipped, and test/window-over.test.ts has the rule.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const FIXTURE = "test/fixtures/held-esc.ts";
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
vi.setConfig({
  expect: { poll: { timeout: 10_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

const WINDOW = '[role="dialog"][aria-modal="true"]';
const SEARCH = ".search";
const LIST = ".notices";
const FORM = ".form-modal";
// The routine that is open, beside what was clicked.
const ROUTINE = ".cal-pop";

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let errors: string[] = [];

// What the keys change: the week there is, by its Monday, and how many forms of a routine are open.
interface Shown {
  forms: number;
  monday?: string;
}
const THIS_WEEK: Shown = { forms: 0, monday: "Mon21" };
const NEXT_WEEK: Shown = { forms: 0, monday: "Mon28" };
const AFTER_IT: Shown = { forms: 0, monday: "Mon4" };
const NEW_ROUTINE: Shown = { forms: 1, monday: "Mon28" };
const shown = async (): Promise<Shown> =>
  await page.evaluate((form) => {
    const monday = document.querySelector(".cal__day")?.textContent;
    return {
      forms: document.querySelectorAll(form).length,
      ...(monday === undefined ? {} : { monday }),
    };
  }, FORM);

// The week after this one, for T to have one to come back from.
const open = async (): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(60_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date("2026-12-23T12:00:00Z"));
  await page.addInitScript(() => {
    // The shortcuts of the app with Ctrl, wherever this runs.
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
    // Read once everyone on the page heard the key.
    addEventListener(
      "keydown",
      (event) => {
        setTimeout(() => {
          document.body.dataset.took = `${event.defaultPrevented}`;
        }, 0);
      },
      true
    );
  });
  await serve(page.context());
  await untilReady(page, "week", async () => {
    await page.goto(`${FIXTURE_PAGE}?sqlite&routine#/routines`);
    await page.locator(".cal__day").first().waitFor();
  });
  await expect(shown()).resolves.toStrictEqual(THIS_WEEK);
  await page.getByTitle("Next week").click();
  await expect.poll(shown).toStrictEqual(NEXT_WEEK);
};
const look = async (): Promise<void> => {
  await open();
  await page.locator(".cal-watch__chip").click();
  await page.locator(ROUTINE).waitFor();
};
// Whether the page took the key for itself, once what it does would show.
const press = async (key: string): Promise<boolean> => {
  await page.keyboard.press(key);
  await page.waitForTimeout(150);
  return await page.evaluate(() => document.body.dataset.took === "true");
};
const gone = async (what: string): Promise<void> => {
  await page.locator(what).waitFor({ state: "detached" });
};
const search = async (): Promise<void> => {
  await page.keyboard.press("Control+k");
  // With the keyboard out of its field, where a letter is only typed.
  await page.locator(`${SEARCH} kbd`).first().click();
};

const KEYS = [
  { does: THIS_WEEK, key: "ArrowLeft" },
  { does: AFTER_IT, key: "ArrowRight" },
  { does: THIS_WEEK, key: "t" },
  { does: THIS_WEEK, key: "T" },
  { does: NEW_ROUTINE, key: "n" },
  { does: NEW_ROUTINE, key: "N" },
];

// Only the first and the last are `aria-modal`, and the bell's list is no window but has the keyboard.
const WINDOWS = [
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(WINDOW);
    },
    show: async (): Promise<void> => {
      await page.keyboard.press("Control+/");
      await page.locator(WINDOW).waitFor();
    },
    what: "the keyboard shortcuts",
  },
  {
    close: async (): Promise<void> => {
      await page.locator(`${SEARCH} input`).press("Escape");
      await gone(SEARCH);
    },
    show: search,
    what: "the search of the app",
  },
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(LIST);
    },
    show: async (): Promise<void> => {
      await page.locator(".desk-bell").click();
      await page.locator(LIST).waitFor();
    },
    what: "the list of the bell",
  },
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(FORM);
    },
    show: async (): Promise<void> => {
      await page.getByRole("button", { name: "New routine" }).click();
      // Out of its fields too.
      await page.locator(FORM).getByRole("button", { name: "Cancel" }).focus();
    },
    what: "the form of a routine",
  },
];

describe.skipIf(!browser)("the keys of the routines", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterEach(async () => {
    await page.close();
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each(KEYS)("$key does what it says in the week", async ({ does, key }) => {
    await open();
    await expect(press(key)).resolves.toBeTruthy();
    await expect.poll(shown).toStrictEqual(does);
  });

  it("the arrows change the week beside a routine that is open", async () => {
    await look();
    await expect(press("ArrowRight")).resolves.toBeTruthy();
    await expect.poll(shown).toStrictEqual(AFTER_IT);
    await expect(page.locator(ROUTINE).count()).resolves.toBe(1);
  });

  it.each(KEYS)("$key only makes a routine in the list", async ({ key }) => {
    await open();
    await page.getByRole("radio", { name: "List" }).click();
    await gone(".cal");
    // The arrows are of the two ways to see them while the keyboard is there.
    await page.locator("h1").first().click();
    const makes = key.toLowerCase() === "n";
    await expect(press(key)).resolves.toBe(makes);
    await expect.poll(shown).toStrictEqual({ forms: makes ? 1 : 0 });
  });

  describe.each(WINDOWS)("under $what", ({ close, show }) => {
    it.each(KEYS)(
      "$key does nothing until it closes",
      async ({ does, key }) => {
        await open();
        await show();
        const under = await shown();
        await expect(press(key)).resolves.toBeFalsy();
        await expect(shown()).resolves.toStrictEqual(under);
        await close();
        await expect.poll(shown).toStrictEqual(NEXT_WEEK);
        await expect(press(key)).resolves.toBeTruthy();
        await expect.poll(shown).toStrictEqual(does);
      }
    );
  });

  describe("esc", () => {
    it("closes the routine that is open", async () => {
      await look();
      await expect(press("Escape")).resolves.toBeTruthy();
      await expect(page.locator(ROUTINE).count()).resolves.toBe(0);
    });

    it("closes a window over it first", async () => {
      await look();
      await page.keyboard.press("Control+/");
      await page.locator(WINDOW).waitFor();
      await page.keyboard.press("Escape");
      await gone(WINDOW);
      await expect(page.locator(ROUTINE).count()).resolves.toBe(1);
      await page.keyboard.press("Escape");
      await gone(ROUTINE);
    });

    it("is heard under the search of the app too", async () => {
      await look();
      await search();
      await expect(press("Escape")).resolves.toBeTruthy();
      // One of the two, and which of them is the search's to say.
      await expect(page.locator(`${SEARCH}, ${ROUTINE}`).count()).resolves.toBe(
        1
      );
    });
  });
});
