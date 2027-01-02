// The button that has an AI read a channel to propose changes to the wiki, as someone else changes the channel, or takes
// away the role that shows the button, or the channel itself, in the app and in a real browser (test/fixtures/held-esc.ts):
// only there does a button that goes take the keyboard with it. And the button with the words beside it, in each language
// and in windows of several widths. What it asks and saves: test/channel-text-ui.test.tsx.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync, readFileSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { inLang, L, LANGS, setLang } from "../src/shared/lang";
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

const FIELD = ".composer textarea";
const NOWHERE = "nowhere";
const PAGE = "the page";
const DRAFT = "Not yet";
const STATES = [
  { capture: "on", label: L("ui.wiki.disable") },
  { capture: "off", label: L("ui.wiki.enable") },
];
const [ON, OFF] = STATES.map(({ capture }) => capture);

let serve: Awaited<ReturnType<typeof fixturePage>>;

const LABELS = LANGS.flatMap((language) =>
  inLang(language, () => [L("ui.wiki.disable"), L("ui.wiki.enable")])
);
const button = (around: Locator | Page): Locator =>
  around.getByRole("button", { name: new RegExp(LABELS.join("|"), "u") });

// The channel, with something already written in its field.
const visit = async (
  capture: string | undefined,
  check: (page: Page) => Promise<void>,
  others = ""
): Promise<void> => {
  const page = await browser!.newPage({
    viewport: { height: 900, width: 1200 },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "button", async () => {
      await page.goto(`${FIXTURE_PAGE}?capture=${capture}${others}#/c/sales`);
      await button(page).waitFor();
    });
    await page.locator(FIELD).fill(DRAFT);
    await page.evaluate(() => {
      window.heldEsc!.holds = "setWikiCapture";
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

const asking = (page: Page): Locator => page.getByRole("dialog");
// With a key before it, as whoever goes through the page with Tab.
const goTo = async (page: Page, what: Locator): Promise<void> => {
  await page.keyboard.press("Tab");
  await what.focus();
  await expect(
    what.evaluate((el) => el.matches(":focus-visible"))
  ).resolves.toBeTruthy();
};
// Someone else makes a member of who is here.
const demote = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.tells({
      people: [{ about: "", id: "raven", name: "Raven", role: "member" }],
      type: "people",
    });
  });
  await button(page).waitFor({ state: "detached" });
  await expect.poll(async () => await asking(page).count()).toBe(0);
  // For all there is to draw.
  await page.waitForTimeout(150);
};
// Someone else renames the channel, or turns the proposals on or off in it.
const edit = async (
  page: Page,
  news: { name?: string; wikiCapture?: boolean }[]
): Promise<void> => {
  await page.evaluate((all) => {
    for (const change of all) {
      window.heldEsc!.tells({
        conversation: {
          createdBy: "raven",
          id: "sales",
          kind: "channel",
          members: [],
          name: "sales",
          ...change,
        },
        type: "conversation",
      });
    }
  }, news);
};
// Someone else deletes the channel, or takes out of it `to`, who is here.
const remove = async (page: Page, to?: string): Promise<void> => {
  await page.evaluate((person) => {
    window.heldEsc!.tells({
      id: "sales",
      type: "conversation_removed",
      ...(person === undefined ? {} : { for: person }),
    });
  }, to);
  await page
    .locator(".channel-row", { hasText: "sales" })
    .waitFor({ state: "detached" });
  // For all there is to draw.
  await page.waitForTimeout(150);
};
// The question before it is turned on, with the keyboard or with the mouse.
const ask = async (page: Page, withKeyboard = true): Promise<void> => {
  if (withKeyboard) {
    await goTo(page, button(page));
    await page.keyboard.press("Enter");
  } else {
    await button(page).click();
  }
  await asking(page).waitFor();
};
const isOpen = async (page: Page, channel: string): Promise<void> => {
  await expect.poll(() => new URL(page.url()).hash).toBe(`#/c/${channel}`);
  await page.locator(FIELD).waitFor();
};
const keyboardOn = async (page: Page): Promise<string> =>
  await page.evaluate(
    ([field, nowhere, main]) => {
      const on = document.activeElement;
      if (on === null || on === document.body) {
        return nowhere;
      }
      if (on.matches("main")) {
        return main;
      }
      return on.matches(field) ? field : on.outerHTML;
    },
    [FIELD, NOWHERE, PAGE] as const
  );
const changes = async (page: Page): Promise<number> =>
  await page.evaluate(() => window.heldEsc!.held.length);
// On the page Enter does nothing, and Tab goes on in the conversation. What was written is still there, and unsent.
const goesOnFromThePage = async (page: Page, draft = DRAFT): Promise<void> => {
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await page.keyboard.press("Enter");
  await expect(keyboardOn(page)).resolves.toBe(PAGE);
  await expect(page.locator(FIELD).inputValue()).resolves.toBe(draft);
  await page.keyboard.press("Tab");
  await expect(
    page.evaluate(() => document.activeElement?.matches("main *"))
  ).resolves.toBeTruthy();
};

beforeAll(async () => {
  if (browser) {
    serve = await fixturePage(
      "test/fixtures/held-esc.ts",
      (code) =>
        `<!doctype html><html lang="en"><head></head><body><div id="root"></div>${code}</body></html>`
    );
  }
});

afterAll(async () => {
  await closeBrowser(browser);
});

describe.skipIf(!browser)(
  "the keyboard, as the button of the wiki's proposals goes",
  () => {
    it.each(STATES)(
      "goes on from the page with them $capture",
      async ({ capture }) => {
        await visit(capture, async (page) => {
          await goTo(page, button(page));
          await demote(page);
          await expect(
            page.getByText(L("ui.wiki.capture")).count()
          ).resolves.toBe(capture === ON ? 1 : 0);
          await goesOnFromThePage(page);
        });
      }
    );

    it("goes on from there while a change is saved", async () => {
      await visit(ON, async (page) => {
        await goTo(page, button(page));
        await page.keyboard.press("Enter");
        await expect.poll(async () => await changes(page)).toBe(1);
        await demote(page);
        await goesOnFromThePage(page);
      });
    });

    it("goes on from there as what was asked first closes, and nothing is saved", async () => {
      await visit(OFF, async (page) => {
        await ask(page);
        await expect(
          asking(page).evaluate((el) => el.contains(document.activeElement))
        ).resolves.toBeTruthy();
        await demote(page);
        await goesOnFromThePage(page);
        await expect(changes(page)).resolves.toBe(0);
      });
    });

    it.each(STATES)(
      "stays in the field with them $capture",
      async ({ capture }) => {
        await visit(capture, async (page) => {
          await goTo(page, page.locator(FIELD));
          await demote(page);
          await expect(keyboardOn(page)).resolves.toBe(FIELD);
        });
      }
    );

    it("isn't brought to the page by the mouse, not even from what was asked", async () => {
      await visit(OFF, async (page) => {
        await ask(page, false);
        await demote(page);
        await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
        await expect(changes(page)).resolves.toBe(0);
      });
    });

    it("goes to the field of the conversation someone opens meanwhile, and what was asked closes", async () => {
      await visit(
        OFF,
        async (page) => {
          await ask(page);
          await page.evaluate(() => {
            location.hash = "#/c/harvest";
          });
          await isOpen(page, "harvest");
          await expect.poll(async () => await asking(page).count()).toBe(0);
          await expect(keyboardOn(page)).resolves.toBe(FIELD);
          await expect(changes(page)).resolves.toBe(0);
        },
        "&harvest"
      );
    });

    it.each([
      { news: [{ name: "orders" }], what: "renames the channel" },
      {
        news: [{ wikiCapture: true }, { wikiCapture: false }],
        what: "turns them on and off",
      },
      { news: [{ wikiCapture: true }], what: "turns them on" },
    ])(
      "goes back to the button as what was asked closes, and nothing is saved, once someone $what",
      async ({ news }) => {
        await visit(OFF, async (page) => {
          await ask(page);
          await edit(page, news);
          await page.getByText(L("ui.wiki.captureChanged")).waitFor();
          await expect(asking(page).count()).resolves.toBe(0);
          const isOnButton = async (): Promise<boolean> =>
            await button(page).evaluate((el) => el === document.activeElement);
          await expect(isOnButton()).resolves.toBeTruthy();
          // And once the button can be pressed again.
          await expect
            .poll(async () => await button(page).getAttribute("aria-disabled"))
            .toBeNull();
          await expect(isOnButton()).resolves.toBeTruthy();
          await expect(changes(page)).resolves.toBe(0);
        });
      }
    );

    describe("as the channel goes, and another opens in its place", () => {
      it.each([
        { to: undefined, what: "someone deletes it" },
        { to: "raven", what: "someone takes out of it whoever is here" },
      ])(
        "goes on from the page as what was asked closes, and nothing is saved, once $what",
        async ({ to }) => {
          await visit(
            OFF,
            async (page) => {
              await ask(page);
              await remove(page, to);
              await isOpen(page, "harvest");
              await expect(asking(page).count()).resolves.toBe(0);
              await goesOnFromThePage(page, "");
              await expect(changes(page)).resolves.toBe(0);
            },
            "&harvest"
          );
        }
      );

      it("isn't brought to the page by the mouse, and what was asked closes", async () => {
        await visit(
          OFF,
          async (page) => {
            await ask(page, false);
            await remove(page);
            await isOpen(page, "harvest");
            await expect(asking(page).count()).resolves.toBe(0);
            await expect(keyboardOn(page)).resolves.toBe(NOWHERE);
            await expect(changes(page)).resolves.toBe(0);
          },
          "&harvest"
        );
      });

      it("stays on what something else asks, which stays open", async () => {
        await visit(
          OFF,
          async (page) => {
            await ask(page);
            await page.keyboard.press("Escape");
            await asking(page).waitFor({ state: "detached" });
            await page.evaluate(() => {
              window.heldEsc!.ask();
            });
            await asking(page).waitFor();
            await remove(page);
            await isOpen(page, "harvest");
            await expect(
              asking(page).evaluate((el) => el.contains(document.activeElement))
            ).resolves.toBeTruthy();
          },
          "&harvest"
        );
      });
    });
  }
);

interface Sides {
  bottom: number;
  left: number;
  right: number;
  top: number;
}
// The box of what is there, and then each line of its words.
const sidesOf = async (what: Locator): Promise<Sides[]> =>
  await what.evaluateAll((all) =>
    all.flatMap((el) => {
      const words = document.createRange();
      words.selectNodeContents(el);
      return [el.getBoundingClientRect(), ...words.getClientRects()].map(
        ({ bottom, left, right, top }) => ({ bottom, left, right, top })
      );
    })
  );
interface Notice {
  // From the end of its longest line to the button.
  gap: number;
  // Nothing of it goes past the sides of the field, nor the button's name out of the button.
  isInside: boolean;
  lines: number;
  // How many lines the button's name takes.
  named: number;
  // From its words to the field.
  room: number;
  where: "alone" | "beside" | "gone" | "under";
}
const whereIs = (named?: Sides, words?: Sides): Notice["where"] => {
  if (named === undefined) {
    return "gone";
  }
  if (words === undefined) {
    return "alone";
  }
  return named.top < words.bottom ? "beside" : "under";
};
const noticeOver = async (around: Locator, said: string): Promise<Notice> => {
  const [field] = await sidesOf(around.locator(".composer"));
  const words = await sidesOf(around.getByText(said));
  const press = await sidesOf(button(around));
  const [box, ...lines] = words;
  const [edge, ...name] = press;
  const { left, right, top } = field!;
  return {
    gap: Math.round(
      (edge?.left ?? 0) - Math.max(...lines.map((line) => line.right))
    ),
    isInside:
      [...words, ...press].every(
        (one) => one.left > left - 0.1 && one.right < right + 0.1
      ) &&
      name.every(
        (line) => line.top >= edge!.top && line.bottom <= edge!.bottom
      ),
    lines: lines.length,
    named: name.length,
    room: Math.round(top - (box?.bottom ?? 0)),
    where: whereIs(edge, box),
  };
};

// One font in the place of the machine's own, which the app writes with: how many lines a name takes is the same
// everywhere. With the wider letters of a Linux it took one more than on a Mac.
const LETTERS = {
  latin: "U+0000-00FF, U+0131",
  "latin-ext": "U+0100-0130, U+0132-02BA",
};
const fonts = Object.entries(LETTERS)
  .map(([set, range]) => {
    const file = readFileSync(
      new URL(
        `../node_modules/@fontsource-variable/inter/files/inter-${set}-opsz-normal.woff2`,
        import.meta.url
      )
    );
    return `@font-face { font-family: "Inter Variable"; font-weight: 100 900; unicode-range: ${range};
      src: url(data:font/woff2;base64,${file.toString("base64")}) }`;
  })
  .join("\n");
const writeInOneFont = async (page: Page): Promise<void> => {
  await page.addStyleTag({ content: fonts });
  // A letter of each file.
  const came = await page.evaluate(async () => {
    document.documentElement.style.setProperty("--font", '"Inter Variable"');
    const faces = await document.fonts.load('12px "Inter Variable"', "aş");
    return faces.length;
  });
  expect(came).toBe(Object.keys(LETTERS).length);
};

describe.skipIf(!browser)("what says that an AI reads the channel", () => {
  it.each(LANGS)(
    "has its button beside it or under it, inside the sides of the field, in %s",
    async (language) => {
      const said = inLang(language, () => L("ui.wiki.capture"));
      await visit(
        ON,
        async (page) => {
          await writeInOneFont(page);
          const channel = page.locator(".conversation .composer-wrap");
          const thread = page.locator(".side-panel--thread .composer-wrap");
          const isLaidOut = async (
            width: number,
            how: Partial<Notice>,
            around = channel
          ): Promise<Notice> => {
            await page.setViewportSize({ height: 900, width });
            await expect
              .poll(async () => await noticeOver(around, said), {
                message: `${width}`,
              })
              .toMatchObject({ isInside: true, ...how });
            return await noticeOver(around, said);
          };
          // Wide, its words are as long as they are, and the button comes right after them.
          await isLaidOut(1600, { gap: 8, lines: 1, where: "beside" });
          // With the column of who is in the channel open, they may take a second line.
          await isLaidOut(1200, { where: "beside" });
          const wider = await isLaidOut(390, { where: "under" });
          const narrower = await isLaidOut(320, { where: "under" });

          // Turned off there is only the button, by its longest name.
          await edit(page, [{ wikiCapture: false }]);
          await isLaidOut(390, { named: 1, where: "alone" });
          await isLaidOut(320, { named: 1, where: "alone" });

          // A thread beside the channel is narrow in a wide window too.
          await edit(page, [{ wikiCapture: true }]);
          await page.evaluate(() => {
            location.hash = "#/c/sales/t/offer";
          });
          await isLaidOut(1200, { where: "under" }, thread);
          await page
            .getByRole("button", {
              name: inLang(language, () => L("ui.conversation.closeTheThread")),
            })
            .click();
          await thread.waitFor({ state: "detached" });

          // Who doesn't manage reads it in as many lines, right over the field.
          await demote(page);
          const only = { room: 0, where: "gone" } as const;
          await isLaidOut(390, { ...only, lines: wider.lines });
          await isLaidOut(320, { ...only, lines: narrower.lines });
        },
        `&language=${language}`
      );
    }
  );

  it.each(LANGS)(
    "breaks the button's name where larger letters leave it no room, in %s",
    async (language) => {
      const said = inLang(language, () => L("ui.wiki.capture"));
      await visit(
        ON,
        async (page) => {
          await writeInOneFont(page);
          // Twice as large, as a phone makes them for whoever asks it to.
          await page.addStyleTag({
            content: `.wiki-capture { font-size: 24px } .wiki-capture > .btn { font-size: 25px }`,
          });
          await page.setViewportSize({ height: 900, width: 320 });
          const channel = page.locator(".conversation .composer-wrap");
          await expect
            .poll(async () => await noticeOver(channel, said))
            .toMatchObject({ isInside: true, named: 2, where: "under" });
        },
        `&language=${language}`
      );
    }
  );
});
