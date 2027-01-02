// What the skills and the wiki have only for who manages, as someone else takes that role away, in the app itself and in a
// real browser (test/fixtures/held-esc.ts): only there does a button that goes take the keyboard with it. The one in a
// channel: test/wiki-capture-browser.test.ts.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { Role } from "../src/shared/types";
import type { HeldEsc } from "./fixtures/held-esc";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    heldEsc?: HeldEsc;
  }
}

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
setLang("en");

const NOWHERE = "nowhere";
const PAGE = "the page";
const SKILL = "Check the soil";
const SKILLS = "skills";
const WIKI = "wiki";
const REVIEW = "wiki/tab/review";
const SOURCE = "wiki/source/manual";

interface Place {
  at: string;
  name: string;
  // Of the skill, and not of their list.
  skill?: boolean;
}
const IMPORTS: Place = { at: SKILLS, name: L("ui.skills.importMarkdown") };
const EDITS: Place = {
  at: SKILLS,
  name: L("ui.skills.skillPage.edit"),
  skill: true,
};
const SETS_UP: Place = { at: WIKI, name: L("ui.wiki.wikiSettings") };
const SUGGESTS: Place = { at: SOURCE, name: L("ui.wiki.suggestPage") };
const ONLY_FOR_WHO_MANAGES: Place[] = [
  IMPORTS,
  EDITS,
  { at: SKILLS, name: L("ui.skills.skillPage.archive"), skill: true },
  { at: SKILLS, name: L("ui.skills.skillPage.change"), skill: true },
  SETS_UP,
  // What waits to be decided, and what to look after.
  { at: WIKI, name: "They said so in the channel" },
  { at: WIKI, name: L("ui.wiki.n1ThingToLookAfter") },
  { at: WIKI, name: L("ui.wiki.curatorsChanges") },
  { at: REVIEW, name: L("ui.wiki.reviewNow") },
  { at: REVIEW, name: L("ui.wiki.dismiss") },
  SUGGESTS,
];

let serve: Awaited<ReturnType<typeof fixturePage>>;

const button = (page: Page, name: string): Locator =>
  page.getByRole("button", { exact: true, name });

// What the list of the skills asks before it changes them for everyone.
interface Asks {
  // Goes as far as the button that asks, with `press` on the way.
  reach: (
    page: Page,
    press: (what: Locator) => Promise<void>
  ) => Promise<Locator>;
  sends: Method;
  to: string;
}
const ASKS: Asks[] = [
  {
    reach: async (page, press) => {
      await press(
        page.getByRole("checkbox", {
          exact: true,
          name: L("ui.skills.selectSkill", { name: SKILL }),
        })
      );
      return button(page, L("ui.skills.archiveSelected"));
    },
    sends: "archiveSkill",
    to: "archive the ticked ones",
  },
  {
    reach: async (page, press) => {
      await press(
        page
          .locator(".read-group h2")
          .getByRole("button", { name: L("ui.skills.archived") })
      );
      return button(page, L("ui.skills.delete"));
    },
    sends: "removeSkill",
    to: "delete one for good",
  },
];

const visit = async (
  { at, name, skill = false }: Place,
  check: (page: Page, only: Locator) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    viewport: { height: 900, width: 1400 },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const only = button(page, name);
  try {
    await serve(page.context());
    await untilReady(page, `"${name}"`, async () => {
      await page.goto(`${FIXTURE_PAGE}?curator#/${at}`);
      if (skill) {
        await page.locator(".skill-line", { hasText: SKILL }).click();
      }
      await only.waitFor();
    });
    await page.evaluate(() => {
      window.heldEsc!.holds = "wikiIngestAgain";
    });
    await check(page, only);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

// With a key before it, as whoever goes through the page with Tab.
const goTo = async (page: Page, what: Locator): Promise<void> => {
  await page.keyboard.press("Tab");
  await what.focus();
  await expect(
    what.evaluate((el) => el.matches(":focus-visible"))
  ).resolves.toBeTruthy();
};
const pressByKey = async (page: Page, what: Locator): Promise<void> => {
  await goTo(page, what);
  await page.keyboard.press("Space");
};
// Someone else changes the role of who is here.
const becomes = async (page: Page, role: Role): Promise<void> => {
  await page.evaluate((next) => {
    window.heldEsc!.tells({
      people: [{ about: "", id: "raven", name: "Raven", role: next }],
      type: "people",
    });
  }, role);
};
const isGone = async (page: Page, only: Locator): Promise<void> => {
  await only.waitFor({ state: "detached" });
  // For all there is to draw.
  await page.waitForTimeout(150);
};
const demote = async (page: Page, only: Locator): Promise<void> => {
  await becomes(page, "member");
  await isGone(page, only);
};
const keyboardOn = async (page: Page): Promise<string> =>
  await page.evaluate(
    ([nowhere, main]) => {
      const on = document.activeElement;
      if (on === null || on === document.body) {
        return nowhere;
      }
      return on.matches("main") ? main : on.outerHTML;
    },
    [NOWHERE, PAGE] as const
  );
const hasFocus = async (what: Locator): Promise<boolean> =>
  await what.evaluate((el) => el === document.activeElement);
// On the page Enter does nothing, and Tab goes on in it.
const goesOnFromThePage = async (page: Page): Promise<void> => {
  await page.keyboard.press("Enter");
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await page.keyboard.press("Tab");
  await expect(
    page.evaluate(() => document.activeElement?.matches("main *"))
  ).resolves.toBeTruthy();
};
const asking = (page: Page): Locator => page.getByRole("dialog");
const isInWindow = async (page: Page): Promise<boolean> =>
  await asking(page).evaluate((el) => el.contains(document.activeElement));
const sent = async (page: Page): Promise<number> =>
  await page.evaluate(() => window.heldEsc!.held.length);
// With the keyboard all the way, and it ends in the window.
const askByKey = async (page: Page, { reach, sends }: Asks): Promise<void> => {
  await page.evaluate((method) => {
    window.heldEsc!.holds = method;
  }, sends);
  await pressByKey(
    page,
    await reach(page, async (what) => {
      await pressByKey(page, what);
    })
  );
  await asking(page).waitFor();
  await expect.poll(async () => await isInWindow(page)).toBeTruthy();
};

describe.skipIf(!browser)(
  "the keyboard, as its person no longer manages",
  () => {
    beforeAll(async () => {
      serve = await fixturePage(
        "test/fixtures/held-esc.ts",
        (code) =>
          `<!doctype html><html lang="en"><head></head><body><div id="root"></div>${code}</body></html>`
      );
    });

    afterAll(async () => {
      await closeBrowser(browser);
    });

    it.each(ONLY_FOR_WHO_MANAGES)(
      "goes on from the page with it on $name, in $at",
      async (place) => {
        await visit(place, async (page, only) => {
          await goTo(page, only);
          await demote(page, only);
          await expect(keyboardOn(page)).resolves.toBe(PAGE);
          await goesOnFromThePage(page);
        });
      }
    );

    it("goes on from there as the form of a skill closes", async () => {
      await visit(EDITS, async (page, only) => {
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await expect.poll(async () => await isInWindow(page)).toBeTruthy();
        await demote(page, only);
        await expect(asking(page).count()).resolves.toBe(0);
        await goesOnFromThePage(page);
      });
    });

    it("goes on from there as the wiki's settings close, with the keys of the wiki, and they stay closed", async () => {
      await visit(SETS_UP, async (page, only) => {
        const settings = page.locator(".wk-settings");
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await settings.waitFor();
        await goTo(page, settings.getByRole("button").first());
        await demote(page, only);
        await expect(settings.count()).resolves.toBe(0);
        await goesOnFromThePage(page);
        await page.keyboard.press("/");
        const search = page.locator(".wk-palette");
        await search.waitFor();
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "detached" });
        await becomes(page, "admin");
        await only.waitFor();
        await expect(settings.count()).resolves.toBe(0);
      });
    });

    it("goes on from there as the rules of the wiki's pages close", async () => {
      await visit(SETS_UP, async (page, only) => {
        const rules = page.locator(".wiki-editor__text");
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await goTo(
          page,
          page
            .locator(".wk-settings")
            .getByRole("button", { exact: true, name: L("ui.wiki.edit") })
        );
        await page.keyboard.press("Enter");
        await rules.waitFor();
        await goTo(page, rules);
        await demote(page, rules);
        await expect(keyboardOn(page)).resolves.toBe(PAGE);
        await goesOnFromThePage(page);
      });
    });

    it("goes on from there with it on a skill of the list, drawn again", async () => {
      await visit(IMPORTS, async (page, only) => {
        await goTo(page, page.locator(".skill-line", { hasText: SKILL }));
        await demote(page, only);
        await expect(keyboardOn(page)).resolves.toBe(PAGE);
        await goesOnFromThePage(page);
      });
    });

    it("goes on from there as what was asked closes, nothing is sent, and it can be asked again", async () => {
      await visit(SUGGESTS, async (page, only) => {
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await expect.poll(async () => await isInWindow(page)).toBeTruthy();
        await demote(page, only);
        await expect(asking(page).count()).resolves.toBe(0);
        await goesOnFromThePage(page);
        await expect(sent(page)).resolves.toBe(0);
        await becomes(page, "admin");
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await page.keyboard.press("Enter");
        await expect.poll(async () => await sent(page)).toBe(1);
      });
    });

    it("goes on from there too as it closes because the AI stops, and nothing is sent", async () => {
      await visit(SUGGESTS, async (page, only) => {
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await expect.poll(async () => await isInWindow(page)).toBeTruthy();
        await page.evaluate(() => {
          window.heldEsc!.tells({
            access: { manage: true, service: "unavailable" },
            type: "agent_access",
          });
        });
        await isGone(page, only);
        await expect(asking(page).count()).resolves.toBe(0);
        await goesOnFromThePage(page);
        await expect(sent(page)).resolves.toBe(0);
      });
    });

    it.each(ASKS)(
      "goes on from there as the question to $to closes, nothing is sent, and it can be asked again",
      async (asks) => {
        await visit(IMPORTS, async (page, only) => {
          await askByKey(page, asks);
          await demote(page, only);
          await expect(asking(page).count()).resolves.toBe(0);
          await expect(keyboardOn(page)).resolves.toBe(PAGE);
          await goesOnFromThePage(page);
          await expect(sent(page)).resolves.toBe(0);
          await becomes(page, "admin");
          await only.waitFor();
          await askByKey(page, asks);
          await pressByKey(
            page,
            asking(page).locator(".modal__foot button").last()
          );
          await expect.poll(async () => await sent(page)).toBe(1);
        });
      }
    );

    it.each(ASKS)(
      "goes on from another page too as the question to $to, which stays open there, closes",
      async (asks) => {
        await visit(IMPORTS, async (page, only) => {
          await askByKey(page, asks);
          await page.evaluate(() => {
            location.hash = "#/documents";
          });
          await isGone(page, only);
          await expect(isInWindow(page)).resolves.toBeTruthy();
          await becomes(page, "member");
          await isGone(page, asking(page));
          await expect(keyboardOn(page)).resolves.toBe(PAGE);
          await goesOnFromThePage(page);
          await expect(sent(page)).resolves.toBe(0);
        });
      }
    );

    it.each(ASKS)(
      "stays on what something else asks, in the place of the question to $to",
      async (asks) => {
        await visit(IMPORTS, async (page, only) => {
          await askByKey(page, asks);
          await page.evaluate(() => {
            window.heldEsc!.ask();
          });
          const other = page.getByRole("dialog", { name: "Leave it?" });
          await other.waitFor();
          await demote(page, only);
          await expect(other.count()).resolves.toBe(1);
          await expect(isInWindow(page)).resolves.toBeTruthy();
          await expect(sent(page)).resolves.toBe(0);
        });
      }
    );

    it.each(ASKS)(
      "isn't brought to the page by the mouse as the question to $to closes",
      async ({ reach }) => {
        await visit(IMPORTS, async (page, only) => {
          const asks = await reach(page, async (what) => {
            await what.click();
          });
          await asks.click();
          await asking(page).waitFor();
          await demote(page, only);
          await expect(asking(page).count()).resolves.toBe(0);
          await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
        });
      }
    );

    it("stays on what something else asks", async () => {
      await visit(SUGGESTS, async (page, only) => {
        await goTo(page, only);
        await page.keyboard.press("Enter");
        await asking(page).waitFor();
        await page.evaluate(() => {
          window.heldEsc!.ask();
        });
        const other = page.getByRole("dialog", { name: "Leave it?" });
        await other.waitFor();
        await demote(page, only);
        await expect(other.count()).resolves.toBe(1);
        await expect(isInWindow(page)).resolves.toBeTruthy();
        await expect(sent(page)).resolves.toBe(0);
      });
    });

    it.each([
      {
        on: "the tab",
        place: IMPORTS,
        selector: '.hub__tab[data-tab="skills"]',
      },
      { on: "the search", place: SETS_UP, selector: ".wk-search-btn" },
      { on: "the way back", place: SUGGESTS, selector: ".wk-back" },
    ])("stays on $on, which everyone has", async ({ place, selector }) => {
      await visit(place, async (page, only) => {
        const there = page.locator(selector);
        await goTo(page, there);
        await demote(page, only);
        await expect(hasFocus(there)).resolves.toBeTruthy();
      });
    });

    it.each([IMPORTS, SETS_UP, SUGGESTS])(
      "isn't brought to the page by the mouse on $name",
      async (place) => {
        await visit(place, async (page, only) => {
          await only.click();
          await demote(page, only);
          await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
          await expect(sent(page)).resolves.toBe(0);
        });
      }
    );
  }
);
