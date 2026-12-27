import type { Page } from "playwright";

// Only the first GET on a fresh page. Reloads and the app's recovery are
// part of what the tests measure.
export const firstNavigation = async (
  page: Pick<Page, "goto">,
  url: string
): Promise<void> => {
  try {
    await page.goto(url);
  } catch (error) {
    if (!(
      error instanceof Error &&
      error.message.startsWith("page.goto: net::ERR_NETWORK_CHANGED at ")
    )) {
      throw error;
    }
    await page.goto(url);
  }
};
