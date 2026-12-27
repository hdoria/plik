import type { Page } from "playwright";
import { expect, test, vi } from "vitest";

import { firstNavigation } from "./helpers/first-navigation";

const url = "http://127.0.0.1:8080/";
const changed = new Error(
  `page.goto: net::ERR_NETWORK_CHANGED at ${url}\nCall log:`
);

test("tries the same page once more when Chromium loses the network", async () => {
  const goto = vi
    .fn<Page["goto"]>()
    .mockRejectedValueOnce(changed)
    .mockResolvedValue(null);
  await firstNavigation({ goto }, url);
  expect(goto.mock.calls).toStrictEqual([[url], [url]]);
});

test("lets a second network change fail the test", async () => {
  const goto = vi.fn<Page["goto"]>().mockRejectedValue(changed);
  await expect(firstNavigation({ goto }, url)).rejects.toBe(changed);
  expect(goto).toHaveBeenCalledTimes(2);
});

test.each([
  "page.goto: net::ERR_CONNECTION_REFUSED",
  "app: net::ERR_NETWORK_CHANGED",
])("propagates %s immediately", async (message) => {
  const failure = new Error(message);
  const goto = vi.fn<Page["goto"]>().mockRejectedValue(failure);
  await expect(firstNavigation({ goto }, url)).rejects.toBe(failure);
  expect(goto).toHaveBeenCalledOnce();
});
