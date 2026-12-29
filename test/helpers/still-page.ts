// Until the page stops moving. Playwright doesn't click what moves: it tries
// again, and scrolls the page to it on the way, to a different place each time.
// What closes when the page scrolls, as an agent's card does and should, is
// opened and clicked after this.
import type { Page } from "playwright";
import { expect } from "vitest";

// What ends may start something else. A page still moving after this many looks
// isn't coming to rest.
const LOOKS = 20;

// What is on its way in the page, once it has ended: a busy machine draws the
// end late, so the wait is for the end itself and not for a time. What never
// stops (a light, a face that floats) isn't waited for.
const moving = async (page: Page): Promise<string[]> =>
  await page.evaluate(async () => {
    // A change of size is drawn first: what it moves starts there.
    for (let frame = 0; frame < 2; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
    const onTheirWay = document
      .getAnimations()
      .filter(
        ({ effect, playState }) =>
          playState === "running" &&
          effect?.getComputedTiming().endTime !== Infinity
      );
    const names = onTheirWay.map((animation) => {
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
    // One that is taken away before its end is over too. Asked at each frame:
    // of one that isn't to be seen, as in a closed tip, the browser may never
    // tell the end by itself (`finished`).
    while (onTheirWay.some(({ playState }) => playState === "running")) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
    return names;
  });

export const untilStill = async (page: Page): Promise<void> => {
  let moves = await moving(page);
  for (let look = 1; moves.length > 0 && look < LOOKS; look += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one movement after the other
    moves = await moving(page);
  }
  expect(moves, "what is still on its way in the page").toStrictEqual([]);
};
