// The keys of the board, in a real browser: only there do Tab, a click and the keyboard's place on the page go together
// as they do for a person. Enter, A, S, 1 to 4 and the arrows act on the card the keyboard is in, on the screen's own
// code (test/fixtures/board-keys.tsx). Playwright's Chromium when this machine has it, otherwise the Chrome installed;
// with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { BoardKeys } from "./fixtures/board-keys";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

declare global {
  interface Window {
    board?: BoardKeys;
    // Whether the click of a finger came.
    tapped?: boolean;
  }
}

const FIXTURE = "test/fixtures/board-keys.tsx";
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

let serve: Awaited<ReturnType<typeof fixturePage>>;

const COMPUTER: BrowserContextOptions = {
  viewport: { height: 900, width: 1400 },
};
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 800, width: 390 },
};
const visit = async (
  search: string,
  check: (page: Page) => Promise<void>,
  screen = COMPUTER
): Promise<void> => {
  const context = await browser?.newContext(screen);
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "card t:water", async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}`);
      await page.waitForSelector('[data-card="t:water"]');
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};

// The card the keyboard is in, and the ones with the mark around them.
const at = async (page: Page): Promise<string | undefined> =>
  await page.evaluate(
    () =>
      document.activeElement?.closest<HTMLElement>("[data-card]")?.dataset.card
  );
const marked = async (page: Page): Promise<(string | undefined)[]> =>
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-card].focus")].map(
      (card) => card.dataset.card
    )
  );
const isOn = async (page: Page, card: string): Promise<void> => {
  await expect.poll(async () => await at(page)).toBe(card);
  await expect.poll(async () => await marked(page)).toStrictEqual([card]);
};
const isNowhere = async (page: Page): Promise<void> => {
  await expect.poll(async () => await marked(page)).toStrictEqual([]);
  await expect(at(page)).resolves.toBeUndefined();
};
const told = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.board?.told);
const column = async (page: Page, card: string): Promise<string | undefined> =>
  await page.evaluate(
    (id) =>
      document
        .querySelector(`[data-card="${id}"]`)
        ?.closest<HTMLElement>("[data-col]")?.dataset.col,
    card
  );
const panel = async (page: Page): Promise<string | null> =>
  await page.evaluate(
    () => document.querySelector(".bd-side")?.getAttribute("aria-label") ?? null
  );
const press = async (page: Page, ...keys: string[]): Promise<void> => {
  for (const key of keys) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one key after the other
    await page.keyboard.press(key);
  }
};
// Tab, until the keyboard is on this card itself.
const tabTo = async (page: Page, card: string): Promise<void> => {
  for (let stops = 0; stops < 60; stops += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one stop after the other
    await page.keyboard.press("Tab");
    // oxlint-disable-next-line eslint/no-await-in-loop -- one stop after the other
    const here = await page.evaluate(() =>
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.card
        : undefined
    );
    if (here === card) {
      return;
    }
  }
  throw new Error(`Tab never got to ${card}`);
};
// Whatever a key sets off is told by now: the page asks for one more thing, and the answer came.
const settle = async (page: Page): Promise<void> => {
  await page.waitForTimeout(150);
};
// Nothing was answered, started or opened by any of the board's keys.
const doNothing = async (page: Page): Promise<void> => {
  const before = await told(page);
  await press(page, "a", "s", "1", "2", "Enter");
  await settle(page);
  await expect(told(page)).resolves.toStrictEqual(before);
  await expect(panel(page)).resolves.toBeNull();
};

const ONE = "m:q-one";
const TWO = "m:q-two";
const DAY = "m:q-day";
const DUG = "m:q-dug";
const SOWN = "m:q-sown";
const LOST = "m:q-lost";
// From the first to-do to the first request that waits, with the arrows.
const TO_ONE = ["ArrowDown", "ArrowRight", "ArrowRight"];

const WATER = '[data-card="t:water"]';
// The ways to start a to-do from its card.
const STARTS = [
  {
    go: async (page: Page): Promise<void> => {
      await page.locator(`${WATER} .bd-go`).click();
    },
    how: "a click",
  },
  ...["Enter", "Space"].map((key) => ({
    go: async (page: Page): Promise<void> => {
      await tabTo(page, "t:water");
      await press(page, "Tab", key);
    },
    how: `${key} on it`,
  })),
  {
    go: async (page: Page): Promise<void> => {
      await tabTo(page, "t:water");
      await press(page, "s");
    },
    how: "S on the card",
  },
];
const saysWhy = async (page: Page): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.board?.said()))
    .toStrictEqual(["Not now"]);
};
// Whether the start button of the to-do takes a press, as a screen reader is told.
const startIs = async (page: Page, how: "off" | "on"): Promise<void> => {
  await page
    .locator(WATER)
    .getByRole("button", { disabled: how === "off", name: "Start" })
    .waitFor();
};
const isOnStart = async (page: Page): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page
          .locator(`${WATER} .bd-go`)
          .evaluate((button) => button === document.activeElement)
    )
    .toBe(true);
};
// What a person sees of the start button of the to-do, once it is done coming or going: the button, and the line around it
// that says the keyboard is there.
const startLook = async (
  page: Page
): Promise<{ line: string; opacity: string }> => {
  await untilStill(page);
  return await page.locator(`${WATER} .bd-go`).evaluate((button) => {
    const { opacity, outlineStyle } = getComputedStyle(button);
    return { line: outlineStyle, opacity };
  });
};
const HIDDEN = { line: "none", opacity: "0" };
const SHOWN = { line: "none", opacity: "1" };
const SHOWN_WITH_LINE = { line: "solid", opacity: "1" };
// Over a card, the pointer shows its button.
const pointAway = async (page: Page): Promise<void> => {
  await page.mouse.move(0, 0);
};
// Whether what is around the to-do has further down to go, for Space to take it there.
const canScroll = async (page: Page): Promise<boolean> =>
  await page.locator(WATER).evaluate((card) => {
    for (let el = card.parentElement; el; el = el.parentElement) {
      const scrolls =
        el === document.scrollingElement ||
        /auto|scroll/u.test(getComputedStyle(el).overflowY);
      if (scrolls && el.scrollHeight - el.scrollTop > el.clientHeight + 10) {
        return true;
      }
    }
    return false;
  });
// How far down each part of the page is.
const scrolled = async (page: Page): Promise<number[]> =>
  await page.evaluate(() =>
    [...document.querySelectorAll("*")].map((el) => el.scrollTop)
  );
const TITLE = ".bd-side .title-in";
// Opens the to-do and writes this title in it, which nobody has saved yet.
const write = async (page: Page, id: string, words: string): Promise<void> => {
  await page.locator(`[data-card="t:${id}"] .bd-c-title`).click();
  await expect.poll(async () => await panel(page)).toBe(`To do: ${id}`);
  await page.locator(TITLE).fill(words);
};
interface Point {
  x: number;
  y: number;
}
// The middle of a card's title, or of this part of it, once every card is in its place: as the board opens they slide
// over each other, and the press would begin on another one.
const middleOf = async (
  page: Page,
  card: string,
  part = ".bd-c-title"
): Promise<Point> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () =>
            [...document.querySelectorAll("[data-card]")].flatMap((el) =>
              el
                .getAnimations()
                .filter(({ playState }) => playState === "running")
            ).length
        )
    )
    .toBe(0);
  const held = page.locator(`[data-card="${card}"] ${part}`);
  await held.scrollIntoViewIfNeeded();
  const box = await held.boundingBox();
  if (!box) {
    throw new Error(`There is no ${part} in ${card}`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
// The button goes down there, and stays down.
const pressOn = async (
  page: Page,
  card: string,
  part?: string
): Promise<Point> => {
  const spot = await middleOf(page, card, part);
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  return spot;
};
const dragToDoing = async (page: Page): Promise<void> => {
  await pressOn(page, "t:water");
  const doing = await page.locator('[data-col="doing"]').boundingBox();
  if (!doing) {
    throw new Error("There is nowhere to drop it");
  }
  await page.mouse.move(doing.x + 60, doing.y + 60, { steps: 8 });
  await page.locator(".bd-clone").waitFor();
  await page.mouse.up();
};
// The ways to start a to-do from the board with one open beside it. S is none of them.
const STARTS_BESIDE = [
  ...STARTS.filter(({ how }) => !how.startsWith("S ")),
  { go: dragToDoing, how: "a drag to Doing" },
].flatMap((start) =>
  start.how === "a click"
    ? [
        { ...start, search: "pg" },
        { ...start, how: "a click, on SQLite", search: "" },
      ]
    : [{ ...start, search: "pg" }]
);
const saysNotSaved = async (page: Page): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.board?.said()))
    .toContain("Not now");
  await settle(page);
};
// The to-dos from the top of their column down, as the page shows them.
const inOrder = async (page: Page): Promise<(string | undefined)[]> =>
  await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-col="todo"] [data-card^="t:"]'
      ),
    ].map((card) => card.dataset.card)
  );
const isInConversation = async (page: Page): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.board?.view()))
    .toBe("conversation");
};
// A finger does, and what takes it up again, once it trembled and until its click came.
const touchOn = async (
  page: Page,
  spot: Point
): Promise<(tremble?: number) => Promise<void>> => {
  const hand = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    window.tapped = false;
    addEventListener(
      "click",
      () => {
        window.tapped = true;
      },
      { capture: true, once: true }
    );
  });
  await hand.send("Input.dispatchTouchEvent", {
    touchPoints: [spot],
    type: "touchStart",
  });
  return async (tremble = 0) => {
    if (tremble > 0) {
      await hand.send("Input.dispatchTouchEvent", {
        touchPoints: [{ x: spot.x + tremble, y: spot.y }],
        type: "touchMove",
      });
    }
    await hand.send("Input.dispatchTouchEvent", {
      touchPoints: [],
      type: "touchEnd",
    });
    await expect
      .poll(async () => await page.evaluate(() => window.tapped))
      .toBe(true);
  };
};
// The to-do is taken from its place and let go over this part of the page, and the page has it down by the end.
const dragTo = async (
  page: Page,
  to: string,
  {
    by = "mouse",
    card = "t:water",
  }: { by?: "finger" | "mouse"; card?: string } = {}
): Promise<void> => {
  const from = await middleOf(page, card);
  const box = await page.locator(to).first().boundingBox();
  if (!box) {
    throw new Error(`There is no ${to}`);
  }
  // Above the middle of what is there.
  const spot = { x: box.x + box.width / 2, y: box.y + box.height / 4 };
  if (by === "mouse") {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(spot.x, spot.y, { steps: 8 });
    await page.locator(".bd-clone").waitFor();
    await page.mouse.up();
  } else {
    const hand = await page.context().newCDPSession(page);
    const send = async (
      type: "touchEnd" | "touchMove" | "touchStart",
      ...touchPoints: Point[]
    ): Promise<void> => {
      await hand.send("Input.dispatchTouchEvent", { touchPoints, type });
    };
    await send("touchStart", from);
    await send("touchMove", {
      x: (from.x + spot.x) / 2,
      y: (from.y + spot.y) / 2,
    });
    await send("touchMove", spot);
    await page.locator(".bd-clone").waitFor();
    await send("touchEnd");
  }
  await expect
    .poll(async () => await page.locator(".bd-clone").count())
    .toBe(0);
  // The board takes a click this soon after a drop for the end of the drag.
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        setTimeout(resolve, 60);
      })
  );
};
const BUY = '[data-card="t:buy"]';
const CEDAR = '.bd-now [data-who="cedar"]';
// Where a to-do is let go, and what that makes of water: second in its column and with nobody on it until then.
const DROPS = [
  {
    becomes: { agentId: "", position: -1 },
    order: ["t:water", "t:buy"],
    to: BUY,
    where: "in another place",
  },
  {
    becomes: { agentId: "cedar", position: 1 },
    order: ["t:buy", "t:water"],
    to: CEDAR,
    where: "on an agent",
  },
];
const kept = async (page: Page): Promise<unknown> =>
  await page.evaluate(() => window.board?.kept("water"));
const isKept = async (
  page: Page,
  task: { agentId: string; position: number; title: string }
): Promise<void> => {
  await expect.poll(async () => await kept(page)).toStrictEqual(task);
};
// What the page asks like this waits, until it is let go.
const hold = async (
  page: Page,
  method: "saveTask" | "startTask" | "tasks"
): Promise<void> => {
  await page.evaluate((what) => {
    window.board?.hold(what);
  }, method);
};
const letGo = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.board?.letGo();
  });
};
// So many of them do by now.
const isWaiting = async (page: Page, many: number): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.board?.waits()))
    .toBe(many);
};
const letOneGo = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.board?.letOneGo();
  });
  await settle(page);
};
const notices = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.board?.said());
const isCalled = async (page: Page, title: string): Promise<void> => {
  await page
    .locator(`${WATER} .bd-c-title`)
    .getByText(title, { exact: true })
    .waitFor();
};
// This card is the one under the pointer by now.
const isUnder = async (
  page: Page,
  spot: Point,
  card: string
): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate(
          ({ x, y }) =>
            document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-card]")
              ?.dataset.card,
          spot
        )
    )
    .toBe(card);
};
const noOneOn = async (page: Page, conversationId = ""): Promise<void> => {
  await page.evaluate((id) => {
    window.board?.free("water", id);
  }, conversationId);
  await page.locator(`${WATER} .nm`).getByText("No agent").waitFor();
};

// The to-do's own Start, open beside the board.
const OWN_START = ".bd-side-foot .ink";
const isAsked = async (page: Page, whether: "no" | "yes"): Promise<void> => {
  await page
    .locator(".bd-pop")
    .getByText("Who does it?")
    .waitFor({ state: whether === "yes" ? "visible" : "detached" });
};
// The keyboard is on this answer to the question.
const isOnAnswer = async (page: Page, name: string): Promise<void> => {
  await isAsked(page, "yes");
  const answer = page.locator(".bd-pop button", { hasText: name });
  await expect
    .poll(
      async () =>
        await answer.evaluate((button) => button === document.activeElement)
    )
    .toBe(true);
};
const isOnPlace = async (page: Page, place: string): Promise<void> => {
  await expect
    .poll(
      async () =>
        await page.evaluate((is) => document.activeElement?.matches(is), place)
    )
    .toBe(true);
};
const onCard = async (page: Page): Promise<void> => {
  await tabTo(page, "t:water");
};
const onStart = async (page: Page): Promise<void> => {
  await tabTo(page, "t:water");
  await press(page, "Tab");
};
const onOwnStart = async (page: Page): Promise<void> => {
  await page.locator(`${WATER} .bd-c-title`).click();
  await expect.poll(async () => await panel(page)).toBe("To do: water");
  await page.locator(OWN_START).focus();
};
// The ways to ask who does a to-do with the keyboard: with what is pressed, where, what has the keyboard again after that,
// and what is pressed there to start it.
const ASKED = [
  { again: "s", back: WATER, key: "s", place: onCard, where: "the card" },
  ...["Enter", "Space"].flatMap((key) => [
    {
      again: key,
      back: `${WATER} .bd-go`,
      key,
      place: onStart,
      where: "Start",
    },
    { again: key, back: OWN_START, key, place: onOwnStart, where: "its own" },
  ]),
].map((asked) => ({
  ...asked,
  ask: async (page: Page): Promise<void> => {
    await asked.place(page);
    await press(page, asked.key);
  },
  how: `${asked.key} on ${asked.where}`,
}));
const WATER_AS_IT_IS = { agentId: "", position: 1, title: "To do: water" };
const PICKED = ["save To do: water", "start water"];
// What acts on the cards, or goes to one or to a field, with nothing over the board.
const BOARD_KEYS = ["s", "a", "1", "j", "ArrowLeft", "ArrowRight", "n", "/"];

// What the open to-do lets be picked, and who is on it then.
const PICKS = [
  {
    agentId: "cedar",
    pick: async (page: Page): Promise<void> => {
      await page
        .locator(".bd-side .bd-pick button", { hasText: "Cedar" })
        .click();
    },
    what: "who does it",
  },
  {
    agentId: "",
    pick: async (page: Page): Promise<void> => {
      await page.locator(".bd-side select").selectOption("");
    },
    what: "where it goes",
  },
  {
    agentId: "",
    pick: async (page: Page): Promise<void> => {
      await page.locator('.bd-side input[type="date"]').fill("2027-01-08");
    },
    what: "when it is due",
  },
];
const NOTES = ".bd-side textarea";
const NEWER = "From the phone";
const NEWER_NOTES = "The back yard too.";
// The to-do gets these words on another device.
const rewrite = async (
  page: Page,
  words: { notes?: string; title?: string }
): Promise<void> => {
  await page.evaluate((to) => {
    window.board?.rewrite("water", to);
  }, words);
};
// What the fields of the open to-do say.
const saysNow = async (
  page: Page,
  title: string,
  notes: string
): Promise<void> => {
  await expect
    .poll(
      async () =>
        await Promise.all(
          [TITLE, NOTES].map(
            async (field) => await page.locator(field).inputValue()
          )
        )
    )
    .toStrictEqual([title, notes]);
};
const isSaved = async (page: Page, ...words: string[]): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.board?.words("water")))
    .toStrictEqual(words);
};
// Where the caret is in the field with the keyboard, or what is selected in it.
const caret = async (page: Page): Promise<unknown> =>
  await page.evaluate(() => {
    const field = document.activeElement;
    return field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement
      ? [field.selectionStart, field.selectionEnd]
      : undefined;
  });
const openWater = async (page: Page): Promise<void> => {
  await rewrite(page, { notes: "Only the front." });
  await page.locator(`${WATER} .bd-c-title`).click();
  await saysNow(page, "To do: water", "Only the front.");
};

// Who does the open to-do: all that can be picked there, and one of them.
const whoDoesIt = (page: Page): Locator =>
  page
    .locator(".bd-side")
    .getByRole("group", { exact: true, name: "Who does it" });
const agentIn = (page: Page, name: string, pressed?: boolean): Locator =>
  page.locator(".bd-side").getByRole("button", { exact: true, name, pressed });
// Where a press is on none of the agents: the words over them, and the space between two.
const ASIDE = [
  {
    spot: async (page: Page): Promise<Point> =>
      await page.locator(".bd-form").evaluate((form) => {
        const texts = document.createTreeWalker(form, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          if (texts.currentNode.textContent === "Who does it") {
            const words = document.createRange();
            words.selectNode(texts.currentNode);
            const { bottom, left, right, top } = words.getBoundingClientRect();
            return { x: (left + right) / 2, y: (top + bottom) / 2 };
          }
        }
        throw new Error("Nothing asks who does it");
      }),
    where: "the words over them",
  },
  {
    spot: async (page: Page): Promise<Point> =>
      await page.locator(".bd-pick").evaluate((agents) => {
        const [one, two] = [...agents.children].map((button) =>
          button.getBoundingClientRect()
        );
        if (!one || !two || two.left <= one.right) {
          throw new Error("There is no space between them");
        }
        return {
          x: (one.right + two.left) / 2,
          y: (one.top + one.bottom) / 2,
        };
      }),
    where: "the space between two of them",
  },
];
const pressAside = async (
  page: Page,
  spot: (page: Page) => Promise<Point>
): Promise<void> => {
  await untilStill(page);
  const { x, y } = await spot(page);
  await page.mouse.click(x, y);
  await settle(page);
};

describe.skipIf(!browser)("the keys of the board", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("open the card that Tab got to, with the arrows used before or not", async () => {
    await visit("", async (page) => {
      await tabTo(page, TWO);
      await isOn(page, TWO);
      await press(page, "Enter");
      await expect.poll(async () => await panel(page)).toBe("Do two");
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await press(page, "ArrowUp");
      await isOn(page, ONE);
      await tabTo(page, DAY);
      await isOn(page, DAY);
      await press(page, "Enter");
      await expect.poll(async () => await panel(page)).toBe("Do day");
      await expect(told(page)).resolves.toStrictEqual([]);
    });
  });

  it("answer the card that Tab got to, and not the one the arrows were on", async () => {
    await visit("", async (page) => {
      await press(page, ...TO_ONE);
      await isOn(page, ONE);
      await tabTo(page, TWO);
      await isOn(page, TWO);
      await press(page, "a");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["approved two"]);
      await tabTo(page, DAY);
      await press(page, "2");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual([
          "approved two",
          'choose day {"chosen":[1]}',
          "send day",
        ]);
      await expect(panel(page)).resolves.toBeNull();
    });
  });

  it.each(["", "pg"])(
    "start the to-do that Tab got to, and not the one the arrows were on (%s)",
    async (search) => {
      await visit(search, async (page) => {
        await press(page, "ArrowDown");
        await isOn(page, "t:buy");
        await tabTo(page, "t:water");
        await isOn(page, "t:water");
        await press(page, "s");
        await expect
          .poll(async () => await told(page))
          .toStrictEqual(["start water"]);
      });
    }
  );

  it.each(["", "pg"])(
    "held down, write nothing in the field they go to (%s)",
    async (search) => {
      for (const key of ["n", "/"]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one page after the other
        await visit(search, async (page) => {
          const written = async (): Promise<string | undefined> =>
            await page.evaluate(() =>
              document.activeElement instanceof HTMLInputElement
                ? document.activeElement.value
                : undefined
            );
          for (let said = 0; said < 5; said += 1) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
            await page.keyboard.down(key);
          }
          await expect.poll(written).toBe("");
          await page.keyboard.up(key);
          await press(page, key);
          await expect.poll(written).toBe(key);
        });
      }
    }
  );

  it("act on the card around the button the keyboard is on, but for Enter", async () => {
    await visit("", async (page) => {
      await press(page, ...TO_ONE);
      await tabTo(page, TWO);
      // Approve, then Refuse.
      await press(page, "Tab", "Tab");
      await isOn(page, TWO);
      await press(page, "ArrowDown");
      await isOn(page, DAY);
      await press(page, "ArrowUp", "Tab", "Tab", "Enter");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["refused two"]);
      await expect(panel(page)).resolves.toBeNull();
      await tabTo(page, ONE);
      await press(page, "Tab", "Tab", "a");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["refused two", "approved one"]);
      await expect(panel(page)).resolves.toBeNull();
      // The one that cancels a part of the work, where only Enter and Space are its own too.
      await tabTo(page, DUG);
      await press(page, "Tab");
      await expect(
        page.locator(":focus", { hasText: "Cancel request" }).count()
      ).resolves.toBe(1);
      await press(page, "ArrowDown");
      await isOn(page, TWO);
    });
  });

  it("go on with the arrows from the card that has the keyboard", async () => {
    await visit("", async (page) => {
      await press(page, "ArrowDown");
      await tabTo(page, TWO);
      await press(page, "ArrowDown");
      await isOn(page, DAY);
      await press(page, "ArrowLeft");
      await isOn(page, DUG);
      await press(page, "ArrowRight", "ArrowRight");
      await isOn(page, SOWN);
      // A click also takes the keyboard to the card.
      await page.locator(`[data-card="${TWO}"] .bd-c-title`).click();
      await press(page, "Escape", "ArrowUp");
      await isOn(page, ONE);
      await expect(told(page)).resolves.toStrictEqual([]);
    });
  });

  it("answer nothing with the keyboard elsewhere, and the arrows go back to where they were", async () => {
    await visit("", async (page) => {
      await press(page, ...TO_ONE);
      await isOn(page, ONE);
      // On nothing, after a click beside the cards.
      await page.locator("h1").click();
      await isNowhere(page);
      await doNothing(page);
      await press(page, "ArrowDown");
      await isOn(page, TWO);
      await tabTo(page, "t:water");
      await page.locator("h1").click();
      await isNowhere(page);
      await doNothing(page);
      // On a button of the page.
      await page.locator(".bd-help-btn").focus();
      await isNowhere(page);
      const before = await told(page);
      await press(page, "a", "s", "1");
      await settle(page);
      await expect(told(page)).resolves.toStrictEqual(before);
      // In a field.
      await press(page, "/", "a", "1", "s");
      await isNowhere(page);
      await expect(told(page)).resolves.toStrictEqual([]);
      await expect(page.locator(".bd-field input").inputValue()).resolves.toBe(
        "a1s"
      );
    });
  });

  it("stay on the card, which stays in its place, when another comes to wait", async () => {
    await visit("", async (page) => {
      const top = async (card: string): Promise<number | undefined> =>
        await page
          .locator(`[data-card="${card}"]`)
          .evaluate((el) => el.getBoundingClientRect().top);
      // What it asks is older than what the others do.
      const comes = async (): Promise<void> => {
        await page.evaluate(() => window.board?.asks("one"));
        await expect.poll(async () => await column(page, ONE)).toBe("you");
        await settle(page);
      };
      const goes = async (): Promise<void> => {
        await page.evaluate(() => window.board?.answered("one"));
        await expect.poll(async () => await column(page, ONE)).toBe("doing");
      };
      await goes();
      await tabTo(page, TWO);
      // The cards slid up as it left.
      await page.waitForTimeout(700);
      const before = await top(TWO);
      await comes();
      await isOn(page, TWO);
      await expect(top(TWO)).resolves.toBe(before);
      await press(page, "ArrowDown", "ArrowDown");
      await isOn(page, ONE);
      await goes();
      // The same, with a card open beside the board.
      await tabTo(page, TWO);
      await press(page, "Enter");
      await expect.poll(async () => await panel(page)).toBe("Do two");
      await comes();
      await expect(panel(page)).resolves.toBe("Do two");
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await isOn(page, TWO);
      await expect(top(TWO)).resolves.toBe(before);
      await press(page, "a");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["approved two"]);
    });
  });

  it("start nothing from a routine, which the arrows also go through", async () => {
    await visit("", async (page) => {
      await press(page, "ArrowDown", "ArrowDown", "ArrowDown");
      await isOn(page, "r:seeds");
      await doNothing(page);
      await isOn(page, "r:seeds");
      await press(page, "ArrowUp");
      await isOn(page, "t:water");
      // Tab still leaves it out: there is nothing to do there.
      await press(page, "Tab", "Tab");
      await isOn(page, DUG);
      await expect(told(page)).resolves.toStrictEqual([]);
    });
  });

  it("go with the card to another column, and to no other once it is gone", async () => {
    await visit("", async (page) => {
      await press(page, ...TO_ONE, "a");
      await expect.poll(async () => await column(page, ONE)).toBe("doing");
      await isOn(page, ONE);
      await press(page, "a");
      await settle(page);
      await expect(told(page)).resolves.toStrictEqual(["approved one"]);
      await tabTo(page, TWO);
      // From one of its buttons, answered by someone else.
      await press(page, "Tab");
      await page.evaluate(() => {
        window.board?.answered("two");
      });
      await expect.poll(async () => await column(page, TWO)).toBe("doing");
      await isOn(page, TWO);
      await tabTo(page, "t:buy");
      await page.evaluate(() => {
        window.board?.dropTask("buy");
      });
      await expect
        .poll(async () => await column(page, "t:buy"))
        .toBeUndefined();
      await isNowhere(page);
      await doNothing(page);
      await expect(told(page)).resolves.toStrictEqual(["approved one"]);
    });
  });

  it("are back on the card once it closes, and on none if it isn't on the board", async () => {
    await visit("", async (page) => {
      await tabTo(page, TWO);
      await press(page, "Enter");
      const field = page.locator(".bd-composer textarea");
      await field.click();
      // The open card keeps its mark meanwhile, and no key answers it from there.
      await expect(marked(page)).resolves.toStrictEqual([TWO]);
      await press(page, "Escape");
      await isOn(page, TWO);
      await press(page, "a");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["approved two"]);
      await page.locator(".bd-stuck-row button", { hasText: "See" }).click();
      await expect.poll(async () => await panel(page)).toBe("Do lost");
      await page.locator(".bd-side .bd-by").click();
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await isNowhere(page);
      // It asks for a yes by now, which nobody read.
      await page.evaluate(() => {
        window.board?.asks("lost");
      });
      await expect.poll(async () => await column(page, LOST)).toBe("you");
      await isNowhere(page);
      await doNothing(page);
    });
  });

  it("are on none after what had stopped was opened, tried again and closed", async () => {
    await visit("", async (page) => {
      await tabTo(page, TWO);
      await page.locator(".bd-stuck-row button", { hasText: "See" }).click();
      await expect.poll(async () => await panel(page)).toBe("Do lost");
      await page.locator(".bd-side button", { hasText: "Try again" }).click();
      // It is a card of the board from now on, where the keyboard never was.
      await expect.poll(async () => await column(page, LOST)).toBe("doing");
      await expect(marked(page)).resolves.toStrictEqual([]);
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await isNowhere(page);
      await page.evaluate(() => {
        window.board?.asks("lost");
      });
      await expect.poll(async () => await column(page, LOST)).toBe("you");
      await isNowhere(page);
      await doNothing(page);
      await expect(told(page)).resolves.toStrictEqual(["again lost"]);
    });
  });

  it.each(["", "pg"])(
    "are on none after a click beside the cards closed a to-do and saved it (%s)",
    async (search) => {
      await visit(search, async (page) => {
        await tabTo(page, "t:water");
        await press(page, "Enter");
        await page.locator(".bd-side .title-in").fill("Water it all");
        await page.locator(".bd-wrap").click({ position: { x: 400, y: 600 } });
        await expect.poll(async () => await panel(page)).toBeNull();
        await expect(told(page)).resolves.toStrictEqual(["save Water it all"]);
        await isNowhere(page);
        await doNothing(page);
        await press(page, "ArrowUp");
        await isOn(page, "t:buy");
      });
    }
  );

  it("open another card with one open, and nothing from a routine", async () => {
    await visit("", async (page) => {
      await tabTo(page, TWO);
      await press(page, "Enter");
      await expect.poll(async () => await panel(page)).toBe("Do two");
      const field = page.locator(".bd-composer textarea");
      await field.fill("Not yet");
      await page.locator('[data-card="r:seeds"] .bd-c-title').click();
      await press(page, "Enter", "a", "s");
      await settle(page);
      await expect(panel(page)).resolves.toBe("Do two");
      await expect(field.inputValue()).resolves.toBe("Not yet");
      await tabTo(page, DAY);
      await press(page, "1", "Enter");
      await expect.poll(async () => await panel(page)).toBe("Do day");
      await press(page, "Escape");
      await isOn(page, DAY);
      await expect(told(page)).resolves.toStrictEqual([]);
    });
  });

  it("are back on the to-do that stayed open, and not on the card that didn't open", async () => {
    await visit("", async (page) => {
      await tabTo(page, "t:water");
      await press(page, "Enter");
      const title = page.locator(".bd-side .title-in");
      await title.fill("Water it all");
      await page.evaluate(() => {
        window.board?.refuse("Not now");
      });
      await page.locator(`[data-card="${TWO}"] .bd-c-title`).click();
      await settle(page);
      await expect(panel(page)).resolves.toBe("To do: water");
      await title.click();
      await page.evaluate(() => {
        window.board?.refuse();
      });
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await isOn(page, "t:water");
      await press(page, "a");
      await settle(page);
      await expect(told(page)).resolves.toStrictEqual(["save Water it all"]);
    });
  });

  it("stay on the card while the button they were on is off", async () => {
    await visit("", async (page) => {
      await tabTo(page, DUG);
      await press(page, "Tab", "Enter");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["cancel part"]);
      await settle(page);
      await isOn(page, DUG);
      await press(page, "ArrowRight");
      await isOn(page, ONE);
    });
  });

  it("are back on the to-do whose start was refused", async () => {
    await visit("pg", async (page) => {
      await page.evaluate(() => {
        window.board?.refuse("Not now");
      });
      await press(page, "ArrowDown");
      await tabTo(page, "t:water");
      await press(page, "Tab", "Enter");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["start water"]);
      // On again once the refusal is back. Until then, S asks for nothing.
      await startIs(page, "on");
      await isOn(page, "t:water");
      await press(page, "s");
      await expect
        .poll(async () => await told(page))
        .toStrictEqual(["start water", "start water"]);
    });
  });

  describe("a press on a card", () => {
    it.each([
      {
        card: "t:water",
        change: (): void => window.board?.move("water", 0),
        opens: "To do: water",
        search: "pg",
        under: "t:buy",
        what: "a to-do trades places with the one before it",
      },
      {
        card: "t:water",
        change: (): void => window.board?.dropTask("buy"),
        opens: "To do: water",
        search: "pg",
        under: "r:seeds",
        what: "a routine comes over it",
      },
      {
        card: TWO,
        change: (): void => window.board?.answered("one"),
        opens: "Do two",
        search: "",
        under: DAY,
        what: "the request before it leaves",
      },
      {
        card: ONE,
        change: (): void => window.board?.answered("one"),
        opens: "Do one",
        search: "",
        under: TWO,
        what: "it goes to another column",
      },
    ])(
      "opens that card when $what before the button is up",
      async ({ card, change, opens, search, under }) => {
        await visit(search, async (page) => {
          const spot = await pressOn(page, card);
          await page.evaluate(change);
          await isUnder(page, spot, under);
          await page.mouse.up();
          await expect.poll(async () => await panel(page)).toBe(opens);
          await expect(told(page)).resolves.toStrictEqual([]);
          // The keyboard is back on the card that was pressed.
          await press(page, "Escape");
          await expect.poll(async () => await panel(page)).toBeNull();
          await isOn(page, card);
        });
      }
    );

    it("opens that card with a finger too, and not the one that came", async () => {
      await visit(
        "pg",
        async (page) => {
          const spot = await middleOf(page, "t:water");
          const lift = await touchOn(page, spot);
          await page.evaluate(() => {
            window.board?.move("water", 0);
          });
          await isUnder(page, spot, "t:buy");
          await lift();
          await expect.poll(async () => await panel(page)).toBe("To do: water");
        },
        PHONE
      );
    });

    it.each([0, 7])(
      "answers nothing with a finger on a button when another card's came, %i pixels off",
      async (tremble) => {
        await visit(
          "",
          async (page) => {
            const spot = await middleOf(page, ONE, ".bd-btn.go");
            const lift = await touchOn(page, spot);
            await page.evaluate(() => {
              window.board?.answered("one");
            });
            await isUnder(page, spot, TWO);
            await lift(tremble);
            await settle(page);
            await expect(told(page)).resolves.toStrictEqual([]);
            await expect(panel(page)).resolves.toBeNull();
          },
          PHONE
        );
      }
    );

    it("opens none when the card is gone before the button is up", async () => {
      await visit("pg", async (page) => {
        const spot = await pressOn(page, "t:water");
        await page.evaluate(() => {
          window.board?.dropTask("water");
        });
        await isUnder(page, spot, "r:seeds");
        await page.mouse.up();
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("opens none when the pointer leaves the card before the button is up", async () => {
      await visit("", async (page) => {
        await pressOn(page, TWO);
        const day = await middleOf(page, DAY);
        await page.mouse.move(day.x, day.y);
        await isUnder(page, day, DAY);
        await page.mouse.up();
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("answers nothing for a button that slid away before it is up", async () => {
      await visit("", async (page) => {
        const spot = await pressOn(page, TWO, ".bd-btn.go");
        await page.evaluate(() => {
          window.board?.answered("one");
        });
        await isUnder(page, spot, DAY);
        await page.mouse.up();
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual([]);
        await expect(panel(page)).resolves.toBeNull();
      });
    });
  });

  describe("the button that starts a to-do", () => {
    it.each(STARTS)("only starts it, with $how", async ({ go }) => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await go(page);
        await startIs(page, "off");
        await expect(panel(page)).resolves.toBeNull();
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await saysWhy(page);
        await startIs(page, "on");
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await expect(panel(page)).resolves.toBeNull();
        await isOn(page, "t:water");
      });
    });

    it.each(STARTS)("only asks who does it, with $how", async ({ go }) => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await go(page);
        await page.locator(".bd-pop").getByText("Who does it?").waitFor();
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
        await expect(told(page)).resolves.toStrictEqual([]);
      });
    });

    it("starts once with a double click, also on its letter while it is off", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await page.locator(`${WATER} .bd-go kbd`).dblclick();
        await startIs(page, "off");
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await startIs(page, "on");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("still asks who does it after a double click", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        // As fast as a person: the question is on the screen by the second press.
        await page.locator(`${WATER} .bd-go`).dblclick({ delay: 60 });
        await settle(page);
        await expect(page.locator(".bd-pop").count()).resolves.toBe(1);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("leaves the rest of the card to open the to-do", async () => {
      await visit("pg", async (page) => {
        for (const part of [".bd-c-title", ".bd-c-top", ".bd-c-foot"]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one part after the other
          await page.locator(`${WATER} ${part}`).click();
          // oxlint-disable-next-line eslint/no-await-in-loop -- one part after the other
          await expect.poll(async () => await panel(page)).toBe("To do: water");
          // oxlint-disable-next-line eslint/no-await-in-loop -- one part after the other
          await press(page, "Escape");
          // oxlint-disable-next-line eslint/no-await-in-loop -- one part after the other
          await expect.poll(async () => await panel(page)).toBeNull();
        }
        await expect(told(page)).resolves.toStrictEqual([]);
      });
    });

    it("leaves open the to-do that was open", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now");
        });
        await page.locator('[data-card="t:buy"] .bd-c-title').click();
        await expect.poll(async () => await panel(page)).toBe("To do: buy");
        await page.locator(`${WATER} .bd-go`).click();
        await saysWhy(page);
        await expect(panel(page)).resolves.toBe("To do: buy");
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await press(page, "Escape");
        await expect.poll(async () => await panel(page)).toBeNull();
        // The keyboard is on what was pressed last, and so is the mark.
        await isOn(page, "t:water");
      });
    });

    it.each(["Enter", "Space"])(
      "tries again with %s once the start was refused",
      async (key) => {
        await visit("pg", async (page) => {
          await page.evaluate(() => {
            window.board?.refuse("Not now");
          });
          await tabTo(page, "t:water");
          await press(page, "Tab", key);
          await saysWhy(page);
          await startIs(page, "on");
          await isOnStart(page);
          await page.evaluate(() => {
            window.board?.refuse();
          });
          await press(page, key);
          await expect
            .poll(async () => await page.evaluate(() => window.board?.view()))
            .toBe("conversation");
          await expect(told(page)).resolves.toStrictEqual([
            "start water",
            "start water",
          ]);
        });
      }
    );

    it("does nothing more while the answer is on the way", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await tabTo(page, "t:water");
        await press(page, "Tab", "Enter");
        await startIs(page, "off");
        await press(page, "Enter", "Space", "Enter");
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
        await isOnStart(page);
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await saysWhy(page);
        await startIs(page, "on");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("starts once with Enter held down, also past the refusal", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await tabTo(page, "t:water");
        await press(page, "Tab");
        await page.keyboard.down("Enter");
        await startIs(page, "off");
        await page.keyboard.down("Enter");
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await saysWhy(page);
        await startIs(page, "on");
        await page.keyboard.down("Enter");
        await page.keyboard.down("Enter");
        await settle(page);
        await page.keyboard.up("Enter");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await expect(panel(page)).resolves.toBeNull();
        // Let go, it is a key like any other.
        await press(page, "Enter");
        await expect
          .poll(async () => await told(page))
          .toStrictEqual(["start water", "start water"]);
      });
    });

    it("starts once with Space held down, as it is let go", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now");
        });
        await tabTo(page, "t:water");
        await press(page, "Tab");
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual([]);
        await page.keyboard.up("Space");
        await saysWhy(page);
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        await expect(panel(page)).resolves.toBeNull();
      });
    });

    it("leaves S, the arrows and Esc to its card after a refusal", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now");
        });
        await page.locator('[data-card="t:buy"] .bd-c-title').click();
        await expect.poll(async () => await panel(page)).toBe("To do: buy");
        await tabTo(page, "t:water");
        await press(page, "Tab", "Enter");
        await saysWhy(page);
        await startIs(page, "on");
        await press(page, "Escape");
        await expect.poll(async () => await panel(page)).toBeNull();
        await isOn(page, "t:water");
        await press(page, "s");
        await expect
          .poll(async () => await told(page))
          .toStrictEqual(["start water", "start water"]);
        await startIs(page, "on");
        await press(page, "ArrowUp");
        await isOn(page, "t:buy");
      });
    });

    it("doesn't call back who went to another card meanwhile", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await tabTo(page, "t:water");
        await press(page, "Tab", "Enter");
        await startIs(page, "off");
        await press(page, "ArrowUp");
        await isOn(page, "t:buy");
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await saysWhy(page);
        await startIs(page, "on");
        await settle(page);
        await isOn(page, "t:buy");
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
      });
    });

    it("shows with the keyboard on it, also with another to-do open beside the board", async () => {
      await visit("pg", async (page) => {
        await page.locator('[data-card="t:buy"] .bd-c-title').click();
        await expect.poll(async () => await panel(page)).toBe("To do: buy");
        await pointAway(page);
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
        await tabTo(page, "t:water");
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
        await press(page, "Tab");
        await isOnStart(page);
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN_WITH_LINE);
        // The mark stays on the one that is open.
        await expect(marked(page)).resolves.toStrictEqual(["t:buy"]);
        await press(page, "Tab");
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
        await press(page, "Shift+Tab");
        await isOnStart(page);
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN_WITH_LINE);
      });
    });

    it("goes with the pointer after a click, with another to-do open beside the board", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now");
        });
        await page.locator('[data-card="t:buy"] .bd-c-title').click();
        await expect.poll(async () => await panel(page)).toBe("To do: buy");
        await page.locator(`${WATER} .bd-go`).click();
        await saysWhy(page);
        await startIs(page, "on");
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
        await pointAway(page);
        // The click left the keyboard on it, which nobody is using.
        await isOnStart(page);
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
      });
    });

    it("shows with the pointer or the keyboard on its card, and with none open", async () => {
      await visit("pg", async (page) => {
        await pointAway(page);
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
        await page.locator(`${WATER} .bd-c-title`).hover();
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
        await pointAway(page);
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
        await tabTo(page, "t:water");
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
        await press(page, "Tab");
        await isOnStart(page);
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN_WITH_LINE);
        await press(page, "Tab");
        await expect(startLook(page)).resolves.toStrictEqual(HIDDEN);
      });
    });

    it("shows with its own card open, which has the mark", async () => {
      await visit("pg", async (page) => {
        await page.locator(`${WATER} .bd-c-title`).click();
        await expect.poll(async () => await panel(page)).toBe("To do: water");
        await pointAway(page);
        await expect(marked(page)).resolves.toStrictEqual(["t:water"]);
        await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
      });
    });

    it("always shows on a touch screen", async () => {
      await visit(
        "pg",
        async (page) => {
          await expect(startLook(page)).resolves.toStrictEqual(SHOWN);
        },
        PHONE
      );
    });

    it("leaves the keyboard on no card once the to-do started", async () => {
      await visit("", async (page) => {
        await tabTo(page, "t:water");
        await press(page, "Tab", "Enter");
        await expect
          .poll(async () => await column(page, "t:water"))
          .toBeUndefined();
        await isNowhere(page);
        await doNothing(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
      });
    });
  });

  describe("a start with a to-do open beside the board", () => {
    const WORDS = "Water it all";
    const isWritten = async (page: Page, id: string): Promise<void> => {
      await expect(panel(page)).resolves.toBe(`To do: ${id}`);
      await expect(page.locator(TITLE).inputValue()).resolves.toBe(WORDS);
      await expect(page.evaluate(() => window.board?.view())).resolves.toBe(
        "board"
      );
    };
    describe.each(STARTS_BESIDE)("with $how", ({ go, search }) => {
      it.each([
        { alone: false, open: "water", what: "itself" },
        { alone: false, open: "buy", what: "another" },
        { alone: true, open: "buy", what: "one that nobody can take" },
      ])(
        "keeps the words that could not be saved, starting $what",
        async ({ alone, open }) => {
          await visit(search, async (page) => {
            if (alone) {
              await page.evaluate(() => {
                window.board?.free("water", "gone");
              });
              await page
                .locator(`${WATER} .nm`)
                .getByText("No agent")
                .waitFor();
            }
            await page.evaluate(() => {
              window.board?.refuse("Not now", "saveTask");
            });
            await write(page, open, WORDS);
            await go(page);
            await saysNotSaved(page);
            await isWritten(page, open);
            await startIs(page, "on");
            await expect(told(page)).resolves.toStrictEqual([]);
          });
        }
      );

      it("gives the agent the new words", async () => {
        await visit(search, async (page) => {
          await page.evaluate(() => {
            window.board?.hold("saveTask");
          });
          await write(page, "water", WORDS);
          await go(page);
          await settle(page);
          // Nothing starts before they are saved.
          await expect(told(page)).resolves.toStrictEqual([]);
          await startIs(page, "off");
          await page.evaluate(() => {
            window.board?.letGo();
          });
          await expect
            .poll(async () => await told(page))
            .toStrictEqual([`save ${WORDS}`, "start water"]);
          await expect.poll(async () => await panel(page)).toBeNull();
        });
      });
    });

    it.each([".bd-go", ".bd-c-title"])(
      "says once that the words could not be saved, with a click as slow as a person's on %s",
      async (part) => {
        await visit("pg", async (page) => {
          await page.evaluate(() => {
            window.board?.refuse("Not now", "saveTask");
          });
          await write(page, "buy", WORDS);
          await page.locator(`${WATER} ${part}`).click({ delay: 100 });
          await saysNotSaved(page);
          await isWritten(page, "buy");
          await expect(
            page.evaluate(() => window.board?.said())
          ).resolves.toStrictEqual(["Not now"]);
        });
      }
    );

    it("is none with S, and the words stay", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now", "saveTask");
        });
        await write(page, "buy", WORDS);
        for (const card of ["t:buy", "t:water"]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
          await tabTo(page, card);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one card after the other
          await press(page, "s");
        }
        await settle(page);
        await isWritten(page, "buy");
        await expect(told(page)).resolves.toStrictEqual([]);
      });
    });

    it("leaves the keyboard on Start when the words could not be saved, to try again", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now", "saveTask");
        });
        await write(page, "buy", WORDS);
        await tabTo(page, "t:water");
        await press(page, "Tab", "Enter");
        await saysNotSaved(page);
        await isWritten(page, "buy");
        await startIs(page, "on");
        await isOnStart(page);
        await page.evaluate(() => {
          window.board?.refuse();
        });
        await press(page, "Enter");
        await isInConversation(page);
        await expect(told(page)).resolves.toStrictEqual([
          `save ${WORDS}`,
          "start water",
        ]);
      });
    });

    it("takes no more words in the to-do that is starting, until it is refused", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now");
        });
        await page.locator(`${WATER} .bd-c-title`).click();
        await expect.poll(async () => await panel(page)).toBe("To do: water");
        await page.locator(`${WATER} .bd-go`).click();
        await startIs(page, "off");
        await page.locator(TITLE).click();
        await page.keyboard.type("more");
        await expect(page.locator(TITLE).inputValue()).resolves.toBe(
          "To do: water"
        );
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await saysWhy(page);
        await startIs(page, "on");
        await page.locator(TITLE).fill(WORDS);
        await isWritten(page, "water");
      });
    });

    it("saves what is written in another while the answer is on the way", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
        });
        await page.locator('[data-card="t:buy"] .bd-c-title').click();
        await expect.poll(async () => await panel(page)).toBe("To do: buy");
        await page.locator(`${WATER} .bd-go`).click();
        await startIs(page, "off");
        await page.locator(TITLE).fill(WORDS);
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await isInConversation(page);
        await expect(told(page)).resolves.toStrictEqual([
          "start water",
          `save ${WORDS}`,
        ]);
      });
    });

    it("stays with what is written meanwhile when it could not be saved", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.hold();
          window.board?.refuse("Not now", "saveTask");
        });
        await page.locator(`${WATER} .bd-go`).click();
        await startIs(page, "off");
        // Opened only now, with the start on its way.
        await write(page, "buy", WORDS);
        await page.evaluate(() => {
          window.board?.letGo();
        });
        await expect
          .poll(async () => await column(page, "t:water"))
          .toBeUndefined();
        await expect
          .poll(async () => await page.evaluate(() => window.board?.said()))
          .toContain("Not now");
        await settle(page);
        await isWritten(page, "buy");
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
      });
    });

    it("starts once with Enter held down on the Start of the to-do itself, also past the refusal", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now");
        });
        await onOwnStart(page);
        await page.keyboard.down("Enter");
        await saysWhy(page);
        await startIs(page, "on");
        await page.keyboard.down("Enter");
        await page.keyboard.down("Enter");
        await settle(page);
        await page.keyboard.up("Enter");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(["start water"]);
        // Let go, it is a key like any other.
        await isOnPlace(page, OWN_START);
        await press(page, "Enter");
        await expect
          .poll(async () => await told(page))
          .toStrictEqual(["start water", "start water"]);
      });
    });

    it("has the keyboard on the Start of the to-do itself again after it asked who does it", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await write(page, "water", WORDS);
        await page.locator(OWN_START).press("Enter");
        await isOnAnswer(page, "Cedar");
        await press(page, "Escape");
        await isAsked(page, "no");
        await isOnPlace(page, OWN_START);
        await expect(panel(page)).resolves.toBe(WORDS);
        await expect(told(page)).resolves.toStrictEqual([`save ${WORDS}`]);
      });
    });

    it("gives who is picked the title as it was last written", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await write(page, "water", WORDS);
        await page.locator(`${WATER} .bd-go`).click();
        await page.locator(".bd-pop").getByText("Who does it?").waitFor();
        await expect.poll(async () => await panel(page)).toBe(WORDS);
        // From now on the board goes on with the title it had.
        await page.evaluate(() => {
          window.board?.hold("tasks");
        });
        await page.locator(TITLE).focus();
        await press(page, "End");
        await page.keyboard.type(", twice");
        await page.locator(".bd-pop button").click();
        await isInConversation(page);
        await expect(told(page)).resolves.toStrictEqual([
          `save ${WORDS}`,
          `save ${WORDS}, twice`,
          `save ${WORDS}, twice`,
          "start water",
        ]);
      });
    });
  });

  describe("the question of who does it", () => {
    const WORDS = "Water it all";

    describe.each(ASKED)("asked with $how", ({ ask, back, again }) => {
      it.each(["Enter", "Space"])(
        "has the keyboard, and %s picks who it is on, once",
        async (key) => {
          await visit("", async (page) => {
            await noOneOn(page);
            await ask(page);
            await isOnAnswer(page, "Cedar");
            await press(page, "ArrowDown");
            await isOnAnswer(page, "Rowan");
            await page.evaluate(() => {
              window.board?.refuse("Not now", "startTask");
            });
            await press(page, key);
            await saysWhy(page);
            await isAsked(page, "no");
            await isKept(page, { ...WATER_AS_IT_IS, agentId: "rowan" });
            await expect(told(page)).resolves.toStrictEqual(PICKED);
            // From there it is tried again, and nobody is asked for this time.
            await isOnPlace(page, back);
            await startIs(page, "on");
            await press(page, again);
            await expect
              .poll(async () => await told(page))
              .toStrictEqual([...PICKED, "start water"]);
            await isAsked(page, "no");
          });
        }
      );

      it("gives the keyboard back with Esc, which closes nothing else", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await ask(page);
          await isOnAnswer(page, "Cedar");
          const open = await panel(page);
          // The card it is about is still the one with the mark.
          await expect(marked(page)).resolves.toStrictEqual(["t:water"]);
          await press(page, "Escape");
          await isAsked(page, "no");
          await isOnPlace(page, back);
          await expect(marked(page)).resolves.toStrictEqual(["t:water"]);
          await expect(panel(page)).resolves.toBe(open);
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });

      it("does nothing on the cards behind it", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await ask(page);
          await isOnAnswer(page, "Cedar");
          const open = await panel(page);
          await press(page, ...BOARD_KEYS);
          await settle(page);
          await isOnAnswer(page, "Cedar");
          await isAsked(page, "yes");
          await expect(panel(page)).resolves.toBe(open);
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });
    });

    it.each(ASKED.filter(({ key }) => key !== "Space"))(
      "picks nobody with the key that asked still held down, $how",
      async ({ key, place }) => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await place(page);
          await page.keyboard.down(key);
          await isOnAnswer(page, "Cedar");
          await page.keyboard.down(key);
          await page.keyboard.down(key);
          await settle(page);
          await page.keyboard.up(key);
          await settle(page);
          await isOnAnswer(page, "Cedar");
          await expect(told(page)).resolves.toStrictEqual([]);
          // Let go, it is a key like any other.
          await press(page, "Enter");
          await isInConversation(page);
          await expect(told(page)).resolves.toStrictEqual(PICKED);
        });
      }
    );

    it("picks nobody with Space held down as it comes, which acts as it is let go", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        await page.locator(OWN_START).press("Enter");
        await isWaiting(page, 1);
        await page.keyboard.down("Space");
        await letGo(page);
        await isOnAnswer(page, "Cedar");
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await page.keyboard.up("Space");
        await settle(page);
        await isOnAnswer(page, "Cedar");
        await expect(told(page)).resolves.toStrictEqual([`save ${WORDS}`]);
        await press(page, "Space");
        await isInConversation(page);
      });
    });

    it("starts once with Enter held down on who is picked, also past the refusal", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await page.evaluate(() => {
          window.board?.refuse("Not now", "startTask");
        });
        await onOwnStart(page);
        await press(page, "Enter");
        await isOnAnswer(page, "Cedar");
        await page.keyboard.down("Enter");
        await saysWhy(page);
        await isOnPlace(page, OWN_START);
        await page.keyboard.down("Enter");
        await page.keyboard.down("Enter");
        await settle(page);
        await page.keyboard.up("Enter");
        await settle(page);
        await expect(told(page)).resolves.toStrictEqual(PICKED);
      });
    });

    it("goes through who can do it with the arrows, Home and End", async () => {
      await visit("", async (page) => {
        await noOneOn(page);
        await onCard(page);
        await press(page, "s");
        await isOnAnswer(page, "Cedar");
        for (const [key, name] of [
          ["ArrowUp", "Rowan"],
          ["ArrowDown", "Cedar"],
          ["End", "Rowan"],
          ["Home", "Cedar"],
        ] as const) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one key after the other
          await press(page, key);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one key after the other
          await isOnAnswer(page, name);
        }
        await expect(told(page)).resolves.toStrictEqual([]);
        // What a screen reader is told it is.
        await expect(
          page
            .getByRole("menu", { name: "Who does it?" })
            .getByRole("menuitem")
            .allTextContents()
        ).resolves.toStrictEqual([
          expect.stringContaining("Cedar"),
          expect.stringContaining("Rowan"),
        ]);
      });
    });

    it("shows who the keyboard is on, with more of them than the window has room for", async () => {
      await visit("", async (page) => {
        await page.setViewportSize({ height: 110, width: 1400 });
        await noOneOn(page);
        await onCard(page);
        await press(page, "s");
        await isOnAnswer(page, "Cedar");
        await press(page, "End");
        await isOnAnswer(page, "Rowan");
        const box = await page
          .locator(".bd-pop button", { hasText: "Rowan" })
          .boundingBox();
        expect(box?.y).toBeGreaterThanOrEqual(0);
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(110);
      });
    });

    it("closes with Tab, which goes on from the card", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await onCard(page);
        await press(page, "s");
        await isOnAnswer(page, "Cedar");
        await press(page, "Tab");
        await isAsked(page, "no");
        await isOnStart(page);
        await expect(told(page)).resolves.toStrictEqual([]);
      });
    });

    it("leaves the keyboard where the person went while the words were being saved", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        await page.locator(OWN_START).press("Enter");
        await isWaiting(page, 1);
        await page.locator(NOTES).focus();
        await letGo(page);
        await isAsked(page, "yes");
        await settle(page);
        await isOnPlace(page, NOTES);
        await expect(told(page)).resolves.toStrictEqual([`save ${WORDS}`]);
      });
    });

    it("leaves the keyboard on no card when its own is gone from the board", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await onCard(page);
        await press(page, "s");
        await isOnAnswer(page, "Cedar");
        await page.evaluate(() => {
          window.board?.dropTask("water");
        });
        await page.locator(WATER).waitFor({ state: "detached" });
        await press(page, "Escape");
        await isAsked(page, "no");
        await settle(page);
        await isNowhere(page);
        await doNothing(page);
        await expect(told(page)).resolves.toStrictEqual([]);
      });
    });

    it.each([
      { open: null, with: "none open" },
      { open: "To do: buy", with: "another open beside the board" },
    ])(
      "goes with the card to the lane of who was picked, once refused, with $with",
      async ({ open }) => {
        await visit("", async (page) => {
          await noOneOn(page);
          await page.getByRole("button", { name: "By agent" }).click();
          if (open !== null) {
            await page.locator(`${BUY} .bd-c-title`).click();
          }
          await expect.poll(async () => await panel(page)).toBe(open);
          await tabTo(page, "t:water");
          await press(page, "Tab", "Enter");
          await isOnAnswer(page, "Cedar");
          await page.evaluate(() => {
            window.board?.refuse("Not now", "startTask");
          });
          await press(page, "Enter");
          await saysWhy(page);
          await startIs(page, "on");
          await isOnPlace(page, WATER);
          await expect(panel(page)).resolves.toBe(open);
          await expect(told(page)).resolves.toStrictEqual(PICKED);
        });
      }
    );

    describe("asked with the mouse", () => {
      it("closes when Tab moves from Start to another card", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await page.locator(`${WATER} .bd-go`).click();
          await isAsked(page, "yes");
          await isOnStart(page);
          await press(page, "Tab");
          await isAsked(page, "no");
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });

      it("leaves the keyboard on Start, and is gone with Esc", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await page.locator(`${WATER} .bd-go`).click();
          await isAsked(page, "yes");
          await settle(page);
          await isOnStart(page);
          await press(page, "Escape");
          await isAsked(page, "no");
          await isOnStart(page);
          await isOn(page, "t:water");
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });

      it("leaves the keyboard on the card once who is picked is refused, to try again", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await page.evaluate(() => {
            window.board?.refuse("Not now", "startTask");
          });
          await page.locator(`${WATER} .bd-go`).click();
          await page.locator(".bd-pop button", { hasText: "Cedar" }).click();
          await saysWhy(page);
          await startIs(page, "on");
          await isOn(page, "t:water");
          await press(page, "s");
          await expect
            .poll(async () => await told(page))
            .toStrictEqual([...PICKED, "start water"]);
        });
      });

      it("has the keyboard once Enter asks again on Start", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await page.locator(`${WATER} .bd-go`).click();
          await isAsked(page, "yes");
          await page.keyboard.down("Enter");
          await isOnAnswer(page, "Cedar");
          await page.keyboard.down("Enter");
          await settle(page);
          await page.keyboard.up("Enter");
          await isOnAnswer(page, "Cedar");
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });

      it.each([
        {
          ask: async (page: Page): Promise<void> => {
            await page.locator(`${WATER} .bd-go`).click();
          },
          how: "a click",
          keys: BOARD_KEYS,
        },
        {
          ask: dragToDoing,
          how: "a drag to Doing",
          keys: ["Enter", "Space", ...BOARD_KEYS],
        },
      ])(
        "does nothing on the cards behind it, with $how",
        async ({ ask, keys }) => {
          await visit("pg", async (page) => {
            await noOneOn(page);
            await ask(page);
            await isAsked(page, "yes");
            await isOn(page, "t:water");
            await press(page, ...keys);
            await settle(page);
            await isAsked(page, "yes");
            await isOn(page, "t:water");
            await expect(panel(page)).resolves.toBeNull();
            await expect(told(page)).resolves.toStrictEqual([]);
          });
        }
      );

      it("leaves the keyboard on the title with a drag of a finger", async () => {
        await visit(
          "pg",
          async (page) => {
            await noOneOn(page);
            await page.locator(`${WATER} .bd-c-title`).click();
            await expect
              .poll(async () => await panel(page))
              .toBe("To do: water");
            await page.locator(TITLE).focus();
            await dragTo(page, '[data-col="doing"]', { by: "finger" });
            await isAsked(page, "yes");
            await settle(page);
            await isOnPlace(page, TITLE);
          },
          { ...COMPUTER, hasTouch: true }
        );
      });
    });
  });

  describe("a to-do let go after a drag", () => {
    const WAS = "To do: water";
    const WORDS = "Water it all";
    const AS_IT_WAS = { agentId: "", position: 1, title: WAS };

    describe.each(DROPS)("$where", ({ becomes, order, to }) => {
      describe.each(["pg", ""])("(%s)", (search) => {
        it("keeps the title just written in it, before the board hears of it", async () => {
          await visit(search, async (page) => {
            await noOneOn(page);
            await write(page, "water", WORDS);
            await hold(page, "tasks");
            await dragTo(page, to);
            await isKept(page, { ...becomes, title: WORDS });
            await settle(page);
            await expect(told(page)).resolves.toStrictEqual([
              `save ${WORDS}`,
              `save ${WORDS}`,
            ]);
            await letGo(page);
            await settle(page);
            await isKept(page, { ...becomes, title: WORDS });
            await isCalled(page, WORDS);
            await expect(inOrder(page)).resolves.toStrictEqual(order);
            await expect(page.locator(TITLE).inputValue()).resolves.toBe(WORDS);
          });
        });

        it("changes nothing when the title just written in it could not be saved", async () => {
          await visit(search, async (page) => {
            await noOneOn(page);
            await hold(page, "saveTask");
            await write(page, "water", WORDS);
            await dragTo(page, to);
            // Only the title is refused: nothing else may be asked for.
            await page.evaluate(() => {
              window.board?.refuse("Not now", "saveTask");
              window.board?.letOneGo();
            });
            await saysNotSaved(page);
            await isWaiting(page, 0);
            await expect(notices(page)).resolves.toStrictEqual(["Not now"]);
            await expect(kept(page)).resolves.toStrictEqual(AS_IT_WAS);
            await expect(panel(page)).resolves.toBe(WAS);
            await expect(page.locator(TITLE).inputValue()).resolves.toBe(WORDS);
            await expect(inOrder(page)).resolves.toStrictEqual([
              "t:buy",
              "t:water",
            ]);
            // Once they can be, the next drag takes them along.
            await page.evaluate(() => {
              window.board?.refuse();
              window.board?.letGo();
            });
            await dragTo(page, to);
            await isKept(page, { ...becomes, title: WORDS });
          });
        });

        it("is saved once, with none open", async () => {
          await visit(search, async (page) => {
            await noOneOn(page);
            await dragTo(page, to);
            await isKept(page, { ...becomes, title: WAS });
            await settle(page);
            await expect(told(page)).resolves.toStrictEqual([`save ${WAS}`]);
            await expect(inOrder(page)).resolves.toStrictEqual(order);
          });
        });
      });

      it("is saved once, open with nothing new in it", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await write(page, "water", WAS);
          await dragTo(page, to);
          await isKept(page, { ...becomes, title: WAS });
          await settle(page);
          await expect(told(page)).resolves.toStrictEqual([`save ${WAS}`]);
        });
      });

      it("waits for the title on its way, in the place it was let go", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await hold(page, "saveTask");
          await write(page, "water", WORDS);
          await dragTo(page, to);
          await settle(page);
          await expect(
            page.evaluate(() => window.board?.waits())
          ).resolves.toBe(1);
          await expect(inOrder(page)).resolves.toStrictEqual(order);
          // The list comes back with the title, while what the drag changed is still on its way.
          await page.evaluate(() => {
            window.board?.letGo();
            window.board?.hold("saveTask");
          });
          await isCalled(page, WORDS);
          await settle(page);
          await isKept(page, { ...AS_IT_WAS, title: WORDS });
          await expect(inOrder(page)).resolves.toStrictEqual(order);
          await letGo(page);
          await isKept(page, { ...becomes, title: WORDS });
          await settle(page);
          await expect(inOrder(page)).resolves.toStrictEqual(order);
        });
      });

      it("does not wait for what is written in another", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await hold(page, "saveTask");
          await write(page, "buy", WORDS);
          await dragTo(page, to);
          await expect
            .poll(async () => await page.evaluate(() => window.board?.waits()))
            .toBe(2);
          await letGo(page);
          await isKept(page, { ...becomes, title: WAS });
          await expect(told(page)).resolves.toStrictEqual([
            `save ${WORDS}`,
            `save ${WAS}`,
          ]);
        });
      });

      it.each([
        {
          how: "closed",
          leave: async (page: Page): Promise<void> => {
            await page.keyboard.press("Escape");
          },
          next: null,
        },
        {
          how: "left for another",
          leave: async (page: Page): Promise<void> => {
            await page.locator(`${BUY} .bd-c-title`).click();
          },
          next: "To do: buy",
        },
      ])(
        "keeps the title of the one just $how, before the board hears of it",
        async ({ leave, next }) => {
          await visit("pg", async (page) => {
            await noOneOn(page);
            await write(page, "water", WORDS);
            await hold(page, "tasks");
            await leave(page);
            await expect.poll(async () => await panel(page)).toBe(next);
            await dragTo(page, to);
            await isKept(page, { ...becomes, title: WORDS });
            await settle(page);
            await expect(told(page)).resolves.toStrictEqual([
              `save ${WORDS}`,
              `save ${WORDS}`,
            ]);
          });
        }
      );

      it.each([true, false])(
        "keeps the newer title it got on another device (open: %s)",
        async (open) => {
          await visit("pg", async (page) => {
            await noOneOn(page);
            await write(page, "water", WORDS);
            await (open
              ? page.locator(".bd-side textarea").focus()
              : page.keyboard.press("Escape"));
            await expect
              .poll(async () => await told(page))
              .toStrictEqual([`save ${WORDS}`]);
            await isCalled(page, WORDS);
            await page.evaluate(() => {
              window.board?.rename("water", "From the phone");
            });
            await isCalled(page, "From the phone");
            await dragTo(page, to);
            await isKept(page, { ...becomes, title: "From the phone" });
            await settle(page);
            await isKept(page, { ...becomes, title: "From the phone" });
          });
        }
      );

      it("says why, once, when someone deleted it meanwhile", async () => {
        await visit("pg", async (page) => {
          await noOneOn(page);
          await hold(page, "saveTask");
          await write(page, "water", WORDS);
          await dragTo(page, to);
          await page.evaluate(() => {
            window.board?.dropTask("water");
          });
          await page.locator(WATER).waitFor({ state: "detached" });
          await letGo(page);
          await expect
            .poll(async () => await notices(page))
            .toStrictEqual(["There is no such to-do"]);
          await settle(page);
          await expect(notices(page)).resolves.toStrictEqual([
            "There is no such to-do",
          ]);
          await expect(told(page)).resolves.toStrictEqual([]);
          await expect(inOrder(page)).resolves.toStrictEqual(["t:buy"]);
        });
      });
    });

    it("keeps the title just written in it with a finger, which leaves the keyboard there", async () => {
      await visit(
        "pg",
        async (page) => {
          await write(page, "water", WORDS);
          await dragTo(page, BUY, { by: "finger" });
          await isKept(page, { agentId: "cedar", position: -1, title: WORDS });
          await settle(page);
          await expect(told(page)).resolves.toStrictEqual([
            `save ${WORDS}`,
            `save ${WORDS}`,
          ]);
        },
        { ...COMPUTER, hasTouch: true }
      );
    });

    it("ends where it was let go last, with all that was written in it", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", "Water");
        await dragTo(page, BUY);
        await expect(inOrder(page)).resolves.toStrictEqual([
          "t:water",
          "t:buy",
        ]);
        await page.locator(TITLE).fill(WORDS);
        await dragTo(page, CEDAR);
        await dragTo(page, '[data-card="r:seeds"]');
        await settle(page);
        await isWaiting(page, 1);
        await letOneGo(page);
        // The last title goes, and then each drop, one at a time.
        for (let left = 4; left > 0; left -= 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
          await isWaiting(page, 1);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
          await letOneGo(page);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
          await expect(inOrder(page)).resolves.toStrictEqual([
            "t:buy",
            "t:water",
          ]);
        }
        await isKept(page, { agentId: "cedar", position: 1, title: WORDS });
        await expect(told(page)).resolves.toStrictEqual([
          "save Water",
          ...Array.from({ length: 4 }, () => `save ${WORDS}`),
        ]);
      });
    });

    it("starts once the agent it was let go on is saved", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        await dragTo(page, CEDAR);
        await dragToDoing(page);
        await letOneGo(page);
        await isWaiting(page, 1);
        await expect(told(page)).resolves.toStrictEqual([`save ${WORDS}`]);
        await letGo(page);
        await isInConversation(page);
        await expect(told(page)).resolves.toStrictEqual([
          `save ${WORDS}`,
          `save ${WORDS}`,
          "start water",
        ]);
      });
    });

    it("does not start when the agent it was let go on could not be saved, also moved after that", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await dragTo(page, CEDAR);
        await dragTo(page, BUY);
        await dragToDoing(page);
        await startIs(page, "off");
        await page.evaluate(() => {
          window.board?.refuse("Not now", "saveTask");
          window.board?.letOneGo();
          window.board?.refuse();
        });
        await saysNotSaved(page);
        await letGo(page);
        await isKept(page, { ...AS_IT_WAS, position: -1 });
        await startIs(page, "on");
        await expect(told(page)).resolves.toStrictEqual([`save ${WAS}`]);
        await expect(page.locator(".bd-pop").count()).resolves.toBe(0);
      });
    });

    it("keeps the title just written in it when the one open before was deleted with its own on the way", async () => {
      await visit("pg", async (page) => {
        await hold(page, "saveTask");
        await write(page, "buy", "Buy it all");
        await dragTo(page, CEDAR, { card: "t:buy" });
        await page.evaluate(() => {
          window.board?.dropTask("buy");
        });
        await page.locator(BUY).waitFor({ state: "detached" });
        await write(page, "water", WORDS);
        await dragTo(page, CEDAR);
        await isWaiting(page, 2);
        await letGo(page);
        await expect
          .poll(async () => await told(page))
          .toStrictEqual([`save ${WORDS}`, `save ${WORDS}`]);
        await settle(page);
        await isKept(page, { agentId: "cedar", position: 1, title: WORDS });
      });
    });

    it("stays there while the places before are answered", async () => {
      await visit("pg", async (page) => {
        const top = ["t:water", "t:buy"];
        await hold(page, "saveTask");
        await dragTo(page, BUY);
        await dragTo(page, '[data-card="r:seeds"]');
        await dragTo(page, BUY);
        await expect(inOrder(page)).resolves.toStrictEqual(top);
        await letOneGo(page);
        await isKept(page, { agentId: "cedar", position: -1, title: WAS });
        await expect(inOrder(page)).resolves.toStrictEqual(top);
        await isWaiting(page, 1);
        await letOneGo(page);
        await isKept(page, { agentId: "cedar", position: 1, title: WAS });
        await expect(inOrder(page)).resolves.toStrictEqual(top);
        await letGo(page);
        await isKept(page, { agentId: "cedar", position: -1, title: WAS });
        await settle(page);
        await expect(inOrder(page)).resolves.toStrictEqual(top);
      });
    });

    it("keeps the title just written in it, closed before all of it is saved", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        await dragTo(page, BUY);
        await dragTo(page, CEDAR);
        await page.keyboard.press("Escape");
        await letOneGo(page);
        await expect.poll(async () => await panel(page)).toBeNull();
        await isWaiting(page, 1);
        await letGo(page);
        await isKept(page, { agentId: "cedar", position: -1, title: WORDS });
        await expect(told(page)).resolves.toStrictEqual(
          Array.from({ length: 3 }, () => `save ${WORDS}`)
        );
      });
    });

    it("goes to who is picked in it after that", async () => {
      await visit("", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        await dragTo(page, CEDAR);
        await page
          .locator(".bd-side .bd-pick")
          .getByRole("button", { exact: true, name: "Rowan" })
          .click();
        await settle(page);
        await isWaiting(page, 1);
        await letOneGo(page);
        await isWaiting(page, 1);
        await letGo(page);
        await isKept(page, { agentId: "rowan", position: 1, title: WORDS });
        await expect(told(page)).resolves.toStrictEqual(
          Array.from({ length: 3 }, () => `save ${WORDS}`)
        );
      });
    });

    describe.each(PICKS)(
      "with $what picked in it next",
      ({ agentId, pick }) => {
        it("takes the title just written in it", async () => {
          await visit("pg", async (page) => {
            await noOneOn(page, "gone");
            await hold(page, "saveTask");
            await write(page, "water", WORDS);
            await dragTo(page, BUY);
            await pick(page);
            await letOneGo(page);
            await isWaiting(page, 1);
            await letGo(page);
            await isKept(page, { agentId, position: -1, title: WORDS });
            await expect
              .poll(async () => await told(page))
              .toStrictEqual(Array.from({ length: 3 }, () => `save ${WORDS}`));
          });
        });

        it("takes the newer title it got on another device", async () => {
          await visit("pg", async (page) => {
            await noOneOn(page, "gone");
            await write(page, "water", WAS);
            await hold(page, "saveTask");
            await page.evaluate(() => {
              window.board?.rename("water", "From the phone");
            });
            await isCalled(page, "From the phone");
            await dragTo(page, BUY);
            await pick(page);
            await settle(page);
            await isWaiting(page, 1);
            await letGo(page);
            await expect
              .poll(async () => await told(page))
              .toStrictEqual(["save From the phone", "save From the phone"]);
            await isKept(page, {
              agentId,
              position: -1,
              title: "From the phone",
            });
          });
        });
      }
    );

    it("keeps the title written in it while its new place is on its way", async () => {
      await visit("pg", async (page) => {
        await noOneOn(page);
        await hold(page, "saveTask");
        await dragTo(page, BUY);
        await write(page, "water", WORDS);
        await page.keyboard.press("Escape");
        await settle(page);
        await isWaiting(page, 1);
        await letOneGo(page);
        await isWaiting(page, 1);
        await letGo(page);
        await isKept(page, { agentId: "", position: -1, title: WORDS });
        await expect(told(page)).resolves.toStrictEqual([
          `save ${WAS}`,
          `save ${WORDS}`,
        ]);
      });
    });

    it("lets nothing be picked in it while it starts", async () => {
      await visit("pg", async (page) => {
        const open = page.locator(
          ["button", "select", "input"]
            .map((field) => `.bd-side :is(label, .bd-who) ${field}:enabled`)
            .join(", ")
        );
        await hold(page, "saveTask");
        await write(page, "water", WORDS);
        // Who does it, where and when.
        await expect(open.count()).resolves.toBe(3);
        await dragToDoing(page);
        await startIs(page, "off");
        await expect(open.count()).resolves.toBe(0);
        await letGo(page);
        await isInConversation(page);
      });
    });

    it("goes back when its new place could not be saved, and says why once", async () => {
      await visit("pg", async (page) => {
        await page.evaluate(() => {
          window.board?.refuse("Not now", "saveTask");
        });
        await dragTo(page, BUY);
        await saysNotSaved(page);
        await expect(notices(page)).resolves.toStrictEqual(["Not now"]);
        await expect(inOrder(page)).resolves.toStrictEqual([
          "t:buy",
          "t:water",
        ]);
      });
    });
  });

  describe("the open to-do, when it changes on another device", () => {
    describe.each(["pg", ""])("(%s)", (search) => {
      it("shows its new title and details, and saves nothing", async () => {
        await visit(search, async (page) => {
          await openWater(page);
          await rewrite(page, { notes: NEWER_NOTES, title: NEWER });
          await saysNow(page, NEWER, NEWER_NOTES);
          await page.locator(TITLE).focus();
          await page.locator(NOTES).focus();
          await press(page, "Escape");
          await expect.poll(async () => await panel(page)).toBeNull();
          await expect(told(page)).resolves.toStrictEqual([]);
        });
      });

      it("keeps what is new in the one of them that is not written here", async () => {
        await visit(search, async (page) => {
          await openWater(page);
          await rewrite(page, { title: NEWER });
          await isCalled(page, NEWER);
          await page.locator(NOTES).fill("Only the garden.");
          await page.locator(TITLE).focus();
          await isSaved(page, NEWER, "Only the garden.");
          await rewrite(page, { notes: NEWER_NOTES });
          await saysNow(page, NEWER, NEWER_NOTES);
          await page.locator(TITLE).fill("Water it all");
          await press(page, "Escape");
          await isSaved(page, "Water it all", NEWER_NOTES);
          await expect(told(page)).resolves.toStrictEqual([
            `save ${NEWER}`,
            "save Water it all",
          ]);
        });
      });

      it("leaves what is being written in it, with the caret where it was", async () => {
        await visit(search, async (page) => {
          await openWater(page);
          await page.locator(TITLE).focus();
          await press(page, "Home");
          await page.keyboard.type("Not ");
          await rewrite(page, { notes: NEWER_NOTES, title: NEWER });
          await isCalled(page, NEWER);
          await saysNow(page, "Not To do: water", NEWER_NOTES);
          await expect(caret(page)).resolves.toStrictEqual([4, 4]);
          await page.keyboard.type("now: ");
          await press(page, "Escape");
          await isSaved(page, "Not now: To do: water", NEWER_NOTES);
        });
      });
    });

    describe.each([
      { field: "title", place: TITLE, to: NEWER },
      {
        field: "details",
        place: NOTES,
        to: NEWER_NOTES,
      },
    ])("under the caret, in its $field", ({ place, to }) => {
      it.each([
        {
          after: [3, 3],
          keys: ["Home", "ArrowRight", "ArrowRight", "ArrowRight"],
          where: "in the middle",
        },
        { after: [to.length, to.length], keys: ["End"], where: "at the end" },
        {
          after: [0, to.length],
          keys: ["ControlOrMeta+a"],
          where: "with all of it selected",
        },
      ])("changes and leaves it $where", async ({ after, keys }) => {
        await visit("pg", async (page) => {
          await openWater(page);
          await page.locator(place).focus();
          await press(page, ...keys);
          await rewrite(page, { notes: NEWER_NOTES, title: NEWER });
          await saysNow(page, NEWER, NEWER_NOTES);
          await expect(caret(page)).resolves.toStrictEqual(after);
        });
      });
    });

    it("goes on following it where the keyboard stays once the words are saved", async () => {
      await visit("pg", async (page) => {
        await openWater(page);
        await page.locator(TITLE).fill("Water it all");
        // As the browser says when the person goes to another window: the field still is the one with the keyboard.
        await page.locator(TITLE).evaluate((field) => {
          field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        });
        await isSaved(page, "Water it all", "Only the front.");
        await settle(page);
        await rewrite(page, { title: NEWER });
        await saysNow(page, NEWER, "Only the front.");
        await page.keyboard.type(", later");
        await page.locator(NOTES).focus();
        await isSaved(page, `${NEWER}, later`, "Only the front.");
        await expect(told(page)).resolves.toStrictEqual([
          "save Water it all",
          `save ${NEWER}, later`,
        ]);
      });
    });

    it("goes on following it where the keyboard stays with a new line after the saved words", async () => {
      await visit("pg", async (page) => {
        await openWater(page);
        await page.locator(NOTES).fill("Only the garden.\n");
        // To another window and back, as above.
        await page.locator(NOTES).evaluate((field) => {
          field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        });
        await isSaved(page, "To do: water", "Only the garden.");
        await settle(page);
        await rewrite(page, { notes: NEWER_NOTES });
        await saysNow(page, "To do: water", NEWER_NOTES);
        await page.keyboard.type(" And the gate.");
        await page.locator(TITLE).focus();
        await isSaved(page, "To do: water", `${NEWER_NOTES} And the gate.`);
        await expect(told(page)).resolves.toStrictEqual([
          "save To do: water",
          "save To do: water",
        ]);
      });
    });

    it("leaves the space after a word that is saved while the person writes the next one", async () => {
      await visit("pg", async (page) => {
        await openWater(page);
        await page.locator(TITLE).fill("Water it ");
        // The answer to a start of another one saves what is open, with the keyboard still there.
        await hold(page, "startTask");
        await page.evaluate(() => {
          document
            .querySelector('[data-card="t:buy"] .bd-go')
            ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await isSaved(page, "Water it", "Only the front.");
        // The start goes only after the answer to that save: from here on the space stays by itself.
        await isWaiting(page, 1);
        await page.keyboard.type("all");
        await expect(page.locator(TITLE).inputValue()).resolves.toBe(
          "Water it all"
        );
        await page.locator(NOTES).focus();
        await isSaved(page, "Water it all", "Only the front.");
        await rewrite(page, { title: NEWER });
        await saysNow(page, NEWER, "Only the front.");
      });
    });

    it("does not go back with a list asked for before its words were saved, which comes after", async () => {
      await visit("pg", async (page) => {
        await openWater(page);
        await hold(page, "tasks");
        await rewrite(page, { notes: NEWER_NOTES });
        await isWaiting(page, 1);
        await page.locator(TITLE).fill("Water it all");
        await page.locator(NOTES).focus();
        await isSaved(page, "Water it all", NEWER_NOTES);
        await isWaiting(page, 2);
        // This one still has the title of before.
        await letOneGo(page);
        await saysNow(page, "Water it all", NEWER_NOTES);
        await letGo(page);
        await saysNow(page, "Water it all", NEWER_NOTES);
        await expect(told(page)).resolves.toStrictEqual(["save Water it all"]);
      });
    });
  });

  describe("a to-do just saved, before the board hears of it", () => {
    const WORDS = "Water it all";
    const saveAndClose = async (page: Page): Promise<void> => {
      await noOneOn(page);
      await write(page, "water", WORDS);
      await page.evaluate(() => {
        window.board?.hold("tasks");
      });
      await page.keyboard.press("Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
    };

    it("opens again with its new title", async () => {
      await visit("pg", async (page) => {
        await saveAndClose(page);
        await page.locator(`${WATER} .bd-c-title`).click();
        await expect.poll(async () => await panel(page)).toBe(WORDS);
        await expect(page.locator(TITLE).inputValue()).resolves.toBe(WORDS);
      });
    });

    it("goes with its new title to who is picked for it", async () => {
      await visit("pg", async (page) => {
        await saveAndClose(page);
        await page.locator(`${WATER} .bd-go`).click();
        await page.locator(".bd-pop").getByText("Who does it?").waitFor();
        await page.locator(".bd-pop button").click();
        await isInConversation(page);
        await expect(told(page)).resolves.toStrictEqual([
          `save ${WORDS}`,
          `save ${WORDS}`,
          "start water",
        ]);
      });
    });
  });

  describe("who does the open to-do", () => {
    const WORDS = "Water it all";

    describe.each(ASIDE)("with a press on $where", ({ spot }) => {
      it.each(["", "pg&sectors"])("is who was picked (%s)", async (search) => {
        await visit(search, async (page) => {
          await openWater(page);
          await agentIn(page, "Rowan").click();
          await isKept(page, {
            agentId: "rowan",
            position: 1,
            title: "To do: water",
          });
          await pressAside(page, spot);
          await isKept(page, {
            agentId: "rowan",
            position: 1,
            title: "To do: water",
          });
          await expect(told(page)).resolves.toStrictEqual([
            "save To do: water",
          ]);
        });
      });

      it("is nobody still, and the title just written is saved", async () => {
        await visit("", async (page) => {
          await noOneOn(page);
          await write(page, "water", WORDS);
          await pressAside(page, spot);
          await isKept(page, { agentId: "", position: 1, title: WORDS });
          await expect(told(page)).resolves.toStrictEqual([`save ${WORDS}`]);
        });
      });
    });

    it("is said by name, each agent with its own, and picked with the keyboard", async () => {
      await visit("", async (page) => {
        await openWater(page);
        await expect(whoDoesIt(page).getByRole("button").count()).resolves.toBe(
          2
        );
        await expect(agentIn(page, "Cedar", true).count()).resolves.toBe(1);
        await expect(agentIn(page, "Rowan", false).count()).resolves.toBe(1);
        await page.locator(NOTES).focus();
        await press(page, "Tab", "Tab", "Space");
        await isKept(page, {
          agentId: "rowan",
          position: 1,
          title: "To do: water",
        });
        await agentIn(page, "Cedar", false).waitFor();
        await agentIn(page, "Rowan", true).waitFor();
        await expect(
          agentIn(page, "Rowan").evaluate(
            (button) => button === document.activeElement
          )
        ).resolves.toBeTruthy();
      });
    });
  });

  it.each(["", "pg"])(
    "open a to-do with Space, once, and hold the page still (%s)",
    async (search) => {
      await visit(search, async (page) => {
        // Too low for the board, so that the page has where to go.
        await page.setViewportSize({ height: 260, width: 1400 });
        await tabTo(page, "t:water");
        await settle(page);
        await expect(canScroll(page)).resolves.toBeTruthy();
        const before = await scrolled(page);
        await page.keyboard.down("Space");
        await expect.poll(async () => await panel(page)).toBe("To do: water");
        await press(page, "Escape");
        await expect.poll(async () => await panel(page)).toBeNull();
        await isOn(page, "t:water");
        // Still held down, it opens it no second time.
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await settle(page);
        await page.keyboard.up("Space");
        await settle(page);
        await expect(panel(page)).resolves.toBeNull();
        await expect(scrolled(page)).resolves.toStrictEqual(before);
        await expect(told(page)).resolves.toStrictEqual([]);
        // Let go, it is a key like any other.
        await press(page, "Space");
        await expect.poll(async () => await panel(page)).toBe("To do: water");
      });
    }
  );

  it("open on PostgreSQL what Tab got to, and answer nothing there", async () => {
    await visit("pg", async (page) => {
      await press(page, "ArrowDown");
      await tabTo(page, "reply:q-one:cedar");
      await press(page, "a", "1", "s");
      await settle(page);
      await expect(told(page)).resolves.toStrictEqual([]);
      await tabTo(page, "t:water");
      await press(page, "Enter");
      await expect.poll(async () => await panel(page)).toBe("To do: water");
      await press(page, "Escape");
      await expect.poll(async () => await panel(page)).toBeNull();
      await isOn(page, "t:water");
      await tabTo(page, "reply:q-dug:cedar");
      await press(page, "Enter");
      await expect
        .poll(async () => await page.evaluate(() => window.board?.view()))
        .toBe("conversation");
      await expect(told(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(["papel", "desktop"])(
    "show a line around the card they are on, in the look %s",
    async (skin) => {
      await visit(`skin=${skin}`, async (page) => {
        const line = async (card: string): Promise<string> =>
          await page
            .locator(`[data-card="${card}"]`)
            .evaluate((el) => getComputedStyle(el).outlineStyle);
        await expect(line("t:buy")).resolves.toBe("none");
        await press(page, "ArrowDown");
        await expect(line("t:buy")).resolves.toBe("solid");
        await press(page, "ArrowDown", "ArrowDown");
        await expect(line("t:buy")).resolves.toBe("none");
        await expect(line("r:seeds")).resolves.toBe("solid");
        await tabTo(page, ONE);
        await expect(line(ONE)).resolves.toBe("solid");
        await press(page, "ArrowRight");
        await expect(line(SOWN)).resolves.toBe("solid");
        // Back on the card once it is answered, from a button in it.
        await tabTo(page, TWO);
        await press(page, "Tab", "Enter");
        await expect.poll(async () => await column(page, TWO)).toBe("doing");
        await expect.poll(async () => await line(TWO)).toBe("solid");
      });
    }
  );
});
