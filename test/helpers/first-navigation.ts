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

// A reload for the test to look at what comes after it: what the server or this
// browser keeps, where the page opens, what it asks for once it is there. The
// one that was lost never opens the app, which then asks for nothing. But to the
// browser the second one is a navigation, and the page is asked for once more.
// So the test calls page.reload() where the app goes by how the page came (the
// call it goes back to), where the times the page is asked for are counted, and
// where something is lost or held on its way.
export const reloadToPrepare = async (
  page: Pick<Page, "reload" | "waitForURL">
): Promise<Response | null> =>
  await askTwice(
    page,
    "page.reload: net::ERR_NETWORK_CHANGED",
    async () => await page.reload()
  );

// The keys this browser holds (src/server/key-cookie.ts).
const keysOf = async (page: Page, home: string): Promise<string[]> => {
  const cookies = await page.context().cookies(home);
  return cookies
    .filter((cookie) => cookie.name.startsWith("tucano"))
    .map((cookie) => cookie.value);
};

// The form of a link that works once gives this browser a key, and the app isn't
// there yet to open again by itself. So when the network changes on the way, what
// is asked for once more depends on what the server had done.
const comeIn = async (
  page: Page,
  link: string,
  by: "code" | "invite",
  fill?: () => Promise<void>
): Promise<void> => {
  const home = new URL("./", link).href;
  const form = by === "code" ? "./pair" : "./join";
  const send = async (): Promise<Response | null> => {
    await fill?.();
    await Promise.all([
      page.waitForURL(home),
      page.locator(`form[action="${form}"] button`).click(),
    ]);
    return null;
  };
  await firstNavigation(page, link);
  const before = await keysOf(page, home);
  await askTwice(
    page,
    "page.waitForURL: net::ERR_NETWORK_CHANGED",
    send,
    async () => {
      const keys = await keysOf(page, home);
      // Another key than it had: only the app's page was lost.
      if (keys.some((key) => !before.includes(key))) {
        return await page.goto(home);
      }
      const again = await page.goto(link);
      if (again?.status() !== 200) {
        throw new Error(
          `net::ERR_NETWORK_CHANGED, and the server had taken the ${by}: nobody has the key it made`
        );
      }
      return await send();
    }
  );
};

// Someone new comes in by an invite's link. The form makes a person.
export const joinByInvite = async (
  page: Page,
  link: string,
  name: string
): Promise<void> => {
  await comeIn(page, link, "invite", async () => {
    await page.locator("#name").fill(name);
  });
};

// A device of someone who is already in, by the link that `server.js pair`
// prints, or that the app shows. A browser signed out may still hold an old key.
export const pairByLink = async (page: Page, link: string): Promise<void> => {
  await comeIn(page, link, "code");
};
