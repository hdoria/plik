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
  ask: () => Promise<Response | null>,
  again = ask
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
    return await again();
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

// Someone new comes in by an invite's link, on a browser with no key. The form
// makes a person and gives the browser their key, and the app isn't there yet to
// open again by itself. So when the network changes on the way, what is asked for
// once more depends on what the server had done.
export const joinByInvite = async (
  page: Page,
  link: string,
  name: string
): Promise<void> => {
  const home = new URL("./", link).href;
  const send = async (): Promise<Response | null> => {
    await page.locator("#name").fill(name);
    await Promise.all([
      page.waitForURL(home),
      page.locator('form[action="./join"] button').click(),
    ]);
    return null;
  };
  await firstNavigation(page, link);
  await askTwice(
    page,
    "page.waitForURL: net::ERR_NETWORK_CHANGED",
    send,
    async () => {
      const cookies = await page.context().cookies(home);
      // The key (src/server/key-cookie.ts): only the app's page was lost.
      if (cookies.some((cookie) => cookie.name.startsWith("tucano"))) {
        return await page.goto(home);
      }
      const invite = await page.goto(link);
      if (invite?.status() !== 200) {
        throw new Error(
          "net::ERR_NETWORK_CHANGED, and the server had taken the invite: nobody has the key it made"
        );
      }
      return await send();
    }
  );
};
