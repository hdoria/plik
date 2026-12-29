// A menu takes an item as Enter goes down. What the item asks opens with a button
// already chosen, and an Enter still down goes on to press it before anyone
// reads the question. Chromium doesn't tell the app when that Enter is let go,
// as it went down in the menu. But once the question is gone the keyboard is
// back on a page of the app, and there the app hears the key repeat.
import { once } from "node:events";

import type { Event, Input, KeyboardEvent, WebContents } from "electron";

// A key held down repeats more often than this. One pressed anew takes longer
// to repeat for the first time.
const REPEATS_MS = 200;
// A key that is never let go: after this long, its answer counts.
const MOST_MS = 10_000;

// Whether the Enter that chose an item of the menu is what answered just now.
// Over once it is let go, and until then its repeats press nothing in a page.
export type AnsweredByMenuKey = () => Promise<boolean>;

// Nothing for a click: what Electron calls an accelerator is anything but a
// mouse button. Nor on a Mac, where Enter doesn't press a button that is also
// the one to cancel.
export function menuKey(
  chosen: KeyboardEvent | undefined,
  pagesNow: () => readonly WebContents[]
): AnsweredByMenuKey | undefined {
  if (
    process.platform === "darwin" ||
    chosen?.triggeredByAccelerator !== true
  ) {
    return undefined;
  }
  const since = performance.now();
  return async () => {
    const left = since + MOST_MS - performance.now();
    if (left <= 0) {
      return false;
    }
    const pages = pagesNow();
    const over = new AbortController();
    const ends = (): void => {
      over.abort();
    };
    let isDown = false;
    let quiet = setTimeout(ends, REPEATS_MS);
    const most = setTimeout(() => {
      isDown = false;
      ends();
    }, left);
    const hears = (event: Event, { isAutoRepeat, key, type }: Input): void => {
      if (type === "keyDown" && key === "Enter" && isAutoRepeat) {
        event.preventDefault();
        isDown = true;
        clearTimeout(quiet);
        quiet = setTimeout(ends, REPEATS_MS);
      }
    };
    for (const page of pages) {
      page.on("before-input-event", hears);
    }
    try {
      await once(over.signal, "abort");
    } finally {
      clearTimeout(quiet);
      clearTimeout(most);
      for (const page of pages) {
        page.off("before-input-event", hears);
      }
    }
    return isDown;
  };
}
