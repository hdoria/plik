import type { Browser } from "playwright";

import { powershell } from "../../src/core/apps-os";
import { Gate } from "./gate";

// A browser asked to leave takes about a second. On CI's Windows, Chrome can
// leave while its storage service is still starting: that process stays behind,
// with the browser's output open. Playwright waits for it with no end, as after
// 30 s it ends the browser, which is gone, and not what the browser started. The
// file's hook ran out of time with every test of it passed (#1353). The shortest
// limit a hook has is 15 s (vitest.config.ts), and 30 s on Windows, the only one
// where ending what stayed comes on top.
const LEAVES_WITHIN_MS = 10_000;
const ENDS_WITHIN_MS = 10_000;

// No browser of this file is older.
const loaded = Date.now();

type Closing = Pick<Browser, "close" | "newBrowserCDPSession">;

// Only Windows needs it: elsewhere Playwright ends the browser's whole process
// group as this file's process goes, and what stayed behind is in it.
const processOf = async (browser: Closing): Promise<number | undefined> => {
  if (process.platform !== "win32") {
    return undefined;
  }
  try {
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    return processInfo.find(({ type }) => type === "browser")?.id;
  } catch {
    // It is gone already. Closing it says whether that is a failure.
    return undefined;
  }
};

// The browser, when it is still there, and what it started, by its number and
// never by name: the person's own Chrome may be open. Windows gives the number of
// a process that is gone to another one. What is older than this file had an
// earlier owner of the number for a parent, and a process that got it after the
// browser was asked to leave is a later one: neither they nor theirs are touched.
const endWhatStayed = async (
  browser: number,
  asked: number
): Promise<string> => {
  const id = String(browser);
  const ended = await powershell(
    `$at = { param($ms) [DateTimeOffset]::FromUnixTimeMilliseconds($ms).LocalDateTime }
    $loaded = & $at ${String(loaded)}
    $asked = & $at ${String(asked)}
    $all = @(Get-CimInstance Win32_Process -Filter 'ProcessId = ${id} or ParentProcessId = ${id}')
    $later = $all | Where-Object { $_.ProcessId -eq ${id} -and $_.CreationDate -gt $asked }
    $all | Where-Object {
      $_.CreationDate -gt $loaded -and (-not $later -or $_.CreationDate -lt $later.CreationDate)
    } | ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      $_.ProcessId
    }`,
    ENDS_WITHIN_MS
  );
  return ended.split(/\s+/u).filter(Boolean).join(", ") || "nothing";
};

// For the end of a test file: its tests are over, and nothing they measured
// depends on how the browser leaves. One that isn't gone by then is told of and
// no longer waited for. One that fails to close until then still fails the file.
export const closeBrowser = async (
  browser: Closing | undefined
): Promise<void> => {
  if (!browser) {
    return;
  }
  let id: number | undefined;
  let asked = Date.now();
  const leaves = async (): Promise<boolean> => {
    id = await processOf(browser);
    asked = Date.now();
    await browser.close();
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
      const ended =
        id === undefined ? "" : ` Ended: ${await endWhatStayed(id, asked)}.`;
      // oxlint-disable-next-line no-console -- without it nobody knows it stayed
      console.warn(
        `The browser, or a process it started, was still there ${String(LEAVES_WITHIN_MS / 1000)} s after it was asked to leave. Its tests were over, and nothing waits for it.${ended}`
      );
    }
  } finally {
    clearTimeout(timer);
  }
};
