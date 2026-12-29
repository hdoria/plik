import type { Browser } from "playwright";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { closeBrowser } from "./helpers/close-browser";
import { Gate } from "./helpers/gate";

const warned = vi.spyOn(console, "warn");
const closing = () => vi.fn<Browser["close"]>();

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
  const closed = closeBrowser({ close }).then(over);
  await vi.advanceTimersByTimeAsync(9999);
  expect(over).not.toHaveBeenCalled();
  leaves.open();
  await closed;
  expect(close).toHaveBeenCalledOnce();
  expect(warned).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("waits no longer than 10 s for one that stays, and says so", async () => {
  const close = closing().mockImplementation(async () => {
    await new Gate().passed();
  });
  const closed = closeBrowser({ close });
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
    closeBrowser({ close: closing().mockRejectedValue(lost) })
  ).rejects.toBe(lost);
  expect(warned).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("has nothing to close where no browser opened", async () => {
  await closeBrowser(undefined);
  expect(warned).not.toHaveBeenCalled();
});
