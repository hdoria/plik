// The keys of the routines' screen, N, T and the arrows, and the report's, T and the arrows, with something over the page
// and with nothing, in the app itself and in a real browser: a window, an open list or a menu takes only some keys for
// itself, and the others go on to what is behind it. The board's too, under a menu. The page is the whole app (test/fixtures/held-esc.ts). Playwright's Chromium when this machine has it, otherwise the Chrome installed;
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
// The card of the board that is open, beside the columns.
const CARD = ".bd-side";
// The routines' filter of agents, and its list.
const AGENTS = ".rt-agent [role=combobox]";
const CHOICES = ".select__menu";
const MENU = '[role="menu"]';
const NAME = `${FORM} .form-title`;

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

const start = async (at: string, ready: string): Promise<void> => {
  page = await browser!.newPage({
    timezoneId: "UTC",
    viewport: { height: 900, width: 1400 },
  });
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
    await page.goto(`${FIXTURE_PAGE}${at}`);
    await page.locator(ready).first().waitFor();
  });
};
// The week after this one, for T to have one to come back from.
const open = async (who = ""): Promise<void> => {
  await start(`?sqlite&routine${who}#/routines`, ".cal__day");
  await expect(shown()).resolves.toStrictEqual(THIS_WEEK);
  await page.getByTitle("Next week").click();
  await expect.poll(shown).toStrictEqual(NEXT_WEEK);
};
const look = async (): Promise<void> => {
  await open();
  await page.locator(".cal-watch__chip").first().click();
  await page.locator(ROUTINE).waitFor();
};
const name = async (): Promise<string> => await page.locator(NAME).inputValue();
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

// Down as long as it takes to say itself again four times.
const hold = async (key: string): Promise<void> => {
  for (let said = 0; said < 5; said += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.keyboard.down(key);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.waitForTimeout(50);
  }
};
// From the keyboard, as a press of the mouse closes a routine. A browser asks for the menu of a right click with a key too.
const showFromKeys = async ({ opener }: Menu): Promise<void> => {
  if (opener === undefined) {
    await page.locator(".channel-row .nav-item").focus();
    await page.locator(".channel-row .nav-item").dispatchEvent("contextmenu");
  } else {
    await page.locator(opener).focus();
    await page.keyboard.press("Enter");
  }
  await page.locator(MENU).waitFor();
};
// Esc held down with a menu open over `behind`, and pressed once more: what is left each time, and whether the keyboard is
// on the button that opened the menu again.
interface Left {
  behind: number;
  isBack: boolean;
  menus: number;
}
const afterEsc = async (
  { opener = "body" }: Menu,
  behind: string
): Promise<Left[]> => {
  const left = async (): Promise<Left> => {
    await page.waitForTimeout(150);
    return {
      behind: await page.locator(behind).count(),
      isBack: (await page.locator(`${opener}:focus`).count()) === 1,
      menus: await page.locator(MENU).count(),
    };
  };
  await hold("Escape");
  const held = await left();
  await page.keyboard.up("Escape");
  await page.keyboard.press("Escape");
  return [held, await left()];
};
const oneAtATime = ({ opener }: Menu): Left[] =>
  [1, 0].map((behind) => ({
    behind,
    isBack: opener !== undefined,
    menus: 0,
  }));

const KEYS = [
  { does: THIS_WEEK, key: "ArrowLeft" },
  { does: AFTER_IT, key: "ArrowRight" },
  { does: THIS_WEEK, key: "t" },
  { does: THIS_WEEK, key: "T" },
  { does: NEW_ROUTINE, key: "n" },
  { does: NEW_ROUTINE, key: "N" },
];

const closeMenu = async (): Promise<void> => {
  await page.keyboard.press("Escape");
  await gone(MENU);
};
// The first two take the keyboard from the button that opens them. The third leaves it where it was, on the page.
interface Menu {
  close: () => Promise<void>;
  opener?: string;
  show: () => Promise<void>;
  what: string;
}
const MENUS: Menu[] = [
  {
    close: closeMenu,
    opener: ".rail__me",
    show: async (): Promise<void> => {
      await page.locator(".rail__me").click();
      await page.locator(`${MENU} :focus`).waitFor();
    },
    what: "the menu of the account",
  },
  {
    close: closeMenu,
    opener: ".workspace-picker__button",
    show: async (): Promise<void> => {
      await page.locator(".workspace-picker__button").click();
      await page.locator(`${MENU} :focus`).waitFor();
    },
    what: "the menu of the workspace",
  },
  {
    close: closeMenu,
    show: async (): Promise<void> => {
      await page.locator(".channel-row").click({ button: "right" });
      await page.locator(MENU).waitFor();
      await expect(page.locator(`${MENU} :focus`).count()).resolves.toBe(0);
    },
    what: "the menu of a right click",
  },
];
// Only the first and the form are `aria-modal`, and the two lists and the menus are no windows.
const OVER_ANY_PAGE = [
  ...MENUS,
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
];
const WINDOWS = [
  ...OVER_ANY_PAGE,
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
  {
    close: async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await gone(CHOICES);
      // Off the filter, where a letter would open it again.
      await page.locator("h1").first().click();
    },
    show: async (): Promise<void> => {
      await page.locator(AGENTS).click();
      await page.locator(`${CHOICES} [role=listbox]:focus`).waitFor();
    },
    what: "the list of the agents",
  },
];

// The report, where the data is in PostgreSQL: the week it is of, and one before this one, for all its keys to have where
// to go.
const REPORT_WEEK = "main .muted.small strong";
const LAST_WEEK = "Dec 14 – 20, 2026";
const REPORT_KEYS = [
  { does: "Dec 7 – 13, 2026", key: "ArrowLeft" },
  { does: "Dec 21 – 27, 2026", key: "ArrowRight" },
  { does: "Dec 21 – 27, 2026", key: "t" },
  { does: "Dec 21 – 27, 2026", key: "T" },
];
// None while another one is on its way. The spaces around the dash are thin ones.
const reportWeek = async (): Promise<string | undefined> => {
  const [week] = await page.locator(REPORT_WEEK).allTextContents();
  return week?.replaceAll(/\s/gu, " ");
};
const openReport = async (): Promise<void> => {
  await start("?report#/report", REPORT_WEEK);
  await page.getByTitle("Previous week").click();
  await expect.poll(reportWeek).toBe(LAST_WEEK);
};

// Whether the keyboard is on the board, which is where each of its keys takes it.
const onBoard = async (): Promise<boolean> =>
  await page.evaluate(
    () => document.activeElement?.closest(".bd") instanceof HTMLElement
  );

describe.skipIf(!browser)("the keys of the routines and of the report", () => {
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

  describe("the menu of the workspace", () => {
    const [, menu] = MENUS;

    it("closes as Tab leaves it, and the keys are the page's again", async () => {
      await open();
      await menu!.show();
      await page.keyboard.press("Tab");
      await gone(MENU);
      await expect(press("ArrowRight")).resolves.toBeTruthy();
      await expect.poll(shown).toStrictEqual(AFTER_IT);
    });

    it("closes with Esc before the sidebar that is over the page", async () => {
      await open();
      await page.keyboard.press("Control+Shift+F");
      await page.keyboard.press("Control+Shift+B");
      await page.locator(".app.is-peeking").waitFor();
      await menu!.show();
      await page.keyboard.press("Escape");
      await gone(MENU);
      await expect(page.locator(".app.is-peeking").count()).resolves.toBe(1);
      await page.keyboard.press("Escape");
      await gone(".app.is-peeking");
    });

    it("closes with Esc also with the keyboard out of it", async () => {
      await open();
      await menu!.show();
      await page.locator(`${MENU} :focus`).evaluate((item: HTMLElement) => {
        item.blur();
      });
      await press("ArrowRight");
      await expect(shown()).resolves.toStrictEqual(NEXT_WEEK);
      await page.keyboard.press("Escape");
      await gone(MENU);
      // The keyboard is not taken back to the button.
      await expect(
        page.locator(`${menu!.opener!}:focus`).count()
      ).resolves.toBe(0);
      await press("ArrowRight");
      await expect.poll(shown).toStrictEqual(AFTER_IT);
    });
  });

  describe("n held down", () => {
    it.each(["n", "N"])(
      "%s opens one form, and writes in it only once pressed again",
      async (key) => {
        await open();
        await hold(key);
        await expect.poll(shown).toStrictEqual(NEW_ROUTINE);
        await expect(page.locator(`${NAME}:focus`).count()).resolves.toBe(1);
        await expect(name()).resolves.toBe("");
        // Another one writes, with this one still down.
        await page.keyboard.press("a");
        await expect(name()).resolves.toBe("a");
        await page.keyboard.up(key);
        await hold(key);
        await expect(name()).resolves.toBe(`a${key.repeat(5)}`);
        await expect(shown()).resolves.toStrictEqual(NEW_ROUTINE);
      }
    );

    it("writes nothing with Shift pressed on the way", async () => {
      await open();
      await hold("n");
      await page.keyboard.down("Shift");
      await hold("N");
      await expect.poll(shown).toStrictEqual(NEW_ROUTINE);
      await expect(name()).resolves.toBe("");
    });

    it("writes once pressed again after it was let go in another program", async () => {
      await open();
      await page.evaluate(() => {
        addEventListener(
          "keyup",
          (event) => {
            event.stopImmediatePropagation();
          },
          true
        );
      });
      await hold("n");
      await page.keyboard.up("n");
      await expect(name()).resolves.toBe("");
      await hold("n");
      await expect(name()).resolves.toBe("nnnnn");
    });

    it("leaves alone who is putting a letter together", async () => {
      await open();
      await hold("n");
      const browserItself = await page.context().newCDPSession(page);
      await browserItself.send("Input.imeSetComposition", {
        selectionEnd: 1,
        selectionStart: 1,
        text: "に",
      });
      await expect(press("n")).resolves.toBeFalsy();
    });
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

  describe("on the filter of agents", () => {
    it.each(["n", "N", "t", "T"])("%s only looks in its list", async (key) => {
      await open();
      await page.locator(AGENTS).focus();
      await expect(press(key)).resolves.toBeTruthy();
      await expect(page.locator(CHOICES).count()).resolves.toBe(1);
      await expect(shown()).resolves.toStrictEqual(NEXT_WEEK);
      await press("f");
      await expect(
        page.locator(`${CHOICES} .is-active`).textContent()
      ).resolves.toBe("Fern");
      await expect(shown()).resolves.toStrictEqual(NEXT_WEEK);
    });

    it.each(KEYS.slice(0, 2))(
      "$key changes the week while the list is closed",
      async ({ does, key }) => {
        await open();
        await page.locator(AGENTS).focus();
        await expect(press(key)).resolves.toBeTruthy();
        await expect.poll(shown).toStrictEqual(does);
        await expect(page.locator(CHOICES).count()).resolves.toBe(0);
      }
    );

    it("Esc closes the list, then the routine that is open", async () => {
      await look();
      await page.locator(AGENTS).focus();
      await page.keyboard.press("ArrowDown");
      await page.locator(`${CHOICES} [role=listbox]:focus`).waitFor();
      await page.keyboard.press("Escape");
      await gone(CHOICES);
      await expect(page.locator(ROUTINE).count()).resolves.toBe(1);
      await expect(press("Escape")).resolves.toBeTruthy();
      await expect(page.locator(ROUTINE).count()).resolves.toBe(0);
    });
  });

  it.each(["ArrowLeft", "ArrowRight"])(
    "%s on the edge of the sidebar only moves it",
    async (key) => {
      await open();
      await page.locator(".sidebar-resize").focus();
      await expect(press(key)).resolves.toBeTruthy();
      await expect(shown()).resolves.toStrictEqual(NEXT_WEEK);
    }
  );

  // Only who runs the installation has the other tabs, which the arrows go to.
  it("the arrows change the week from the only tab", async () => {
    await open("&member");
    const tabs = page.getByRole("tab");
    await expect(tabs.allTextContents()).resolves.toStrictEqual(["Routines"]);
    await tabs.focus();
    await expect(press("ArrowRight")).resolves.toBeTruthy();
    await expect.poll(shown).toStrictEqual(AFTER_IT);
  });

  describe("esc", () => {
    it("closes the routine that is open", async () => {
      await look();
      await expect(press("Escape")).resolves.toBeTruthy();
      await expect(page.locator(ROUTINE).count()).resolves.toBe(0);
    });

    it("closes it also where something else took the key", async () => {
      await look();
      await page.evaluate(() => {
        document.addEventListener("keydown", (event) => {
          event.preventDefault();
        });
      });
      await press("Escape");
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

    describe.each(MENUS)("with $what over it", (menu) => {
      it("closes only the menu, held down too, and then the routine", async () => {
        await look();
        await showFromKeys(menu);
        await expect(afterEsc(menu, ROUTINE)).resolves.toStrictEqual(
          oneAtATime(menu)
        );
      });

      it("closes a window that opened over the menu before both", async () => {
        await look();
        await showFromKeys(menu);
        await page.keyboard.press("Control+/");
        await page.locator(WINDOW).waitFor();
        await page.keyboard.press("Escape");
        await gone(WINDOW);
        await expect(page.locator(MENU).count()).resolves.toBe(1);
        await page.keyboard.press("Escape");
        await gone(MENU);
        await expect(page.locator(ROUTINE).count()).resolves.toBe(1);
        await page.keyboard.press("Escape");
        await gone(ROUTINE);
      });

      it("closes the list of the bell that opened over the menu before it", async () => {
        await open();
        await menu.show();
        await page.keyboard.press("Control+k");
        await page.locator(`${SEARCH} input`).fill("notifications");
        await page.keyboard.press("Enter");
        await page.locator(LIST).waitFor();
        await page.keyboard.press("Escape");
        await gone(LIST);
        await expect(page.locator(MENU).count()).resolves.toBe(1);
        await page.keyboard.press("Escape");
        await gone(MENU);
      });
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

  describe.each(MENUS)("on the board, under $what", (menu) => {
    const { close, show } = menu;

    it("esc closes only it, held down too, and then the card that is open", async () => {
      await start("?sqlite#/board", ".bd [data-card]");
      await page.locator(".bd-c-title").first().click();
      await page.locator(CARD).waitFor();
      await show();
      await expect(afterEsc(menu, CARD)).resolves.toStrictEqual(
        oneAtATime(menu)
      );
    });

    it.each(["n", "/", "ArrowDown"])(
      "%s does nothing until it closes",
      async (key) => {
        await start("?sqlite#/board", ".bd [data-card]");
        await show();
        await press(key);
        await expect(onBoard()).resolves.toBeFalsy();
        await close();
        await expect(onBoard()).resolves.toBeFalsy();
        await press(key);
        await expect.poll(onBoard).toBeTruthy();
      }
    );
  });

  describe("in the report", () => {
    it.each(REPORT_KEYS)("$key changes the week", async ({ does, key }) => {
      await openReport();
      await press(key);
      await expect.poll(reportWeek).toBe(does);
    });

    it("does the same where the data is in SQLite", async () => {
      await start("?sqlite#/report", ".rep-head");
      const today = page.getByTitle("This week (T)");
      await page.keyboard.press("Control+/");
      await page.locator(WINDOW).waitFor();
      await press("ArrowLeft");
      await expect(today.isDisabled()).resolves.toBeTruthy();
      await page.keyboard.press("Escape");
      await gone(WINDOW);
      await press("ArrowLeft");
      await expect.poll(async () => await today.isDisabled()).toBeFalsy();
    });

    describe.each(OVER_ANY_PAGE)("under $what", ({ close, show }) => {
      it.each(REPORT_KEYS)(
        "$key does nothing until it closes",
        async ({ does, key }) => {
          await openReport();
          await show();
          await press(key);
          await expect(reportWeek()).resolves.toBe(LAST_WEEK);
          await close();
          await expect(reportWeek()).resolves.toBe(LAST_WEEK);
          await press(key);
          await expect.poll(reportWeek).toBe(does);
        }
      );
    });
  });
});
