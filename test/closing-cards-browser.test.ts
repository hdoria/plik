// The card of what an agent proposed, and the line of a reply that came to nothing, in the app itself and in a real
// browser (test/fixtures/closing-cards.ts): where the keyboard goes on from, over the field of a conversation and in "For
// you", when one is closed with its X and when it goes by itself.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { ClosingCards } from "./fixtures/closing-cards";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    closingCards?: ClosingCards;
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

const CONVERSATION = "c/dm";
const FOR_YOU = "approvals";
const FIELD = ".composer textarea";
const CARD = "[data-proposal]";
const LINE = ".agent-status__line";
const NOWHERE = "nowhere";
const PAGE = "the page";
const DISMISS = L("ui.postgresAgents.dismiss");
const [ONE, TWO, THREE] = ["room-1", "room-2", "room-3"];
const DESKTOP: BrowserContextOptions = {
  viewport: { height: 900, width: 1200 },
};
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 800, width: 390 },
};

const TABLET: BrowserContextOptions = {
  ...PHONE,
  viewport: { height: 800, width: 1100 },
};

let serve: Awaited<ReturnType<typeof fixturePage>>;

// The app on this screen, with so many cards, or with these lines (LINES in the fixture).
const visit = async (
  screen: string,
  shown: number | string[],
  check: (page: Page) => Promise<void>,
  { on = DESKTOP, search = "" } = {}
): Promise<void> => {
  const context = await browser!.newContext(on);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const [asked, lines] = typeof shown === "number" ? [shown, []] : [0, shown];
  try {
    await serve(context);
    await untilReady(page, "cards", async () => {
      await page.goto(
        `${FIXTURE_PAGE}?asked=${asked}&lines=${lines.join(",")}${search}#/${screen}`
      );
      await page
        .locator(asked > 0 ? CARD : LINE)
        .nth((asked || lines.length) - 1)
        .waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context.close();
  }
};

const itemOf = (page: Page, id: string): ReturnType<Page["locator"]> =>
  page.locator(".tool-proposals__item", {
    has: page.locator(`[data-proposal="${id}"]`),
  });
const closing = (page: Page, id: string): ReturnType<Page["locator"]> =>
  itemOf(page, id).getByRole("button", { name: DISMISS });
const cards = async (page: Page): Promise<(string | undefined)[]> =>
  await page
    .locator(CARD)
    .evaluateAll((all) =>
      all.map((one) => (one instanceof HTMLElement ? one.dataset.proposal : ""))
    );
// Each one is refused, which ends it. Decided here, its card stays until it is closed.
const end = async (page: Page, ...ids: string[]): Promise<void> => {
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await itemOf(page, id)
      .getByRole("button", { name: L("ui.conversation.refuse") })
      .click();
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await closing(page, id).waitFor();
  }
};
// What has the keyboard: a part of a card or of a line, the field, the page, or the words of what else it is on.
const keyboardOn = async (page: Page): Promise<string> =>
  await page.evaluate(
    ([field, line, nowhere, main]) => {
      const on = document.activeElement;
      if (on === null || on === document.body) {
        return nowhere;
      }
      const card = on
        .closest(".tool-proposals__item")
        ?.querySelector<HTMLElement>("[data-proposal]")?.dataset.proposal;
      if (card !== undefined) {
        const label = on.getAttribute("aria-label");
        return `${on.matches(".approval__title") ? "the title" : (label ?? on.tagName)} of ${card}`;
      }
      const words = on.getAttribute("aria-label") ?? on.textContent ?? "";
      if (on.closest(line) !== null) {
        return `${words} of a line`;
      }
      if (on.matches(field)) {
        return "the field";
      }
      return on.matches("main") ? main : words;
    },
    [FIELD, LINE, NOWHERE, PAGE] as const
  );
const titleOf = (id: string): string => `the title of ${id}`;
const xOf = (id: string): string => `${DISMISS} of ${id}`;

// With a key before it, as whoever goes through the page with Tab.
const goTo = async (page: Page, id: string): Promise<void> => {
  await page.keyboard.press("Tab");
  await closing(page, id).focus();
  await expect(keyboardOn(page)).resolves.toBe(xOf(id));
};
// Where the keyboard is once the card is gone and all there is to draw is drawn.
const after = async (page: Page, id: string): Promise<string> => {
  await page.locator(`[data-proposal="${id}"]`).waitFor({ state: "detached" });
  await page.waitForTimeout(150);
  return await keyboardOn(page);
};
const closeWith = async (
  page: Page,
  id: string,
  key: string
): Promise<string> => {
  await goTo(page, id);
  await page.keyboard.press(key);
  return await after(page, id);
};
// Held down a little longer than a press: the browser says it again and again.
const hold = async (page: Page, key: string): Promise<void> => {
  for (let times = 0; times < 6; times += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await page.keyboard.down(key);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await page.waitForTimeout(40);
  }
  await page.keyboard.up(key);
};
const sent = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.closingCards?.sent);
// A card or a line goes, and nobody here asked for it.
const remove = async (page: Page, id: string): Promise<void> => {
  await page.evaluate((gone) => {
    window.closingCards?.remove(gone);
  }, id);
};
// It is on the page, where Enter does nothing, and Tab goes on in it.
const goesOnFromThePage = async (page: Page): Promise<void> => {
  await page.keyboard.press("Enter");
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await expect(sent(page)).resolves.toStrictEqual([]);
  await page.keyboard.press("Tab");
  await expect(
    page.evaluate(() => document.activeElement?.matches("main *"))
  ).resolves.toBeTruthy();
};

const lineAt = (page: Page, at = 0): ReturnType<Page["locator"]> =>
  page.locator(LINE).nth(at);
const lineX = (page: Page, at = 0): ReturnType<Page["locator"]> =>
  lineAt(page, at).getByRole("button", { name: DISMISS });
// Where the keyboard is once only so many lines are left and all there is to draw is drawn.
const afterLines = async (page: Page, left: number): Promise<string> => {
  await expect.poll(async () => await page.locator(LINE).count()).toBe(left);
  await page.waitForTimeout(150);
  return await keyboardOn(page);
};
// What each line can have, and what its button says when it has one.
const LINES = [
  { kind: "failed", which: "a reply that failed" },
  { kind: "cut", which: "one cut at the limit" },
  { kind: "final", which: "one that can't be asked for again" },
  { kind: "lead", which: "why nobody answers there" },
];
const AGAIN = [
  { kind: "failed", label: L("ui.conversation.tryAgain") },
  { kind: "cut", label: L("ui.conversation.continue") },
];

describe.skipIf(!browser)("the card of a proposal, as it goes", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/closing-cards.ts",
      (code) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await closeBrowser(browser);
  });

  describe.each([
    { screen: CONVERSATION, where: "over the field" },
    { screen: FOR_YOU, where: "in For you" },
  ])("$where", ({ screen }) => {
    it.each([
      { closed: ONE, next: TWO, which: "the first" },
      { closed: TWO, next: THREE, which: "one in the middle" },
      { closed: THREE, next: TWO, which: "the last" },
    ])(
      "gives the keyboard to the title of the nearest one, closed $which",
      async ({ closed, next }) => {
        await visit(screen, 3, async (page) => {
          await end(page, ONE, TWO, THREE);
          await expect(closeWith(page, closed, "Enter")).resolves.toBe(
            titleOf(next)
          );
          await expect(cards(page)).resolves.toStrictEqual(
            [ONE, TWO, THREE].filter((id) => id !== closed)
          );
          // And Tab goes on from there.
          await page.keyboard.press("Tab");
          await expect(keyboardOn(page)).resolves.toBe(xOf(next));
        });
      }
    );

    it("does so with Space, and to one that still waits", async () => {
      await visit(screen, 2, async (page) => {
        await end(page, ONE);
        await expect(closeWith(page, ONE, "Space")).resolves.toBe(titleOf(TWO));
      });
    });

    it("closes one alone while Enter is held down", async () => {
      await visit(screen, 3, async (page) => {
        await end(page, ONE, TWO, THREE);
        await goTo(page, ONE);
        await hold(page, "Enter");
        await expect(after(page, ONE)).resolves.toBe(titleOf(TWO));
        await expect(cards(page)).resolves.toStrictEqual([TWO, THREE]);
      });
    });

    // It has no title then, and Enter in a field would use the words as they are.
    it("goes to the fields of one whose words are being changed, and into none", async () => {
      await visit(screen, 2, async (page) => {
        const edit = L("ui.toolApprovals.edit");
        await itemOf(page, ONE).getByRole("button", { name: edit }).click();
        await end(page, TWO);
        await expect(closeWith(page, TWO, "Enter")).resolves.toBe(
          `${edit} of ${ONE}`
        );
        await page.keyboard.press("Tab");
        await page.keyboard.type("new-");
        await expect(
          itemOf(page, ONE)
            .getByRole("textbox", { name: L("ui.toolApprovals.fieldName") })
            .inputValue()
        ).resolves.toContain("new-");
      });
    });

    it.each([
      { asked: 1, how: "alone" },
      { asked: 2, how: "beside another" },
    ])(
      "takes the keyboard nowhere for the mouse, closed $how",
      async ({ asked }) => {
        await visit(screen, asked, async (page) => {
          await end(page, ...[ONE, TWO].slice(0, asked));
          await closing(page, ONE).click();
          await expect(after(page, ONE)).resolves.toBe(NOWHERE);
        });
      }
    );

    it.each([
      { asked: 1, how: "alone" },
      { asked: 2, how: "beside another" },
    ])("nor for a finger on a phone, closed $how", async ({ asked }) => {
      await visit(
        screen,
        asked,
        async (page) => {
          await end(page, ...[ONE, TWO].slice(0, asked));
          await closing(page, ONE).tap();
          await expect(after(page, ONE)).resolves.toBe(NOWHERE);
        },
        { on: PHONE }
      );
    });
  });

  it("gives the keyboard to the field of the conversation when it was the only one", async () => {
    await visit(CONVERSATION, 1, async (page) => {
      await end(page, ONE);
      await expect(closeWith(page, ONE, "Enter")).resolves.toBe("the field");
      await page.keyboard.type("Hi");
      await expect(page.locator(FIELD).inputValue()).resolves.toBe("Hi");
    });
  });

  it("neither sends nor breaks what is written there while the same Enter is still down", async () => {
    await visit(CONVERSATION, 1, async (page) => {
      await end(page, ONE);
      await page.locator(FIELD).fill("Not yet");
      await goTo(page, ONE);
      await hold(page, "Enter");
      await expect(after(page, ONE)).resolves.toBe("the field");
      await expect(page.locator(FIELD).inputValue()).resolves.toBe("Not yet");
      await expect(sent(page)).resolves.toStrictEqual([]);
      // The next one is a press of its own.
      await page.keyboard.press("Enter");
      await expect
        .poll(async () => await sent(page))
        .toStrictEqual(["Not yet"]);
    });
  });

  // The field would bring out the keyboard of the screen over the conversation.
  it("goes on from the page on a tablet with a keyboard", async () => {
    await visit(
      CONVERSATION,
      1,
      async (page) => {
        await end(page, ONE);
        await expect(closeWith(page, ONE, "Enter")).resolves.toBe("the page");
      },
      { on: TABLET }
    );
  });

  it("goes on from the word that nothing waits, when it was the only one in For you", async () => {
    await visit(FOR_YOU, 1, async (page) => {
      await end(page, ONE);
      await expect(closeWith(page, ONE, "Enter")).resolves.toContain(
        L("ui.pages.nothingWaitingForYou")
      );
    });
  });

  it("goes on from the section that comes up to its place, when more waits there", async () => {
    await visit(
      FOR_YOU,
      1,
      async (page) => {
        await end(page, ONE);
        const section = L("ui.attachmentRoom.title");
        await expect(closeWith(page, ONE, "Enter")).resolves.toMatch(
          new RegExp(`^${section}`, "u")
        );
        await page.keyboard.press("Tab");
        await expect(keyboardOn(page)).resolves.toMatch(
          new RegExp(`^${L("ui.roomNear.used", { percent: 90 })}`, "u")
        );
      },
      { search: "&more" }
    );
  });

  it("leaves whoever is writing where they are when a card goes by itself", async () => {
    await visit(CONVERSATION, 2, async (page) => {
      await end(page, ONE, TWO);
      await page.locator(FIELD).focus();
      await page.keyboard.type("Half a ");
      await remove(page, TWO);
      await expect(after(page, TWO)).resolves.toBe("the field");
      await remove(page, ONE);
      await expect(after(page, ONE)).resolves.toBe("the field");
      await page.keyboard.type("word");
      await expect(page.locator(FIELD).inputValue()).resolves.toBe(
        "Half a word"
      );
    });
  });

  describe.each([
    { screen: CONVERSATION, where: "over the field" },
    { screen: FOR_YOU, where: "in For you" },
  ])("that goes by itself $where", ({ screen }) => {
    it.each([
      {
        on: "the X of one that ended",
        reach: async (page: Page): Promise<void> => {
          await end(page, ONE);
          await goTo(page, ONE);
        },
      },
      {
        on: "a button of one that waits",
        reach: async (page: Page): Promise<void> => {
          await page.keyboard.press("Tab");
          await itemOf(page, ONE)
            .getByRole("button", { name: L("ui.conversation.approve") })
            .focus();
        },
      },
      {
        on: "a field of one whose words are being changed",
        reach: async (page: Page): Promise<void> => {
          await itemOf(page, ONE)
            .getByRole("button", { name: L("ui.toolApprovals.edit") })
            .press("Enter");
          await page.keyboard.type("new-");
        },
      },
      {
        on: "the window that it opened",
        reach: async (page: Page): Promise<void> => {
          await itemOf(page, ONE)
            .getByRole("button", { name: L("ui.toolApprovals.edit") })
            .press("Enter");
          await page.keyboard.type("new-");
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").getByRole("button").first().waitFor();
        },
      },
    ])("gives the keyboard to the page, from $on", async ({ reach }) => {
      await visit(screen, 2, async (page) => {
        await reach(page);
        await expect(keyboardOn(page)).resolves.not.toBe(NOWHERE);
        await remove(page, ONE);
        await expect(after(page, ONE)).resolves.toBe(PAGE);
        await goesOnFromThePage(page);
        await expect(cards(page)).resolves.toStrictEqual([TWO]);
      });
    });

    it("does so with no other left", async () => {
      await visit(screen, 1, async (page) => {
        await end(page, ONE);
        await goTo(page, ONE);
        await remove(page, ONE);
        await expect(after(page, ONE)).resolves.toBe(PAGE);
      });
    });

    it("leaves whoever is on another where they are", async () => {
      await visit(screen, 2, async (page) => {
        await end(page, ONE, TWO);
        await goTo(page, TWO);
        await remove(page, ONE);
        await expect(after(page, ONE)).resolves.toBe(xOf(TWO));
      });
    });

    it("takes the keyboard nowhere for the mouse", async () => {
      await visit(screen, 2, async (page) => {
        await itemOf(page, ONE).locator(".approval__title").click();
        await expect(keyboardOn(page)).resolves.toBe(titleOf(ONE));
        await remove(page, ONE);
        await expect(after(page, ONE)).resolves.toBe(NOWHERE);
      });
    });
  });

  // The browser doesn't say there that the focus shows, so whatever has it counts.
  it("gives the keyboard to the page in a window behind another", async () => {
    await visit(CONVERSATION, 1, async (page) => {
      await itemOf(page, ONE).locator(".approval__title").click();
      await page.evaluate(() => {
        document.hasFocus = () => false;
      });
      await remove(page, ONE);
      await expect(after(page, ONE)).resolves.toBe(PAGE);
    });
  });

  // Where it goes on then is for the next screen to say.
  it("takes the keyboard nowhere when the whole screen goes", async () => {
    await visit(CONVERSATION, 1, async (page) => {
      await end(page, ONE);
      await goTo(page, ONE);
      await page.evaluate((screen) => {
        location.hash = `#/${screen}`;
      }, FOR_YOU);
      await page.locator(FIELD).waitFor({ state: "detached" });
      await page.waitForTimeout(150);
      await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
    });
  });

  describe("a line over the field", () => {
    it.each(LINES)(
      "gives the keyboard to the field as it is closed: $which",
      async ({ kind }) => {
        await visit(CONVERSATION, [kind], async (page) => {
          await page.keyboard.press("Tab");
          await lineX(page).press("Enter");
          await expect(afterLines(page, 0)).resolves.toBe("the field");
          await page.keyboard.type("Hi");
          await expect(page.locator(FIELD).inputValue()).resolves.toBe("Hi");
        });
      }
    );

    it.each(LINES)(
      "gives it to the page as it goes by itself: $which",
      async ({ kind }) => {
        await visit(CONVERSATION, [kind], async (page) => {
          await page.locator(FIELD).fill("Not yet");
          await page.keyboard.press("Tab");
          await lineX(page).focus();
          await remove(page, "line-1");
          await expect(afterLines(page, 0)).resolves.toBe(PAGE);
          await goesOnFromThePage(page);
        });
      }
    );

    it("gives it to the page as its button goes, and not to the X that is left", async () => {
      await visit(CONVERSATION, ["failed"], async (page) => {
        await page.keyboard.press("Tab");
        const again = lineAt(page).getByRole("button", {
          name: L("ui.conversation.tryAgain"),
        });
        await again.focus();
        await page.evaluate(() => {
          window.closingCards?.settle("line-1");
        });
        await again.waitFor({ state: "detached" });
        await expect(afterLines(page, 1)).resolves.toBe(PAGE);
        await goesOnFromThePage(page);
      });
    });

    // Neither the X of the other one nor its button: the next Enter would press it.
    it.each(["Enter", "Space"])(
      "never gives it to another one, closed with %s",
      async (key) => {
        await visit(CONVERSATION, ["failed", "failed"], async (page) => {
          await page.keyboard.press("Tab");
          await lineX(page).press(key);
          await expect(afterLines(page, 1)).resolves.toBe("the field");
        });
      }
    );

    it("closes one alone while Enter is held down, and sends nothing", async () => {
      await visit(CONVERSATION, ["failed", "failed"], async (page) => {
        await page.locator(FIELD).fill("Not yet");
        await page.keyboard.press("Tab");
        await lineX(page).focus();
        await hold(page, "Enter");
        await expect(afterLines(page, 1)).resolves.toBe("the field");
        await expect(page.locator(FIELD).inputValue()).resolves.toBe("Not yet");
        await expect(sent(page)).resolves.toStrictEqual([]);
      });
    });

    it.each(LINES)(
      "gives it to the page on a tablet with a keyboard: $which",
      async ({ kind }) => {
        await visit(
          CONVERSATION,
          [kind],
          async (page) => {
            await page.keyboard.press("Tab");
            await lineX(page).press("Enter");
            await expect(afterLines(page, 0)).resolves.toBe(PAGE);
          },
          { on: TABLET }
        );
      }
    );

    it.each(LINES)(
      "takes the keyboard nowhere for the mouse, nor for a finger: $which",
      async ({ kind }) => {
        await visit(CONVERSATION, [kind], async (page) => {
          await lineX(page).click();
          await expect(afterLines(page, 0)).resolves.toBe(NOWHERE);
        });
        await visit(
          CONVERSATION,
          [kind],
          async (page) => {
            await lineX(page).tap();
            await expect(afterLines(page, 0)).resolves.toBe(NOWHERE);
          },
          { on: PHONE }
        );
      }
    );

    it("leaves whoever is writing where they are when it goes by itself", async () => {
      await visit(CONVERSATION, ["failed"], async (page) => {
        await page.locator(FIELD).focus();
        await page.keyboard.type("Half a ");
        await remove(page, "line-1");
        await expect(afterLines(page, 0)).resolves.toBe("the field");
      });
    });

    it.each(AGAIN)(
      "gives it to the field as soon as $label is asked for",
      async ({ kind, label }) => {
        await visit(CONVERSATION, [kind, kind], async (page) => {
          await page.locator(FIELD).fill("Not yet");
          await page.keyboard.press("Tab");
          await lineAt(page)
            .getByRole("button", { name: label })
            .press("Enter");
          await page
            .getByRole("dialog")
            .getByRole("button", { name: label })
            .focus();
          await hold(page, "Enter");
          await page.getByRole("dialog").waitFor({ state: "detached" });
          // The answer is still on its way.
          await expect(afterLines(page, 2)).resolves.toBe("the field");
          await expect(sent(page)).resolves.toStrictEqual([]);
          await page.keyboard.type(", but soon");
          await page.evaluate(() => {
            window.closingCards?.answer();
          });
          await expect(afterLines(page, 1)).resolves.toBe("the field");
          await expect(page.locator(FIELD).inputValue()).resolves.toBe(
            "Not yet, but soon"
          );
        });
      }
    );

    it.each(AGAIN)(
      "takes the keyboard nowhere when the mouse asks for $label",
      async ({ kind, label }) => {
        await visit(CONVERSATION, [kind], async (page) => {
          await lineAt(page).getByRole("button", { name: label }).click();
          await page
            .getByRole("dialog")
            .getByRole("button", { name: label })
            .click();
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await expect(afterLines(page, 1)).resolves.toBe(NOWHERE);
          await page.evaluate(() => {
            window.closingCards?.answer();
          });
          await expect(afterLines(page, 0)).resolves.toBe(NOWHERE);
        });
      }
    );
  });
});
