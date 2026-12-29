// The keys of the wiki's screen, N, E and /, with something over it and with nothing, in the app itself and in a real
// browser: a window or a menu takes only some keys for itself, and the others go on to what is behind it. The page is the
// whole app
// (test/fixtures/held-esc.ts). Playwright's Chromium when this machine has it, otherwise the Chrome installed; with
// neither, skipped.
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

const PAGE = ".wk-page";
const QUESTION = '[role="dialog"][aria-modal="true"]';
const SETTINGS = ".wk-settings:not(.wk-import)";
const IMPORT = ".wk-import";
const MENU = '[role="menu"]';

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let errors: string[] = [];

// What the keys open: the wiki's search, or a page being written, by the title it comes with.
interface Opened {
  search: boolean;
  writing?: string;
}
const NOTHING: Opened = { search: false };
const NEW_PAGE: Opened = { search: false, writing: "" };
const THIS_PAGE: Opened = { search: false, writing: "Prices" };
const SEARCH: Opened = { search: true };
const opened = async (): Promise<Opened> =>
  await page.evaluate(() => {
    const writing =
      document.querySelector<HTMLInputElement>(".wiki-editor input")?.value;
    return {
      search: document.querySelector(".wk-palette") !== null,
      ...(writing === undefined ? {} : { writing }),
    };
  });

const open = async (screen: string, there: string): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(60_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  await untilReady(page, there, async () => {
    await page.goto(`${FIXTURE_PAGE}?sqlite#/${screen}`);
    await page.locator(there).first().waitFor();
  });
};
// Whether the page took the key for itself, once what it opens would be there.
const press = async (key: string): Promise<boolean> => {
  await page.keyboard.press(key);
  await page.waitForTimeout(150);
  return await page.evaluate(() => document.body.dataset.took === "true");
};
const gone = async (what: string): Promise<void> => {
  await page.locator(what).waitFor({ state: "detached" });
};

const PLACES = [
  {
    go: async (): Promise<void> => {
      await open("wiki", ".wk-stage");
    },
    // There is no page to edit there.
    keys: { "/": SEARCH, E: NOTHING, N: NEW_PAGE, e: NOTHING, n: NEW_PAGE },
    where: "on the map",
  },
  {
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", PAGE);
    },
    keys: { "/": SEARCH, E: THIS_PAGE, N: NEW_PAGE, e: THIS_PAGE, n: NEW_PAGE },
    where: "on a page",
  },
  {
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", PAGE);
      await page.locator(".wk-panel").getByTitle("Expand").click();
      await page.locator(".wk-panel.is-wide").waitFor();
    },
    keys: { "/": SEARCH, E: THIS_PAGE, N: NEW_PAGE, e: THIS_PAGE, n: NEW_PAGE },
    where: "on a page in the whole width",
  },
];

const closeMenu = async (): Promise<void> => {
  await page.keyboard.press("Escape");
  await gone(MENU);
};
// What opens over a page of the wiki. Only the first two are `aria-modal`, and the bell's list and the menus are no
// windows. The last menu leaves the keyboard on the page.
const WINDOWS = [
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(QUESTION);
    },
    show: async (): Promise<void> => {
      await page.locator(".wk-page__tools").getByTitle("Delete").click();
      await page.locator(QUESTION).waitFor();
    },
    there: QUESTION,
    what: "the question before it is deleted",
  },
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(QUESTION);
    },
    show: async (): Promise<void> => {
      await page.keyboard.press("Control+/");
      await page.locator(QUESTION).waitFor();
    },
    there: QUESTION,
    what: "the keyboard shortcuts",
  },
  {
    close: async (): Promise<void> => {
      await page.locator(".search input").press("Escape");
      await gone(".search");
    },
    // With the keyboard out of its field, where a letter is only typed.
    show: async (): Promise<void> => {
      await page.locator(".rail__item", { hasText: "Go to" }).click();
      await page.locator(".search kbd").first().click();
    },
    there: ".search",
    what: "the search of the app",
  },
  {
    close: async (): Promise<void> => {
      await page.locator(`${SETTINGS} header button`).click();
      await gone(SETTINGS);
    },
    show: async (): Promise<void> => {
      await page.getByTitle("Wiki settings").click();
      await page.locator(SETTINGS).waitFor();
    },
    there: SETTINGS,
    what: "the settings of the wiki",
  },
  {
    close: async (): Promise<void> => {
      await page.locator(`${IMPORT} button`).last().click();
      await gone(IMPORT);
    },
    show: async (): Promise<void> => {
      await page.evaluate(() => {
        Object.assign(window.tucano, {
          upload: async () => {
            throw new Error("There are no notes in it");
          },
        });
      });
      await page.getByTitle("Wiki settings").click();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator(SETTINGS).getByRole("button", { name: "Import" }).click(),
      ]);
      await chooser.setFiles({
        buffer: Buffer.from("a vault"),
        mimeType: "application/zip",
        name: "vault.zip",
      });
      await page.getByText("There are no notes in it").waitFor();
    },
    there: IMPORT,
    what: "what came of an import",
  },
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(".notices");
    },
    show: async (): Promise<void> => {
      await page.locator(".desk-bell").click();
      await page.locator(".notices").waitFor();
    },
    there: ".notices",
    what: "the list of the bell",
  },
  {
    close: closeMenu,
    show: async (): Promise<void> => {
      await page.locator(".rail__me").click();
      await page.locator(`${MENU} :focus`).waitFor();
    },
    there: MENU,
    what: "the menu of the account",
  },
  {
    close: closeMenu,
    show: async (): Promise<void> => {
      await page.locator(".workspace-picker__button").click();
      await page.locator(`${MENU} :focus`).waitFor();
    },
    there: MENU,
    what: "the menu of the workspace",
  },
  {
    close: closeMenu,
    show: async (): Promise<void> => {
      await page.locator(".channel-row").click({ button: "right" });
      await page.locator(MENU).waitFor();
    },
    there: MENU,
    what: "the menu of a right click",
  },
];
// Down as long as it takes to say itself again four times.
const hold = async (key: string): Promise<void> => {
  for (let said = 0; said < 5; said += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.keyboard.down(key);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.waitForTimeout(50);
  }
};

describe.skipIf(!browser)("the keys of the wiki", () => {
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

  describe.each(PLACES)("$where", ({ go, keys }) => {
    it.each(Object.entries(keys))(
      "%s opens what it says",
      async (key, what) => {
        await go();
        await expect(press(key)).resolves.toBe(what !== NOTHING);
        await expect.poll(opened).toStrictEqual(what);
      }
    );
  });

  describe.each(PLACES.slice(0, 2))("held down $where", ({ go }) => {
    it.each([
      { field: ".wiki-editor__title", key: "n", what: NEW_PAGE },
      { field: ".wk-palette input", key: "/", what: SEARCH },
    ])(
      "$key opens a field, and writes in it only once pressed again",
      async ({ field, key, what }) => {
        await go();
        await hold(key);
        await page.locator(`${field}:focus`).waitFor();
        await expect(opened()).resolves.toStrictEqual(what);
        await expect(page.locator(field).inputValue()).resolves.toBe("");
        await page.keyboard.up(key);
        await page.keyboard.press(key);
        await expect(page.locator(field).inputValue()).resolves.toBe(key);
      }
    );
  });

  it("e held down opens the page as it is", async () => {
    await open("wiki/page/Prices", PAGE);
    await hold("e");
    await expect.poll(opened).toStrictEqual(THIS_PAGE);
    await expect(
      page.locator(".wiki-editor textarea").inputValue()
    ).resolves.toBe("Seeds go up in March.");
  });

  describe.each(WINDOWS.filter(({ there }) => there === MENU))(
    "esc, with $what over a page",
    ({ show }) => {
      it("closes only the menu, held down too, and then the page", async () => {
        await open("wiki/page/Prices", PAGE);
        await show();
        await hold("Escape");
        await gone(MENU);
        await expect(page.locator(PAGE).count()).resolves.toBe(1);
        await page.keyboard.up("Escape");
        await expect(press("Escape")).resolves.toBeTruthy();
        await expect(page.locator(PAGE).count()).resolves.toBe(0);
      });

      it("closes the search that opened over the menu before both", async () => {
        await open("wiki/page/Prices", PAGE);
        await show();
        await page.keyboard.press("Control+k");
        await page.locator(".wk-palette input:focus").waitFor();
        await page.keyboard.press("Escape");
        await gone(".wk-palette");
        await expect(page.locator(MENU).count()).resolves.toBe(1);
        await page.keyboard.press("Escape");
        await gone(MENU);
        await expect(page.locator(PAGE).count()).resolves.toBe(1);
      });
    }
  );

  describe.each(WINDOWS)("under $what", ({ close, show, there }) => {
    it.each([
      { key: "n", what: NEW_PAGE },
      { key: "e", what: THIS_PAGE },
      { key: "/", what: SEARCH },
    ])("$key does nothing until it closes", async ({ key, what }) => {
      await open("wiki/page/Prices", PAGE);
      await show();
      await expect(press(key)).resolves.toBeFalsy();
      await expect(press(key.toUpperCase())).resolves.toBeFalsy();
      await expect(opened()).resolves.toStrictEqual(NOTHING);
      await expect(page.locator(there).count()).resolves.toBe(1);
      await close();
      await expect(page.locator(PAGE).count()).resolves.toBe(1);
      await expect(press(key)).resolves.toBeTruthy();
      await expect.poll(opened).toStrictEqual(what);
    });
  });
});
