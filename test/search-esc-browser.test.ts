// The Esc that closes the app's search, "Go to", in the app itself and in a real browser: it closes the search alone,
// with the keyboard in its field or out of it, whatever is open on the page behind, and a new one is the page's. The page
// is the whole app (test/fixtures/held-esc.ts). Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";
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

const SEARCH = ".search";
const FIELD = `${SEARCH} input`;
const MESSAGE = ".composer textarea";
const QUESTION = '[role="dialog"][aria-modal="true"]';
const CARD = ".bd-side";
const BELL = ".notices";
const FULL = ".dc-full";
const MENU = ".image-menu";
const SCOPE = `${SEARCH} .desk-scope`;

let serve: Awaited<ReturnType<typeof fixturePage>>;
let page: Page;
let errors: string[] = [];

// The app on this screen, and the element that says it is there.
const open = async (
  screen: string,
  there: string,
  search = ""
): Promise<void> => {
  page = await browser!.newPage({ viewport: { height: 900, width: 1400 } });
  page.setDefaultTimeout(60_000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    // The shortcuts of the app with Ctrl, wherever this runs.
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
  });
  await serve(page.context());
  await page.route("**/artifact/**", async (route) => {
    await route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
      contentType: "image/svg+xml",
    });
  });
  await untilReady(page, there, async () => {
    await page.goto(`${FIXTURE_PAGE}${search}#/${screen}`);
    await page.locator(there).first().waitFor();
  });
};
const openCard = async (): Promise<void> => {
  await open("board", ".bd-wrap");
  await page.locator('[data-card="t:water"]').click();
  await page.locator(CARD).waitFor();
};

const isThere = async (what: string): Promise<boolean> =>
  await page.locator(what).isVisible();
const isGone = async (what: string): Promise<void> => {
  await expect.poll(async () => await isThere(what)).toBeFalsy();
};
// What must still be there is looked at only once whatever a key sets off is done.
const settle = async (): Promise<void> => {
  await page.waitForTimeout(400);
};
const hasFocus = async (what: string): Promise<boolean> =>
  await page.evaluate(
    (selector) => document.activeElement?.matches(selector) ?? false,
    what
  );
const byShortcut = async (): Promise<void> => {
  await page.keyboard.press("Control+k");
};
// In the wiki the shortcut is its own search's.
const byButton = async (): Promise<void> => {
  await page.locator(".rail__item", { hasText: "Go to" }).click();
};
// A click on what takes no focus, beside the field, takes the keyboard out of it.
const leaveField = async (): Promise<void> => {
  await page.locator(`${SEARCH} kbd`).first().click();
  await expect.poll(async () => await hasFocus(FIELD)).toBeFalsy();
};
const ask = async (go: () => Promise<void>): Promise<void> => {
  await go();
  await page.locator(FIELD).waitFor();
  await expect.poll(async () => await hasFocus(FIELD)).toBeTruthy();
};

interface Behind {
  ask: () => Promise<void>;
  go: () => Promise<void>;
  // A click anywhere closes it, on the search too: the keyboard can only be in the field.
  goesWithClick?: boolean;
  what: string;
  where: string;
}
const BEHIND: Behind[] = [
  {
    ask: byShortcut,
    go: openCard,
    what: CARD,
    where: "the card open on the board",
  },
  {
    ask: byButton,
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", ".wk-page");
    },
    what: ".wk-panel",
    where: "a page of the wiki",
  },
  {
    ask: byButton,
    go: async (): Promise<void> => {
      await open("wiki/page/Prices", ".wk-page");
      await page.locator(".wk-panel").getByTitle("Expand").click();
    },
    what: ".wk-panel.is-wide",
    where: "a page of the wiki in the whole width",
  },
  {
    ask: byShortcut,
    go: async (): Promise<void> => {
      await open("routines", ".rt-bar", "?sqlite&routine");
      await page.getByText("Look again").first().click();
    },
    goesWithClick: true,
    what: ".cal-pop",
    where: "a routine open in the week",
  },
  {
    ask: byButton,
    go: async (): Promise<void> => {
      await open("wiki", ".wk-stage", "?sqlite");
      await page
        .getByRole("button", { exact: true, name: "Org chart" })
        .click();
      await page.locator(".org-card", { hasText: "Fern" }).click();
    },
    what: ".org-side",
    where: "the agent picked in the org chart",
  },
  {
    ask: byShortcut,
    go: async (): Promise<void> => {
      await open("c/sales", MESSAGE);
      await page.getByText("1 reply").first().click();
    },
    what: ".side-panel--thread",
    where: "a thread beside its conversation",
  },
  {
    ask: byShortcut,
    go: async (): Promise<void> => {
      await open("c/sales", MESSAGE);
      await page.locator(".desk-bell").first().click();
    },
    goesWithClick: true,
    what: BELL,
    where: "the list of the bell",
  },
];

// Whether the search and what is behind it are there, and how many times what is behind everything heard Esc.
const seen = async (
  what: string
): Promise<{ behind: boolean; heard?: number; search: boolean }> => ({
  behind: await isThere(what),
  heard: await page.evaluate(() => window.heldEsc?.heard),
  search: await isThere(SEARCH),
});
const pressEsc = async (): Promise<void> => {
  await page.keyboard.press("Escape");
  await settle();
};

describe.skipIf(!browser)("Esc over the app's search", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><body><div id="root"></div>${code}</body></html>`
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

  it.each(BEHIND)("closes it alone over $where", async (behind) => {
    await behind.go();
    await page.locator(behind.what).waitFor();
    await ask(behind.ask);
    await pressEsc();
    await expect
      .poll(async () => await seen(behind.what))
      .toStrictEqual({ behind: true, heard: 0, search: false });
    await pressEsc();
    await expect
      .poll(async () => await seen(behind.what))
      .toMatchObject({ behind: false, search: false });
  });

  it.each(BEHIND.filter((one) => one.goesWithClick !== true))(
    "closes it alone over $where, with the keyboard out of the field",
    async (behind) => {
      await behind.go();
      await page.locator(behind.what).waitFor();
      await ask(behind.ask);
      await leaveField();
      await pressEsc();
      await expect
        .poll(async () => await seen(behind.what))
        .toStrictEqual({ behind: true, heard: 0, search: false });
      await pressEsc();
      await expect
        .poll(async () => await seen(behind.what))
        .toMatchObject({ behind: false, search: false });
    }
  );

  it("gives the keyboard back to where it was, also from out of the field", async () => {
    await open("c/sales", MESSAGE);
    await page.locator(MESSAGE).focus();
    await ask(byShortcut);
    await leaveField();
    await page.keyboard.press("Escape");
    await isGone(SEARCH);
    await expect(hasFocus(MESSAGE)).resolves.toBeTruthy();
  });

  it("closes it whole when it is limited to a conversation", async () => {
    await open("c/sales", MESSAGE);
    await ask(async () => {
      await page.keyboard.press("Control+f");
    });
    await page.locator(SCOPE).waitFor();
    await leaveField();
    await page.keyboard.press("Escape");
    await isGone(SEARCH);
    await expect(isThere(MESSAGE)).resolves.toBeTruthy();
  });

  it("closes neither it nor the card behind when it only gives up on an accent, nor both while held down", async () => {
    await openCard();
    await ask(byShortcut);
    const keys: CDPSession = await page.context().newCDPSession(page);
    const compose = async (text: string): Promise<void> => {
      await keys.send("Input.imeSetComposition", {
        selectionEnd: text.length,
        selectionStart: text.length,
        text,
      });
    };
    await compose("´");
    await page.keyboard.press("Escape");
    await settle();
    await expect(isThere(SEARCH)).resolves.toBeTruthy();
    await expect(isThere(CARD)).resolves.toBeTruthy();
    await compose("");
    await page.keyboard.down("Escape");
    await isGone(SEARCH);
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await settle();
    await expect(isThere(CARD)).resolves.toBeTruthy();
    await page.keyboard.up("Escape");
  });

  it("is of a question that comes up over it, and then of the search", async () => {
    await openCard();
    await ask(byShortcut);
    await page.evaluate(() => {
      window.heldEsc?.ask();
    });
    await page.locator(QUESTION).waitFor();
    await page.keyboard.press("Escape");
    await isGone(QUESTION);
    await settle();
    await expect(isThere(SEARCH)).resolves.toBeTruthy();
    await page.keyboard.press("Escape");
    await isGone(SEARCH);
    await settle();
    await expect(isThere(CARD)).resolves.toBeTruthy();
  });

  it("is of the menu of a picture, which stays over the search, and then of the search", async () => {
    await open("c/sales", MESSAGE);
    await page.getByRole("img", { name: "Poster" }).click({ button: "right" });
    await page.locator(MENU).waitFor();
    await ask(byShortcut);
    await expect(isThere(MENU)).resolves.toBeTruthy();
    await pressEsc();
    await expect
      .poll(async () => await seen(MENU))
      .toStrictEqual({ behind: false, heard: 0, search: true });
    await pressEsc();
    await expect
      .poll(async () => await seen(MENU))
      .toStrictEqual({ behind: false, heard: 0, search: false });
  });

  it("is of a document in full screen, where the search doesn't open", async () => {
    await open("documents/deals/contract", ".dc-viewer");
    await page.getByRole("button", { name: "Full screen" }).click();
    await page.locator(FULL).waitFor();
    await byShortcut();
    await settle();
    await expect(isThere(SEARCH)).resolves.toBeFalsy();
    await expect(isThere(FULL)).resolves.toBeTruthy();
    await page.keyboard.press("Escape");
    await isGone(FULL);
  });
});
