import type { Page, Response } from "playwright";

// Where Chromium goes when a page doesn't come. It tells of the loss before it
// gets there, and on its way it stops any page asked for meanwhile.
const ERROR_PAGE = "chrome-error://chromewebdata/";
const ERROR_PAGE_MS = 10_000;

// Asks for a page once more, and only when the network changed on its way: any
// other reason fails at once, and so does a second loss.
const askTwice = async (
  page: Pick<Page, "waitForURL">,
  lost: string,
  ask: () => Promise<Response | null>
): Promise<Response | null> => {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith(lost))) {
      throw error;
    }
    try {
      await page.waitForURL(ERROR_PAGE, { timeout: ERROR_PAGE_MS });
    } catch (error_) {
      throw new Error(
        "net::ERR_NETWORK_CHANGED, and then Chromium's error page didn't come",
        { cause: error_ }
      );
    }
    return await ask();
  }
};

// Only the first GET on a fresh page: the app's recovery is part of what the
// tests measure. Returns what the page answered, as goto does.
export const firstNavigation = async (
  page: Pick<Page, "goto" | "waitForURL">,
  url: string,
  options?: Parameters<Page["goto"]>[1]
): Promise<Response | null> =>
  await askTwice(
    page,
    "page.goto: net::ERR_NETWORK_CHANGED at ",
    async () => await page.goto(url, options)
  );

// A reload that only brings the page again, for the test to look at what the
// server keeps. Where the reload itself is measured (what the tab keeps through
// it, what it asks for, what is lost or held on its way), the test calls
// page.reload(): to the browser, the second one here is a navigation.
export const reloadToPrepare = async (
  page: Pick<Page, "reload" | "waitForURL">
): Promise<Response | null> =>
  await askTwice(
    page,
    "page.reload: net::ERR_NETWORK_CHANGED",
    async () => await page.reload()
  );
