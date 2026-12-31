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

import type { HeldEsc } from "./fixtures/held-esc";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    heldEsc?: HeldEsc;
  }
}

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
const WIDE = ".wk-panel.is-wide";
const PALETTE = ".wk-palette";
const FIELD = `${PALETTE} input`;
const ROW = `${PALETTE} .wk-palette__row`;
const SEARCH_BUTTON = ".wk-search-btn";
const WIKI_TAB = '.hub__tab[data-tab="wiki"]';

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

const hasFocus = async (what: string): Promise<boolean> =>
  await page.evaluate(
    (selector) => document.activeElement?.matches(selector) ?? false,
    what
  );

const PLACES = [
  {
    go: async (): Promise<void> => {
      await open("wiki", ".wk-stage");
    },
    // There is no page to edit there.
    keys: { "/": SEARCH, E: NOTHING, N: NEW_PAGE, e: NOTHING, n: NEW_PAGE },
    next: { page: 0, wide: 0 },
    there: { page: 0, wide: 0 },
    where: "on the map",
  },
  {
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", PAGE);
    },
    keys: { "/": SEARCH, E: THIS_PAGE, N: NEW_PAGE, e: THIS_PAGE, n: NEW_PAGE },
    next: { page: 0, wide: 0 },
    there: { page: 1, wide: 0 },
    where: "on a page",
  },
  {
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", PAGE);
      await page.locator(".wk-panel").getByTitle("Expand").click();
      await page.locator(WIDE).waitFor();
    },
    keys: { "/": SEARCH, E: THIS_PAGE, N: NEW_PAGE, e: THIS_PAGE, n: NEW_PAGE },
    next: { page: 1, wide: 0 },
    there: { page: 1, wide: 1 },
    where: "on a page in the whole width",
  },
];
// What of the wiki is open: `there` in each of the places, and `next` once Esc is pressed there.
const shown = async (): Promise<{ page: number; wide: number }> => ({
  page: await page.locator(PAGE).count(),
  wide: await page.locator(WIDE).count(),
});
// The search lists the pages that the answer to `wiki` brings, and neither the place of the map nor an open page waits for
// that. Until it comes the search has no row: Tab would leave it, and Enter would open nothing.
const listed = async (): Promise<void> => {
  await page.locator(ROW).first().waitFor();
};
const tabToList = async (): Promise<void> => {
  await page.locator(`${FIELD}:focus`).waitFor();
  await listed();
  await page.keyboard.press("Tab");
  await page.locator(`${ROW}:focus`).waitFor();
};
// Where the keyboard is as Esc is pressed in the search of the wiki.
const KEYBOARD = [
  {
    leave: async (): Promise<void> => {
      await page.locator(`${FIELD}:focus`).waitFor();
    },
    out: "in the field",
  },
  {
    // A click on what takes no focus.
    leave: async (): Promise<void> => {
      await page.locator(`${FIELD}:focus`).waitFor();
      await page.locator(`${PALETTE} kbd`).click();
      await expect.poll(async () => await hasFocus(FIELD)).toBeFalsy();
    },
    out: "out of the field by a click",
  },
  { leave: tabToList, out: "in the list by Tab" },
];
const askOver = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc?.ask();
  });
  await page.locator(QUESTION).waitFor();
};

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
const pickByEnter = async (): Promise<void> => {
  await listed();
  await hold("Enter");
  await page.keyboard.up("Enter");
};
// The answer with the pages is held, for the search to be open before it, however fast the machine is.
const openBeforePages = async (): Promise<void> => {
  await open("memory", WIKI_TAB);
  await page.evaluate(() => {
    window.heldEsc!.holds = "wiki";
  });
  await page.locator(WIKI_TAB).click();
  await page.waitForFunction(() => window.heldEsc?.held.length);
  await page.keyboard.press("/");
  await page.locator(`${FIELD}:focus`).waitFor();
};
const pagesCome = async (): Promise<void> => {
  await page.evaluate(() => {
    delete window.heldEsc!.holds;
    for (const answer of window.heldEsc!.held) {
      answer();
    }
  });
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

  describe.each(KEYBOARD)(
    "esc in the search, with the keyboard $out",
    ({ leave }) => {
      it.each(PLACES)(
        "closes it alone $where, held down too, and then what is there",
        async ({ go, next, there }) => {
          await go();
          await page.keyboard.press("/");
          await leave();
          await hold("Escape");
          await gone(PALETTE);
          await expect(shown()).resolves.toStrictEqual(there);
          // Nor does what is behind everything on the page hear it.
          await expect(
            page.evaluate(() => window.heldEsc?.heard)
          ).resolves.toBe(0);
          await page.keyboard.up("Escape");
          await press("Escape");
          await expect.poll(shown).toStrictEqual(next);
        }
      );

      it("gives the keyboard back to where it was", async () => {
        await open("wiki/page/Prices", PAGE);
        await page.locator(SEARCH_BUTTON).click();
        await leave();
        await page.keyboard.press("Escape");
        await gone(PALETTE);
        await expect(hasFocus(SEARCH_BUTTON)).resolves.toBeTruthy();
      });

      it("is of a question that comes up over it, and then of the search", async () => {
        await open("wiki/page/Prices", PAGE);
        await page.keyboard.press("/");
        await leave();
        await askOver();
        await page.keyboard.press("Escape");
        await gone(QUESTION);
        await expect(opened()).resolves.toStrictEqual(SEARCH);
        await page.keyboard.press("Escape");
        await gone(PALETTE);
        await expect(shown()).resolves.toStrictEqual({ page: 1, wide: 0 });
      });
    }
  );

  it.each([
    { key: "Tab", there: `${ROW}:focus`, use: tabToList },
    { key: "an Enter held down", there: PAGE, use: pickByEnter },
  ])(
    "a search open before the pages come has them for $key",
    async ({ there, use }) => {
      await openBeforePages();
      await expect(page.locator(ROW).count()).resolves.toBe(0);
      const come = async (): Promise<void> => {
        // Time for a key that didn't wait for the list.
        await page.waitForTimeout(150);
        await pagesCome();
      };
      await Promise.all([use(), come()]);
      await page.locator(there).waitFor();
    }
  );

  it("a search open before the pages come stays for an Enter, and opens the first one with the next", async () => {
    await openBeforePages();
    await expect(press("Enter")).resolves.toBeTruthy();
    await expect(opened()).resolves.toStrictEqual(SEARCH);
    await expect(hasFocus(FIELD)).resolves.toBeTruthy();
    await pagesCome();
    await listed();
    await expect(shown()).resolves.toStrictEqual({ page: 0, wide: 0 });
    await page.keyboard.press("Enter");
    await page.locator(PAGE).waitFor();
    await expect(opened()).resolves.toStrictEqual(NOTHING);
  });

  describe("the search, as it closes", () => {
    const PICKS = [
      {
        how: "a click",
        pick: async (): Promise<void> => {
          await page.locator(ROW).last().click();
        },
      },
      { how: "an Enter held down", pick: pickByEnter },
    ];

    it.each(PICKS)("gives way to the page picked by $how", async (one) => {
      await open("wiki", ".wk-stage");
      await page.locator(SEARCH_BUTTON).click();
      await page.locator(`${FIELD}:focus`).waitFor();
      await one.pick();
      await page.locator(PAGE).waitFor();
      await page.waitForTimeout(150);
      await expect(opened()).resolves.toStrictEqual(NOTHING);
      await expect(press("e")).resolves.toBeTruthy();
      await expect.poll(opened).toStrictEqual(THIS_PAGE);
    });

    it.each(PICKS)("gives way to the new page picked by $how", async (one) => {
      await open("wiki/page/Prices", PAGE);
      await page.locator(SEARCH_BUTTON).click();
      await page.locator(FIELD).fill("Harvest");
      await page.locator(ROW).last().waitFor();
      await one.pick();
      await page.locator(".wiki-editor").waitFor();
      await page.waitForTimeout(150);
      await expect(opened()).resolves.toStrictEqual({
        search: false,
        writing: "Harvest",
      });
      await expect(hasFocus("body")).resolves.toBeTruthy();
    });

    // The tab goes to the map, and would close the page.
    it("gives way to the page picked by Enter with the keyboard on the tab of the wiki before", async () => {
      await open("wiki", ".wk-stage");
      await page.locator(WIKI_TAB).focus();
      await page.keyboard.press("/");
      await page.locator(`${FIELD}:focus`).waitFor();
      await listed();
      await page.keyboard.press("Enter");
      await page.locator(PAGE).waitFor();
      await page.waitForTimeout(150);
      await expect(shown()).resolves.toStrictEqual({ page: 1, wide: 0 });
      await expect(opened()).resolves.toStrictEqual(NOTHING);
    });

    it("leaves the keyboard in a question over it, which then gives it back", async () => {
      await open("wiki/page/Prices", PAGE);
      await page.locator(SEARCH_BUTTON).click();
      await page.locator(`${FIELD}:focus`).waitFor();
      await askOver();
      await page.keyboard.press("Control+k");
      await gone(PALETTE);
      await expect(hasFocus(`${QUESTION} *`)).resolves.toBeTruthy();
      await page.keyboard.press("Escape");
      await gone(QUESTION);
      await expect(hasFocus(SEARCH_BUTTON)).resolves.toBeTruthy();
    });
  });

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
