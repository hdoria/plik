// Where a conversation opens again: the row someone was reading when they left (reading-places.ts), and the nearest one still
// there once that one is known to be gone. "Not in the list" alone doesn't say which: it can also be further back, on a
// page still to come. Asked for the messages back to it (olderMessages), the core brings it if it exists, so an answer
// without it settles the question. At most two are asked for: that row, and the one that was after it. When it is too far
// back to bring everything since (REOPEN_MOST), the core says so, and the conversation opens at its end, as when the core
// says no. No answer decides nothing: it is asked for again (ask-again.ts), and the place waits for it.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { askAgain } from "./ask-again";
import type { AskAgain } from "./ask-again";
import { NOTICED } from "./reading-places";
import type { Position } from "./reading-places";
import { idsOf, lineRun } from "./routine-runs";
import type { Shown } from "./routine-runs";
import { loadOlder, useStore } from "./store";

// `end`: none of them is near, as in a conversation opened for the first time.
export type Return = { id: string; offset: number } | "end";

const keyOf = (row: Shown): string =>
  row.kind === "message" ? row.message.id : row.key;

// A line of runs lasts until its last one: what was among them is still in it.
const lastAt = (row: Shown): number => {
  if (row.kind === "message") {
    return row.message.at;
  }
  const run = row.kind === "no-news" ? row.runs.at(-1) : undefined;
  return run ? (run.reply ?? run.ask).at : 0;
};

// `cut`: there is more before the first row. `asks`: what is left to ask the core for. Undefined: not known until then.
export function returnTo(
  rows: Shown[],
  saved: Position,
  { asks, cut }: { asks: number; cut: boolean }
): Return | undefined {
  const { at, id, next, offset } = saved;
  const holding = (named: string): number =>
    rows.findIndex((row) => idsOf(row).includes(lineRun(named)));
  const own = rows[holding(id)];
  if (own) {
    return { id: keyOf(own), offset: keyOf(own) === id ? offset : 0 };
  }
  if (asks === 2) {
    return undefined;
  }
  const after = next === undefined ? -1 : holding(next);
  const following = rows[after];
  if (following) {
    // A line that lost the run it was known by is still the row before it.
    const line = rows[after - 1];
    const still =
      line?.kind === "no-news" && at !== undefined && lastAt(line) > at;
    return { id: keyOf(still ? line : following), offset: 0 };
  }
  // Both gone: by when it was said, if what is here goes back that far.
  if (at !== undefined) {
    const later = rows.findIndex((row) => lastAt(row) >= at);
    const row = rows.at(later);
    if (row && (later !== 0 || !cut)) {
      return { id: keyOf(row), offset: 0 };
    }
  }
  return asks > 0 && next !== undefined ? undefined : "end";
}

// `lost`: for what this asks for and gets no answer to. `older`: this screen reads further back. Once found, the place is
// that one: what comes or goes after doesn't move it.
export function useReturn(
  rows: Shown[],
  saved: Position | undefined,
  {
    conversationId,
    lost,
    older,
  }: { conversationId: string; lost: AskAgain; older: boolean }
): {
  nearest: string | undefined;
  place: Return | undefined;
  unreached: boolean;
} {
  const cut = useStore((s) => Boolean(s.history[conversationId]));
  const [asks, setAsks] = useState(2);
  // It may well be there: too far back to open on, or the server said no.
  const [unreached, setUnreached] = useState(false);
  const [found, setFound] = useState<Return>();
  const place =
    found ??
    (saved &&
      (unreached
        ? "end"
        : returnTo(rows, saved, { asks: older ? asks : 0, cut })));
  if (place !== found) {
    setFound(place);
  }
  const waiting = older && saved !== undefined && place === undefined;
  // Until then, the first of what was here, which is the nearest to it.
  const [nearest, setNearest] = useState<string>();
  const [first] = rows;
  if (waiting && nearest === undefined && first) {
    setNearest(keyOf(first));
  }
  const through = asks === 2 ? saved?.id : saved?.next;
  useEffect(() => {
    let here = true;
    const ask = async (id: string): Promise<void> => {
      lost.asked();
      const answered = await loadOlder(conversationId, lineRun(id), true);
      if (!here) {
        return;
      }
      lost.answered(answered !== false);
      if (answered === "far" || answered === "refused") {
        setUnreached(true);
      } else if (answered) {
        setAsks((left) => left - 1);
      }
    };
    const askNow = (): void => {
      if (waiting && through !== undefined) {
        void ask(through);
      }
    };
    const leave = lost.watch(askNow);
    askNow();
    return () => {
      here = false;
      leave();
    };
  }, [conversationId, lost, through, waiting]);
  return { nearest, place, unreached };
}

const KEYS = new Set([
  " ",
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
]);
const UP_KEYS = new Set(["ArrowUp", "Home", "PageUp"]);
const writes = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    /^(?:INPUT|SELECT|TEXTAREA)$/u.test(target.tagName));

// A wheel says neither when a movement begins nor when it ends: this long without a word from it, and the next is another.
const WHEEL_STILL_MS = 200;

// A person's hand on the list: with the mouse, a finger or the keyboard. `up`: towards what is further back. `begins`:
// another movement, and not the rest of one. A finger's begins as it touches, which the browser tells of as a press.
export const onHand = (
  el: HTMLElement,
  signal: AbortSignal,
  heard: (up: boolean, begins: boolean) => void
): void => {
  const options = { passive: true, signal };
  let finger = 0;
  let wheeledAt = Number.NEGATIVE_INFINITY;
  el.addEventListener(
    "touchstart",
    ({ touches }) => {
      finger = touches[0]?.clientY ?? 0;
    },
    options
  );
  el.addEventListener(
    "touchmove",
    ({ touches }) => {
      const now = touches[0]?.clientY ?? finger;
      heard(now > finger, false);
      finger = now;
    },
    options
  );
  el.addEventListener(
    "pointerdown",
    () => {
      heard(false, true);
    },
    options
  );
  el.addEventListener(
    "wheel",
    ({ deltaY }) => {
      const now = performance.now();
      heard(deltaY < 0, now - wheeledAt >= WHEEL_STILL_MS);
      wheeledAt = now;
    },
    options
  );
  window.addEventListener(
    "keydown",
    ({ key, repeat, shiftKey, target }) => {
      if (KEYS.has(key) && !writes(target)) {
        heard(UP_KEYS.has(key) || (key === " " && shiftKey), !repeat);
      }
    },
    { signal }
  );
};

// What someone reads in a list: its messages, the one that opens a thread, a reply on its way. Not the room of the rows that
// aren't drawn, nor what the list says of itself.
const READ = ":scope > :not(.row-space, .messages__older, .messages__jump)";

// Without its styles, which may still come (bare-list.ts): the list doesn't scroll, the page does.
export const isBare = (list: HTMLElement): boolean =>
  window.getComputedStyle?.(list).overflowY === "visible";

// Where in a bare list someone is, by what is on the screen: its first row there, and how far below the top of the list
// that is, or of the window once that is past it. `end`: the end of the list, wherever the rows are.
export type Seen = { offset: number; row: HTMLElement } | "end";

// Nothing, with the list off the screen, or only the room of its rows on it, or all of it there. Nor for whoever has only
// begun to see it, less than half a window of it: they are still at what comes before it.
const seenIn = (list: HTMLElement): Seen | null => {
  const { bottom, top } = list.getBoundingClientRect();
  const { innerHeight } = window;
  if (
    bottom <= 0 ||
    top >= innerHeight / 2 ||
    (top >= 0 && bottom <= innerHeight)
  ) {
    return null;
  }
  if (bottom <= innerHeight) {
    return "end";
  }
  const from = Math.max(0, top);
  for (const row of list.querySelectorAll<HTMLElement>(READ)) {
    const at = row.getBoundingClientRect();
    if (at.bottom > from) {
      return at.top < innerHeight ? { offset: at.top - from, row } : null;
    }
  }
  return null;
};

// While a list is bare, where each scroll of the page that follows a hand on it takes someone in the list. The page moves by
// itself too: to the field that takes the keyboard, or to a message someone came for. It returns how to forget the hand.
export const onPageScroll = (
  list: HTMLElement,
  signal: AbortSignal,
  heard: (seen: Seen) => void
): (() => void) => {
  const page = document.documentElement;
  let hand = false;
  const letGo = (): void => {
    hand = false;
  };
  onHand(page, signal, () => {
    hand = true;
  });
  // This follows the last scroll of a gesture, including key repeats and a finger's glide after it lifts.
  document.addEventListener("scrollend", letGo, { signal });
  // A press on something of the page scrolls nothing by itself. One on the page alone is on its scrollbar.
  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      hand = target === page;
    },
    { signal }
  );
  document.addEventListener(
    "scroll",
    () => {
      const seen = hand && isBare(list) ? seenIn(list) : null;
      if (seen !== null) {
        heard(seen);
      }
    },
    { signal }
  );
  return letGo;
};

// For what is asked for and gets no answer: asked for again when the network comes back.
export function useAskAgain(): AskAgain {
  const again = useMemo(() => askAgain(), []);
  useEffect(() => {
    window.addEventListener("online", again.back);
    return () => {
      window.removeEventListener("online", again.back);
    };
  }, [again]);
  return again;
}

// A hand on the list that moves nothing, which no scroll tells of: at the top and still going up, or with nothing to
// scroll. A hand that does move the list is on its way somewhere else. `drawn`: the list is on the screen. `again`: what
// is asked for by it. `still`: how it asks.
export function useStillHand(
  list: RefObject<HTMLElement | null>,
  { again, drawn }: { again: AskAgain; drawn: boolean },
  still: () => void
): void {
  const heard = useEffectEvent(still);
  useEffect(() => {
    const done = new AbortController();
    const el = drawn ? list.current : null;
    if (el) {
      onHand(el, done.signal, (up, begins) => {
        if (begins) {
          again.moves();
        }
        if (el.scrollTop <= 0 && (up || el.scrollHeight <= el.clientHeight)) {
          heard();
        }
      });
    }
    return () => {
      done.abort();
    };
  }, [again, drawn, list]);
}

// For what a list asks for and gets no answer to: asked for again as above, and for a hand that moves nothing.
export function useLost(
  list: RefObject<HTMLElement | null>,
  drawn: boolean
): AskAgain {
  const again = useAskAgain();
  useStillHand(list, { again, drawn }, again.want);
  return again;
}

// Calls `gone` for someone who scrolls or writes while a list looks for something: they have gone somewhere else, that is
// where they are now, and what is found later doesn't take them from it. The list moves by itself too, so only a scroll
// that follows a hand counts. `mine`: the newest message, when they said it, for what is sent without typing.
export function useGone(
  list: RefObject<HTMLElement | null>,
  { looking, mine }: { looking: boolean; mine: string | undefined },
  gone: () => void
): void {
  const had = useRef(mine);
  useEffect(() => {
    if (!looking) {
      had.current = mine;
    } else if (mine !== undefined && mine !== had.current) {
      gone();
    }
  }, [gone, looking, mine]);
  useEffect(() => {
    const done = new AbortController();
    const { signal } = done;
    const el = looking ? list.current : null;
    let hand = false;
    if (el) {
      onHand(el, signal, () => {
        hand = true;
      });
      // In the field under the list, which Leve keeps in a part of its own, or in a row of it.
      const screen = el.closest(".lv-chat") ?? el.parentElement;
      screen?.addEventListener("input", gone, { signal });
      el.addEventListener(
        "scroll",
        () => {
          if (hand) {
            gone();
          }
        },
        { signal }
      );
      if (isBare(el)) {
        onPageScroll(el, signal, gone);
      }
    }
    return () => {
      done.abort();
    };
  }, [gone, list, looking]);
}

// Whether looking for the place is over before it is found: they went somewhere else (useGone), came for a message
// (`focus`), or for a notice (reading-places.ts), which takes the list to its end at any time (`toEnd`).
export function useReturnOver(
  list: RefObject<HTMLElement | null>,
  {
    focus,
    looking,
    mine,
    name,
    toEnd,
  }: {
    focus: string | undefined;
    looking: boolean;
    mine: string | undefined;
    name: string;
    toEnd: () => void;
  }
): boolean {
  const [over, setOver] = useState(false);
  const leave = useCallback(() => {
    setOver(true);
  }, []);
  if (looking && focus !== undefined && !over) {
    setOver(true);
  }
  useGone(list, { looking: looking && !over, mine }, leave);
  useEffect(() => {
    const noticed = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail === name) {
        setOver(true);
        toEnd();
      }
    };
    window.addEventListener(NOTICED, noticed);
    return () => {
      window.removeEventListener(NOTICED, noticed);
    };
  }, [name, toEnd]);
  return over;
}
