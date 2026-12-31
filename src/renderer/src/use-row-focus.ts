import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefCallback, RefObject } from "react";

// Those of a list after this one, then those before it, nearest first.
export const nearestTo = <One>(one: One, list: readonly One[]): One[] => {
  const at = list.indexOf(one);
  return [...list.slice(at + 1), ...list.slice(0, at).toReversed()];
};

const neighbors = (row: HTMLElement): HTMLElement[] =>
  nearestTo(
    row,
    [...(row.parentElement?.children ?? [])].filter(
      (el) => el instanceof HTMLElement
    )
  );

// A row that leaves its list takes the focus with it, and the browser sends
// whoever uses a keyboard or a screen reader back to the top of the page. Here
// the focus goes to the next row instead, or the one before, or the title once
// there is none. They take it only from here (`tabIndex={-1}`), and none is a
// button: an Enter still held down does nothing there. Whoever had already gone
// elsewhere stays where they are.
// `button`: for a row to ask for itself, and not its list. A button of its own that
// goes while the row stays, as "Approve" does once the page it was for changed,
// gives the focus to the row, which says how it stands by now.
export function useRowFocus<Title extends HTMLElement>(): {
  button: RefCallback<HTMLElement>;
  row: RefCallback<HTMLElement>;
  title: RefObject<Title | null>;
} {
  const title = useRef<Title>(null);
  // Whether the focus that went showed: it does from the keyboard only.
  const near = useRef<{ rows: HTMLElement[]; shown: boolean }>(undefined);
  // React calls what these return just before it takes the row, or the button, off
  // the page, the last moment the browser still says where the focus is.
  const row = useCallback(
    (el: HTMLElement) => () => {
      const here = document.activeElement;
      if (el.contains(here)) {
        near.current = {
          rows: neighbors(el),
          shown: here?.matches(":focus-visible") === true,
        };
      }
    },
    []
  );
  const button = useCallback(
    (el: HTMLElement) => () => {
      const own = el.closest<HTMLElement>('[tabindex="-1"]');
      if (own !== null && el === document.activeElement) {
        near.current = { rows: [own], shown: el.matches(":focus-visible") };
      }
    },
    []
  );
  useLayoutEffect(() => {
    if (near.current === undefined) {
      return;
    }
    const { rows, shown } = near.current;
    near.current = undefined;
    // The page stays where it is for the mouse, which was on what went.
    (rows.find((el) => el.isConnected) ?? title.current)?.focus({
      preventScroll: !shown,
    });
  });
  return { button, row, title };
}
