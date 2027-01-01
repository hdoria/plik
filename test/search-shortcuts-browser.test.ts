// The shortcuts of the searches, and of the app's windows beside them, in the app itself and in a real browser: which of two
// listeners on the page hears a key first is only there what it is in the product. The page is the whole app (test/fixtures/held-esc.ts). Playwright's
// Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { build } from "vite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Panel } from "../src/renderer/src/store";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Conversation, Message } from "../src/shared/types";
import type { HeldEsc } from "./fixtures/held-esc";

declare global {
  interface Window {
    heldEsc?: HeldEsc;
  }
}

const FIXTURE = "test/fixtures/held-esc.ts";
// Nobody has it: what isn't answered here goes nowhere.
const ADDRESS = "https://fixture.test/";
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

const APP = ".search";
const WIKI = ".wk-palette";
const LIMIT = `${APP} .desk-scope`;
const WIDE = ".wk-panel.is-wide";
const WINDOW = '[role="dialog"][aria-modal="true"]';
const MESSAGE = ".composer textarea";
// As the browser's own protocol counts them.
const HELD = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const COMPUTERS: {
  key: keyof typeof HELD;
  platform: string;
  which: string;
}[] = [
  { key: "Meta", platform: "MacIntel", which: "a Mac" },
  { key: "Control", platform: "Win32", which: "another computer" },
];
// A key by its place (`code`, named after an American keyboard) and by what it writes on the keyboard there is.
interface Key {
  code: string;
  held?: (keyof typeof HELD)[];
  writes: string;
}

// What the browser asks for, by its path.
const files = new Map<string, { body: string; contentType: string }>();
let page: Page;
let errors: string[] = [];

// Which searches are on the page, what the app's is limited to, and what is typed in the one there is.
interface Searches {
  app: number;
  limit?: string;
  typed?: string;
  wiki: number;
}
const searches = async (): Promise<Searches> =>
  await page.evaluate(
    ([app, wiki, limit]) => {
      const name = document.querySelector(limit)?.textContent;
      const typed = document.querySelector<HTMLInputElement>(
        `:is(${app}, ${wiki}) input`
      )?.value;
      return {
        app: document.querySelectorAll(app).length,
        ...(name === undefined ? {} : { limit: name }),
        ...(typed === undefined ? {} : { typed }),
        wiki: document.querySelectorAll(wiki).length,
      };
    },
    [APP, WIKI, LIMIT] as const
  );
const NONE: Searches = { app: 0, wiki: 0 };
const APPS: Searches = { app: 1, typed: "", wiki: 0 };
const inRail = (name: string): ReturnType<Page["locator"]> =>
  page.locator(".rail__item", { hasText: name });
const field = (search: string): ReturnType<Page["locator"]> =>
  page.locator(`${search} input`);
const hasFocus = async (what: string): Promise<boolean> =>
  await page.evaluate(
    (selector) => document.activeElement?.matches(selector) ?? false,
    what
  );
// Whether the page took the last shortcut for itself. What it left is the browser's, such as finding a word in the page.
const took = async (): Promise<boolean> => {
  await page.waitForTimeout(150);
  return await page.evaluate(() => document.body.dataset.took === "true");
};
// Held down a little longer than a press: the browser says it again and again. An even number of times, or a search
// that opens and closes with each would end as with one. Whether the page took the last.
const hold = async (one: string): Promise<boolean> => {
  for (let times = 0; times < 6; times += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.keyboard.down(one);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await page.waitForTimeout(40);
  }
  const last = await took();
  await page.keyboard.up(one);
  return last;
};
// The name of each window of the page, but the searches.
const windows = async (): Promise<(string | null)[]> =>
  await page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)].map((one) =>
        one.getAttribute("aria-label")
      ),
    WINDOW
  );
// Whether the app is in focus mode, and whether its sidebar is out.
interface Layout {
  focus: boolean;
  sidebar: boolean;
}
const layout = async (): Promise<Layout> =>
  await page.evaluate(() => {
    const app = document.querySelector(".app")!.classList;
    return {
      focus: app.contains("is-focused"),
      sidebar: !app.contains("is-collapsed"),
    };
  });
const WHOLE: Layout = { focus: false, sidebar: true };
// Whether the sidebar is over the page, which is how it comes out in focus mode.
const isOver = async (): Promise<boolean> =>
  (await page.locator(".app.is-peeking").count()) > 0;
const state = async (): Promise<Layout & { over: boolean }> => ({
  ...(await layout()),
  over: await isOver(),
});
// With whether the browser left the focus nowhere, which it does once the page is drawn.
const stateAndLost = async (): Promise<
  Layout & { lost: boolean; over: boolean }
> => ({ ...(await state()), lost: await hasFocus("body") });
// Where the keyboard is, and that whoever uses it sees it there.
const expectKeyboardOn = async (what: string): Promise<void> => {
  await expect
    .poll(async () => await hasFocus(`${what}:focus-visible`))
    .toBeTruthy();
  await expect(page.locator(what).isVisible()).resolves.toBeTruthy();
};
// With a key before it, as whoever goes through the page with Tab: what has the focus shows it.
const goTo = async (what: string): Promise<void> => {
  await page.keyboard.press("Tab");
  await page.locator(what).focus();
  await expectKeyboardOn(what);
};
// The sidebar has no room beside a thread in 1000 pixels, and is a drawer in 700.
const resizeTo = async (width: number): Promise<void> => {
  await page.setViewportSize({ height: 900, width });
};
// As whoever drags its edge. Nothing is drawn again as it becomes one: only the styles know.
const narrowToDrawer = async (): Promise<void> => {
  for (const width of [900, 761, 760, 700]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await resizeTo(width);
  }
};
// The drawer, brought out as with a finger.
const openDrawer = async (): Promise<void> => {
  await resizeTo(700);
  await page.locator(".mobile-nav").click();
  await page.locator(".app.is-nav-open").waitFor();
};
// Pressed with the keyboard, and what it opens.
const openFrom = async (button: string, what: string): Promise<void> => {
  await goTo(button);
  await page.keyboard.press("Enter");
  await page.locator(what).waitFor();
};
// Whether an Enter on the page itself does nothing: the keyboard stays there, and what had closed is still closed.
const opensNothing = async (what: string): Promise<boolean> => {
  await page.keyboard.press("Enter");
  return (
    (await keeps(page.locator("main"))) &&
    (await page.locator(what).count()) === 0
  );
};
// As on one with a keyboard: there, the field of what opens doesn't take the focus.
const onTablet = async (): Promise<void> => {
  await page.evaluate(() => {
    const ask = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      ask(query.includes("pointer: coarse") ? "all" : query);
  });
};
// To another screen by its address, as with the browser's own back and forward.
const goOn = async (screen: string, there: string): Promise<void> => {
  await page.evaluate((to) => {
    location.hash = `#/${to}`;
  }, screen);
  await page.locator(there).first().waitFor();
};
// Whether it still has the focus once all that is to be drawn is.
const keeps = async (one: ReturnType<Page["locator"]>): Promise<boolean> => {
  await page.waitForTimeout(150);
  return await one.evaluate((el) => el === document.activeElement);
};
const staysNowhere = async (): Promise<boolean> => {
  await page.waitForTimeout(150);
  return await hasFocus("body");
};
// The core says what someone else did.
const tell = async (event: CoreEvent): Promise<void> => {
  await page.evaluate((one) => {
    window.heldEsc!.tells(one);
  }, event);
};
// Whether the keyboard is on the page itself, from where Tab goes on. What is typed there, with Enter, goes nowhere.
const isSafe = async (): Promise<boolean> => {
  const isThere = await hasFocus("main");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Hi");
  await page.keyboard.press("Enter");
  const isStillThere = await hasFocus("main");
  await page.keyboard.press("Tab");
  return isThere && isStillThere && (await hasFocus("main *"));
};
// Which conversation is on the screen, and what its field has.
const isOpen = async (conversation: string): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => location.hash))
    .toBe(`#/c/${conversation}`);
};
const inField = async (): Promise<string> =>
  await page.locator(MESSAGE).inputValue();
// The core hears it, and says nothing until the test does.
const keepWaiting = async (method: Method): Promise<void> => {
  await page.evaluate((one) => {
    window.heldEsc!.holds = one;
  }, method);
};
const isAsked = async (): Promise<void> => {
  await expect
    .poll(async () => await page.evaluate(() => window.heldEsc!.held.length))
    .toBe(1);
};
const answer = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.held[0]!();
  });
};
const answerGone = async (): Promise<void> => {
  await page.evaluate(() => {
    window.heldEsc!.missingConversation = "sales";
  });
  await answer();
};
// As in a window behind another, which Playwright's pages never are. Nothing shows its focus there, as after the mouse.
const putBehind = async (): Promise<void> => {
  await page.evaluate(() => {
    document.hasFocus = () => false;
  });
};
const SHORTCUTS = "Keyboard shortcuts";
const NEW_CHANNEL = "New channel";
const QUESTION = "Delete #sales?";
// The same question, coming up over whatever is open: some come only once the server answers.
const askOver = async (): Promise<void> => {
  await page.locator(".channel-row").dispatchEvent("contextmenu");
  await page.getByText("Delete channel").dispatchEvent("click");
  await expect.poll(windows).toContain(QUESTION);
};
const inList = (channel: string): ReturnType<Page["locator"]> =>
  page.locator(".channel-row", { hasText: channel });
const row = (channel: string): ReturnType<Page["locator"]> =>
  inList(channel).locator(".nav-item");
// Someone else deletes it.
const remove = async (channel = "sales"): Promise<void> => {
  await tell({ id: channel, type: "conversation_removed" });
  await inList(channel).waitFor({ state: "detached" });
};
// Asks whether the channel goes.
const askToDelete = async (): Promise<void> => {
  await inList("sales").click({ button: "right" });
  await page.getByText("Delete channel").click();
  await page.locator(WINDOW).waitFor();
};
// Out of #sales, with the window of who reads it.
const leave = async (): Promise<void> => {
  await page.locator(".topbar button.tag").click();
  await page.getByText("Leave the channel").click();
  await isAsked();
};
const agreeToDelete = async (): Promise<void> => {
  await page
    .locator(WINDOW)
    .getByRole("button", { name: "Delete #sales" })
    .click();
  await page.locator(WINDOW).waitFor({ state: "detached" });
};

// The app comes in one piece, with no network on the way. A development server gives each of its files by itself, and
// one that is lost leaves the page blank.
beforeAll(async () => {
  const made = await build({
    build: {
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: path.resolve(FIXTURE),
        output: { codeSplitting: false },
      },
      write: false,
    },
    configFile: false,
    logLevel: "error",
    oxc: { jsx: { runtime: "automatic" } },
  });
  let styles = "";
  for (const one of Array.isArray(made) ? made : [made]) {
    for (const file of "output" in one ? one.output : []) {
      if (file.type === "chunk") {
        files.set("/app.js", {
          body: file.code,
          contentType: "text/javascript",
        });
      } else if (file.fileName.endsWith(".css")) {
        styles += file.source.toString();
      }
    }
  }
  files.set("/app.css", { body: styles, contentType: "text/css" });
  files.set("/", {
    body: '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
    contentType: "text/html",
  });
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

describe.skipIf(!browser).each(COMPUTERS)("on $which", ({ key, platform }) => {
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
    await page.addInitScript((os) => {
      Object.defineProperty(navigator, "platform", { get: () => os });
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
    }, platform);
    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      await route.fulfill(files.get(pathname) ?? { body: "", status: 404 });
    });
    await page.goto(`${ADDRESS}${search}#/${screen}`);
    await page.locator(there).first().waitFor();
  };
  const press = async (letter: string): Promise<boolean> => {
    await page.keyboard.press(`${key}+${letter}`);
    return await took();
  };
  // The same with a key of another keyboard: Playwright's own is American.
  const pressOn = async ({
    code,
    held = [],
    writes,
  }: Key): Promise<boolean> => {
    const session = await page.context().newCDPSession(page);
    const pressed = {
      code,
      key: writes,
      modifiers: HELD[key] + held.reduce((sum, one) => sum + HELD[one], 0),
    };
    await session.send("Input.dispatchKeyEvent", {
      ...pressed,
      type: "rawKeyDown",
    });
    await session.send("Input.dispatchKeyEvent", { ...pressed, type: "keyUp" });
    await session.detach();
    return await took();
  };
  // A key with Shift. With ⌘ down, a Mac names the letter also on a keyboard that doesn't write it, such as a Russian one,
  // and most of those that do name it as if Shift weren't.
  const shifted = (code: string, onMac: string, elsewhere: string): Key => ({
    code,
    held: ["Shift"],
    writes: key === "Meta" ? onMac : elsewhere,
  });
  // As `hold`, with the key of the shortcuts down too.
  const holdOn = async (letter: string): Promise<boolean> => {
    await page.keyboard.down(key);
    const last = await hold(letter);
    await page.keyboard.up(key);
    return last;
  };
  const holdWithShift = async (letter: string): Promise<boolean> => {
    await page.keyboard.down("Shift");
    const last = await holdOn(letter);
    await page.keyboard.up("Shift");
    return last;
  };

  describe("the one of a conversation", () => {
    it.each([
      { how: "empty", set: async (): Promise<void> => {} },
      {
        how: "with something typed",
        set: async (): Promise<void> => {
          await field(APP).fill("proposal");
        },
      },
      {
        how: "limited to it already, with something typed",
        set: async (): Promise<void> => {
          await press("f");
          await field(APP).fill("proposal");
        },
      },
      {
        how: "with its limit taken off by the x",
        set: async (): Promise<void> => {
          await press("f");
          await page.locator(`${LIMIT} button`).click();
        },
      },
      {
        how: "with its limit taken off by Backspace",
        set: async (): Promise<void> => {
          await press("f");
          await page.keyboard.press("Backspace");
        },
      },
    ])(
      "starts over there, empty and with the keyboard in it, over Go to $how",
      async ({ set }) => {
        await open("c/sales", MESSAGE);
        await page.locator(MESSAGE).focus();
        await press("k");
        await field(APP).waitFor();
        await set();
        await expect(press("f")).resolves.toBeTruthy();
        await expect.poll(searches).toStrictEqual({
          app: 1,
          limit: "#sales",
          typed: "",
          wiki: 0,
        });
        await expect(hasFocus(`${APP} input`)).resolves.toBeTruthy();
        await page.keyboard.press("Escape");
        await expect.poll(searches).toStrictEqual(NONE);
        await expect(hasFocus(MESSAGE)).resolves.toBeTruthy();
      }
    );

    it("keeps what is typed while the shortcut is still held down", async () => {
      await open("c/sales", MESSAGE);
      await press("k");
      await page.keyboard.down(key);
      await page.keyboard.down("f");
      await expect.poll(searches).toMatchObject({ limit: "#sales" });
      await field(APP).fill("proposal");
      await page.keyboard.down("f");
      await page.keyboard.down("f");
      await page.waitForTimeout(150);
      await expect(searches()).resolves.toStrictEqual({
        app: 1,
        limit: "#sales",
        typed: "proposal",
        wiki: 0,
      });
    });

    it("opens over no other window, nor where there is no conversation", async () => {
      await open("c/sales", MESSAGE);
      await page.locator(".topbar__name").click();
      await page.locator(WINDOW).waitFor();
      await expect(press("f")).resolves.toBeFalsy();
      await expect.poll(searches).toStrictEqual(NONE);
      await expect(page.locator(WINDOW).count()).resolves.toBe(1);
      await page.keyboard.press("Escape");
      await page.locator(WINDOW).waitFor({ state: "detached" });
      await askToDelete();
      await expect(press("f")).resolves.toBeFalsy();
      await expect.poll(searches).toStrictEqual(NONE);
      await page.close();
      await open("board", ".bd-wrap");
      await press("k");
      await field(APP).fill("proposal");
      await expect(press("f")).resolves.toBeFalsy();
      await expect(searches()).resolves.toStrictEqual({
        app: 1,
        typed: "proposal",
        wiki: 0,
      });
    });
  });

  describe("the one of the page", () => {
    it.each([
      {
        go: async (): Promise<void> => {
          await open("wiki", ".wk-stage");
        },
        where: "on the map",
      },
      {
        go: async (): Promise<void> => {
          await open("wiki/page/Prices", ".wk-page");
        },
        where: "on a page",
      },
      {
        go: async (): Promise<void> => {
          await open("wiki/page/Prices", ".wk-page");
          await page.locator(".wk-panel").getByTitle("Expand").click();
          await page.locator(WIDE).waitFor();
        },
        where: "on a page in the whole width",
      },
      {
        go: async (): Promise<void> => {
          await open("c/sales", MESSAGE);
          await inRail("Knowledge").click();
          await page.locator(".wk-stage").waitFor();
        },
        where: "coming from a conversation",
      },
    ])("is the wiki's alone $where", async ({ go }) => {
      await go();
      await expect(press("k")).resolves.toBeTruthy();
      await expect.poll(searches).toStrictEqual({ app: 0, typed: "", wiki: 1 });
      await field(WIKI).fill("seeds");
      await press("k");
      await holdOn("k");
      await expect(searches()).resolves.toStrictEqual({
        app: 0,
        typed: "seeds",
        wiki: 1,
      });
      await page.keyboard.press("Escape");
      await expect.poll(searches).toStrictEqual(NONE);
    });

    it.each([
      {
        go: async (): Promise<void> => {
          await open("c/sales", MESSAGE);
        },
        where: "in a conversation",
      },
      {
        go: async (): Promise<void> => {
          await open("board", ".bd-wrap");
        },
        where: "on the board",
      },
      {
        go: async (): Promise<void> => {
          await open("wiki", ".wk-stage");
          await page.keyboard.press("n");
          await page.locator(".wiki-editor").waitFor();
        },
        where: "writing a page of the wiki",
      },
    ])("is the app's $where", async ({ go }) => {
      await go();
      await expect(press("k")).resolves.toBeTruthy();
      await expect.poll(searches).toStrictEqual(APPS);
      await press("k");
      await expect.poll(searches).toStrictEqual(NONE);
    });

    it("opens or closes the app's once while it is held down", async () => {
      await open("c/sales", MESSAGE);
      await expect(holdOn("k")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(APPS);
      await field(APP).fill("proposal");
      await expect(holdOn("k")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(NONE);
      await expect(press("k")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(APPS);
    });

    it("opens and closes the app's with Caps Lock on, and with Shift is the browser's", async () => {
      await open("c/sales", MESSAGE);
      // As the browser says it then: the capital letter, without Shift.
      await expect(press("K")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(APPS);
      await expect(press("K")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(NONE);
      await expect(press("Shift+K")).resolves.toBeFalsy();
      await expect(searches()).resolves.toStrictEqual(NONE);
    });

    it.each([
      {
        ask: async (): Promise<void> => {
          await open("c/sales", MESSAGE);
          await askToDelete();
        },
        after: APPS,
        where: "in a conversation",
      },
      {
        ask: async (): Promise<void> => {
          await open("wiki/page/Prices", ".wk-page", "?sqlite");
          await page.locator(".wk-page__tools").getByTitle("Delete").click();
          await page.locator(WINDOW).waitFor();
        },
        after: { app: 0, typed: "", wiki: 1 },
        where: "in the wiki",
      },
    ])(
      "opens nothing under a question $where, and leaves it to be answered",
      async ({ after, ask }) => {
        await ask();
        // Taken all the same: the browser would go to its address bar.
        await expect(press("k")).resolves.toBeTruthy();
        await expect(searches()).resolves.toStrictEqual(NONE);
        await expect(page.locator(WINDOW).count()).resolves.toBe(1);
        await page.keyboard.press("Escape");
        await page.locator(WINDOW).waitFor({ state: "detached" });
        await press("k");
        await expect.poll(searches).toStrictEqual(after);
      }
    );

    it("takes the place of a window of the app, with no other open", async () => {
      await open("c/sales", MESSAGE);
      await press("/");
      await page.locator(WINDOW).waitFor();
      await expect(press("k")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(APPS);
      await expect(page.locator(WINDOW).count()).resolves.toBe(0);
      await expect(hasFocus(`${APP} input`)).resolves.toBeTruthy();
      await page.keyboard.press("Escape");
      await expect.poll(searches).toStrictEqual(NONE);
      await press("/");
      await askOver();
      await expect(press("k")).resolves.toBeTruthy();
      await expect(searches()).resolves.toStrictEqual(NONE);
      await expect(windows()).resolves.toStrictEqual([SHORTCUTS, QUESTION]);
    });

    it("is the app's over a sheet of Leve, which leaves it Esc", async () => {
      await open("settings", ".lv-set__foot", "?sqlite&leve");
      await page.getByRole("switch", { name: "Show everything" }).click();
      await page.locator(WINDOW).waitFor();
      await expect(press("k")).resolves.toBeTruthy();
      await expect.poll(searches).toStrictEqual(APPS);
      await page.keyboard.press("Escape");
      await expect.poll(searches).toStrictEqual(NONE);
      await expect(page.locator(WINDOW).count()).resolves.toBe(1);
    });

    it("closes the app's over the wiki, and held down opens no other", async () => {
      await open("wiki", ".wk-stage");
      await inRail("Go to").click();
      await expect.poll(searches).toStrictEqual(APPS);
      await press("k");
      await expect.poll(searches).toStrictEqual(NONE);
      await inRail("Go to").click();
      await field(APP).waitFor();
      await holdOn("k");
      await expect.poll(searches).toStrictEqual(NONE);
    });

    it("is one, the app's, with a window over the wiki", async () => {
      await open("wiki/page/Prices", ".wk-page", "?sqlite");
      await page.getByTitle("Wiki settings").click();
      const settings = page.locator(".wk-settings");
      await settings.waitFor();
      await press("k");
      await expect.poll(searches).toStrictEqual(APPS);
      await page.keyboard.press("Escape");
      await expect.poll(searches).toStrictEqual(NONE);
      await expect(settings.count()).resolves.toBe(1);
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached" });
    });

    it("is one with a window over the wiki's own search", async () => {
      await open("wiki", ".wk-stage");
      await press("k");
      await press("/");
      await page.locator(WINDOW).waitFor();
      await press("k");
      await expect.poll(searches).toStrictEqual(APPS);
      await page.keyboard.press("Escape");
      await expect.poll(searches).toStrictEqual(NONE);
    });
  });

  describe.each([
    { letter: "/", name: SHORTCUTS },
    { letter: "n", name: NEW_CHANNEL },
  ])("the one of $name", ({ letter, name }) => {
    it("opens nothing under a question, and leaves it to be answered", async () => {
      await open("c/sales", MESSAGE);
      await askToDelete();
      await expect(press(letter)).resolves.toBeTruthy();
      await expect(windows()).resolves.toStrictEqual([QUESTION]);
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
      await press(letter);
      await expect.poll(windows).toStrictEqual([name]);
    });

    it("takes the place of the search and of a window of the app", async () => {
      await open("c/sales", MESSAGE);
      await press("k");
      await expect.poll(searches).toStrictEqual(APPS);
      await press(letter);
      await expect.poll(windows).toStrictEqual([name]);
      await expect(searches()).resolves.toStrictEqual(NONE);
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
      await page.locator(".topbar__name").click();
      await expect.poll(windows).toStrictEqual(["#sales settings"]);
      await press(letter);
      await expect.poll(windows).toStrictEqual([name]);
    });

    it("opens over the wiki's settings, which stay", async () => {
      await open("wiki/page/Prices", ".wk-page", "?sqlite");
      await page.getByTitle("Wiki settings").click();
      const settings = page.locator(".wk-settings");
      await settings.waitFor();
      await press(letter);
      await expect.poll(windows).toStrictEqual([name]);
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
      await expect(settings.count()).resolves.toBe(1);
    });
  });

  describe.each(["/", "k", "n"])("the one of the key %s", (letter) => {
    it.each([
      { before: [], letter: "k", what: "the search" },
      { before: [SHORTCUTS], letter: "/", what: "the shortcuts" },
      { before: [NEW_CHANNEL], letter: "n", what: "a new channel" },
    ])(
      "changes nothing under a question that came up over $what",
      async ({ before, letter: first }) => {
        await open("c/sales", MESSAGE);
        await press(first);
        await askOver();
        const there = await searches();
        await press(letter);
        await expect(windows()).resolves.toStrictEqual([...before, QUESTION]);
        await expect(searches()).resolves.toStrictEqual(there);
        await expect(hasFocus(`${WINDOW} *`)).resolves.toBeTruthy();
        await page.keyboard.press("Escape");
        await expect.poll(windows).toStrictEqual(before);
      }
    );

    it("opens nothing with a window of the page open", async () => {
      await open("routines", ".cal__day", "?sqlite");
      await page.keyboard.press("n");
      await page.locator(WINDOW).waitFor();
      const before = await windows();
      await expect(press(letter)).resolves.toBeTruthy();
      await expect(windows()).resolves.toStrictEqual(before);
      await expect(searches()).resolves.toStrictEqual(NONE);
      await page.keyboard.press("Escape");
      await expect.poll(windows).toStrictEqual([]);
    });
  });

  it("opens or closes the keyboard shortcuts once while theirs is held down", async () => {
    await open("c/sales", MESSAGE);
    await expect(holdOn("/")).resolves.toBeTruthy();
    await expect(windows()).resolves.toStrictEqual([SHORTCUTS]);
    await expect(holdOn("/")).resolves.toBeTruthy();
    await expect.poll(windows).toStrictEqual([]);
  });

  describe("the one of the keyboard shortcuts, on another keyboard", () => {
    // With ⌘ down, many keyboards of a Mac name the key as if Shift weren't.
    const mac = key === "Meta";
    const asked = mac ? "/" : "?";

    it.each<Key & { what: string }>([
      { code: "IntlRo", what: "the slash of a Brazilian one", writes: "/" },
      { code: "NumpadDivide", what: "the slash of the numbers", writes: "/" },
      {
        code: "Slash",
        what: "the letter one has in that place",
        // An Arabic one, and a Spanish one of a Mac.
        writes: mac ? "ç" : "ظ",
      },
    ])("opens and closes them with $what", async (one) => {
      await open("c/sales", MESSAGE);
      await expect(pressOn(one)).resolves.toBeTruthy();
      await expect(windows()).resolves.toStrictEqual([SHORTCUTS]);
      await expect(pressOn(one)).resolves.toBeTruthy();
      await expect.poll(windows).toStrictEqual([]);
      await askToDelete();
      await expect(pressOn(one)).resolves.toBeTruthy();
      await expect(windows()).resolves.toStrictEqual([QUESTION]);
    });

    it.each<Key & { what: string }>([
      {
        code: "Slash",
        what: "the semicolon a Brazilian one has in that place",
        writes: ";",
      },
      // Ctrl and the hyphen make the page smaller.
      {
        code: "Slash",
        what: "the hyphen a German one has in that place",
        writes: "-",
      },
      {
        code: "Slash",
        held: ["Shift"],
        what: "the question mark of an American one",
        writes: asked,
      },
      {
        code: "IntlRo",
        held: ["Shift"],
        what: "the question mark of a Brazilian one",
        writes: asked,
      },
      {
        code: "Slash",
        held: ["Shift"],
        what: "the question mark an Arabic one has in that place",
        writes: "؟",
      },
      // Ctrl and it copy.
      {
        code: "KeyC",
        what: "a letter a Russian one has in another place",
        writes: "с",
      },
      // On Windows, AltGr comes as Ctrl and Alt.
      {
        code: "KeyQ",
        held: ["Alt"],
        what: "the slash a Brazilian one writes with AltGr",
        writes: "/",
      },
    ])("leaves $what alone, with them closed or open", async (one) => {
      await open("c/sales", MESSAGE);
      await expect(pressOn(one)).resolves.toBeFalsy();
      await expect(windows()).resolves.toStrictEqual([]);
      await press("/");
      await expect.poll(windows).toStrictEqual([SHORTCUTS]);
      await expect(pressOn(one)).resolves.toBeFalsy();
      await expect(windows()).resolves.toStrictEqual([SHORTCUTS]);
    });

    it("opens them with the slash a French one writes with Shift, but not on a Mac, where the question mark can come as one", async () => {
      await open("c/sales", MESSAGE);
      await expect(
        pressOn({ code: "Period", held: ["Shift"], writes: "/" })
      ).resolves.toBe(!mac);
      await expect(windows()).resolves.toStrictEqual(mac ? [] : [SHORTCUTS]);
    });
  });

  describe("the ones of the sidebar and of focus mode, on another keyboard", () => {
    it.each<{ b: Key; f: Key; what: string }>([
      {
        b: shifted("KeyB", "b", "B"),
        f: shifted("KeyF", "f", "F"),
        what: "an American or a Brazilian one",
      },
      {
        b: shifted("KeyB", "b", "b"),
        f: shifted("KeyF", "f", "f"),
        what: "the same with Caps Lock on",
      },
      {
        b: shifted("KeyN", "b", "B"),
        f: shifted("KeyY", "f", "F"),
        what: "a Dvorak one",
      },
      {
        b: shifted("KeyB", "b", "B"),
        f: shifted("KeyE", "f", "F"),
        what: "a Colemak one",
      },
      {
        b: shifted("Comma", "b", "B"),
        f: shifted("KeyQ", "f", "F"),
        what: "a Turkish F one",
      },
      {
        b: shifted("KeyB", "B", "И"),
        f: shifted("KeyF", "F", "А"),
        what: "a Russian one",
      },
      // The second is a mark that goes under a letter.
      {
        b: shifted("KeyB", "B", "भ"),
        f: shifted("KeyF", "F", "\u093C"),
        what: "a Hindi one",
      },
      // Two letters in one key, which the browser doesn't name, and a sign that by itself goes back a page.
      {
        b: shifted("KeyB", "B", "Unidentified"),
        f: shifted("KeyF", "F", "["),
        what: "an Arabic one",
      },
      // What the browser says of a key that an input method takes, off a Mac.
      {
        b: shifted("KeyB", "b", "Process"),
        f: shifted("KeyF", "f", "Process"),
        what: "a Japanese one",
      },
    ])("answer to the B and the F of $what", async ({ b, f }) => {
      await open("c/sales", MESSAGE);
      await expect(layout()).resolves.toStrictEqual(WHOLE);
      await expect(pressOn(b)).resolves.toBeTruthy();
      await expect(layout()).resolves.toStrictEqual({
        focus: false,
        sidebar: false,
      });
      await expect(pressOn(b)).resolves.toBeTruthy();
      await expect(layout()).resolves.toStrictEqual(WHOLE);
      await expect(pressOn(f)).resolves.toBeTruthy();
      await expect(layout()).resolves.toStrictEqual({
        focus: true,
        sidebar: true,
      });
      await expect(pressOn(f)).resolves.toBeTruthy();
      await expect(layout()).resolves.toStrictEqual(WHOLE);
    });

    // The browser has shortcuts of its own there: Ctrl+Shift+T opens the last tab closed.
    it.each<{ one: Key; what: string }>([
      { one: shifted("KeyB", "x", "X"), what: "the X of a Dvorak one" },
      { one: shifted("KeyF", "u", "U"), what: "the U of a Dvorak one" },
      { one: shifted("KeyF", "t", "T"), what: "the T of a Colemak one" },
      { one: shifted("KeyB", "ç", "Ç"), what: "the Ç of a Turkish F one" },
      { one: shifted("KeyF", "a", "A"), what: "the A of a Turkish F one" },
      { one: shifted("KeyF", "š", "Š"), what: "the Š of a Lithuanian one" },
    ])("leave $what alone, in their places", async ({ one }) => {
      await open("c/sales", MESSAGE);
      await expect(pressOn(one)).resolves.toBeFalsy();
      await expect(layout()).resolves.toStrictEqual(WHOLE);
    });
  });

  describe("the ones of the sidebar and of focus mode, held down", () => {
    it.each<{ letter: string; once: Layout; what: string }>([
      {
        letter: "B",
        once: { focus: false, sidebar: false },
        what: "hide the sidebar",
      },
      {
        letter: "F",
        once: { focus: true, sidebar: true },
        what: "go into focus mode",
      },
    ])(
      "$what once, keep the repeats from the browser, and undo it once pressed again",
      async ({ letter, once }) => {
        await open("c/sales", MESSAGE);
        await expect(layout()).resolves.toStrictEqual(WHOLE);
        await expect(holdWithShift(letter)).resolves.toBeTruthy();
        await expect(layout()).resolves.toStrictEqual(once);
        await expect(press(`Shift+${letter}`)).resolves.toBeTruthy();
        await expect(layout()).resolves.toStrictEqual(WHOLE);
        await expect(holdWithShift(letter)).resolves.toBeTruthy();
        await expect(layout()).resolves.toStrictEqual(once);
        await expect(holdWithShift(letter)).resolves.toBeTruthy();
        await expect(layout()).resolves.toStrictEqual(WHOLE);
      }
    );

    it("bring the sidebar out over the page once in focus mode, and take it back", async () => {
      await open("c/sales", MESSAGE);
      await press("Shift+F");
      await expect(isOver()).resolves.toBeFalsy();
      await expect(holdWithShift("B")).resolves.toBeTruthy();
      await expect(isOver()).resolves.toBeTruthy();
      await expect(holdWithShift("B")).resolves.toBeTruthy();
      await expect(isOver()).resolves.toBeFalsy();
    });

    it("do nothing under a window, and leave its keys to the browser", async () => {
      await open("c/sales", MESSAGE);
      await press("/");
      await expect.poll(windows).toStrictEqual([SHORTCUTS]);
      await expect(holdWithShift("B")).resolves.toBeFalsy();
      await expect(holdWithShift("F")).resolves.toBeFalsy();
      await expect(layout()).resolves.toStrictEqual(WHOLE);
    });
  });

  describe("the buttons of the sidebar and of focus mode, with Enter held down", () => {
    const FOCUS = ".topbar__focus";
    const IN_SIDEBAR = ".sidebar .workspace__actions button";
    const IN_RAIL = ".rail__expand";
    const CORNER = ".desk-corner button";
    const AS_IT_OPENS = { ...WHOLE, over: false };
    const IN_FOCUS = { focus: true, over: false, sidebar: true };
    const HIDDEN = { focus: false, over: false, sidebar: false };
    const enterFocus = async (): Promise<void> => {
      await press("Shift+F");
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
    };

    it.each([
      {
        before: AS_IT_OPENS,
        button: FOCUS,
        once: IN_FOCUS,
        screen: "c/sales",
        set: async (): Promise<void> => {},
        there: MESSAGE,
        what: "goes into focus mode, over a conversation",
      },
      {
        before: IN_FOCUS,
        button: ".topbar__peek",
        once: { ...IN_FOCUS, over: true },
        screen: "c/sales",
        set: enterFocus,
        there: MESSAGE,
        what: "brings the sidebar out, over a conversation in focus mode",
      },
      {
        before: IN_FOCUS,
        button: `${CORNER}:first-child`,
        once: { ...IN_FOCUS, over: true },
        screen: "board",
        set: enterFocus,
        there: ".bd-wrap",
        what: "brings the sidebar out, in the corner of the board in focus mode",
      },
      {
        before: HIDDEN,
        button: IN_RAIL,
        once: { ...HIDDEN, over: true },
        screen: "c/sales/t/offer",
        // Beside a thread, a window this narrow has no room for the sidebar.
        set: async (): Promise<void> => {
          await page.setViewportSize({ height: 900, width: 1000 });
          await expect.poll(state).toStrictEqual(HIDDEN);
        },
        there: ".side-panel--thread",
        what: "brings the sidebar out, in the rail of a narrow window",
      },
    ])(
      "the one that $what acts once, and again each time it is pressed",
      async ({ before, button, once, screen, set, there }) => {
        await open(screen, there);
        await set();
        await expect(state()).resolves.toStrictEqual(before);
        await page.locator(button).focus();
        await expect(hold("Enter")).resolves.toBeTruthy();
        await expect(state()).resolves.toStrictEqual(once);
        await hold("Enter");
        await expect(state()).resolves.toStrictEqual(before);
        await hold("Space");
        await expect(state()).resolves.toStrictEqual(once);
        await page.keyboard.press("Enter");
        await expect(state()).resolves.toStrictEqual(before);
        await page.locator(button).click();
        await expect(state()).resolves.toStrictEqual(once);
      }
    );

    // These leave the page as they are pressed.
    it("the ones that hide the sidebar and show it act once", async () => {
      await open("c/sales", MESSAGE);
      await page.locator(IN_SIDEBAR).focus();
      await hold("Enter");
      await expect(state()).resolves.toStrictEqual(HIDDEN);
      await page.locator(IN_RAIL).focus();
      await hold("Enter");
      await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
    });

    it("the ones that take the sidebar back and leave focus mode act once, in the corner of the board", async () => {
      await open("board", ".bd-wrap");
      await enterFocus();
      await press("Shift+B");
      await page.locator(IN_SIDEBAR).focus();
      await hold("Enter");
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
      await page.locator(`${CORNER}:last-child`).focus();
      await hold("Enter");
      await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
    });

    it("an Enter already down as the keyboard gets to those two presses neither", async () => {
      await open("board", ".bd-wrap");
      await enterFocus();
      await press("Shift+B");
      for (const button of [IN_SIDEBAR, `${CORNER}:last-child`]) {
        // oxlint-disable eslint/no-await-in-loop -- one after the other
        await page.keyboard.down("Enter");
        await page.locator(button).focus();
        await hold("Enter");
        await expect(state()).resolves.toStrictEqual({
          ...IN_FOCUS,
          over: true,
        });
        await page.locator(button).blur();
        // oxlint-enable eslint/no-await-in-loop
      }
    });
  });

  describe("the keyboard, once what it was on goes with the sidebar or with focus mode", () => {
    const IN_SIDEBAR = ".sidebar .workspace__actions button";
    const IN_RAIL = ".rail__expand";
    const OVER_CONVERSATION = ".topbar__peek";
    const CORNER = ".desk-corner button:first-child";
    const LEAVE = ".desk-corner button:last-child";
    const SHADE = ".desk-shade";
    const ROW = ".channel-row .nav-item";
    const FOCUS = ".topbar__focus";
    const MENU = ".mobile-nav";
    const BOARD = ".bd-wrap";
    const AS_IT_OPENS = { ...WHOLE, over: false };
    const IN_FOCUS = { focus: true, over: false, sidebar: true };
    const HIDDEN = { focus: false, over: false, sidebar: false };
    const focusMode = async (): Promise<void> => {
      await press("Shift+F");
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
    };
    const THREAD = "c/sales/t/offer";
    const PANEL = ".side-panel--thread";
    const FIELD = `${PANEL} ${MESSAGE}`;
    // Over a conversation with a thread beside it.
    const OF_CONVERSATION = `.composer textarea:not(${FIELD})`;
    const openThread = async (): Promise<void> => {
      await goOn(THREAD, PANEL);
    };
    // Beside a thread, a window this narrow has no room for the sidebar.
    const narrow = async (): Promise<void> => {
      await page.setViewportSize({ height: 900, width: 1000 });
      await expect.poll(state).toStrictEqual(HIDDEN);
    };

    it.each(["Enter", "Space"])(
      "goes with %s from the button that hides the sidebar to the one that shows it, and back",
      async (one) => {
        await open("c/sales", MESSAGE);
        await goTo(IN_SIDEBAR);
        for (let times = 0; times < 2; times += 1) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await page.keyboard.press(one);
          await expectKeyboardOn(IN_RAIL);
          await expect(state()).resolves.toStrictEqual(HIDDEN);
          await page.keyboard.press(one);
          await expectKeyboardOn(IN_SIDEBAR);
          await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
          // oxlint-enable eslint/no-await-in-loop
        }
      }
    );

    it("goes there without the motion too", async () => {
      await open("c/sales", MESSAGE);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await goTo(IN_SIDEBAR);
      await page.keyboard.press("Enter");
      await expectKeyboardOn(IN_RAIL);
      await expect(state()).resolves.toStrictEqual(HIDDEN);
      await page.keyboard.press("Enter");
      await expectKeyboardOn(IN_SIDEBAR);
      await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
    });

    it("presses nothing there while the same Enter is still down", async () => {
      await open("board", ".bd-wrap");
      await goTo(IN_SIDEBAR);
      await hold("Enter");
      await expectKeyboardOn(IN_RAIL);
      await expect(state()).resolves.toStrictEqual(HIDDEN);
      await hold("Enter");
      await expectKeyboardOn(IN_SIDEBAR);
      await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
      await focusMode();
      await expectKeyboardOn(CORNER);
      await page.keyboard.press("Enter");
      await goTo(IN_SIDEBAR);
      await hold("Enter");
      await expectKeyboardOn(CORNER);
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
      await goTo(LEAVE);
      await hold("Enter");
      await expectKeyboardOn(IN_SIDEBAR);
      await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
    });

    describe.each([
      {
        before: IN_FOCUS,
        button: OVER_CONVERSATION,
        screen: "c/sales",
        set: focusMode,
        there: MESSAGE,
        where: "over a conversation in focus mode",
      },
      {
        before: IN_FOCUS,
        button: CORNER,
        screen: "board",
        set: focusMode,
        there: ".bd-wrap",
        where: "over the board in focus mode",
      },
      {
        before: HIDDEN,
        button: IN_RAIL,
        screen: "c/sales/t/offer",
        set: narrow,
        there: ".side-panel--thread",
        where: "in a narrow window",
      },
    ])("with the sidebar $where", ({ before, button, screen, set, there }) => {
      it.each([
        { at: IN_SIDEBAR, how: "Enter on its button", key: "Enter" },
        { at: IN_SIDEBAR, how: "Space on its button", key: "Space" },
        { at: SHADE, how: "Enter on what is beside it", key: "Enter" },
        { at: ROW, how: "Esc from inside it", key: "Escape" },
        { at: ROW, how: "its shortcut from inside it", key: "Shift+B" },
      ])(
        "goes back to the button that brought it as $how takes it back",
        async ({ at, key: one }) => {
          await open(screen, there);
          await set();
          await goTo(button);
          await page.keyboard.press("Enter");
          await expect(state()).resolves.toStrictEqual({
            ...before,
            over: true,
          });
          await expectKeyboardOn(button);
          await goTo(at);
          await (one === "Shift+B" ? press(one) : page.keyboard.press(one));
          await expectKeyboardOn(button);
          await expect(state()).resolves.toStrictEqual(before);
        }
      );
    });

    it.each([
      { after: AS_IT_OPENS, now: IN_SIDEBAR, was: "out" },
      { after: HIDDEN, now: IN_RAIL, was: "hidden" },
    ])(
      "goes from the corner to the sidebar's button as focus mode ends, with the sidebar $was before it",
      async ({ after, now, was }) => {
        await open("board", ".bd-wrap");
        if (was === "hidden") {
          await press("Shift+B");
        }
        await press("Shift+F");
        await goTo(LEAVE);
        await page.keyboard.press("Enter");
        await expectKeyboardOn(now);
        await expect(state()).resolves.toStrictEqual(after);
        // The same with the sidebar over the page.
        await press("Shift+F");
        await press("Shift+B");
        await goTo(LEAVE);
        await page.keyboard.press("Space");
        await expectKeyboardOn(now);
        await expect(state()).resolves.toStrictEqual(after);
        // And from the list, which goes only where the sidebar was hidden.
        await press("Shift+F");
        await press("Shift+B");
        await goTo(ROW);
        await press("Shift+F");
        await expectKeyboardOn(was === "hidden" ? now : ROW);
        await expect(state()).resolves.toStrictEqual(after);
      }
    );

    it("goes to the page's own button when what is picked in the sidebar over it opens another", async () => {
      await open("c/sales", MESSAGE);
      await focusMode();
      await goTo(OVER_CONVERSATION);
      await page.keyboard.press("Enter");
      await inRail("Board").focus();
      await page.keyboard.press("Enter");
      await page.locator(".bd-wrap").waitFor();
      await expectKeyboardOn(CORNER);
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
    });

    it("goes to the page itself where none of the buttons is", async () => {
      await open("c/sales", MESSAGE);
      // As with a conversation that is gone.
      await page.addStyleTag({
        content: `${OVER_CONVERSATION} { display: none }`,
      });
      await focusMode();
      await press("Shift+B");
      await goTo(ROW);
      await page.keyboard.press("Escape");
      await expect.poll(async () => await hasFocus("main")).toBeTruthy();
      await expect(state()).resolves.toStrictEqual(IN_FOCUS);
    });

    it("stays in the message with the shortcuts, and with the Esc that takes the sidebar back", async () => {
      await open("c/sales", MESSAGE);
      await page.locator(MESSAGE).focus();
      for (const { after, one } of [
        { after: HIDDEN, one: "Shift+B" },
        { after: AS_IT_OPENS, one: "Shift+B" },
        { after: IN_FOCUS, one: "Shift+F" },
        { after: { ...IN_FOCUS, over: true }, one: "Shift+B" },
        { after: IN_FOCUS, one: "Escape" },
        { after: AS_IT_OPENS, one: "Shift+F" },
      ]) {
        // oxlint-disable eslint/no-await-in-loop -- one after the other
        await (one === "Escape" ? page.keyboard.press(one) : press(one));
        await expect(state()).resolves.toStrictEqual(after);
        await expect(hasFocus(MESSAGE)).resolves.toBeTruthy();
        // oxlint-enable eslint/no-await-in-loop
      }
    });

    it("stays in the message once it goes there, however the page is drawn again", async () => {
      await open("c/sales", MESSAGE);
      await goTo(IN_SIDEBAR);
      await page.keyboard.press("Enter");
      await expectKeyboardOn(IN_RAIL);
      await page.locator(MESSAGE).focus();
      await page.setViewportSize({ height: 900, width: 1000 });
      await page.waitForTimeout(150);
      await expect(hasFocus(MESSAGE)).resolves.toBeTruthy();
    });

    it("goes to the page itself also while the drawer of a narrow window still slides away", async () => {
      await open("c/sales", MESSAGE);
      // As far as the test goes, it never gets there.
      await page.addStyleTag({
        content: ".sidebar { transition-duration: 3600s !important }",
      });
      await goTo(ROW);
      await resizeTo(700);
      await expect.poll(async () => await hasFocus("main")).toBeTruthy();
      const { width, x } = (await page.locator(ROW).boundingBox())!;
      expect(x + width).toBeGreaterThan(0);
    });

    const click = async (what: string): Promise<void> => {
      // Beside the sidebar, for what is under all of the page.
      await page
        .locator(what)
        .click(what === SHADE ? { position: { x: 900, y: 500 } } : {});
    };

    it("isn't brought to a button by the mouse, not even from the one that is clicked", async () => {
      await open("board", ".bd-wrap");
      const lost = true;
      for (const isUnderKeyboard of [false, true]) {
        // oxlint-disable eslint/no-await-in-loop -- one after the other
        for (const { after, button } of [
          { after: HIDDEN, button: IN_SIDEBAR },
          { after: AS_IT_OPENS, button: IN_RAIL },
        ]) {
          if (isUnderKeyboard) {
            await goTo(button);
          }
          await click(button);
          await expect.poll(stateAndLost).toStrictEqual({ ...after, lost });
        }
      }
      await focusMode();
      for (const button of [IN_SIDEBAR, SHADE]) {
        await click(CORNER);
        await expect.poll(isOver).toBeTruthy();
        await click(button);
        await expect.poll(stateAndLost).toStrictEqual({ ...IN_FOCUS, lost });
        // oxlint-enable eslint/no-await-in-loop
      }
      await click(LEAVE);
      await expect.poll(stateAndLost).toStrictEqual({ ...AS_IT_OPENS, lost });
    });

    it("isn't brought to one as the mouse picks another page in the sidebar", async () => {
      await open("c/sales", MESSAGE);
      await page.locator(MESSAGE).focus();
      await inRail("Board").click();
      await page.locator(".bd-wrap").waitFor();
      await page.waitForTimeout(150);
      await expect(hasFocus(IN_SIDEBAR)).resolves.toBeFalsy();
      await focusMode();
      await click(CORNER);
      await expect.poll(isOver).toBeTruthy();
      await inRail("Knowledge").click();
      await expect.poll(state).toStrictEqual(IN_FOCUS);
      await page.waitForTimeout(150);
      await expect(hasFocus(CORNER)).resolves.toBeFalsy();
    });

    describe("as what was opened from the sidebar closes", () => {
      const NEW = '.sidebar [title^="New channel"]';
      const GO_TO = ".rail__item:has(+ .desk-bell)";
      const BELL = ".desk-bell";
      const LIST = ".notices";
      const ESC = "Escape";
      const X = `:is(${WINDOW}, ${LIST}) header [title="Close"]`;
      const A_WINDOW = { at: NEW, opens: WINDOW, what: "a window" };
      const SEARCH = { at: GO_TO, opens: APP, what: "the search" };
      const THE_BELL = { at: BELL, opens: LIST, what: "the bell's list" };
      const closeWith = async (how: string, opens: string): Promise<void> => {
        if (how === ESC) {
          await page.keyboard.press(ESC);
        } else {
          await goTo(X);
          await page.keyboard.press("Enter");
        }
        await page.locator(opens).waitFor({ state: "detached" });
      };

      it.each([
        { ...A_WINDOW, how: ESC },
        { ...A_WINDOW, how: "its X" },
        { ...SEARCH, how: ESC },
        { ...THE_BELL, how: ESC },
        { ...THE_BELL, how: "its X" },
      ])(
        "goes to the page itself once $what closes with $how, in a window that got so narrow that its button is in the closed drawer",
        async ({ at, how, opens }) => {
          await open("c/sales", MESSAGE);
          await openFrom(at, opens);
          await narrowToDrawer();
          await closeWith(how, opens);
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
          await expect(opensNothing(opens)).resolves.toBeTruthy();
        }
      );

      it.each([A_WINDOW, SEARCH])(
        "goes there once $what closes, opened from the drawer, which closed by itself",
        async ({ at, opens }) => {
          await open("c/sales", MESSAGE);
          await openDrawer();
          await openFrom(at, opens);
          await page.locator(".app.is-nav-open").waitFor({ state: "detached" });
          await closeWith(ESC, opens);
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
          await expect(opensNothing(opens)).resolves.toBeTruthy();
        }
      );

      it.each([
        { ...A_WINDOW, how: ESC },
        { ...A_WINDOW, how: "its X" },
        { ...SEARCH, how: ESC },
        { ...THE_BELL, how: ESC },
        { ...THE_BELL, how: "its X" },
      ])(
        "goes back to its button once $what closes with $how, while that is on the screen",
        async ({ at, how, opens }) => {
          await open("c/sales", MESSAGE);
          await openFrom(at, opens);
          await closeWith(how, opens);
          await expectKeyboardOn(at);
          // As it is again in a window that widens before.
          await openFrom(at, opens);
          await narrowToDrawer();
          await resizeTo(1000);
          await closeWith(how, opens);
          await expect
            .poll(async () => await hasFocus(`${at}:focus-visible`))
            .toBeTruthy();
        }
      );

      it("goes there each time, with the next ones opened from there", async () => {
        await open("c/sales", MESSAGE);
        await openDrawer();
        await openFrom(GO_TO, APP);
        // The list of the bell takes the place of the search, and so do the shortcuts.
        for (const { name, opens } of [
          { name: "Notifications", opens: LIST },
          { name: SHORTCUTS, opens: WINDOW },
        ]) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await page.keyboard.type(name);
          await page.locator(APP).getByText(name).first().waitFor();
          await page.keyboard.press("Enter");
          await page.locator(opens).waitFor();
          await closeWith(ESC, opens);
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
          await press("K");
          await page.locator(APP).waitFor();
          // oxlint-enable eslint/no-await-in-loop
        }
        await closeWith(ESC, APP);
        await expect.poll(async () => await hasFocus("main")).toBeTruthy();
        await expect(opensNothing(APP)).resolves.toBeTruthy();
      });

      it.each([
        { at: FOCUS, screen: "c/sales", there: MESSAGE },
        { at: OVER_CONVERSATION, screen: "c/sales", there: MESSAGE },
        { at: CORNER, screen: "board", there: BOARD },
      ])(
        "goes there once the search closes, opened over $at, which went as the window narrowed",
        async ({ at, screen, there }) => {
          await open(screen, there);
          await focusMode();
          await goTo(at);
          await press("K");
          await page.locator(APP).waitFor();
          await narrowToDrawer();
          await closeWith(ESC, APP);
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
          await expect(opensNothing(APP)).resolves.toBeTruthy();
        }
      );

      it("goes to the sidebar's button once the search closes, opened over the menu's, which went as the window widened", async () => {
        await open("c/sales", MESSAGE);
        await resizeTo(700);
        await goTo(MENU);
        await press("K");
        await page.locator(APP).waitFor();
        await resizeTo(1000);
        await closeWith(ESC, APP);
        await expectKeyboardOn(IN_SIDEBAR);
        await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
      });

      it("doesn't open the bell's list again with the Enter still held down on its X", async () => {
        await open("c/sales", MESSAGE);
        await openFrom(BELL, LIST);
        await goTo(X);
        await hold("Enter");
        await expectKeyboardOn(BELL);
        await expect(page.locator(LIST).count()).resolves.toBe(0);
        await page.keyboard.press("Enter");
        await page.locator(LIST).waitFor();
      });

      it("goes back to the bell in the drawer, which its list leaves open", async () => {
        await open("c/sales", MESSAGE);
        await openDrawer();
        await openFrom(BELL, LIST);
        await closeWith(ESC, LIST);
        await expect
          .poll(async () => await hasFocus(`${BELL}:focus-visible`))
          .toBeTruthy();
      });

      it("goes back to the window under the one that closes, and to the page once that closes too", async () => {
        await open("c/sales", MESSAGE);
        await openFrom(NEW, WINDOW);
        await askOver();
        await narrowToDrawer();
        await page.keyboard.press(ESC);
        await expect.poll(windows).toStrictEqual([NEW_CHANNEL]);
        await expect
          .poll(async () => await hasFocus(`${WINDOW} *`))
          .toBeTruthy();
        await closeWith(ESC, WINDOW);
        await expect.poll(async () => await hasFocus("main")).toBeTruthy();
        await expect(opensNothing(WINDOW)).resolves.toBeTruthy();
      });

      it("goes to the button that shows the sidebar, where its list was hidden meanwhile", async () => {
        await open(THREAD, PANEL);
        await openFrom(NEW, WINDOW);
        await narrow();
        await closeWith(ESC, WINDOW);
        await expectKeyboardOn(IN_RAIL);
        await expect(state()).resolves.toStrictEqual(HIDDEN);
      });

      it("shows nothing to the mouse, which closes them without the keyboard going to a button", async () => {
        await open("c/sales", MESSAGE);
        await openDrawer();
        await page.locator(NEW).click();
        await page.locator(WINDOW).waitFor();
        await page.locator(X).click();
        await page.locator(WINDOW).waitFor({ state: "detached" });
        await expect.poll(async () => await hasFocus("main")).toBeTruthy();
        await expect(
          page
            .locator("main")
            .evaluate((main) => getComputedStyle(main).outlineStyle)
        ).resolves.toBe("none");
        await resizeTo(1400);
        await page.locator(BELL).click();
        await page.locator(LIST).waitFor();
        await page.locator(X).click();
        await page.locator(LIST).waitFor({ state: "detached" });
        await expect(staysNowhere()).resolves.toBeTruthy();
      });
    });

    describe("as the sidebar goes, or comes back, by itself", () => {
      const EDGE = ".sidebar-resize";

      it.each(["pressed", "held down"])(
        "goes to the button that hides it as Esc, %s, closes the thread that took its room",
        async (how) => {
          await open(THREAD, PANEL);
          await narrow();
          await goTo(IN_RAIL);
          await (how === "pressed"
            ? page.keyboard.press("Escape")
            : hold("Escape"));
          await expectKeyboardOn(IN_SIDEBAR);
          await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
          await page.keyboard.press("Enter");
          await expectKeyboardOn(IN_RAIL);
          await expect(state()).resolves.toStrictEqual(HIDDEN);
        }
      );

      it("goes there with two Esc from inside it, over the page", async () => {
        await open(THREAD, PANEL);
        await narrow();
        await goTo(IN_RAIL);
        await page.keyboard.press("Enter");
        await expect.poll(isOver).toBeTruthy();
        await goTo(ROW);
        await page.keyboard.press("Escape");
        await expectKeyboardOn(IN_RAIL);
        await expect(state()).resolves.toStrictEqual(HIDDEN);
        await page.keyboard.press("Escape");
        await expectKeyboardOn(IN_SIDEBAR);
        await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
      });

      it("goes there as the window gets room for both", async () => {
        await open(THREAD, PANEL);
        await narrow();
        await goTo(IN_RAIL);
        await resizeTo(1400);
        await expectKeyboardOn(IN_SIDEBAR);
        await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
      });

      it.each([
        { at: IN_SIDEBAR, what: "the button that hides it" },
        { at: ROW, what: "its list" },
        { at: EDGE, what: "its edge" },
      ])(
        "goes from $what to the button that shows it as the window loses that room",
        async ({ at }) => {
          await open(THREAD, PANEL);
          await goTo(at);
          await narrow();
          await expectKeyboardOn(IN_RAIL);
          await expect(state()).resolves.toStrictEqual(HIDDEN);
        }
      );

      it("goes from its list to the button that brought it over the page, in focus mode", async () => {
        await open(THREAD, PANEL);
        await focusMode();
        await press("Shift+B");
        await expect.poll(isOver).toBeTruthy();
        await goTo(ROW);
        await resizeTo(1000);
        await expectKeyboardOn(OVER_CONVERSATION);
        await expect(state()).resolves.toStrictEqual({
          ...IN_FOCUS,
          sidebar: false,
        });
      });

      it("goes from its list to the button that brought it over the page, where it was hidden before", async () => {
        await open(THREAD, PANEL);
        await narrow();
        await page.keyboard.press("Escape");
        await expect.poll(state).toStrictEqual(AS_IT_OPENS);
        await press("Shift+B");
        await expect(state()).resolves.toStrictEqual(HIDDEN);
        // Only beside it does the same shortcut bring the sidebar over the page.
        await openThread();
        await press("Shift+B");
        await expect.poll(isOver).toBeTruthy();
        await goTo(ROW);
        await resizeTo(1400);
        await expectKeyboardOn(IN_RAIL);
        await expect(state()).resolves.toStrictEqual(HIDDEN);
      });

      it("goes to the page itself as the window gets, at once, so narrow that it is a drawer", async () => {
        await open(THREAD, PANEL);
        await goTo(ROW);
        await resizeTo(700);
        await expect.poll(async () => await hasFocus("main")).toBeTruthy();
      });

      describe("little by little, until it is a drawer", () => {
        it.each([
          { at: IN_RAIL, beside: true, what: "the button that shows it" },
          { at: ROW, beside: false, what: "its list" },
          { at: IN_SIDEBAR, beside: false, what: "the button that hides it" },
          { at: EDGE, beside: false, what: "its edge" },
        ])("goes from $what to the page itself", async ({ at, beside }) => {
          await (beside ? open(THREAD, PANEL) : open("c/sales", MESSAGE));
          await resizeTo(1000);
          await goTo(at);
          await narrowToDrawer();
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("goes there from its list, over the page", async () => {
          await open(THREAD, PANEL);
          await narrow();
          await goTo(IN_RAIL);
          await page.keyboard.press("Enter");
          await expect.poll(isOver).toBeTruthy();
          await goTo(ROW);
          await narrowToDrawer();
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
        });

        it("goes there also when the browser lets go of it before", async () => {
          await open(THREAD, PANEL);
          await narrow();
          await goTo(IN_RAIL);
          await page.addStyleTag({
            content: `${IN_RAIL} { display: none }`,
          });
          await expect.poll(stateAndLost).toStrictEqual({
            ...HIDDEN,
            lost: true,
          });
          await narrowToDrawer();
          await expect.poll(async () => await hasFocus("main")).toBeTruthy();
        });

        it("goes from the list of the drawer to the button that shows it as the window widens, where it is hidden", async () => {
          await open("c/sales", MESSAGE);
          await press("Shift+B");
          await expect(state()).resolves.toStrictEqual(HIDDEN);
          await resizeTo(700);
          await page.locator(".mobile-nav").click();
          await page.locator(".app.is-nav-open").waitFor();
          await goTo(ROW);
          await resizeTo(1000);
          await expectKeyboardOn(IN_RAIL);
        });

        it("stays in the message, and is not brought back as the window widens", async () => {
          await open("c/sales", MESSAGE);
          await goTo(ROW);
          await goTo(MESSAGE);
          await narrowToDrawer();
          await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
          await resizeTo(1400);
          await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
        });

        it("stays in the message also when the browser doesn't say that it went there", async () => {
          await open("c/sales", MESSAGE);
          await goTo(ROW);
          // As in a window behind another, for what takes the focus by itself.
          await page.evaluate(() => {
            addEventListener(
              "focusin",
              (event) => {
                event.stopPropagation();
              },
              true
            );
          });
          await page.locator(MESSAGE).focus();
          await narrowToDrawer();
          await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
        });

        it("stays in the list of the drawer while that is open", async () => {
          await open("c/sales", MESSAGE);
          await resizeTo(700);
          await page.locator(".mobile-nav").click();
          await page.locator(".app.is-nav-open").waitFor();
          await goTo(ROW);
          await resizeTo(1000);
          await expect(keeps(page.locator(ROW))).resolves.toBeTruthy();
          await narrowToDrawer();
          await expect(keeps(page.locator(ROW))).resolves.toBeTruthy();
        });

        describe("from the buttons of focus mode", () => {
          const ON_BOARD = { screen: "board", there: BOARD };
          const ON_CHANNEL = { screen: "c/sales", there: MESSAGE };
          const BUTTONS = `${OVER_CONVERSATION}, ${FOCUS}, .desk-corner, ${SHADE}`;
          const isAnyShown = async (): Promise<boolean> =>
            (await page.locator(BUTTONS).filter({ visible: true }).count()) > 0;

          it.each([
            { ...ON_CHANNEL, where: "over a conversation" },
            { ...ON_BOARD, where: "over the board" },
          ])(
            "has none of them $where, where the menu brings the sidebar, and has them back as it widens",
            async ({ screen, there }) => {
              await open(screen, there, "?harvest");
              await focusMode();
              await press("Shift+B");
              await expect.poll(isOver).toBeTruthy();
              await expect(isAnyShown()).resolves.toBeTruthy();
              await narrowToDrawer();
              for (const width of [700, 760, 390]) {
                // oxlint-disable eslint/no-await-in-loop -- one after the other
                await resizeTo(width);
                await expect(isAnyShown()).resolves.toBeFalsy();
                // oxlint-enable eslint/no-await-in-loop
              }
              await page.locator(MENU).click();
              await page.locator(".app.is-nav-open").waitFor();
              // Nor the one that collapses the sidebar, in the drawer.
              await expect(
                page.locator(IN_SIDEBAR).isVisible()
              ).resolves.toBeFalsy();
              // To another page: over the same one, the sidebar would still be out as it widens.
              await row("harvest").click();
              await page.locator(".app.is-nav-open").waitFor({
                state: "detached",
              });
              await isOpen("harvest");
              await resizeTo(761);
              await page.locator(FOCUS).click();
              await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
            }
          );

          it.each([
            {
              ...ON_CHANNEL,
              at: FOCUS,
              before: AS_IT_OPENS,
              what: "the one that goes into it",
            },
            {
              ...ON_CHANNEL,
              at: FOCUS,
              before: IN_FOCUS,
              what: "the one that leaves it",
            },
            {
              ...ON_CHANNEL,
              at: OVER_CONVERSATION,
              before: IN_FOCUS,
              what: "the one that brings the sidebar out",
            },
            {
              ...ON_BOARD,
              at: CORNER,
              before: IN_FOCUS,
              what: "the one that brings the sidebar out, in the corner of the board",
            },
            {
              ...ON_BOARD,
              at: LEAVE,
              before: IN_FOCUS,
              what: "the one that leaves it, in the corner of the board",
            },
            {
              ...ON_BOARD,
              at: SHADE,
              before: { ...IN_FOCUS, over: true },
              what: "what is beside the sidebar over the page",
            },
          ])(
            "goes from $what to the page itself, where Enter does nothing",
            async ({ at, before, screen, there }) => {
              await open(screen, there);
              if (before.focus) {
                await focusMode();
              }
              if (before.over) {
                await press("Shift+B");
              }
              await expect.poll(state).toStrictEqual(before);
              await goTo(at);
              await narrowToDrawer();
              await expect
                .poll(async () => await hasFocus("main"))
                .toBeTruthy();
              await page.keyboard.press("Enter");
              await expect(keeps(page.locator("main"))).resolves.toBeTruthy();
              await expect(state()).resolves.toStrictEqual(before);
            }
          );

          it("stays in the message that the keyboard went on to", async () => {
            await open("c/sales", MESSAGE);
            await focusMode();
            await goTo(OVER_CONVERSATION);
            await goTo(MESSAGE);
            await narrowToDrawer();
            await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
            await resizeTo(1400);
            await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
          });

          it.each([
            { ...ON_CHANNEL, at: OVER_CONVERSATION, where: "a conversation" },
            { ...ON_BOARD, at: CORNER, where: "the board" },
          ])(
            "isn't brought to the page by the mouse, over $where",
            async ({ at, screen, there }) => {
              await open(screen, there);
              await focusMode();
              await goTo(at);
              await click(at);
              await expect.poll(isOver).toBeTruthy();
              await expect(hasFocus(at)).resolves.toBeTruthy();
              await narrowToDrawer();
              await expect
                .poll(async () => await hasFocus("body"))
                .toBeTruthy();
              await expect(staysNowhere()).resolves.toBeTruthy();
            }
          );
        });

        it.each([
          { before: AS_IT_OPENS, now: IN_SIDEBAR, where: "beside the page" },
          { before: HIDDEN, now: IN_RAIL, where: "hidden" },
          { before: IN_FOCUS, now: OVER_CONVERSATION, where: "in focus mode" },
        ])(
          "goes from the menu's button to the sidebar's as the window widens, with the sidebar $where",
          async ({ before, now }) => {
            await open("c/sales", MESSAGE);
            if (before !== AS_IT_OPENS) {
              await press(before.focus ? "Shift+F" : "Shift+B");
            }
            await expect.poll(state).toStrictEqual(before);
            await resizeTo(700);
            await goTo(MENU);
            await resizeTo(1000);
            await expectKeyboardOn(now);
          }
        );

        it("isn't brought to the page by the mouse, whatever it clicked before", async () => {
          await open(THREAD, PANEL);
          await narrow();
          for (const isUnderKeyboard of [false, true]) {
            // oxlint-disable eslint/no-await-in-loop -- one after the other
            if (isUnderKeyboard) {
              await goTo(IN_RAIL);
            }
            await click(IN_RAIL);
            await expect.poll(isOver).toBeTruthy();
            await click(IN_RAIL);
            await expect.poll(state).toStrictEqual(HIDDEN);
            await expect(hasFocus(IN_RAIL)).resolves.toBeTruthy();
            await narrowToDrawer();
            await expect.poll(async () => await hasFocus("body")).toBeTruthy();
            await expect(staysNowhere()).resolves.toBeTruthy();
            await narrow();
            // oxlint-enable eslint/no-await-in-loop
          }
        });

        // The field of a group's name, which only an installation on SQLite has.
        const NAME = ".channel-group__name";
        const nameGroup = async (): Promise<void> => {
          await page.locator(ROW).click({ button: "right" });
          await page.getByText("New group with this channel").click();
          await expect.poll(async () => await hasFocus(NAME)).toBeTruthy();
        };

        it("stays in a field of a phone that is turned, with the keyboard on the screen", async () => {
          await open("c/sales", MESSAGE, "?sqlite");
          await resizeTo(844);
          await onTablet();
          await nameGroup();
          await resizeTo(390);
          await expect(keeps(page.locator(NAME))).resolves.toBeTruthy();
        });

        it("isn't brought to a button once the field it was on is gone", async () => {
          await open("c/sales", MESSAGE, "?sqlite");
          await resizeTo(700);
          await page.locator(".mobile-nav").click();
          await page.locator(".app.is-nav-open").waitFor();
          await nameGroup();
          await page.keyboard.press("Enter");
          await page.locator(NAME).waitFor({ state: "detached" });
          await expect(hasFocus("body")).resolves.toBeTruthy();
          await resizeTo(1000);
          await expect(staysNowhere()).resolves.toBeTruthy();
        });
      });

      it("goes to the field of the thread that opens, which takes it for itself", async () => {
        await open("c/sales", MESSAGE);
        await resizeTo(1000);
        await goTo(ROW);
        await openThread();
        await expect.poll(state).toStrictEqual(HIDDEN);
        await expectKeyboardOn(FIELD);
        await page.waitForTimeout(150);
        await expect(hasFocus(FIELD)).resolves.toBeTruthy();
      });

      it("goes to the button that shows it where what opens leaves it alone, as a thread on a tablet", async () => {
        await open("c/sales", MESSAGE);
        await resizeTo(1000);
        await onTablet();
        await goTo(ROW);
        await openThread();
        await expectKeyboardOn(IN_RAIL);
        await expect(state()).resolves.toStrictEqual(HIDDEN);
      });

      it("stays where it is when that doesn't go", async () => {
        await open(THREAD, PANEL);
        for (const stay of [inRail("Board"), page.locator(OF_CONVERSATION)]) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await page.keyboard.press("Tab");
          await stay.focus();
          await narrow();
          await expect(keeps(stay)).resolves.toBeTruthy();
          await page.keyboard.press("Escape");
          await expect.poll(state).toStrictEqual(AS_IT_OPENS);
          await expect(keeps(stay)).resolves.toBeTruthy();
          await openThread();
          await resizeTo(1400);
          await expect.poll(state).toStrictEqual(AS_IT_OPENS);
          // oxlint-enable eslint/no-await-in-loop
        }
      });

      it("isn't brought to a button from the thread's own field, which goes with the thread", async () => {
        await open(THREAD, PANEL);
        await narrow();
        await goTo(FIELD);
        await page.keyboard.press("Escape");
        await expect.poll(state).toStrictEqual(AS_IT_OPENS);
        await page.waitForTimeout(150);
        await expect(hasFocus(".sidebar *")).resolves.toBeFalsy();
      });

      it("isn't brought to a button by what goes from the list for another reason", async () => {
        // Loaded before, it comes at once.
        await open("board", ".bd-wrap");
        await goOn("c/sales", MESSAGE);
        // As with a row that is only there for the page that is open.
        await page.addStyleTag({
          content: ".app:not(:has(.composer)) .channel-row { display: none }",
        });
        await goTo(ROW);
        await goOn("board", ".bd-wrap");
        await expect.poll(stateAndLost).toStrictEqual({
          ...AS_IT_OPENS,
          lost: true,
        });
      });

      it("isn't brought to a button by the mouse, whatever it clicked before", async () => {
        const lost = true;
        await open("c/sales", MESSAGE);
        await resizeTo(1000);
        await onTablet();
        await click(ROW);
        await expect(hasFocus(ROW)).resolves.toBeTruthy();
        await openThread();
        await expect.poll(stateAndLost).toStrictEqual({ ...HIDDEN, lost });
        await click(IN_RAIL);
        await expect.poll(isOver).toBeTruthy();
        await click(IN_RAIL);
        await expect.poll(state).toStrictEqual(HIDDEN);
        await expect(hasFocus(IN_RAIL)).resolves.toBeTruthy();
        await resizeTo(1400);
        await expect.poll(stateAndLost).toStrictEqual({ ...AS_IT_OPENS, lost });
        await narrow();
        await goTo(IN_RAIL);
        await click(`${PANEL} [aria-label="Close the thread"]`);
        await expect.poll(stateAndLost).toStrictEqual({ ...AS_IT_OPENS, lost });
      });
    });

    describe("as what is beside a conversation closes", () => {
      const BESIDE = ".side-panel";
      const CLOSE = `${BESIDE} > header > button:last-child`;
      const EXPAND = `${BESIDE} [aria-label="Expand"]`;
      const ARCHIVE = `${PANEL} [aria-label="Archive thread"]`;
      const PEOPLE = ".in-room";
      const LEAVE_PEOPLE = `${PEOPLE} [aria-label="Close"]`;
      const ANSWER = '[data-use="work_answer"]';
      const FILE: Panel = { id: "gone", kind: "artifact" };
      const PANELS: { panel: Panel; what: string }[] = [
        { panel: FILE, what: "a file" },
        {
          panel: { agentId: "cedar", kind: "service", name: "site" },
          what: "a service",
        },
        {
          panel: { agentId: "cedar", kind: "browser" },
          what: "an agent's browser",
        },
        { panel: { id: "gone", kind: "picture" }, what: "a picture" },
        { panel: { job: "gone", kind: "work" }, what: "a piece of work" },
      ];
      const show = async (panel: Panel): Promise<void> => {
        await page.evaluate((one) => {
          window.heldEsc!.beside(one);
        }, panel);
        await page.locator(CLOSE).waitFor();
      };
      const closed = async (): Promise<void> => {
        await page.locator(BESIDE).waitFor({ state: "detached" });
      };
      // What the conversation's own field has once someone goes on typing.
      const written = async (): Promise<string> => {
        await closed();
        await page.keyboard.type("Hi");
        return await page.locator(OF_CONVERSATION).inputValue();
      };
      const isOnPage = async (): Promise<boolean> => {
        await closed();
        return await hasFocus("main");
      };

      it.each([
        { how: "pressed", width: 1400 },
        { how: "held down", width: 1400 },
        { how: "pressed", width: 1000 },
        { how: "held down", width: 1000 },
      ])(
        "goes from the field of a thread to the conversation's with Esc, $how, $width pixels wide",
        async ({ how, width }) => {
          await open(THREAD, PANEL);
          await resizeTo(width);
          await goTo(FIELD);
          await page.keyboard.type("Later");
          await (how === "pressed"
            ? page.keyboard.press("Escape")
            : hold("Escape"));
          await expect(written()).resolves.toBe("Hi");
          await expect(state()).resolves.toStrictEqual(AS_IT_OPENS);
          await openThread();
          await expect(page.locator(FIELD).inputValue()).resolves.toBe("Later");
        }
      );

      it("stays in the thread with the Esc that brings the conversation back beside it", async () => {
        await open(THREAD, PANEL);
        await goTo(EXPAND);
        await page.keyboard.press("Enter");
        await goTo(FIELD);
        await page.keyboard.press("Escape");
        await expect
          .poll(async () => await page.locator(OF_CONVERSATION).isVisible())
          .toBeTruthy();
        await expect(keeps(page.locator(FIELD))).resolves.toBeTruthy();
        await page.keyboard.press("Escape");
        await expect(written()).resolves.toBe("Hi");
      });

      it.each(["Enter", "Space"])(
        "goes there from the thread's own button, with %s",
        async (one) => {
          await open(THREAD, PANEL);
          await goTo(CLOSE);
          await page.keyboard.press(one);
          await expect(written()).resolves.toBe("Hi");
        }
      );

      it("sends and breaks nothing there while the same Enter is still down", async () => {
        await open(THREAD, PANEL);
        await page.locator(OF_CONVERSATION).fill("Not yet. ");
        await goTo(CLOSE);
        await hold("Enter");
        await expectKeyboardOn(OF_CONVERSATION);
        await expect(page.locator(OF_CONVERSATION).inputValue()).resolves.toBe(
          "Not yet. "
        );
      });

      it("goes there from a thread that is over the whole page", async () => {
        await open(THREAD, PANEL);
        await goTo(EXPAND);
        await page.keyboard.press("Enter");
        await expect
          .poll(async () => await page.locator(OF_CONVERSATION).isVisible())
          .toBeFalsy();
        await goTo(CLOSE);
        await page.keyboard.press("Enter");
        await expect(written()).resolves.toBe("Hi");
      });

      it.each(PANELS)("goes there from $what", async ({ panel }) => {
        await open("c/sales", MESSAGE);
        await show(panel);
        await goTo(CLOSE);
        await page.keyboard.press("Enter");
        await expect(written()).resolves.toBe("Hi");
      });

      it("goes there from who is in the channel", async () => {
        await open("c/sales", MESSAGE);
        await goTo(LEAVE_PEOPLE);
        await page.keyboard.press("Enter");
        await page.locator(PEOPLE).waitFor({ state: "detached" });
        await expect(written()).resolves.toBe("Hi");
      });

      it("goes there from a piece of work over the whole page, to answer what it asks", async () => {
        await open("c/sales", MESSAGE, "?question");
        await resizeTo(700);
        await show({ job: "question", kind: "work" });
        await goTo(ANSWER);
        await page.keyboard.press("Enter");
        await expect(written()).resolves.toBe("Hi");
      });

      it("goes to the thread under a file, which takes it for itself", async () => {
        await open(THREAD, PANEL);
        await show(FILE);
        await goTo(CLOSE);
        await page.keyboard.press("Enter");
        await expectKeyboardOn(FIELD);
        await expect(keeps(page.locator(FIELD))).resolves.toBeTruthy();
      });

      it("goes there once the thread is archived", async () => {
        await open(THREAD, PANEL, "?archive");
        await goTo(ARCHIVE);
        await page.keyboard.press("Enter");
        await expect(written()).resolves.toBe("Hi");
      });

      it("goes to the page itself if a thread is archived only once someone writes in it", async () => {
        await open(THREAD, PANEL, "?archive");
        await page.evaluate(() => {
          window.heldEsc!.holds = "archiveThread";
        });
        await goTo(ARCHIVE);
        await page.keyboard.press("Enter");
        await expect
          .poll(
            async () => await page.evaluate(() => window.heldEsc!.held.length)
          )
          .toBe(1);
        await goTo(FIELD);
        await page.evaluate(() => {
          window.heldEsc!.held[0]!();
        });
        await expect(isOnPage()).resolves.toBeTruthy();
      });

      it("goes to the page itself on a tablet, where the field would bring out its keyboard", async () => {
        await open(THREAD, PANEL);
        await onTablet();
        await goTo(FIELD);
        await page.keyboard.press("Escape");
        await expect(isOnPage()).resolves.toBeTruthy();
      });

      it("goes to the page itself where nothing is written, as with an archived agent", async () => {
        await open("c/former/t/former-offer", PANEL, "?former");
        await goTo(CLOSE);
        await page.keyboard.press("Enter");
        await expect(isOnPage()).resolves.toBeTruthy();
        await expect(page.locator(MESSAGE).count()).resolves.toBe(0);
      });

      it("isn't brought there by the mouse, not even from the button that is clicked", async () => {
        await open(THREAD, PANEL);
        for (const from of [FIELD, CLOSE]) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await goTo(from);
          await click(CLOSE);
          await closed();
          await expect(staysNowhere()).resolves.toBeTruthy();
          await openThread();
          // oxlint-enable eslint/no-await-in-loop
        }
      });

      it("isn't brought there by the mouse from the others, nor as it archives the thread", async () => {
        await open("c/sales", MESSAGE, "?archive&question");
        for (const { panel } of PANELS) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await show(panel);
          await goTo(CLOSE);
          await click(CLOSE);
          await closed();
          await expect(staysNowhere()).resolves.toBeTruthy();
          // oxlint-enable eslint/no-await-in-loop
        }
        await goTo(LEAVE_PEOPLE);
        await click(LEAVE_PEOPLE);
        await page.locator(PEOPLE).waitFor({ state: "detached" });
        await expect(staysNowhere()).resolves.toBeTruthy();
        await openThread();
        await click(ARCHIVE);
        await closed();
        await expect(staysNowhere()).resolves.toBeTruthy();
        await resizeTo(700);
        await show({ job: "question", kind: "work" });
        await goTo(ANSWER);
        await click(ANSWER);
        await closed();
        await expect(staysNowhere()).resolves.toBeTruthy();
      });

      it("stays nowhere, with the Esc after a click on what takes no focus", async () => {
        await open(THREAD, PANEL);
        await goTo(FIELD);
        await click(`${PANEL} .side-panel__title`);
        await expect(hasFocus("body")).resolves.toBeTruthy();
        await page.keyboard.press("Escape");
        await closed();
        await expect(staysNowhere()).resolves.toBeTruthy();
      });

      it("stays where it is outside, with the Esc that closes the thread", async () => {
        await open(THREAD, PANEL);
        for (const stay of [inRail("Board"), page.locator(ROW)]) {
          // oxlint-disable eslint/no-await-in-loop -- one after the other
          await page.keyboard.press("Tab");
          await stay.focus();
          await page.keyboard.press("Escape");
          await closed();
          await expect(keeps(stay)).resolves.toBeTruthy();
          await openThread();
          // oxlint-enable eslint/no-await-in-loop
        }
      });

      describe("by itself, as someone deletes what has the file", () => {
        const SENT: Message = {
          at: 2,
          author: { id: "cedar", kind: "agent" },
          conversationId: "sales",
          id: "sent",
          text: "Here is the file.",
        };
        const WITH_FILE: Message = {
          ...SENT,
          attachments: [
            {
              agentId: "",
              conversationId: "sales",
              createdAt: 2,
              id: "prices",
              kind: "text",
              messageId: SENT.id,
              name: "prices.txt",
              size: 9,
              source: "",
              title: "Prices",
            },
          ],
        };
        const OF_FILE = `${BESIDE}:not(${PANEL})`;
        const CARD = '[data-id="sent"] .artifact-card__main';
        const KEEP = `${OF_FILE} [aria-haspopup="dialog"]`;
        const PICKING = `${WINDOW} *`;
        const LINE = `${OF_FILE} [data-use="code_line"]`;
        const NOTE = `${OF_FILE} textarea`;
        const READ: Panel = { id: "prices", kind: "artifact" };
        const CHANGE: Panel = { id: "prices", kind: "picture" };
        const openWithFile = async (
          screen: string,
          there: string,
          panel: Panel = READ,
          search = ""
        ): Promise<void> => {
          await open(screen, there, search);
          await tell({ message: WITH_FILE, type: "message" });
          await page.locator('[data-id="sent"]').waitFor();
          await show(panel);
        };
        const goes = async (message: Partial<Message>): Promise<void> => {
          await tell({
            message: { ...SENT, ...message },
            type: "message_changed",
          });
          await page.locator(OF_FILE).waitFor({ state: "detached" });
        };
        const DELETED = { deletedAt: 3, text: "" };

        it.each([
          { from: CLOSE, panel: READ, what: "a file" },
          { from: CARD, panel: READ, what: "the card that opened it" },
          { from: LINE, panel: CHANGE, what: "a request for a change" },
        ])(
          "goes to the page itself from $what, and sends nothing",
          async ({ from, panel }) => {
            await openWithFile("c/sales", MESSAGE, panel);
            await page.locator(OF_CONVERSATION).fill("Not yet. ");
            await goTo(from);
            await goes(DELETED);
            await expect(isSafe()).resolves.toBeTruthy();
            await expect(
              page.locator(OF_CONVERSATION).inputValue()
            ).resolves.toBe("Not yet. ");
          }
        );

        it("goes there from what someone is writing, which nobody gets", async () => {
          await openWithFile("c/sales", MESSAGE, CHANGE);
          await click(LINE);
          await page.locator(NOTE).fill("Make it ");
          await goes({ filesRemoved: 1 });
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(
            page.locator(OF_CONVERSATION).inputValue()
          ).resolves.toBe("");
        });

        it("goes there from a file in a frame, as a web page is", async () => {
          await open("c/sales", MESSAGE);
          const [file] = WITH_FILE.attachments!;
          await tell({
            message: { ...SENT, attachments: [{ ...file!, kind: "html" }] },
            type: "message",
          });
          await page.locator(CARD).waitFor();
          await show(READ);
          await page.locator(`${OF_FILE} iframe`).focus();
          await expect.poll(async () => await hasFocus("iframe")).toBeTruthy();
          await goes(DELETED);
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("goes there from a file whose window is behind another", async () => {
          await openWithFile("c/sales", MESSAGE);
          await click(EXPAND);
          await putBehind();
          await goes(DELETED);
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("stays nowhere, in a window behind another, if nothing had it", async () => {
          await openWithFile("c/sales", MESSAGE);
          await click(`${OF_FILE} .side-panel__title`);
          await putBehind();
          await goes(DELETED);
          await expect(staysNowhere()).resolves.toBeTruthy();
        });

        it("goes there from a window that the file has open", async () => {
          await openWithFile("c/sales", MESSAGE, READ, "?keep");
          await goTo(KEEP);
          await page.keyboard.press("Enter");
          await expect.poll(async () => await hasFocus(PICKING)).toBeTruthy();
          await goes(DELETED);
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("brings the conversation back from a file over the whole page", async () => {
          await openWithFile("c/sales", MESSAGE);
          await goTo(EXPAND);
          await page.keyboard.press("Enter");
          await page.locator(OF_CONVERSATION).waitFor({ state: "hidden" });
          await goes(DELETED);
          await expect(
            page.locator(OF_CONVERSATION).isVisible()
          ).resolves.toBeTruthy();
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("brings the thread under the file back, and leaves what is in its field", async () => {
          await openWithFile(THREAD, PANEL);
          await goTo(CLOSE);
          await goes(DELETED);
          await page.locator(FIELD).fill("Later");
          await show(FILE);
          await goTo(CLOSE);
          await page.keyboard.press("Enter");
          await expectKeyboardOn(FIELD);
          await tell({ message: WITH_FILE, type: "message" });
          await show(READ);
          await goTo(CLOSE);
          await goes(DELETED);
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(page.locator(FIELD).inputValue()).resolves.toBe("Later");
        });

        it.each([
          { screen: "c/sales", under: "nothing" },
          { screen: THREAD, under: "a thread" },
        ])(
          "stays where it is outside, with $under under the file",
          async ({ screen }) => {
            await openWithFile(screen, MESSAGE);
            for (const stay of [
              inRail("Board"),
              page.locator(OF_CONVERSATION),
            ]) {
              // oxlint-disable eslint/no-await-in-loop -- one after the other
              await page.keyboard.press("Tab");
              await stay.focus();
              await goes(DELETED);
              await expect(keeps(stay)).resolves.toBeTruthy();
              await tell({ message: WITH_FILE, type: "message" });
              await show(READ);
              // oxlint-enable eslint/no-await-in-loop
            }
          }
        );

        it.each([
          { screen: "c/sales", under: "nothing" },
          { screen: THREAD, under: "a thread" },
        ])(
          "isn't brought there by the mouse, with $under under the file",
          async ({ screen }) => {
            await openWithFile(screen, MESSAGE);
            await click(EXPAND);
            await goes(DELETED);
            await expect(staysNowhere()).resolves.toBeTruthy();
          }
        );

        it("stays in a file that is still there", async () => {
          await openWithFile("c/sales", MESSAGE);
          await goTo(CLOSE);
          await tell({
            message: { ...SENT, ...DELETED, id: "answer", threadId: "offer" },
            type: "message_changed",
          });
          await tell({
            message: { ...WITH_FILE, text: "Here it is." },
            type: "message_changed",
          });
          await page.getByText("Here it is.").first().waitFor();
          await expect(keeps(page.locator(CLOSE))).resolves.toBeTruthy();
        });

        it.each([FIELD, CLOSE])(
          "goes there too as a thread goes with its message, from %s",
          async (from) => {
            await open(THREAD, PANEL, "?sqlite");
            await goTo(from);
            await tell({
              artifacts: [],
              conversationId: "sales",
              ids: ["offer"],
              type: "messages_removed",
            });
            await expect(isOnPage()).resolves.toBeTruthy();
          }
        );
      });

      describe("by itself, as someone deletes the conversation", () => {
        const IN_MESSAGE = '[data-id="offer"] .msg__reply';

        it.each([
          { from: OF_CONVERSATION, screen: "c/sales", what: "its field" },
          { from: IN_MESSAGE, screen: "c/sales", what: "a message" },
          { from: FIELD, screen: THREAD, what: "the field of a thread" },
          { from: CLOSE, screen: THREAD, what: "the button of a thread" },
        ])(
          "goes to the page itself from $what, and what is typed next reaches nobody",
          async ({ from, screen }) => {
            await open("c/harvest", MESSAGE, "?harvest");
            await page.locator(MESSAGE).fill("Later");
            await goOn(screen, IN_MESSAGE);
            await page.locator(from).first().waitFor();
            await page.locator(OF_CONVERSATION).fill("Not yet. ");
            await goTo(from);
            await remove();
            await isOpen("harvest");
            await expect(isSafe()).resolves.toBeTruthy();
            await expect(inField()).resolves.toBe("Later");
          }
        );

        it.each(PANELS)(
          "goes there from $what beside it",
          async ({ panel }) => {
            await open("c/sales", MESSAGE, "?harvest");
            await show(panel);
            await goTo(CLOSE);
            await remove();
            await isOpen("harvest");
            await expect(isSafe()).resolves.toBeTruthy();
            await expect(inField()).resolves.toBe("");
          }
        );

        it.each([
          { search: "?former", what: "one that is only read" },
          { search: "", what: "none" },
        ])("goes there with $what to open next", async ({ search }) => {
          await open("c/sales", MESSAGE, search);
          await goTo(MESSAGE);
          await remove();
          await page.locator(MESSAGE).waitFor({ state: "detached" });
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("goes there from a search in it, which closes", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await goTo(MESSAGE);
          await press("f");
          await field(APP).fill("offer");
          await remove();
          await expect.poll(searches).toStrictEqual(NONE);
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(inField()).resolves.toBe("");
        });

        it.each([
          { gone: "sales", what: "the open one" },
          { gone: "harvest", what: "another" },
        ])("goes there from the row of $what", async ({ gone }) => {
          await open("c/sales", MESSAGE, "?harvest");
          await page.keyboard.press("Tab");
          await row(gone).focus();
          await remove(gone);
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(inField()).resolves.toBe("");
        });

        it("stays where it is outside of it", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await page.keyboard.press("Tab");
          await row("harvest").focus();
          await remove();
          await isOpen("harvest");
          await expect(keeps(row("harvest"))).resolves.toBeTruthy();
        });

        it("stays in the conversation that is open as another goes", async () => {
          await open("c/harvest", MESSAGE, "?harvest");
          await goTo(MESSAGE);
          await page.keyboard.type("Lat");
          await remove();
          await page.keyboard.type("er");
          await expect(keeps(page.locator(MESSAGE))).resolves.toBeTruthy();
          await expect(inField()).resolves.toBe("Later");
        });

        it("isn't brought anywhere by the mouse", async () => {
          await open(THREAD, PANEL, "?harvest");
          await goTo(FIELD);
          await click(`${PANEL} .side-panel__title`);
          await remove();
          await isOpen("harvest");
          await expect(staysNowhere()).resolves.toBeTruthy();
        });

        it("goes to the field of what opened by itself once someone picks it, or comes back to it", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await goTo(MESSAGE);
          await remove();
          await expect(isSafe()).resolves.toBeTruthy();
          await inRail("Board").click();
          await page.locator(".bd-wrap").waitFor();
          await press("[");
          await isOpen("harvest");
          await expectKeyboardOn(MESSAGE);
          await tell({
            conversation: {
              createdBy: "raven",
              id: "garden",
              kind: "channel",
              members: [],
              name: "garden",
            },
            type: "conversation",
          });
          await inList("garden").waitFor();
          await remove("harvest");
          await isOpen("garden");
          await expect(isSafe()).resolves.toBeTruthy();
          await row("garden").click();
          await expectKeyboardOn(MESSAGE);
        });

        it.each(["before", "after"])(
          "goes to the field of the next one for whoever deleted it, with the news %s the answer",
          async (when) => {
            await open("c/sales", MESSAGE, "?harvest");
            await keepWaiting("deleteConversation");
            await askToDelete();
            await agreeToDelete();
            await isAsked();
            if (when === "after") {
              await answerGone();
              await page.waitForTimeout(150);
            }
            await remove();
            await isOpen("harvest");
            await expectKeyboardOn(MESSAGE);
            await answer();
            await page.keyboard.type("Hi");
            await expect(inField()).resolves.toBe("Hi");
          }
        );

        it("goes to the page once someone else deletes one whose deletion was refused", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await page.evaluate(() => {
            window.heldEsc!.refuses = "deleteConversation";
          });
          await askToDelete();
          await agreeToDelete();
          await page.getByText("Not now.").waitFor();
          await goTo(MESSAGE);
          await remove();
          await isOpen("harvest");
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(inField()).resolves.toBe("");
        });

        it("goes to the page after a successful delete that changed nothing", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await keepWaiting("deleteConversation");
          await askToDelete();
          await agreeToDelete();
          await isAsked();
          await answer();
          await expect
            .poll(
              async () =>
                await page.evaluate(() => window.heldEsc!.snapshotReads)
            )
            .toBe(2);
          await goTo(MESSAGE);
          await remove();
          await isOpen("harvest");
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("goes to the page when an already gone channel comes back and is removed again", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await keepWaiting("deleteConversation");
          await askToDelete();
          await agreeToDelete();
          await isAsked();
          await answerGone();
          await expect
            .poll(
              async () =>
                await page.evaluate(() => window.heldEsc!.snapshotReads)
            )
            .toBe(2);
          await tell({
            conversation: {
              createdBy: "raven",
              id: "sales",
              kind: "channel",
              label: "Sales again",
              members: [],
              name: "sales",
            },
            type: "conversation",
          });
          await inList("Sales again").waitFor();
          await goTo(MESSAGE);
          await remove();
          await isOpen("harvest");
          await expect(isSafe()).resolves.toBeTruthy();
        });

        it("keeps an owned deletion after the conversation is updated", async () => {
          await open("c/sales", MESSAGE, "?harvest");
          await keepWaiting("deleteConversation");
          await askToDelete();
          await agreeToDelete();
          await isAsked();
          await tell({
            conversation: {
              createdBy: "raven",
              id: "sales",
              kind: "channel",
              label: "Sales update",
              members: [],
              name: "sales",
            },
            type: "conversation",
          });
          await inList("Sales update").waitFor();
          await remove();
          await answer();
          await isOpen("harvest");
          await expectKeyboardOn(MESSAGE);
          await expect(inField()).resolves.toBe("");
        });

        it.each(["before", "after"])(
          "goes to the field of the next one for whoever leaves it, with the news %s the answer",
          async (when) => {
            await open("c/sales", MESSAGE, "?harvest&closed");
            await keepWaiting("leaveChannel");
            await leave();
            if (when === "after") {
              await answerGone();
              await page.waitForTimeout(150);
            }
            await remove();
            await answer();
            await isOpen("harvest");
            await expectKeyboardOn(MESSAGE);
            await page.keyboard.type("Hi");
            await expect(inField()).resolves.toBe("Hi");
          }
        );

        it("goes to the page once someone else deletes one that was only set aside, and came back", async () => {
          await open("c/sales", MESSAGE, "?harvest&closed");
          await keepWaiting("leaveChannel");
          await leave();
          const sales: Conversation = {
            createdBy: "raven",
            id: "sales",
            kind: "channel",
            members: [],
            name: "sales",
          };
          await tell({
            conversation: { ...sales, archived: true },
            type: "conversation",
          });
          await answer();
          await inList("sales").waitFor({ state: "detached" });
          await tell({ conversation: sales, type: "conversation" });
          await inList("sales").waitFor();
          await row("sales").click();
          await isOpen("sales");
          await expectKeyboardOn(MESSAGE);
          await remove();
          await isOpen("harvest");
          await expect(isSafe()).resolves.toBeTruthy();
          await expect(inField()).resolves.toBe("");
        });
      });
    });
  });

  it("opens a new channel with Caps Lock on, and with Shift is left alone", async () => {
    await open("c/sales", MESSAGE);
    await expect(press("Shift+N")).resolves.toBeFalsy();
    await expect(windows()).resolves.toStrictEqual([]);
    // As the browser says it then: the capital letter, without Shift.
    await expect(press("N")).resolves.toBeTruthy();
    await expect.poll(windows).toStrictEqual([NEW_CHANNEL]);
    // Again, it keeps what is typed.
    await page.locator(`${WINDOW} input`).first().fill("harvest");
    await press("N");
    await expect(
      page.locator(`${WINDOW} input`).first().inputValue()
    ).resolves.toBe("harvest");
  });
});
