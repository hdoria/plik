// What an agent asks to send to a connected service, read from the keyboard on its card, in a real browser
// (test/fixtures/sent-text.tsx). Chromium puts a box that scrolls on Tab's way by itself, which not every browser does:
// besides where Tab stops, this reads whether the page asked for it. Playwright's Chromium when this machine has it,
// otherwise the Chrome installed; with neither, skipped, and test/postgres-tool-approvals-ui.test.tsx has the rule.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentReplyView } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { ShowReplies } from "./fixtures/sent-text";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    showReplies: ShowReplies;
  }
}

const FIXTURE = "test/fixtures/sent-text.tsx";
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
  testTimeout: 60_000,
});
setLang("en");

const SENT = L("ui.toolApprovals.serviceArguments");
const APPROVE = L("ui.conversation.approve");
const REFUSE = L("ui.conversation.refuse");
const CLOSE = L("ui.postgresAgents.dismiss");

const lines = (many: number): string =>
  Array.from({ length: many }, (_, at) => `  "line ${at}": true`).join(",\n");
// A call that waits, or one that ran.
const asks = (
  id: string,
  words: string,
  createdAt = 1,
  ran = false
): AgentReplyView => ({
  agentId: "a1",
  conversationId: "dm",
  createdAt,
  id: `r-${id}`,
  proposal: {
    arguments: words,
    call: "send_message",
    createdAt,
    expiresAt: 9,
    id,
    service: "Tracker",
    state: ran ? "approved" : "pending",
    status: ran ? "done" : "pending",
    tool: "service_propose",
  },
  requestId: `m-${id}`,
  status: "done",
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

const show = async (
  page: Page,
  ...replies: AgentReplyView[]
): Promise<void> => {
  await page.evaluate((all) => {
    window.showReplies(all);
  }, replies);
  await page
    .locator("[data-proposal]")
    .nth(replies.length - 1)
    .waitFor();
  // Two frames: the page has measured its boxes, and shows what it made of that.
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      })
  );
};

const visit = async (
  check: (page: Page) => Promise<void>,
  colorScheme: "dark" | "light" = "light"
): Promise<void> => {
  const page = await browser!.newPage({
    colorScheme,
    viewport: { height: 900, width: 700 },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "buttons", async () => {
      await page.goto(FIXTURE_PAGE);
      await page.getByRole("button", { name: "After" }).waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.context().close();
  }
};

const boxOf = (page: Page, id: string): Locator =>
  page
    .locator(`[data-proposal="${id}"]`)
    .getByRole("region", { exact: true, name: SENT });

// Whether the page itself puts the box on Tab's way.
const asked = async (page: Page, id: string): Promise<boolean> =>
  (await boxOf(page, id).getAttribute("tabindex")) === "0";

// Everywhere Tab stops from one button to the other, by name.
const stops = async (page: Page): Promise<string[]> => {
  await page.getByRole("button", { name: "Before" }).focus();
  const names: string[] = [];
  while (names.length < 20) {
    // oxlint-disable-next-line no-await-in-loop -- one key after the other
    await page.keyboard.press("Tab");
    // oxlint-disable-next-line no-await-in-loop -- one key after the other
    const name = await page.evaluate(() => {
      const on = document.activeElement;
      return on?.getAttribute("aria-label") ?? on?.textContent ?? "";
    });
    if (name === "After") {
      break;
    }
    names.push(name);
  }
  return names;
};

// Of two colors as a browser gives them, "rgb(217, 88, 26)".
const luminance = (color: string): number => {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/gu) ?? [])
    .map((part) => Number(part) / 255)
    .map((v) => (v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (one: string, other: string): number => {
  const [dim = 0, bright = 0] = [one, other]
    .map(luminance)
    .toSorted((a, b) => a - b);
  return (bright + 0.05) / (dim + 0.05);
};

describe.skipIf(!browser)("what goes to a service, from the keyboard", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await closeBrowser(browser);
  });

  it("is on Tab's way when it is longer than its box, and the arrows go through it", async () => {
    await visit(async (page) => {
      await show(page, asks("long", lines(40)));
      await expect.poll(async () => await asked(page, "long")).toBeTruthy();
      await expect(stops(page)).resolves.toStrictEqual([SENT, APPROVE, REFUSE]);

      const box = boxOf(page, "long");
      const above = async (): Promise<number> =>
        await box.evaluate((el) => el.scrollTop);
      const below = async (): Promise<number> =>
        await box.evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop
        );
      await page.getByRole("button", { name: "Before" }).focus();
      await page.keyboard.press("Tab");
      await expect(above()).resolves.toBe(0);
      await page.keyboard.press("ArrowDown");
      await expect.poll(above).toBeGreaterThan(0);
      await page.keyboard.press("End");
      await expect.poll(below).toBeLessThan(1);
    });
  });

  it("is off Tab's way when all of it shows", async () => {
    await visit(async (page) => {
      await show(page, asks("short", lines(8)));
      await expect(asked(page, "short")).resolves.toBeFalsy();
      await expect(stops(page)).resolves.toStrictEqual([APPROVE, REFUSE]);
    });
  });

  it.each([
    ["it went as asked", 8],
    // Four lines are as tall as what a box keeps beside another card.
    ["it went with more words than it had", 4],
  ])(
    "comes to Tab's way once it gives its room to another card, when %s",
    async (_how, before) => {
      await visit(async (page) => {
        await show(page, asks("one", lines(before), 2));
        await expect(asked(page, "one")).resolves.toBeFalsy();
        await expect(stops(page)).resolves.toStrictEqual([APPROVE, REFUSE]);
        await show(
          page,
          asks("one", lines(8), 2, true),
          asks("other", lines(8))
        );
        await expect.poll(async () => await asked(page, "one")).toBeTruthy();
        // The other one first, whole.
        await expect(asked(page, "other")).resolves.toBeFalsy();
        await expect(stops(page)).resolves.toStrictEqual([
          APPROVE,
          REFUSE,
          SENT,
          CLOSE,
        ]);
      });
    }
  );

  it("shows every space and line as written, and no word past its edge", async () => {
    const words = `{\n  "to": "ana",\n\n      "text": "one   two",\n  "key": "${"k".repeat(400)}"\n}`;
    await visit(async (page) => {
      await show(page, asks("words", words));
      const box = boxOf(page, "words");
      // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- as laid out: without the spaces that don't show
      await expect(box.innerText()).resolves.toBe(words);
      await expect(
        box.evaluate((el) => el.scrollWidth - el.clientWidth)
      ).resolves.toBe(0);
    });
  });

  it.each(["light", "dark"] as const)(
    "has a ring that stands out while the keyboard is on it, on the %s side",
    async (side) => {
      await visit(async (page) => {
        await show(page, asks("long", lines(40)));
        await page.getByRole("button", { name: "Before" }).focus();
        await page.keyboard.press("Tab");
        const { behind, color, line } = await boxOf(page, "long").evaluate(
          (el) => {
            const { outlineColor, outlineStyle, outlineWidth } =
              getComputedStyle(el);
            return {
              behind: getComputedStyle(el.parentElement!).backgroundColor,
              color: outlineColor,
              line: `${outlineWidth} ${outlineStyle}`,
            };
          }
        );
        expect(line).toBe("2px solid");
        expect(contrast(color, behind)).toBeGreaterThanOrEqual(3);
      }, side);
    }
  );
});
