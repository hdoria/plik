// What the window of the Mac app keeps for itself of a page: the strips that move it. A press there never gets to the
// page, and Playwright, which presses in the page itself, doesn't show it: so the tests work it out as the window does.
import type { Locator, Page } from "playwright";

import { untilStill } from "./still-page";

export type Point = [x: number, y: number];

// The points that move the window. The page only gives it a list, in the order of the document, of what says "drag" or
// "no-drag" and can be seen, and at each point the last one there decides, whatever is drawn on top of it (Chromium's
// CollectDraggableRegions, Electron's DraggableRegionsToSkRegion).
export const moving = async (page: Page, points: Point[]): Promise<string[]> =>
  await page.evaluate((at) => {
    const said = [...document.querySelectorAll("*")].flatMap((part) => {
      const style = getComputedStyle(part);
      const region = style.getPropertyValue("-webkit-app-region");
      return region === "none" || style.visibility !== "visible"
        ? []
        : [{ box: part.getBoundingClientRect(), drag: region === "drag" }];
    });
    return at
      .filter(
        ([x, y]) =>
          said.findLast(
            ({ box }) =>
              x >= box.left && x < box.right && y >= box.top && y < box.bottom
          )?.drag === true
      )
      .map(String);
  }, points);

interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}
const spread = ({ height, width, x, y }: Box): Point[] => {
  const parts = [0.02, 0.25, 0.5, 0.75, 0.98];
  return parts.flatMap((down) =>
    parts.map((along): Point => [x + width * along, y + height * down])
  );
};
// Points all over a part of the page, up to its edges.
export const over = async (part: Locator): Promise<Point[]> =>
  spread((await part.boundingBox())!);
// And only where it's to be seen: what is scrolled away lies under the strip too, and nobody presses it there.
const overSeen = async (part: Locator): Promise<Point[]> => {
  const seen = await part.evaluate(
    async (el) =>
      await new Promise<Box>((resolve) => {
        const looks = new IntersectionObserver(([entry]) => {
          looks.disconnect();
          const { height, width, x, y } = entry!.intersectionRect;
          resolve({ height, width, x, y });
        });
        looks.observe(el);
      })
  );
  return seen.width > 0 && seen.height > 0 ? spread(seen) : [];
};

// What can be pressed in a part of the page and loses a press to the window.
export const lost = async (page: Page, inside: string): Promise<string[]> => {
  const all = page
    .locator(inside)
    .locator("button, input, select, textarea, a, [tabindex]")
    .filter({ visible: true });
  const parts = await all.all();
  const points = await Promise.all(parts.map(overSeen));
  const taken = new Set(await moving(page, points.flat()));
  return await Promise.all(
    parts
      .filter((_, i) => points[i]!.some((point) => taken.has(String(point))))
      .map(
        async (part) => await part.evaluate((el) => el.outerHTML.slice(0, 80))
      )
  );
};

// A part that has come up, already where it stays, and the page too: what brings the part up may move the page under it.
// The page gets there at the next frame even for who asks for less motion, and a busy machine draws that one late.
export const settled = async (part: Locator): Promise<void> => {
  await part.waitFor();
  await untilStill(part.page());
};

// A Mac's window, with its own buttons where the app puts them over a page (buttonsInPage, src/main/servers.ts).
export const onMac = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    document.documentElement.dataset.os = "mac";
    const buttons = document.createElement("div");
    buttons.className = "window-buttons";
    buttons.style.cssText =
      "position: fixed; left: 16px; top: 23px; width: 60px; height: 14px; z-index: 99";
    document.body.append(buttons);
  });
};
