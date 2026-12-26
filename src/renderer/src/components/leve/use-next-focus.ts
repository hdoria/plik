import { useCallback, useRef } from "react";
import type { RefCallback } from "react";

import { isLost, STOP } from "./use-sheet-focus";

// A button that goes as it is pressed ("Delete" turns into a question, "Change"
// into the choices) takes the focus with it, and Tab starts again from the top
// of the sheet. With the ref this returns on it and on what comes in its place,
// the focus goes from one to the other: to the first thing in it Tab stops at,
// or to itself. Whoever is elsewhere by then stays there.
export function useNextFocus(): RefCallback<HTMLElement> {
  // Of the focus that went, whether it showed: it does from the keyboard only.
  const gone = useRef<{ shown: boolean }>(undefined);
  return useCallback((el: HTMLElement) => {
    if (gone.current !== undefined && isLost()) {
      // The mouse was on what went, so its place is in sight: nothing scrolls.
      (el.querySelector<HTMLElement>(STOP) ?? el).focus({
        preventScroll: !gone.current.shown,
      });
    }
    gone.current = undefined;
    // React calls this just before it takes it off the page, the last moment the
    // browser still says where the focus is.
    return () => {
      const here = document.activeElement;
      if (here !== null && el.contains(here)) {
        gone.current = { shown: here.matches(":focus-visible") };
      }
    };
  }, []);
}
