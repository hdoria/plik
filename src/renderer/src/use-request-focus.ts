import { useCallback, useRef } from "react";
import type { FocusEventHandler, RefCallback } from "react";

// A place that shows one request at a time, each on an element of its own (with a
// `key`), which takes what this returns. Answered, a request takes the focus with
// it, and whoever uses a keyboard or a screen reader would be back at the top of
// the page. The next one has it instead, as it comes: the element itself, never a
// button in it, which an Enter still held down would press before anyone reads
// what it answers. (A button may have it if it stops a key held down, held-key.ts,
// as "Edit" does once a message is changed.) Whoever had already gone elsewhere
// stays where they are.
export function useRequestFocus(): {
  onBlur: FocusEventHandler;
  onFocus: FocusEventHandler;
  ref: RefCallback<HTMLElement>;
  tabIndex: -1;
} {
  // Whether what had the focus last is in a request. A button that is off while
  // its answer is on the way loses it before the request goes, to nothing else.
  const wasHere = useRef(false);
  // React also calls this with null, as a request leaves the page.
  const ref = useCallback((el: HTMLElement | null) => {
    if (wasHere.current && document.activeElement === document.body) {
      el?.focus({ preventScroll: true });
    }
  }, []);
  return {
    onBlur: ({ relatedTarget }) => {
      if (relatedTarget !== null) {
        wasHere.current = false;
      }
    },
    onFocus: () => {
      wasHere.current = true;
    },
    ref,
    tabIndex: -1,
  };
}
