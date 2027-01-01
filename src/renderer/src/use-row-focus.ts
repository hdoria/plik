import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefCallback } from "react";

// Those of a list after this one, then those before it, nearest first.
export const nearestTo = <One>(one: One, list: readonly One[]): One[] => {
  const at = list.indexOf(one);
  return [...list.slice(at + 1), ...list.slice(0, at).toReversed()];
};

const inListOf = (row: HTMLElement): HTMLElement[] =>
  [...(row.parentElement?.children ?? [])].filter(
    (el) => el instanceof HTMLElement
  );

const firstOf = (rows: ReadonlySet<HTMLElement>): HTMLElement | undefined => {
  const [one] = rows;
  return one && inListOf(one).find((el) => rows.has(el));
};

// A row that leaves its list takes the focus with it, and the browser sends
// whoever uses a keyboard or a screen reader back to the top of the page. Here
// the focus goes to the next row instead, or the one before, or the first of those
// that came in their place, or the title once there is none. They take it only from
// here (`tabIndex={-1}`), and none is a button: an Enter still held down does
// nothing there. Whoever had already gone elsewhere stays where they are.
// `around`: for what isn't a row and goes for the list to go on, such as a button
// over it that decides them all, or the panel that led to it: from the first row.
// `button`: for a row to ask for itself, and not its list. A button of its own that
// goes while the row stays, as "Approve" does once the page it was for changed,
// gives the focus to the row, which says how it stands by now.
export interface RowFocus<Title extends HTMLElement> {
  around: RefCallback<HTMLElement>;
  button: RefCallback<HTMLElement>;
  row: RefCallback<HTMLElement>;
  title: RefCallback<Title>;
}
export function useRowFocus<Title extends HTMLElement>(): RowFocus<Title> {
  const rowsNow = useRef(new Set<HTMLElement>());
  const titleNow = useRef<Title>(null);
  // Whether the focus that went showed: it does from the keyboard only.
  const near = useRef<{ rows: HTMLElement[]; shown: boolean }>(undefined);
  // React calls what these return just before it takes the row, or the button, off
  // the page, the last moment the browser still says where the focus is.
  const goes = useCallback((el: HTMLElement, rows: HTMLElement[]) => {
    const here = document.activeElement;
    if (el.contains(here)) {
      near.current = { rows, shown: here?.matches(":focus-visible") === true };
    }
  }, []);
  const row = useCallback(
    (el: HTMLElement) => {
      rowsNow.current.add(el);
      return () => {
        rowsNow.current.delete(el);
        goes(el, nearestTo(el, inListOf(el)));
      };
    },
    [goes]
  );
  const around = useCallback(
    (el: HTMLElement) => () => {
      goes(el, []);
    },
    [goes]
  );
  // It gives its place to the rows that come, and the focus with it.
  const title = useCallback(
    (el: Title) => {
      titleNow.current = el;
      return () => {
        titleNow.current = null;
        goes(el, []);
      };
    },
    [goes]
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
    const next =
      rows.find((el) => el.isConnected) ??
      firstOf(rowsNow.current) ??
      titleNow.current;
    next?.focus({ preventScroll: !shown });
  });
  return { around, button, row, title };
}
