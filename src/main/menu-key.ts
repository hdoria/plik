// A menu takes an item as Enter goes down. What the item asks opens with a button
// already chosen, and an Enter still down goes on to press it before anyone
// reads the question. Chromium doesn't tell the app when that Enter is let go,
// as it went down in the menu. But once the question is gone the keyboard is
// back on a page of the app, and there the app hears the key repeat.
import { once } from "node:events";

import { webContents } from "electron";
import type { Event, Input, KeyboardEvent } from "electron";

// A key held down repeats more often than this. One pressed anew takes longer
// to repeat for the first time, as the systems come. At its slowest, Windows
// lets 0.4 s go by between two repeats.
const REPEATS_MS = 200;
const REPEATS_ON_WINDOWS_MS = 450;
// On Linux a button counts 0.25 s after its key goes down, so a key let go in
// between is heard on no page. This is what its first repeat, at 0.66 s, and
// that take, and a little more.
const UNHEARD_MS = 1000;
// A key that is never let go: after this long, its answer counts.
const MOST_MS = 10_000;

// Whether the Enter that chose an item of the menu is what pressed a button just
// now, of a question that was open for that long, in milliseconds. Over once it
// is let go, and until then its repeats press nothing in a page.
export type AnsweredByMenuKey = (took: number) => Promise<boolean>;

// Nothing for a click: what Electron calls an accelerator is anything but a
// mouse button. Nor on a Mac, where Enter doesn't press a button that is also
// the one to cancel.
export function menuKey(
  chosen: KeyboardEvent | undefined
): AnsweredByMenuKey | undefined {
  if (
    process.platform === "darwin" ||
    chosen?.triggeredByAccelerator !== true
  ) {
    return undefined;
  }
  const repeats =
    process.platform === "win32" ? REPEATS_ON_WINDOWS_MS : REPEATS_MS;
  const since = performance.now();
  let isFirst = true;
  return async (took) => {
    let isMenus = isFirst && process.platform === "linux" && took < UNHEARD_MS;
    isFirst = false;
    const left = since + MOST_MS - performance.now();
    if (left <= 0) {
      return false;
    }
    // Of any window: each one has the menu, also that of a server's file.
    const pages = webContents.getAllWebContents();
    const over = new AbortController();
    const ends = (): void => {
      over.abort();
    };
    let quiet = setTimeout(ends, repeats);
    const most = setTimeout(() => {
      isMenus = false;
      ends();
    }, left);
    const hears = (event: Event, { isAutoRepeat, key, type }: Input): void => {
      if (type === "keyDown" && key === "Enter" && isAutoRepeat) {
        event.preventDefault();
        isMenus = true;
        clearTimeout(quiet);
        quiet = setTimeout(ends, repeats);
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
    return isMenus;
  };
}
