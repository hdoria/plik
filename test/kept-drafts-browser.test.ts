// Someone writes a message and closes the browser, and it is there when they open it again: a real one, with its
// profile on the disk, and the app itself (test/fixtures/conversation-files.ts). What is kept, for whom and until when:
// test/kept-drafts.test.ts. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with
// neither, skipped.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { BrowserContext, Locator, Page } from "playwright";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const launch = async (profile: string): Promise<BrowserContext | undefined> => {
  try {
    return await chromium.launchPersistentContext(profile, {
      ...(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }),
      viewport: { height: 800, width: 1280 },
    });
  } catch {
    return undefined;
  }
};
const newProfile = (): string =>
  mkdtempSync(path.join(tmpdir(), "kept-drafts-"));

const trial = newProfile();
const first = await launch(trial);
await first?.close();
rmSync(trial, { force: true, recursive: true });
vi.setConfig({ hookTimeout: 120_000, testTimeout: 120_000 });

const DAY = 24 * 60 * 60_000;
const CHANNEL = ".conversation";
const THREAD = ".side-panel--thread";
const MAYBE =
  "This message was sent once before and no answer came back, so there is no telling whether it was delivered. Look for it in the conversation. To send it again, close this notice.";
const TWO = "Your 2 attachments weren't kept. Attach them again to send them.";

const text = (page: Page, where = CHANNEL): Locator =>
  page.locator(`${where} .composer textarea`);
const notice = (page: Page, where = CHANNEL): Locator =>
  page.locator(`${where} .composer__lost`);
const sendButton = (page: Page): Locator =>
  page.locator(`${CHANNEL} .composer__send`);
const asked = async (page: Page): Promise<string[]> =>
  await page.evaluate<string[]>("asked.map(({ clientId }) => clientId)");
const inBrowser = async (page: Page): Promise<string> =>
  await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
// What React draws comes a moment after.
const has = async (field: Locator, value: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      await expect(field.inputValue()).resolves.toBe(value);
    },
    { timeout: 20_000 }
  );
};
const openThread = async (page: Page): Promise<void> => {
  const message = page.locator(`${CHANNEL} .msg`).first();
  await message.hover();
  await message.locator(".msg__reply").click();
  await text(page, THREAD).waitFor();
};

describe.skipIf(!first)("a browser closed with a message not sent", () => {
  let serve: Awaited<ReturnType<typeof fixturePage>>;
  let profile = "";
  let context: BrowserContext | undefined;
  const errors: string[] = [];

  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/conversation-files.ts",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`,
      true
    );
  });
  beforeEach(() => {
    profile = newProfile();
    errors.length = 0;
  });
  afterEach(async () => {
    await context?.close();
    context = undefined;
    rmSync(profile, { force: true, maxRetries: 5, recursive: true });
    if (errors.length > 0) {
      throw new Error(`The page failed: ${errors.join(", ")}`);
    }
  });

  // The browser opens again, as the same person who closed it.
  const reopen = async (): Promise<void> => {
    await context?.close();
    context = await launch(profile);
    if (context === undefined) {
      throw new Error("The browser didn't open again");
    }
    await serve(context);
  };
  const visit = async (search = "", chat = "planning"): Promise<Page> => {
    if (context === undefined) {
      await reopen();
    }
    const page = await context!.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await untilReady(page, "message field", async () => {
      await page.goto(`${FIXTURE_PAGE}?lang=en${search}#/c/${chat}`);
      await text(page).waitFor();
    });
    // One that isn't there opens another in its place.
    expect(page.url()).toContain(`#/c/${chat}`);
    return page;
  };

  it("has it in the conversation and the thread it was written in, and says what to attach again", async () => {
    const page = await visit();
    await text(page).fill("The numbers of May");
    await page.locator(`${CHANNEL} .composer input[type=file]`).setInputFiles(
      ["budget.csv", "contract.pdf"].map((name) => ({
        buffer: Buffer.from("made up"),
        mimeType: "application/octet-stream",
        name,
      }))
    );
    await page.locator(`${CHANNEL} .composer__file`).nth(1).waitFor();
    await openThread(page);
    await text(page, THREAD).fill("About the proposal");
    await expect(inBrowser(page)).resolves.not.toContain("budget");

    await reopen();
    const back = await visit();
    await has(text(back), "The numbers of May");
    await notice(back).getByText(TWO).waitFor();
    await expect(back.locator(".composer__file").count()).resolves.toBe(0);
    if ((await text(back, THREAD).count()) === 0) {
      await openThread(back);
    }
    await has(text(back, THREAD), "About the proposal");
    await expect(notice(back, THREAD).count()).resolves.toBe(0);
    const other = await visit("", "buying");
    await has(text(other), "");

    // Nobody else who signs in on this browser sees it, nor is it there any more.
    const bia = await visit("&you=bia");
    await has(text(bia), "");
    await expect(inBrowser(bia)).resolves.not.toContain("The numbers of May");
  });

  it("has what was written last in any window, closed in any order", async () => {
    const old = await visit();
    await text(old).fill("First");
    const other = await visit();
    await has(text(other), "First");
    await text(other).fill("First, and more");
    await has(text(old), "First, and more");
    await other.close();
    await old.close();
    await reopen();
    const back = await visit();
    await has(text(back), "First, and more");

    // Erased in one, it is in neither.
    const beside = await visit();
    await has(text(beside), "First, and more");
    await text(back).fill("");
    await has(text(beside), "");
    await beside.close();
    await reopen();
    const last = await visit();
    await has(text(last), "");
    await expect(inBrowser(last)).resolves.not.toContain("First");
  });

  it("asks for the same message when its answer didn't come in time, and for none that the server has", async () => {
    const page = await visit("&silent");
    await text(page).fill("We close tomorrow");
    await text(page).press("Enter");
    await vi.waitFor(async () => {
      await expect(asked(page)).resolves.toHaveLength(1);
    });
    const ids = await asked(page);

    await reopen();
    const back = await visit("&silent");
    await has(text(back), "We close tomorrow");
    await expect(notice(back).count()).resolves.toBe(0);
    await text(back).press("Enter");
    await vi.waitFor(async () => {
      await expect(asked(back)).resolves.toStrictEqual(ids);
    });

    // The same words are in the conversation, of another message.
    await reopen();
    const apart = await visit("&silent&said=We close tomorrow");
    await apart
      .locator(`${CHANNEL} .msg`)
      .getByText("We close tomorrow", { exact: true })
      .waitFor();
    await has(text(apart), "We close tomorrow");
    await text(apart).press("Enter");
    await vi.waitFor(async () => {
      await expect(asked(apart)).resolves.toStrictEqual(ids);
    });

    await reopen();
    const there = await visit(`&received=${ids.join("")}`);
    await has(text(there), "");
    await expect(inBrowser(there)).resolves.not.toContain("We close tomorrow");
  });

  it("says that nobody can tell, past the time the server knows it, and sends only what the person decides", async () => {
    const page = await visit("&silent");
    await text(page).fill("We close tomorrow");
    await text(page).press("Enter");
    await vi.waitFor(async () => {
      await expect(asked(page)).resolves.toHaveLength(1);
    });
    const ids = await asked(page);

    await reopen();
    const back = await visit(`&now=${Date.now() + 8 * DAY}`);
    await has(text(back), "We close tomorrow");
    await notice(back).getByText(MAYBE).waitFor();
    await expect(sendButton(back).isDisabled()).resolves.toBeTruthy();
    await text(back).press("Enter");
    // Other words are another message.
    await text(back).fill("We close on Friday");
    await expect(notice(back).count()).resolves.toBe(0);
    await text(back).fill("We close tomorrow");
    await notice(back).getByText(MAYBE).waitFor();
    await expect(asked(back)).resolves.toStrictEqual([]);

    await back.getByRole("button", { name: "Close notice" }).click();
    await text(back).press("Enter");
    await has(text(back), "");
    const again = await asked(back);
    expect(again).toHaveLength(1);
    expect(again).not.toStrictEqual(ids);
  });

  it("loses it with the conversation, and with nothing kept goes on writing and sending", async () => {
    const page = await visit();
    await text(page).fill("Only for who reads it");
    await reopen();
    const out = await visit("&without=planning", "buying");
    await expect(inBrowser(out)).resolves.not.toContain("Only for who reads");

    await context!.addInitScript(() => {
      const denied = {
        get: () => {
          throw new DOMException("Access is denied", "SecurityError");
        },
      };
      Object.defineProperties(window, {
        localStorage: denied,
        sessionStorage: denied,
      });
    });
    const closed = await visit();
    await text(closed).fill("Written all the same");
    await text(closed).press("Enter");
    await has(text(closed), "");
    await expect(asked(closed)).resolves.toHaveLength(1);
  });

  it("keeps a long one in pauses, and not with each key", async () => {
    const page = await visit();
    await text(page).fill("word ".repeat(10_000));
    await page.waitForTimeout(600);
    await page.evaluate(`
      window.took = [];
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (key, value) {
        const start = performance.now();
        setItem.call(this, key, value);
        if (key.startsWith("popos.drafts.")) took.push(performance.now() - start);
      };
    `);
    await text(page).press("End");
    const start = Date.now();
    await text(page).pressSequentially("and thirty more letters to end");
    const typing = Date.now() - start;
    await page.waitForTimeout(600);
    const took = await page.evaluate<number[]>("took");
    expect(took.length).toBeGreaterThan(0);
    expect(took.length).toBeLessThanOrEqual(Math.ceil(typing / 400) + 1);
  });
});
