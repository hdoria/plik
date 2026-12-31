// As in-groups.ts, with a setup that is the whole file's.
import type { Browser } from "playwright";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INVITE } from "./browser";

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent("Canais");
  await page.goto(INVITE);
});
afterAll(async () => {
  await browser?.close();
});

describe("a group of it", () => {
  it("runs none", () => {
    expect.unreachable();
  });
});
