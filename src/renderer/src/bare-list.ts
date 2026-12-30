// A list on the screen before its styles, which a bad network loses and brings later (lost-styles.ts). Until they come it
// is as tall as what is in it, and it is the page that scrolls: nothing takes the list to where it opens. So that waits
// for them, and whoever scrolled the page meanwhile is left where they are.
import { useCallback, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { isBare, onPageScroll } from "./return-place";

// What is on the screen: the first row there, and how far below the top of the list it is, or of the window once that is
// past it. `end`: the end of the list, wherever the rows are.
export type Seen = { offset: number; row: HTMLElement } | "end";

const seenIn = (list: HTMLElement): Seen | null => {
  const { bottom, top } = list.getBoundingClientRect();
  if (bottom <= window.innerHeight) {
    return "end";
  }
  const from = Math.max(0, top);
  for (const row of list.querySelectorAll<HTMLElement>(":scope > [data-id]")) {
    const at = row.getBoundingClientRect();
    if (at.bottom > from) {
      return at.top < window.innerHeight
        ? { offset: at.top - from, row }
        : null;
    }
  }
  return null;
};

// `drawn`: the list is on the screen. `dressed`: its styles came, and no one saw it with them yet; `went` is where whoever
// scrolled the page is, or where something took them. `goes`: they are taken somewhere, or, with nothing, to where it
// opens. `whenDressed`: what takes the list there once its styles come, unless they went elsewhere, in place of what was
// to do it before. It says whether that has to wait: if not, nothing is done here.
export function useBareList(
  list: RefObject<HTMLElement | null>,
  drawn: boolean,
  dressed: (list: HTMLElement, went: Seen | null) => void
): {
  goes: (to: Seen | null) => void;
  whenDressed: (go: () => void) => boolean;
} {
  const bare = useRef(false);
  const waiting = useRef<() => void>(undefined);
  const went = useRef<Seen>(null);
  const look = useEffectEvent(() => {
    const el = list.current;
    if (!bare.current || !el || isBare(el)) {
      return;
    }
    bare.current = false;
    if (went.current === null) {
      waiting.current?.();
    }
    dressed(el, went.current);
  });
  useLayoutEffect(() => {
    const el = drawn ? list.current : null;
    const done = new AbortController();
    if (el && isBare(el)) {
      bare.current = true;
      onPageScroll(el, done.signal, () => {
        went.current = seenIn(el) ?? went.current;
      });
      // They change its size. So do the styles of something else, and what comes into it.
      const size = new ResizeObserver(() => {
        look();
      });
      size.observe(el);
      done.signal.addEventListener("abort", () => {
        size.disconnect();
      });
    }
    return () => {
      bare.current = false;
      done.abort();
    };
  }, [drawn, list]);
  // Messages can come in the same moment, and are drawn before the browser tells of the size.
  useLayoutEffect(() => {
    look();
  });
  const goes = useCallback((to: Seen | null) => {
    went.current = to;
  }, []);
  const whenDressed = useCallback((go: () => void) => {
    waiting.current = go;
    return bare.current;
  }, []);
  return { goes, whenDressed };
}
