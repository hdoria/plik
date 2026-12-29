import type { Browser } from "playwright";

import { Gate } from "./gate";

// A browser asked to leave takes a fraction of a second. Playwright gives it 30 s
// and only then kills it, as long as some files give their hook: on CI's Windows
// the whole machine stops for that long now and then, and the file failed with
// every test of it passed (#1353). Below the shortest limit a hook has
// (vitest.config.ts).
const LEAVES_WITHIN_MS = 10_000;

// For the end of a test file: its tests are over, and nothing they measured
// depends on how the browser leaves. One that stays is told of and no longer
// waited for: it goes with the process this file runs in, which Vitest ends
// next. One that fails to close still fails the file.
export const closeBrowser = async (
  browser: Pick<Browser, "close"> | undefined
): Promise<void> => {
  const leaves = async (): Promise<boolean> => {
    await browser?.close();
    return true;
  };
  const late = new Gate();
  const stays = async (): Promise<boolean> => {
    await late.passed();
    return false;
  };
  const timer = setTimeout(() => {
    late.open();
  }, LEAVES_WITHIN_MS);
  try {
    if (!(await Promise.race([leaves(), stays()]))) {
      // oxlint-disable-next-line no-console -- without it nobody knows it stayed
      console.warn(
        `The browser was still there ${String(LEAVES_WITHIN_MS / 1000)} s after it was asked to leave. Its tests were over: it goes with their process.`
      );
    }
  } finally {
    clearTimeout(timer);
  }
};
