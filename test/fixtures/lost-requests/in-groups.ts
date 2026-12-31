// Run only by test/lost-requests.test.ts (config.ts), which has what each of
// these groups says, or keeps to itself.
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INVITE } from "./browser";

const opens = async (): Promise<Browser> => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent("Atividade");
  // Lost, and what comes next does without it.
  await Promise.allSettled([page.goto(INVITE)]);
  return browser;
};

describe("a setup that passes", () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    const other = await opens();
    await other.close();
    browser = await opens();
  });
  afterAll(async () => {
    await browser?.close();
  });
  it("runs its tests", () => {
    expect(browser).toBeDefined();
  });

  describe("around one that fails", () => {
    beforeAll(async () => {
      const page = await browser?.newPage();
      await page?.setContent("Conectores");
      await page?.goto("http://127.0.0.1:4000/session");
    });
    it("runs none", () => {
      expect.unreachable();
    });
  });
});

describe("a setup that fails", () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.setContent("Quem saiu");
    await page.goto(INVITE);
  });
  afterAll(async () => {
    await browser?.close();
  });
  it("runs none", () => {
    expect.unreachable();
  });
});

describe("a setup that fails before there is any page", () => {
  beforeAll(() => {
    throw new Error("The database didn't start");
  });
  it("runs none", () => {
    expect.unreachable();
  });
});
