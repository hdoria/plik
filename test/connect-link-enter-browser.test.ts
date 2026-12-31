// The keys on the link of a server and on the button that forgets one, on the app's own page (src/main/connect-page.ts),
// in a browser, under its own policy and against a stand-in for its bridge. The app answers each with a question outside
// the page, "Connect" or "Cancel" already chosen, so an Enter still down as it opens would answer it: the page asks only
// as the key is let go.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, describe, expect, it, vi } from "vitest";

import { CONNECT_CSP, connectPage } from "../src/main/connect-page";
import { inLang } from "../src/shared/lang";
import { closeBrowser } from "./helpers/close-browser";

interface Paired {
  // The person closes the question: only then the page may send again.
  answer: () => void;
  // The app says that something changed, and the page draws its servers again.
  changed: () => void;
  // The servers it asked to forget.
  forgotten: string[];
  links: string[];
  refusals: number;
}
declare global {
  interface Window {
    paired: Paired;
  }
}

// Playwright's own Chromium, or the Chrome that a CI runner has.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });

afterAll(async () => {
  await closeBrowser(browser);
});

const LINK = "popos://connect?url=https://team.example&code=one";
const bridge = (): void => {
  const paired: Paired = {
    answer: () => {
      throw new Error("No question is open");
    },
    changed: () => {
      throw new Error("The page doesn't listen");
    },
    forgotten: [],
    links: [],
    refusals: 0,
  };
  // The field is empty, and the browser says so.
  document.addEventListener(
    "invalid",
    () => {
      paired.refusals += 1;
    },
    true
  );
  Object.assign(window, {
    paired,
    tucanoConnect: {
      door: () => ({ fields: [], links: [], text: "", title: "Sign in" }),
      forget: (id: string) => {
        paired.forgotten.push(id);
      },
      list: () => [
        { id: "ana", name: "ana.example" },
        { id: "team", name: "team.example" },
      ],
      onChanged: (draw: () => void) => {
        paired.changed = draw;
      },
      onUpdate: () => true,
      pair: async (link: string) => {
        paired.links.push(link);
        // oxlint-disable-next-line promise/avoid-new -- the person answers later
        await new Promise<void>((resolve) => {
          paired.answer = resolve;
        });
        return { result: "cancelled" };
      },
      update: () => null,
    },
  });
};

interface Shown {
  button: Locator;
  field: Locator;
  page: Page;
}
const visit = async (check: (shown: Shown) => Promise<void>): Promise<void> => {
  const page = await browser?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  try {
    const body = inLang("en", () =>
      connectPage({ lang: "en", localKept: false, mac: true })
    );
    await page.route("**/*", async (route) => {
      await route.fulfill({
        body,
        contentType: "text/html; charset=utf-8",
        headers: { "Content-Security-Policy": CONNECT_CSP },
      });
    });
    await page.addInitScript(bridge);
    await page.goto("http://app.test/");
    await page.locator("#with-link summary").click();
    const field = page.locator("#link");
    await field.fill(LINK);
    await check({ button: page.locator("#connect"), field, page });
  } finally {
    await page.close();
  }
};
// What the page sent: a key has done all it does by the time the page answers this.
const sent = async (page: Page): Promise<string[]> =>
  await page.evaluate(() => window.paired.links);
const answer = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    window.paired.answer();
  });
  await page.locator("#connect:enabled").waitFor();
};
// `+` presses a key and `-` lets it go. Pressed again while it is down, it repeats.
const keys = async (page: Page, strokes: string): Promise<void> => {
  for (const stroke of strokes.split(" ")) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- keys go down and up in order
    await page.keyboard[stroke.startsWith("+") ? "down" : "up"](
      stroke.slice(1)
    );
  }
};

describe.skipIf(!browser)("the link of a server, by the keyboard", () => {
  describe.each(["field", "button"] as const)("on its %s", (place) => {
    it("is sent once for an Enter held down, and only as it is let go", async () => {
      await visit(async ({ page, [place]: on }) => {
        await on.focus();
        await keys(page, "+Enter +Enter +Enter");
        await expect(sent(page)).resolves.toStrictEqual([]);
        await keys(page, "-Enter");
        await expect(sent(page)).resolves.toStrictEqual([LINK]);
      });
    });

    it("is sent once for each short Enter, and not again before the answer", async () => {
      await visit(async ({ page, [place]: on }) => {
        await on.press("Enter");
        await expect(sent(page)).resolves.toStrictEqual([LINK]);
        await page.keyboard.press("Enter");
        await expect(sent(page)).resolves.toStrictEqual([LINK]);
        await answer(page);
        await on.press("Enter");
        await expect(sent(page)).resolves.toStrictEqual([LINK, LINK]);
      });
    });

    it("is not sent by the Enter that answered the question", async () => {
      await visit(async ({ page, [place]: on }) => {
        await on.press("Enter");
        await answer(page);
        await on.focus();
        // It went down on the question, which closed: what comes to the page is that it goes on, and its end.
        await page.evaluate(() => {
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", {
              bubbles: true,
              cancelable: true,
              key: "Enter",
              repeat: true,
            })
          );
        });
        await keys(page, "-Enter");
        await expect(sent(page)).resolves.toStrictEqual([LINK]);
      });
    });

    it("is not sent by an Enter pressed elsewhere", async () => {
      await visit(async ({ page, [place]: on }) => {
        await page.locator("#with-link summary").focus();
        await page.evaluate(() => {
          document.addEventListener(
            "keydown",
            (event) => {
              event.preventDefault();
            },
            { once: true }
          );
        });
        await keys(page, "+Enter");
        await on.focus();
        await keys(page, "+Enter +Enter -Enter");
        await expect(sent(page)).resolves.toStrictEqual([]);
      });
    });

    it("is not sent by an Enter that the keyboard left before it was let go", async () => {
      await visit(async ({ page, [place]: on }) => {
        await on.focus();
        await keys(page, "+Enter");
        await page.locator("#with-link summary").focus();
        await on.focus();
        await keys(page, "-Enter");
        await expect(sent(page)).resolves.toStrictEqual([]);
      });
    });

    it("is asked for when there is none, once, as Enter is let go", async () => {
      await visit(async ({ field, page, [place]: on }) => {
        await field.fill("");
        await on.focus();
        await keys(page, "+Enter +Enter -Enter");
        await expect(sent(page)).resolves.toStrictEqual([]);
        await expect(page.evaluate(() => window.paired.refusals)).resolves.toBe(
          1
        );
      });
    });
  });

  it("is sent for an Enter pressed on the button with the Tab that came to it still down", async () => {
    await visit(async ({ field, page }) => {
      await field.focus();
      await keys(page, "+Tab +Enter -Tab");
      await expect(sent(page)).resolves.toStrictEqual([]);
      await expect(page.locator("#connect:focus").count()).resolves.toBe(1);
      await keys(page, "-Enter");
      await expect(sent(page)).resolves.toStrictEqual([LINK]);
    });
  });

  it("is sent with Space and with a click on the button, and Space writes in the field", async () => {
    await visit(async ({ button, field, page }) => {
      await field.press("Space");
      await expect(sent(page)).resolves.toStrictEqual([]);
      await expect(field.inputValue()).resolves.toBe(`${LINK} `);
      await field.fill(LINK);
      await button.press("Space");
      await expect(sent(page)).resolves.toStrictEqual([LINK]);
      await answer(page);
      await button.click();
      await expect(sent(page)).resolves.toStrictEqual([LINK, LINK]);
    });
  });

  // A Mac never says that Enter was let go with Cmd down, as it may be just after pasting.
  it("is left to the browser for an Enter with Cmd down, once", async () => {
    await visit(async ({ field, page }) => {
      await field.focus();
      await page.evaluate(() => {
        window.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            window.paired.links.push(event.defaultPrevented ? "held" : "left");
          }
        });
      });
      await keys(page, "+Meta +Enter +Enter -Meta -Enter");
      await expect(sent(page)).resolves.toStrictEqual(["left", "held"]);
    });
  });

  it("is not sent by the Enter that ends a character being composed", async () => {
    await visit(async ({ field, page }) => {
      await field.focus();
      const kept = await field.evaluate((input) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            isComposing: true,
            key: "Enter",
          })
        )
      );
      // It is left to the keyboard that composes.
      expect(kept).toBeTruthy();
      await keys(page, "-Enter");
      await expect(sent(page)).resolves.toStrictEqual([]);
    });
  });
});

const FORGET = "#servers li:last-child button:last-child";
const forgotten = async (page: Page): Promise<string[]> =>
  await page.evaluate(() => window.paired.forgotten);
// The servers are drawn again, as when another one is forgotten: every button there is another one.
const redraw = async (page: Page): Promise<void> => {
  const earlier = await page.locator(FORGET).elementHandle();
  await page.evaluate(() => {
    window.paired.changed();
  });
  await page.waitForFunction(
    (one) => one !== null && !one.isConnected,
    earlier
  );
};

describe.skipIf(!browser)("forgetting a server, by the keyboard", () => {
  it("is asked once for an Enter held down, and only as it is let go", async () => {
    await visit(async ({ page }) => {
      await page.locator(FORGET).focus();
      await keys(page, "+Enter +Enter +Enter");
      await expect(forgotten(page)).resolves.toStrictEqual([]);
      await keys(page, "-Enter");
      await expect(forgotten(page)).resolves.toStrictEqual(["team"]);
    });
  });

  it("is asked once for a short Enter, for Space and for a click", async () => {
    await visit(async ({ page }) => {
      const button = page.locator(FORGET);
      await button.press("Enter");
      await expect(forgotten(page)).resolves.toHaveLength(1);
      await button.press("Space");
      await expect(forgotten(page)).resolves.toHaveLength(2);
      await button.click();
      await expect(forgotten(page)).resolves.toStrictEqual([
        "team",
        "team",
        "team",
      ]);
    });
  });

  it("is not asked again by the Enter that answered the question", async () => {
    await visit(async ({ page }) => {
      await page.locator(FORGET).press("Enter");
      // It went down on the question, which closed: what comes to the page is that it goes on, and its end.
      await page.evaluate(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Enter",
            repeat: true,
          })
        );
      });
      await keys(page, "-Enter");
      await expect(forgotten(page)).resolves.toStrictEqual(["team"]);
    });
  });

  it("is not asked for an Enter held down while the servers are drawn again, and is by the next one", async () => {
    await visit(async ({ page }) => {
      await page.locator(FORGET).focus();
      await keys(page, "+Enter");
      await redraw(page);
      await keys(page, "+Enter");
      await page.locator(FORGET).focus();
      await keys(page, "+Enter -Enter");
      await expect(forgotten(page)).resolves.toStrictEqual([]);
      await page.locator(FORGET).press("Enter");
      await expect(forgotten(page)).resolves.toStrictEqual(["team"]);
    });
  });
});
