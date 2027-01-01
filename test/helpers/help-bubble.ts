// What the "?" by the title of a section says, once it is open: where it is, from the "?", and what is wrong with it, in
// words.
import type { Locator } from "playwright";

export interface Bubble {
  at: [number, number];
  faults: string[];
}

export const bubbleOf = async (section: Locator): Promise<Bubble> =>
  await section.evaluate((all) => {
    const bubble = all.querySelector(".help-tip__pop");
    const mark = all.querySelector("summary")?.getBoundingClientRect();
    const title = all.querySelector("h2")?.getBoundingClientRect();
    if (!bubble || !mark || !title) {
      throw new Error("no bubble");
    }
    const is = bubble.getBoundingClientRect();
    const faults: string[] = [];
    // What scrolls the page, without its scrollbar: past it the words are cut.
    const page = all.closest(".page__scroll") ?? document.documentElement;
    const { left } = page.getBoundingClientRect();
    if (is.left < left || is.right > left + page.clientWidth) {
      faults.push("past the edge of the screen");
    }
    if (is.width < 200) {
      faults.push("squeezed");
    }
    if (
      is.left < title.right &&
      is.top < title.bottom &&
      is.bottom > title.top
    ) {
      faults.push("over the title");
    }
    // Nothing of the page is over it: seen from inside each corner.
    for (const x of [is.left + 12, is.right - 12]) {
      for (const y of [is.top + 8, is.bottom - 8]) {
        if (!bubble.contains(document.elementFromPoint(x, y))) {
          faults.push("something covers it");
        }
      }
    }
    return { at: [is.left - mark.left, is.top - mark.top], faults };
  });
