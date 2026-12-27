import type { Page, Response } from "playwright";

// Where Chromium goes when a page doesn't come. It tells of the loss before it
// gets there, and on its way it stops any page asked for meanwhile.
const ERROR_PAGE = "chrome-error://chromewebdata/";
const ERROR_PAGE_MS = 10_000;

// Only the first GET on a fresh page. Reloads and the app's recovery are
// part of what the tests measure. Returns what the page answered, as goto does.
export const firstNavigation = async (
  page: Pick<Page, "goto" | "waitForURL">,
  url: string,
  options?: Parameters<Page["goto"]>[1]
): Promise<Response | null> => {
  try {
    return await page.goto(url, options);
  } catch (error) {
    if (!(
      error instanceof Error &&
      error.message.startsWith("page.goto: net::ERR_NETWORK_CHANGED at ")
    )) {
      throw error;
    }
    try {
      await page.waitForURL(ERROR_PAGE, { timeout: ERROR_PAGE_MS });
    } catch (error_) {
      throw new Error(
        "net::ERR_NETWORK_CHANGED on the first navigation, and then Chromium's error page didn't come",
        { cause: error_ }
      );
    }
    return await page.goto(url, options);
  }
};
