// A document that waits for a yes and a date found in one, in the app itself and in a real browser
// (test/fixtures/decided-documents.ts): where the keyboard is while what its button asks for is sent, when it doesn't go
// through, and once the card in "For you", or the line over the open document, is settled and goes.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { DecidedDocuments } from "./fixtures/decided-documents";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { planted } from "./helpers/planted";

declare global {
  interface Window {
    decidedDocuments?: DecidedDocuments;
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
const NOTE = "the note";
const LINE = "the words of the line";
const OPEN = L("ui.docs.docInbox.open");
const APPROVE = L("ui.docs.docStatus.approve");
const CHANGE = L("ui.docs.docStatus.askForChanges");
const CANCEL = L("ui.docs.docStatus.cancel");
const SEND = L("ui.docs.docStatus.sendRequest");
const OFFICIAL = L("ui.docs.docStatus.markAsOfficial");
const REMIND = L("ui.docs.docInbox.createReminder");
const IGNORE = L("ui.docs.docInbox.ignore");
const docsLeft = (docsCount: number): string =>
  L("ui.docs.docInbox.documentsWaitingForYouDocscount", { docsCount });
const datesLeft = (datesCount: number): string =>
  L("ui.docs.docInbox.datesInDocumentsDatescount", { datesCount });

const DESKTOP: BrowserContextOptions = {
  viewport: { height: 900, width: 1200 },
};
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 800, width: 390 },
};

let serve: Awaited<ReturnType<typeof fixturePage>>;

const FOR_YOU = { at: "docs=2&dates=2#/approvals", card: ".dc-ib" };
const WAITING = {
  at: "docs=1#/documents/folder/doc-1",
  card: ".dc-doc .dc-decide",
};
const DRAFT = { ...WAITING, at: "docs=1&draft#/documents/folder/doc-1" };
type Screen = typeof FOR_YOU;

const visit = async (
  { at, card }: Screen,
  check: (page: Page) => Promise<void>,
  on = DESKTOP
): Promise<void> => {
  const context = await browser!.newContext(on);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(context);
    await untilReady(page, "documents", async () => {
      await page.goto(`${FIXTURE_PAGE}?${at}`);
      await page.locator(card).first().waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context.close();
  }
};

// What has the keyboard: the words of a card or of the line, the note, the page, a list by its name, or a button by what
// it says and where it is.
const keyboardOn = async (page: Page): Promise<string> =>
  await page.evaluate(
    ([nowhere, main, note, line]) => {
      const on = document.activeElement;
      if (on === null || on === document.body) {
        return nowhere;
      }
      if (on.matches("main")) {
        return main;
      }
      if (on.matches("textarea")) {
        return note;
      }
      if (on.matches(".dc-decide__row > p")) {
        return line;
      }
      const says = on.getAttribute("aria-label") ?? on.textContent.trim();
      const title = on.closest(".dc-ib")?.querySelector(".approval__title");
      if (!title) {
        return says;
      }
      return `${title === on ? "the title" : says} of ${title.textContent.trim()}`;
    },
    [NOWHERE, PAGE, NOTE, LINE] as const
  );
const asked = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.decidedDocuments?.asked);
// Once it got to the server, whether that did it: this one alone says so, and not yet what is left.
const take = async (page: Page, isTaken: boolean, times = 1): Promise<void> => {
  await expect.poll(async () => await asked(page)).toHaveLength(times);
  await page.evaluate((says) => {
    window.decidedDocuments?.take(says);
  }, isTaken);
};
// The page hears that something changed, and reads what is left.
const tell = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.decidedDocuments?.tell();
  });
};
// Held down a little longer than a press: the browser says it again and again.
const holdDown = async (page: Page, key: string): Promise<void> => {
  for (let times = 0; times < 6; times += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await page.keyboard.down(key);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await page.waitForTimeout(40);
  }
};
const drawn = async (page: Page): Promise<string> => {
  await page.waitForTimeout(150);
  return await keyboardOn(page);
};

// A card of "For you" by its title, or the line over the open document.
const PLAN = "Plan 1.md";
const RENT = "Rent 1: 04/11/2027";
const placed = (page: Page, title: string): Locator =>
  title === LINE
    ? page.locator(WAITING.card)
    : page.locator(FOR_YOU.card, {
        has: page.getByText(title, { exact: true }),
      });
const buttonOf = (page: Page, title: string, name: string): Locator =>
  placed(page, title).getByRole("button", { exact: true, name });
// On it by the keyboard, whatever had it before.
const reach = async (page: Page, button: Locator): Promise<void> => {
  await page.keyboard.press("Tab");
  await button.focus();
  await expect(
    button.evaluate((el) => el === document.activeElement)
  ).resolves.toBeTruthy();
};
// A date is sent to a conversation: the window asks which, and its last button sends it.
const choose = async (page: Page): Promise<Locator> => {
  await page.getByRole("combobox").press("Enter");
  await page.getByRole("option", { name: "Cedar" }).waitFor();
  await expect
    .poll(
      async () =>
        await page
          .getByRole("listbox")
          .evaluate((el) => el === document.activeElement)
    )
    .toBeTruthy();
  await page.keyboard.press("Enter");
  return page.getByRole("button", {
    name: L("ui.docs.dateReminder.confirm"),
  });
};

interface Settled {
  // What the server is asked.
  asks: string;
  name: string;
  // Where Tab goes on to from there, once it is settled.
  next: string;
  // What has the keyboard once it is settled.
  place: string;
  // The last button it takes, from its own.
  ready: (page: Page, button: Locator) => Promise<Locator>;
  screen: Screen;
  // The first of its buttons.
  tab: string;
  title: string;
  which: string;
}
const itself = async (_page: Page, button: Locator): Promise<Locator> =>
  await Promise.resolve(button);
const SETTLED: Settled[] = [
  {
    asks: "approve doc-1",
    name: APPROVE,
    next: `${OPEN} of Plan 2.md`,
    place: docsLeft(1),
    ready: itself,
    screen: FOR_YOU,
    tab: OPEN,
    title: PLAN,
    which: "a document approved in For you",
  },
  {
    asks: "ignore date-1",
    name: IGNORE,
    next: `${REMIND} of Rent 2: 04/12/2027`,
    place: datesLeft(1),
    ready: itself,
    screen: FOR_YOU,
    tab: REMIND,
    title: RENT,
    which: "a date ignored",
  },
  {
    asks: "remind date-1 in dm",
    name: REMIND,
    next: `${REMIND} of Rent 2: 04/12/2027`,
    place: datesLeft(1),
    ready: async (page, button) => {
      await button.press("Enter");
      return await choose(page);
    },
    screen: FOR_YOU,
    tab: REMIND,
    title: RENT,
    which: "a reminder of a date",
  },
  {
    asks: "approve doc-1",
    name: APPROVE,
    next: "Contracts",
    place: PAGE,
    ready: itself,
    screen: WAITING,
    tab: CHANGE,
    title: LINE,
    which: "an open document approved",
  },
  {
    asks: "official doc-1",
    name: OFFICIAL,
    next: "Contracts",
    place: PAGE,
    ready: itself,
    screen: DRAFT,
    tab: OFFICIAL,
    title: LINE,
    which: "an open draft made official",
  },
];
const waits = (title: string): string =>
  title === LINE ? LINE : `the title of ${title}`;
const buttonSays = (title: string, name: string): string =>
  title === LINE ? name : `${name} of ${title}`;

describe.skipIf(!browser)("a document or a date, as it is settled", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/decided-documents.ts",
      (code) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`,
      false,
      [planted("3-window-closes-with-the-rest")]
    );
  });

  afterAll(async () => {
    await closeBrowser(browser);
  });

  describe.each(SETTLED)(
    "$which",
    ({ asks, name, next, place, ready, screen, tab, title }) => {
      const reachLast = async (page: Page): Promise<void> => {
        const own = buttonOf(page, title, name);
        await reach(page, own);
        const last = await ready(page, own);
        await last.focus();
      };
      // Whoever has to press again can.
      const isBack = async (page: Page): Promise<void> => {
        await expect
          .poll(async () => await buttonOf(page, title, name).isEnabled())
          .toBeTruthy();
      };

      it("keeps the keyboard's place while it is sent, and goes on from a useful one", async () => {
        await visit(screen, async (page) => {
          await reachLast(page);
          await holdDown(page, "Enter");
          await expect(drawn(page)).resolves.toBe(waits(title));
          await take(page, true);
          await isBack(page);
          await expect(drawn(page)).resolves.toBe(waits(title));
          await tell(page);
          await placed(page, title).waitFor({ state: "detached" });
          await expect(drawn(page)).resolves.toBe(place);
          // Still down since then, and pressed again: there is nothing to press.
          await holdDown(page, "Enter");
          await page.keyboard.up("Enter");
          await page.keyboard.press("Enter");
          await expect(asked(page)).resolves.toStrictEqual([asks]);
          await page.keyboard.press("Tab");
          await expect(keyboardOn(page)).resolves.toBe(next);
        });
      });

      it("has its buttons next for the keyboard when it doesn't go through", async () => {
        await visit(screen, async (page) => {
          await reachLast(page);
          await page.keyboard.down("Enter");
          await take(page, false);
          await isBack(page);
          await expect(drawn(page)).resolves.toBe(waits(title));
          // Still down since then.
          await holdDown(page, "Enter");
          await page.keyboard.up("Enter");
          await expect(asked(page)).resolves.toHaveLength(1);
          await page.keyboard.press("Tab");
          await expect(keyboardOn(page)).resolves.toBe(buttonSays(title, tab));
          await reachLast(page);
          await page.keyboard.press("Space");
          await expect
            .poll(async () => await asked(page))
            .toStrictEqual([asks, asks]);
          await expect(drawn(page)).resolves.toBe(waits(title));
        });
      });

      it("goes on from there too when the page hears of it before the answer", async () => {
        await visit(screen, async (page) => {
          await reachLast(page);
          await page.keyboard.press("Enter");
          await expect.poll(async () => await asked(page)).toHaveLength(1);
          await page.evaluate((id) => {
            window.decidedDocuments?.settleElsewhere(id);
          }, asks.split(" ")[1]!);
          await placed(page, title).waitFor({ state: "detached" });
          await expect(drawn(page)).resolves.toBe(place);
        });
      });

      it("leaves whoever went on elsewhere meanwhile", async () => {
        await visit(screen, async (page) => {
          const elsewhere = page.getByRole("button", {
            exact: true,
            name: screen === FOR_YOU ? OPEN : L("ui.docs.docView.details"),
          });
          for (const [times, isTaken] of [
            [1, false],
            [2, true],
          ] as const) {
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await reachLast(page);
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await page.keyboard.press("Enter");
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await elsewhere.last().focus();
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await take(page, isTaken, times);
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await isBack(page);
          }
          await tell(page);
          await placed(page, title).waitFor({ state: "detached" });
          await page.waitForTimeout(150);
          await expect(
            elsewhere.last().evaluate((el) => el === document.activeElement)
          ).resolves.toBeTruthy();
        });
      });

      it.each([
        {
          on: DESKTOP,
          press: async (button: Locator) => {
            await button.click();
          },
          which: "the mouse",
        },
        {
          on: PHONE,
          press: async (button: Locator) => {
            await button.tap();
          },
          which: "a finger",
        },
      ])("takes the keyboard nowhere for $which", async ({ on, press }) => {
        await visit(
          screen,
          async (page) => {
            const pressLast = async (): Promise<void> => {
              const own = buttonOf(page, title, name);
              await press(own);
              if (name === REMIND) {
                await press(page.getByRole("combobox"));
                await press(page.getByRole("option", { name: "Cedar" }));
                await press(
                  page.getByRole("button", {
                    name: L("ui.docs.dateReminder.confirm"),
                  })
                );
              }
            };
            await pressLast();
            await expect.poll(async () => await keyboardOn(page)).toBe(NOWHERE);
            await take(page, false);
            await isBack(page);
            await expect(drawn(page)).resolves.toBe(NOWHERE);
            // Any sooner, it would be the second one of a double click.
            await page.waitForTimeout(600);
            await pressLast();
            await take(page, true, 2);
            await tell(page);
            await placed(page, title).waitFor({ state: "detached" });
            await expect(drawn(page)).resolves.toBe(NOWHERE);
          },
          on
        );
      });
    }
  );

  describe.each([
    {
      after: docsLeft(1),
      screen: FOR_YOU,
      title: PLAN,
      where: "in For you",
    },
    { after: PAGE, screen: WAITING, title: LINE, where: "over the document" },
  ])("a change asked for $where", ({ after, screen, title }) => {
    const write = async (page: Page): Promise<void> => {
      await reach(page, buttonOf(page, title, CHANGE));
      await page.keyboard.press("Enter");
      await expect(drawn(page)).resolves.toBe(NOTE);
      await page.keyboard.type("Shorter");
    };
    const note = (page: Page): Locator =>
      placed(page, title).getByRole("textbox");
    // It is over as the server says so: in "For you" the card goes, and over the document the line is another one.
    const isOver = async (page: Page): Promise<void> => {
      await tell(page);
      await buttonOf(page, title, CHANGE).waitFor({ state: "detached" });
    };
    const sends = async (page: Page): Promise<void> => {
      await reach(page, buttonOf(page, title, SEND));
      await holdDown(page, "Enter");
    };

    it("waits in the note, as if sent from there, with its buttons next", async () => {
      await visit(screen, async (page) => {
        await write(page);
        await sends(page);
        await expect(drawn(page)).resolves.toBe(NOTE);
        await take(page, false);
        await expect
          .poll(async () => await buttonOf(page, title, SEND).isEnabled())
          .toBeTruthy();
        await holdDown(page, "Enter");
        await page.keyboard.up("Enter");
        await expect(drawn(page)).resolves.toBe(NOTE);
        await expect(note(page).inputValue()).resolves.toBe("Shorter");
        await expect(asked(page)).resolves.toStrictEqual([
          "change doc-1: Shorter",
        ]);
        await page.keyboard.press("Tab");
        await expect(keyboardOn(page)).resolves.toBe(buttonSays(title, CANCEL));
        await page.keyboard.press("Tab");
        await expect(keyboardOn(page)).resolves.toBe(buttonSays(title, SEND));
        await page.keyboard.press("Space");
        await take(page, true, 2);
        await note(page).waitFor({ state: "detached" });
        await expect(drawn(page)).resolves.toBe(buttonSays(title, CHANGE));
        await isOver(page);
        await expect(drawn(page)).resolves.toBe(after);
      });
    });

    it("goes on from a useful place when the page hears of it first", async () => {
      await visit(screen, async (page) => {
        await write(page);
        await sends(page);
        await page.evaluate(() => {
          window.decidedDocuments?.settleElsewhere("doc-1");
        });
        await placed(page, title).waitFor({ state: "detached" });
        await expect(drawn(page)).resolves.toBe(after);
      });
    });

    it("has a place for whoever gives up while it is sent", async () => {
      await visit(screen, async (page) => {
        await write(page);
        await sends(page);
        await page.keyboard.up("Enter");
        await page.keyboard.press("Tab");
        await expect(keyboardOn(page)).resolves.toBe(buttonSays(title, CANCEL));
        await page.keyboard.press("Enter");
        await expect(drawn(page)).resolves.toBe(waits(title));
        await take(page, false);
        await expect
          .poll(async () => await buttonOf(page, title, CHANGE).isEnabled())
          .toBeTruthy();
        await expect(drawn(page)).resolves.toBe(waits(title));
      });
    });

    it("leaves whoever went on elsewhere, sent from the note too", async () => {
      await visit(screen, async (page) => {
        await write(page);
        await page.keyboard.press("Enter");
        const elsewhere = page
          .getByRole("button", {
            exact: true,
            name: screen === FOR_YOU ? OPEN : L("ui.docs.docView.details"),
          })
          .last();
        const isThere = async (): Promise<boolean> => {
          await page.waitForTimeout(150);
          return await elsewhere.evaluate(
            (el) => el === document.activeElement
          );
        };
        await elsewhere.focus();
        await take(page, true);
        await note(page).waitFor({ state: "detached" });
        await expect(isThere()).resolves.toBeTruthy();
        await isOver(page);
        await expect(isThere()).resolves.toBeTruthy();
      });
    });
  });

  it("goes on to what comes next in the page after the last one of a list", async () => {
    await visit(
      { ...FOR_YOU, at: "docs=1&dates=1#/approvals" },
      async (page) => {
        await reach(page, buttonOf(page, PLAN, APPROVE));
        await page.keyboard.press("Enter");
        await take(page, true);
        await tell(page);
        await placed(page, PLAN).waitFor({ state: "detached" });
        await expect(drawn(page)).resolves.toBe(docsLeft(0));
        await page.keyboard.press("Tab");
        await expect(keyboardOn(page)).resolves.toBe(`${REMIND} of ${RENT}`);
      }
    );
  });
});
