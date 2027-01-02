// What someone is writing in the wiki as the page starts over by itself, in a real browser and in the app itself
// (test/fixtures/board-reload.ts). The server is here, so the page finds it as it was left. It is kept in the page's tab
// and comes back to the editor, over the copy it was written on (src/renderer/src/wiki-reload.ts). All that may become
// of it is in test/wiki-reload-ui.test.tsx. Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { CoreAnswer } from "./fixtures/board-reload";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const FIXTURE = "test/fixtures/board-reload.ts";
// Where the page keeps it (src/shared/tab-texts.ts).
const KEY = "tucano-wiki-texts";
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

const WORDS = "What only this person knows.";
const WAS = "About the suppliers.";
interface Asked {
  body?: string;
  expectedHash?: string;
  title?: string;
}
// Each page by its title.
let pages = new Map<string, string>();
let saves: Asked[] = [];
// The network loses the answer to a save, which gets there.
let isLost = false;
const pageOf = (title: string): object | null => {
  const body = pages.get(title);
  return body === undefined
    ? null
    : {
        backlinks: [],
        body,
        file: "",
        hash: `hash of ${body}`,
        kind: "Topic",
        links: [],
        meta: {},
        missing: [],
        summary: "",
        title,
        updatedAt: 1,
        updatedBy: "raven",
      };
};
const wiki = {
  dir: "",
  findings: 0,
  graph: { edges: [], nodes: [] },
  kinds: [],
  log: [],
  pages: [],
  pending: 0,
  recent: [],
  server: true,
  sources: 0,
};
const reading = (method: Method, { title = "" }: Asked): unknown => {
  if (method === "wiki") {
    return wiki;
  }
  if (method === "wikiPage") {
    return pageOf(title);
  }
  return method === "tasks" ? [] : null;
};
const answerTo = async (
  method: Method,
  params: Asked | undefined
): Promise<CoreAnswer> => {
  const asked = params ?? {};
  if (method !== "wikiSave") {
    return { result: reading(method, asked) };
  }
  saves.push(asked);
  const { body = "", title = "" } = asked;
  pages.set(title, body);
  return await Promise.resolve(
    isLost ? { transport: 0 } : { result: pageOf(title) }
  );
};

let serve: Awaited<ReturnType<typeof fixturePage>>;
const TEXT = ".wiki-editor__text";
const TITLE = ".wiki-editor__title";
const visit = async (
  hash: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const context = await browser?.newContext({
    viewport: { height: 900, width: 1500 },
  });
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await page.exposeFunction("askCore", answerTo);
    await untilReady(page, "the wiki", async () => {
      await page.goto(`${FIXTURE_PAGE}?pg&wiki${hash}`);
      await page.waitForSelector(".wk-stage");
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};
// As the page does by itself to reconnect (`restart` in src/server/index.ts): it tells the app, and goes.
const startOver = async (page: Page): Promise<void> => {
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.evaluate(() => {
      window.dispatchEvent(new Event("tucano:reloading"));
      setTimeout(() => {
        location.reload();
      }, 0);
    }),
  ]);
};
const inTab = async (page: Page): Promise<string | null> =>
  await page.evaluate((key) => sessionStorage.getItem(key), KEY);
const button = (page: Page, name: string) =>
  page.getByRole("button", { exact: true, name });

interface Case {
  goes: Asked;
  hash: string;
  name?: string;
  // The editor opens by this key or button of the wiki.
  open: (page: Page) => Promise<void>;
  what: string;
}
const KINDS: Case[] = [
  {
    goes: { body: WORDS, expectedHash: `hash of ${WAS}`, title: "Suppliers" },
    hash: "#/wiki/page/Suppliers",
    open: async (page) => {
      await page.getByText(WAS).waitFor();
      await page.keyboard.press("e");
    },
    what: "a page",
  },
  {
    goes: { body: WORDS, expectedHash: "", title: "Prices" },
    hash: "#/wiki",
    name: "Prices",
    open: async (page) => {
      await page.keyboard.press("n");
    },
    what: "a new page",
  },
];
const write = async (page: Page, { name, open }: Case): Promise<void> => {
  await open(page);
  await page.locator(TEXT).fill(WORDS);
  if (name !== undefined) {
    await page.locator(TITLE).fill(name);
  }
};

describe.skipIf(!browser)("the wiki's editor, as the page goes", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  beforeEach(() => {
    pages = new Map([["Suppliers", WAS]]);
    saves = [];
    isLost = false;
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each(KINDS)(
    "has $what again, and saves it over the copy it was written on",
    async (kind) => {
      await visit(kind.hash, async (page) => {
        await write(page, kind);
        await startOver(page);
        await page.locator(TEXT).waitFor();
        await expect.poll(async () => await page.inputValue(TEXT)).toBe(WORDS);
        await expect(page.inputValue(TITLE)).resolves.toBe(kind.goes.title);
        await expect(inTab(page)).resolves.toBeNull();
        expect(saves).toStrictEqual([]);
        await button(page, L("ui.wiki.save2")).click();
        await page.locator(TEXT).waitFor({ state: "detached" });
        expect(saves).toHaveLength(1);
        expect(saves[0]).toMatchObject(kind.goes);
      });
    }
  );

  it.each(KINDS)(
    "has nothing of $what that the server saved without saying so",
    async (kind) => {
      await visit(kind.hash, async (page) => {
        await write(page, kind);
        isLost = true;
        await button(page, L("ui.wiki.save2")).click();
        await expect.poll(() => saves).toHaveLength(1);
        await startOver(page);
        await page.locator(".wk-page").getByText(WORDS).waitFor();
        await expect(page.locator(TEXT).count()).resolves.toBe(0);
        await expect(
          page.evaluate(() => window.toasted())
        ).resolves.toStrictEqual([]);
      });
    }
  );
});
