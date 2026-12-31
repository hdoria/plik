import type { Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";

import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { Gate } from "./helpers/gate";

const url = "http://127.0.0.1:8080/";
const changed = new Error(
  `page.goto: net::ERR_NETWORK_CHANGED at ${url}\nCall log:`
);
const errorPage = () => vi.fn<Page["waitForURL"]>().mockResolvedValue();

afterEach(() => {
  vi.useRealTimers();
});

test("reloads once more when Chromium loses the network, and never a third time", async () => {
  const lost = new Error("page.reload: net::ERR_NETWORK_CHANGED\nCall log:");
  const reload = vi
    .fn<Page["reload"]>()
    .mockRejectedValueOnce(lost)
    .mockResolvedValueOnce(null)
    .mockRejectedValue(lost);
  const page = { reload, waitForURL: errorPage() };
  await expect(reloadToPrepare(page)).resolves.toBeNull();
  expect(reload).toHaveBeenCalledTimes(2);
  await expect(reloadToPrepare(page)).rejects.toBe(lost);
  expect(reload).toHaveBeenCalledTimes(4);
});

test.each([
  "page.reload: net::ERR_CONNECTION_REFUSED",
  "page.reload: Timeout 20000ms exceeded.",
])("doesn't reload again for %s", async (message) => {
  const failure = new Error(message);
  const reload = vi.fn<Page["reload"]>().mockRejectedValue(failure);
  const waitForURL = errorPage();
  await expect(reloadToPrepare({ reload, waitForURL })).rejects.toBe(failure);
  expect(reload).toHaveBeenCalledOnce();
  expect(waitForURL).not.toHaveBeenCalled();
});

test("tries the same page once more when Chromium loses the network", async () => {
  const goto = vi
    .fn<Page["goto"]>()
    .mockRejectedValueOnce(changed)
    .mockResolvedValue(null);
  const options = { waitUntil: "commit" } as const;
  await firstNavigation({ goto, waitForURL: errorPage() }, url, options);
  expect(goto.mock.calls).toStrictEqual([
    [url, options],
    [url, options],
  ]);
});

test("asks for it again only once Chromium is at its error page", async () => {
  const goto = vi
    .fn<Page["goto"]>()
    .mockRejectedValueOnce(changed)
    .mockResolvedValue(null);
  const comes = new Gate();
  const waitForURL = errorPage().mockImplementation(async () => {
    await comes.passed();
  });
  const opens = firstNavigation({ goto, waitForURL }, url);
  await vi.waitFor(() => {
    expect(waitForURL).toHaveBeenCalledOnce();
  });
  expect(goto).toHaveBeenCalledOnce();
  comes.open();
  await opens;
  expect(goto).toHaveBeenCalledTimes(2);
});

test("says so when Chromium's error page never comes", async () => {
  vi.useFakeTimers();
  const goto = vi.fn<Page["goto"]>().mockRejectedValue(changed);
  // As Playwright does: no limit is for ever.
  const waitForURL = errorPage().mockImplementation(
    async (_url, { timeout = 0 } = {}) => {
      await new Promise((_resolve, reject) => {
        if (timeout > 0) {
          setTimeout(() => {
            reject(new Error(`Timeout ${String(timeout)}ms exceeded.`));
          }, timeout);
        }
      });
    }
  );
  await Promise.all([
    expect(firstNavigation({ goto, waitForURL }, url)).rejects.toThrow(
      "Chromium's error page didn't come"
    ),
    vi.advanceTimersByTimeAsync(30_000),
  ]);
  expect(goto).toHaveBeenCalledOnce();
});

test("lets a second network change fail the test", async () => {
  const goto = vi.fn<Page["goto"]>().mockRejectedValue(changed);
  await expect(
    firstNavigation({ goto, waitForURL: errorPage() }, url)
  ).rejects.toBe(changed);
  expect(goto).toHaveBeenCalledTimes(2);
});

test.each([
  "page.goto: net::ERR_CONNECTION_REFUSED",
  "app: net::ERR_NETWORK_CHANGED",
])("propagates %s immediately", async (message) => {
  const failure = new Error(message);
  const goto = vi.fn<Page["goto"]>().mockRejectedValue(failure);
  const waitForURL = errorPage();
  await expect(firstNavigation({ goto, waitForURL }, url)).rejects.toBe(
    failure
  );
  expect(goto).toHaveBeenCalledOnce();
  expect(waitForURL).not.toHaveBeenCalled();
});
