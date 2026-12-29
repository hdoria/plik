import { spawnSync } from "node:child_process";

import type { Browser, CDPSession } from "playwright";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { closeBrowser } from "./helpers/close-browser";
import { Gate } from "./helpers/gate";

const warned = vi.spyOn(console, "warn");
const closing = () => vi.fn<Browser["close"]>();
const asking = () => vi.fn<Browser["newBrowserCDPSession"]>();
const never = async (): Promise<void> => {
  await new Gate().passed();
};

beforeEach(() => {
  vi.useFakeTimers();
  warned.mockReset().mockReturnValue();
});

afterEach(() => {
  vi.useRealTimers();
});

test("waits for the browser to leave, and says nothing", async () => {
  const leaves = new Gate();
  const close = closing().mockImplementation(async () => {
    await leaves.passed();
  });
  const over = vi.fn<() => void>();
  const closed = closeBrowser({ close, newBrowserCDPSession: asking() }).then(
    over
  );
  await vi.advanceTimersByTimeAsync(9999);
  expect(over).not.toHaveBeenCalled();
  leaves.open();
  await closed;
  expect(close).toHaveBeenCalledOnce();
  expect(warned).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("waits no longer than 10 s for one that stays, and says so", async () => {
  const closed = closeBrowser({
    close: closing().mockImplementation(never),
    newBrowserCDPSession: asking(),
  });
  await vi.advanceTimersByTimeAsync(9999);
  expect(warned).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await closed;
  expect(warned).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("still there 10 s after it was asked to leave")
  );
});

test("fails when the browser can't be closed", async () => {
  const lost = new Error("browser.close: the connection was lost");
  await expect(
    closeBrowser({
      close: closing().mockRejectedValue(lost),
      newBrowserCDPSession: asking(),
    })
  ).rejects.toBe(lost);
  expect(warned).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("has nothing to close where no browser opened", async () => {
  await closeBrowser(undefined);
  expect(warned).not.toHaveBeenCalled();
});

// With real processes, as Chrome leaves them there: one that is gone, and one it
// started that isn't. That one ends by itself in a minute if a test here fails.
const windows = process.platform === "win32";
const LEAVES = `const child = require("node:child_process").spawn(
  process.execPath,
  ["-e", "setTimeout(() => {}, 60000)"],
  { detached: true, stdio: "ignore" }
);
child.unref();
console.log(child.pid);`;
const gone = (): { left: number; pid: number } => {
  const { pid, stdout } = spawnSync(process.execPath, ["-e", LEAVES], {
    encoding: "utf-8",
  });
  return { left: Number(stdout), pid };
};
const isThere = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const closeOne = async (
  pid: number,
  close: typeof closeBrowser
): Promise<void> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all that is asked of it
  const session = {
    send: async () =>
      await Promise.resolve({ processInfo: [{ id: pid, type: "browser" }] }),
  } as unknown as CDPSession;
  const closed = close({
    close: closing().mockImplementation(never),
    newBrowserCDPSession: asking().mockResolvedValue(session),
  });
  await vi.advanceTimersByTimeAsync(10_000);
  await closed;
};

test.runIf(windows)(
  "ends what the browser started, and nothing else",
  async () => {
    const browser = gone();
    const another = gone();
    expect(isThere(browser.left)).toBeTruthy();
    await closeOne(browser.pid, closeBrowser);
    await vi.waitFor(() => {
      expect(isThere(browser.left)).toBeFalsy();
    });
    expect(isThere(another.left)).toBeTruthy();
    process.kill(another.left);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`Ended: ${String(browser.left)}.`)
    );
  }
);

test.runIf(windows)(
  "leaves alone what got the browser's number after it",
  async () => {
    // The browser was asked to leave a minute before this one started.
    vi.setSystemTime(Date.now() - 60_000);
    const { left } = gone();
    await closeOne(left, closeBrowser);
    expect(isThere(left)).toBeTruthy();
    process.kill(left);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Ended: nothing.")
    );
  }
);

test.runIf(windows)(
  "leaves alone what is older than the test file",
  async () => {
    const { left, pid } = gone();
    vi.setSystemTime(Date.now() + 60_000);
    vi.resetModules();
    const later = await import("./helpers/close-browser");
    await closeOne(pid, later.closeBrowser);
    expect(isThere(left)).toBeTruthy();
    process.kill(left);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Ended: nothing.")
    );
  }
);
