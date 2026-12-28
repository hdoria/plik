// Until the page stops moving. Playwright doesn't click what moves: it tries
// again, and scrolls the page to it on the way, to a different place each time.
// What closes when the page scrolls, as an agent's card does and should, is
// opened and clicked after this.
import type { Page } from "playwright";
import { expect } from "vitest";

// What never stops (a light, a face that floats) isn't waited for.
const moving = async (page: Page): Promise<string[]> =>
  await page.evaluate(async () => {
    // A change of size is drawn first: what it moves starts there.
    for (let frame = 0; frame < 2; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
    return document
      .getAnimations()
      .filter(
        ({ effect, playState }) =>
          playState === "running" &&
          effect?.getComputedTiming().endTime !== Infinity
      )
      .map((animation) => {
        const { effect } = animation;
        const what =
          effect instanceof KeyframeEffect
            ? effect.target?.getAttribute("class")
            : undefined;
        const how =
          animation instanceof CSSTransition
            ? animation.transitionProperty
            : "animation";
        return `${what ?? "?"}: ${how}`;
      });
  });

export const untilStill = async (page: Page): Promise<void> => {
  await expect
    .poll(async () => await moving(page), {
      message: "what is still on its way in the page",
    })
    .toStrictEqual([]);
};
