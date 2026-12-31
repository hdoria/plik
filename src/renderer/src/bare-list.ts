// A list on the screen before its styles, which a bad network loses and brings later (lost-styles.ts). Until they come it
// is as tall as what is in it, and it is the page that scrolls: nothing takes the list to where it opens. So that waits
// for them, and whoever scrolled the page meanwhile is left where they are.
import { useCallback, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { isBare, onPageScroll } from "./return-place";
import type { Seen } from "./return-place";

// `drawn`: the list is on the screen. `dressed`: its styles came, and no one saw it with them yet; `went` is where whoever
// scrolled the page is, or where something took them. `goes`: they are taken somewhere, or, with nothing, to where it
// opens. `whenDressed`: what takes the list there once its styles come, unless they went elsewhere, in place of what was
// to do it before. It returns how to cancel that move when it has to wait. `waits`: the list has no styles, or they
// came and no one saw it with them yet, as in a page that is put away: it doesn't say where someone is.
export function useBareList(
  list: RefObject<HTMLElement | null>,
  drawn: boolean,
  dressed: (list: HTMLElement, went: Seen | null) => void
): {
  goes: (to: Seen | null) => void;
  waits: () => boolean;
  whenDressed: (go: () => void) => (() => boolean) | null;
} {
  const bare = useRef(false);
  const waiting = useRef<() => void>(undefined);
  const went = useRef<Seen>(null);
  const forgetHand = useRef<() => void>(undefined);
  const look = useEffectEvent(() => {
    const el = list.current;
    if (!bare.current || !el || isBare(el)) {
      return;
    }
    bare.current = false;
    const { current: to } = went;
    // What they were on may have been deleted since.
    const there = to === null || to === "end" || to.row.isConnected ? to : null;
    const go = waiting.current;
    waiting.current = undefined;
    if (there === null) {
      go?.();
    }
    dressed(el, there);
  });
  useLayoutEffect(() => {
    const el = drawn ? list.current : null;
    const done = new AbortController();
    bare.current = el !== null && isBare(el);
    if (el && bare.current) {
      forgetHand.current = onPageScroll(el, done.signal, (seen) => {
        went.current = seen;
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
      done.abort();
    };
  }, [drawn, list]);
  // Messages can come in the same moment, and are drawn before the browser tells of the size.
  useLayoutEffect(() => {
    look();
  });
  const goes = useCallback((to: Seen | null) => {
    went.current = to;
    forgetHand.current?.();
  }, []);
  const whenDressed = useCallback((go: () => void) => {
    if (!bare.current) {
      return null;
    }
    waiting.current = go;
    return () => {
      if (waiting.current !== go) {
        return false;
      }
      waiting.current = undefined;
      return true;
    };
  }, []);
  const waits = useCallback(() => bare.current, []);
  return { goes, waits, whenDressed };
}
