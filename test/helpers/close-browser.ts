import type { Browser } from "playwright";

import { Gate } from "./gate";

// A browser asked to leave takes about a second. The first Chrome of one of
// CI's Windows machines can leave and a process it started stay behind, with the
// browser's output still open: Playwright waits for that one too, up to 30 s, as
// long as some files give their hook, and the file failed with every test of it
// passed (#1353). Below the shortest limit a hook has (vitest.config.ts).
const LEAVES_WITHIN_MS = 10_000;

// For the end of a test file: its tests are over, and nothing they measured
// depends on how the browser leaves. One that isn't gone by then is told of and
// no longer waited for: Vitest ends this file's process next, and a browser that
// is still there goes with it. One that fails to close until then still fails
// the file.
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
        `The browser, or a process it started, was still there ${String(LEAVES_WITHIN_MS / 1000)} s after it was asked to leave. Its tests were over, and nothing waits for it.`
      );
    }
  } finally {
    clearTimeout(timer);
  }
};
