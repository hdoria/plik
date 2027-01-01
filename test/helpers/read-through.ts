// From the top to the end of a box that scrolls, with the keyboard already on it: an arrow, then End.
import type { Locator, Page } from "playwright";
import { expect } from "vitest";

// For the browser of the tests that use this. It slides a box to where a key takes it, and where the browser itself runs
// slowly it may drop the whole scroll: the page hears the key, the browser says that the scroll ended (`scrollend`), and
// the box is where it was. It is lost for good, however long the test waits, and also from a box at rest. With this, each
// key takes the box there at once. What is read here, whether the keys reach the box, stays the same.
export const NO_SLIDE = ["--disable-smooth-scrolling"];

export const readThrough = async (page: Page, box: Locator): Promise<void> => {
  const above = async (): Promise<number> =>
    await box.evaluate((el) => el.scrollTop);
  const below = async (): Promise<number> =>
    await box.evaluate(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop
    );
  await expect(
    box.evaluate((el) => el === document.activeElement),
    "the keyboard is on the box"
  ).resolves.toBeTruthy();
  await expect(above()).resolves.toBe(0);
  await page.keyboard.press("ArrowDown");
  await expect.poll(above).toBeGreaterThan(0);
  await page.keyboard.press("End");
  // The browser rounds the heights, so that up to a pixel is left at the end.
  await expect.poll(below).toBeLessThanOrEqual(1);
};
