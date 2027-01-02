// What leads to another screen from anywhere on the page, with a window over it and with none: back and forward (the keys,
// the side buttons of the mouse and the page swipe of a Mac), the settings, the channels by their number and the last
// conversation. The screen would go with the window, and with what is written in it. In the app itself and in a real
// browser, which takes the same keys and buttons to leave the page. The page is the whole app (test/fixtures/held-esc.ts).
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped, and
// test/window-over.test.ts has the rule.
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

const MESSAGE = ".composer textarea";
const FORM = ".form-modal";
const NAME = `${FORM} .form-title`;
const QUESTION = '[role="dialog"][aria-label="Leave it?"]';
const SEARCH = ".search";
const SHORTCUTS = '[role="dialog"][aria-label="Keyboard shortcuts"]';
const CHANNEL = '[role="dialog"][aria-label="New channel"]';
const WRITTEN = "Water the beds";

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let errors: string[] = [];

// The screen of each test, between two others: back leads to #harvest, and forward to the board.
interface Place {
  query?: string;
  screen: string;
  there: string;
}
const ROUTINES: Place = {
  query: "&sqlite&routine",
  screen: "routines",
  there: ".cal__day",
};
const SALES: Place = { screen: "c/sales", there: MESSAGE };
const BEFORE = "#/c/harvest";
const AFTER = "#/board";

const screen = async (): Promise<string> =>
  await page.evaluate(() => location.hash);
const isOn = async (hash: string, there: string): Promise<void> => {
  await expect.poll(screen).toBe(hash);
  await page.locator(there).first().waitFor();
};
// By its address, once the app heard of it: each of them is a step to go back to.
const goOn = async (to: string, there: string): Promise<void> => {
  await page.evaluate(async (hash) => {
    await new Promise((resolve) => {
      addEventListener("hashchange", resolve, { once: true });
      location.hash = hash;
    });
  }, to);
  await isOn(to, there);
};
// What must not change is looked at only once whatever a key sets off is done.
const settle = async (): Promise<void> => {
  await page.waitForTimeout(200);
};
const isGone = async (what: string): Promise<void> => {
  await page.locator(what).waitFor({ state: "detached" });
};

// Each way to another screen: what it does, and where it leads from the page of the routines. `left`: a key that the page
// leaves to the browser where it leads nowhere. The others are always the page's: the browser would leave it.
interface Way {
  go: () => Promise<void>;
  left?: boolean;
  to: string;
  what: string;
}
const press = (keys: string) => async (): Promise<void> => {
  await page.keyboard.press(keys);
};
// A side button of the mouse, which Playwright's own mouse doesn't have: here, on what is around a window.
const AROUND = { x: 20, y: 880 };
const click = async (
  button: "back" | "forward",
  at: typeof AROUND
): Promise<void> => {
  const session = await page.context().newCDPSession(page);
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await session.send("Input.dispatchMouseEvent", {
      ...at,
      button,
      clickCount: 1,
      type,
    });
  }
  await session.detach();
};
const swipe = (direction: "left" | "right") => async (): Promise<void> => {
  await page.evaluate((to) => {
    window.heldEsc!.swipes(to);
  }, direction);
};
const waysWith = (key: "Control" | "Meta"): Way[] => [
  { go: press(`${key}+[`), to: BEFORE, what: `${key}+[` },
  { go: press(`${key}+]`), to: AFTER, what: `${key}+]` },
  { go: press(`${key}+,`), to: "#/settings", what: `${key}+,` },
  { go: press(`${key}+1`), to: "#/c/sales", what: `${key}+1` },
  { go: press("Control+Tab"), left: true, to: BEFORE, what: "Control+Tab" },
  {
    go: async () => {
      await click("back", AROUND);
    },
    to: BEFORE,
    what: "the back button of the mouse",
  },
  {
    go: async () => {
      await click("forward", AROUND);
    },
    to: AFTER,
    what: "the forward button of the mouse",
  },
];
const ELSEWHERE: Way[] = [
  ...waysWith("Control"),
  { go: press("Alt+ArrowLeft"), to: BEFORE, what: "Alt+ArrowLeft" },
  { go: press("Alt+ArrowRight"), to: AFTER, what: "Alt+ArrowRight" },
];
const ON_MAC: Way[] = [
  ...waysWith("Meta"),
  { go: swipe("left"), to: BEFORE, what: "the swipe to the left" },
  { go: swipe("right"), to: AFTER, what: "the swipe to the right" },
];

const open = async (
  { query = "", screen: at, there }: Place,
  platform = "Win32"
): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(30_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((os) => {
    Object.defineProperty(navigator, "platform", { get: () => os });
    // Whether the page took the last key or button, read once everyone on it heard it.
    for (const type of ["keydown", "mouseup"]) {
      addEventListener(
        type,
        (event) => {
          setTimeout(() => {
            document.body.dataset.took = `${event.defaultPrevented}`;
          }, 0);
        },
        true
      );
    }
  }, platform);
  await serve(page.context());
  await page.route("**/artifact/**", async (route) => {
    await route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
      contentType: "image/svg+xml",
    });
  });
  await untilReady(page, MESSAGE, async () => {
    await page.goto(`${FIXTURE_PAGE}?harvest${query}#/c/sales`);
    await page.locator(MESSAGE).first().waitFor();
  });
  await goOn(BEFORE, MESSAGE);
  await goOn(`#/${at}`, there);
  await goOn(AFTER, ".bd-wrap");
  await page.keyboard.press(platform === "Win32" ? "Control+[" : "Meta+[");
  await isOn(`#/${at}`, there);
};
const openForm = async (): Promise<void> => {
  await page.getByRole("button", { name: "New routine" }).click();
  await page.locator(NAME).fill(WRITTEN);
};
const ask = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.ask();
  });
  await page.locator(QUESTION).waitFor();
};

// The form of a routine with what is written in it, where the keyboard is, and the screen behind it.
interface Shown {
  isWriting: boolean;
  screen: string;
  written?: string;
}
const shown = async (): Promise<Shown> => {
  await settle();
  return await page.evaluate((name) => {
    const field = document.querySelector<HTMLInputElement>(name);
    return {
      isWriting: field !== null && field === document.activeElement,
      screen: location.hash,
      ...(field ? { written: field.value } : {}),
    };
  }, NAME);
};
const KEPT: Shown = {
  isWriting: true,
  screen: "#/routines",
  written: WRITTEN,
};

// A window, and how it comes up over its page. What is left of it is all in `what`. Some of the ways led nowhere with some
// of these before too: Control+Tab with a window of the app, the settings where nobody is served them, and Alt with an arrow
// on a picture, which goes to the next one. Each is there on its own with the form of a routine.
interface Over {
  place: Place;
  show: () => Promise<void>;
  what: string[];
  where: string;
}
const WINDOWS: Over[] = [
  {
    place: SALES,
    show: press("Control+/"),
    what: [SHORTCUTS],
    where: "the keyboard shortcuts",
  },
  {
    place: SALES,
    show: async () => {
      await page.keyboard.press("Control+k");
      await page.locator(`${SEARCH} input`).fill("new channel");
      await page.getByRole("option", { name: "New channel" }).click();
      await page.locator(`${CHANNEL} input`).first().fill("seeds");
    },
    what: [CHANNEL],
    where: "a new channel, opened from the search",
  },
  {
    place: {
      query: "&sqlite",
      screen: "wiki/page/Prices",
      there: ".wk-page",
    },
    show: async () => {
      await page.getByTitle("Wiki settings").click();
    },
    what: [".wk-settings"],
    where: "the wiki's settings, which don't say they are a window",
  },
  {
    place: SALES,
    show: async () => {
      await page.keyboard.press("Control+k");
      await page.locator(SEARCH).waitFor();
      await ask();
    },
    what: [SEARCH, QUESTION],
    where: "a question over the search",
  },
  {
    place: SALES,
    show: async () => {
      await page.getByRole("img", { name: "Poster" }).click();
    },
    what: [".lightbox"],
    where: "a picture over the whole page",
  },
  {
    place: { screen: "documents/deals/contract", there: ".dc-viewer" },
    show: async () => {
      await page.getByRole("button", { name: "Full screen" }).click();
    },
    what: [".dc-full"],
    where: "a document in full screen",
  },
  {
    place: {
      query: "&team",
      screen: "board/team/garden",
      there: '[data-card="hoe"]',
    },
    // With nothing written in it, a press beside it closes it at once: there is nothing to save first.
    show: async () => {
      await page.locator('[data-card="hoe"]').click();
    },
    what: [".bd-scrim"],
    where: "the card open on a team's board, which covers the page",
  },
];
// What is beside or over the page, and is no window.
const NO_WINDOWS: Over[] = [
  {
    place: SALES,
    show: async () => {
      await page.getByText("1 reply").first().click();
    },
    what: [".side-panel--thread"],
    where: "a thread beside its conversation",
  },
  {
    place: SALES,
    show: async () => {
      await page.locator(".desk-bell").first().click();
    },
    what: [".notices"],
    where: "the list of the bell",
  },
  {
    place: { screen: "wiki", there: ".wk-stage" },
    show: press("Control+k"),
    what: [".wk-palette"],
    where: "the wiki's own search",
  },
];

// The screen there is after one of the ways, and how many there are of each of these.
const after = async (
  way: string,
  what: string[]
): Promise<{ screen: string; way: string; windows: number[] }> => ({
  screen: await screen(),
  way,
  windows: await Promise.all(
    what.map(async (one) => await page.locator(one).count())
  ),
});

describe.skipIf(!browser)("what leads to another screen", () => {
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

  describe.each([
    { platform: "MacIntel", ways: ON_MAC, which: "a Mac" },
    { platform: "Win32", ways: ELSEWHERE, which: "another computer" },
  ])("on $which", ({ platform, ways }) => {
    it.each(ways)(
      "$what leads nowhere with the form of a routine open, and does once it closes",
      async ({ go, left = false, to }) => {
        await open(ROUTINES, platform);
        await openForm();
        await page.evaluate(() => {
          delete document.body.dataset.took;
        });
        await go();
        await expect(shown()).resolves.toStrictEqual(KEPT);
        // A swipe is heard by the app alone.
        await expect(
          page.evaluate(() => document.body.dataset.took ?? "true")
        ).resolves.toBe(`${!left}`);
        await page.keyboard.press("Escape");
        await isGone(FORM);
        await go();
        await expect.poll(screen).toBe(to);
      }
    );
  });

  it.each(WINDOWS)("none does with $where", async ({ place, show, what }) => {
    await open(place);
    await show();
    await page.locator(what.at(-1)!).waitFor();
    for (const { go, what: way } of ELSEWHERE) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await go();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await settle();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(after(way, what)).resolves.toStrictEqual({
        screen: `#/${place.screen}`,
        way,
        windows: what.map(() => 1),
      });
    }
  });

  it("none does while a window is still open under the one that closes", async () => {
    await open(ROUTINES);
    await openForm();
    await ask();
    await page.keyboard.press("Control+[");
    await click("back", AROUND);
    await settle();
    await expect(page.locator(QUESTION).count()).resolves.toBe(1);
    await page.keyboard.press("Escape");
    await isGone(QUESTION);
    await page.keyboard.press("Control+[");
    await expect(shown()).resolves.toStrictEqual(KEPT);
    await page.keyboard.press("Escape");
    await isGone(FORM);
    await page.keyboard.press("Control+[");
    await expect.poll(screen).toBe(BEFORE);
  });

  it("none does held down, nor with the mouse on the window itself", async () => {
    await open(ROUTINES);
    await openForm();
    await page.keyboard.down("Control");
    for (let times = 0; times < 4; times += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await page.keyboard.down("[");
    }
    await page.keyboard.up("[");
    await page.keyboard.up("Control");
    await expect(shown()).resolves.toStrictEqual(KEPT);
    const { height, width, x, y } = (await page.locator(NAME).boundingBox())!;
    await click("back", { x: x + width / 2, y: y + height / 2 });
    await expect(shown()).resolves.toStrictEqual(KEPT);
  });

  it.each(NO_WINDOWS)(
    "the way back does with $where",
    async ({ place, show, what }) => {
      await open(place);
      await show();
      await page.locator(what[0]!).waitFor();
      await page.keyboard.press("Control+[");
      await expect.poll(screen).toBe(BEFORE);
    }
  );

  it("each does with the search open, but for the last conversation", async () => {
    await open(ROUTINES);
    await page.keyboard.press("Control+k");
    await page.locator(SEARCH).waitFor();
    const inside = { x: 700, y: 190 };
    const steps: [() => Promise<void>, string][] = [
      [press("Control+Tab"), "#/routines"],
      [press("Control+]"), AFTER],
      [press("Control+["), "#/routines"],
      [press("Alt+ArrowLeft"), BEFORE],
      [press("Alt+ArrowRight"), "#/routines"],
      [
        async () => {
          await click("back", inside);
        },
        BEFORE,
      ],
      [
        async () => {
          await click("forward", inside);
        },
        "#/routines",
      ],
      [press("Control+,"), "#/settings"],
      [press("Control+1"), "#/c/sales"],
    ];
    for (const [go, to] of steps) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await go();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await settle();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(screen()).resolves.toBe(to);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(page.locator(SEARCH).count()).resolves.toBe(1);
    }
  });
});
