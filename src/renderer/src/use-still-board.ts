import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { cardAt } from "./use-board-focus";

// The agents work as the person reads the board, and what comes above a card
// takes it down: another card in the lane of another agent, or what stopped, over
// the columns. A click on its way then falls somewhere else. So what the person is
// on, a card or the field that adds a to-do, stays where it is on the screen. What
// is owed for that is given back once they leave the board, or go to what stopped.
//
// - What stopped goes over the titles of the columns, as much of it as they have
//   room for. When it goes on, its room stays empty.
// - A lane goes back by the scroll of the board. With nowhere to scroll to, there
//   is more room after the last lane, or between this one and the one above.
//
// Only what is above the lane counts. In a column, the order of the cards is its own.

// After this long with no mouse and no key, nobody is there. A mouse left over a card would take the board further from
// its top with each card that comes.
const HERE_MS = 60_000;

interface Lane {
  column: HTMLElement;
  followedTop: number | undefined;
  on: HTMLElement;
  top: number;
}
interface Seen {
  lane: Lane | undefined;
  scrolled: number;
  // Where the columns begin on the screen.
  top: number;
}
interface StillBoard {
  // Takes the board to a card, for the keys.
  follow: (card: HTMLElement) => void;
  // Right after the page changed. `view` is what the person chose to see: a change of theirs is let through.
  keep: (view: string) => void;
  // Right before the page changes, as they still see it.
  look: () => void;
  stop: () => void;
}

const topOf = (el: Element): number => el.getBoundingClientRect().top;
const goTo = (card: HTMLElement): void => {
  card.scrollIntoView({
    behavior: "smooth",
    block: "nearest",
    inline: "nearest",
  });
};
const thingAt = (place: Element): HTMLElement | null =>
  place.closest<HTMLElement>("[data-card], .bd-add");
// A question asked about a card has the keyboard for that card.
const keyboardAt = (wrap: HTMLElement): Element | null => {
  const { activeElement } = document;
  return activeElement?.closest("[data-about]")
    ? wrap.querySelector(`[data-card="${cardAt(activeElement)}"]`)
    : activeElement;
};
const pixels = (far: number): string => (far === 0 ? "" : `${far}px`);
const laneTitle = (column: Element): HTMLElement | undefined => {
  let el = column.previousElementSibling;
  while (el && !el.matches(".bd-lane")) {
    el = el.previousElementSibling;
  }
  return el instanceof HTMLElement ? el : undefined;
};

// `wrap` has the columns in it, and what is above them right before it. `before` and `after` go around what is given
// back, for the cards to slide.
const stillBoard = (
  wrap: HTMLElement,
  { after, before }: { after: () => void; before: () => void }
): StillBoard => {
  // The last one used, of the mouse and the keys, and when.
  let isByMouse = false;
  let usedAt = Number.NEGATIVE_INFINITY;
  let mouse: { x: number; y: number } | undefined;
  // The card the board is on its way to, for the keys. How long that takes is up to the computer: on a busy one, seconds.
  let followed: HTMLElement | undefined;
  let seen: Seen | undefined;
  // The lane that the board was scrolled for. The browser rounds a scroll to the pixel: measured again with each card
  // that comes, what that loses would add up.
  let held: Lane | undefined;
  let lastView: string | undefined;
  // What is owed: how far the columns are from their place, the room over the lane, the room after the last one, and
  // how far the board went from its top.
  let shift = 0;
  let over: HTMLElement | undefined;
  let below: HTMLElement | undefined;
  let led: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // What the person is on, or by, in the board: the last used first.
  const places = (): Element[] => {
    if (performance.now() - usedAt >= HERE_MS) {
      return [];
    }
    const pointed = mouse && document.elementFromPoint(mouse.x, mouse.y);
    const typed = keyboardAt(wrap);
    const both = isByMouse ? [pointed, typed] : [typed, pointed];
    const [last = null] = both;
    // They went to what stopped, and it is seen whole.
    const stuck = wrap.previousElementSibling?.querySelector(".bd-stuck");
    if (stuck?.contains(last) === true) {
      return [];
    }
    return both.filter((el): el is Element => wrap.contains(el ?? null));
  };
  const titlesEnd = (): number =>
    wrap.querySelector(".bd-ch")?.getBoundingClientRect().bottom ?? topOf(wrap);
  const isInSight = (el: Element): boolean => {
    const { bottom, top } = el.getBoundingClientRect();
    return bottom > titlesEnd() && top < wrap.getBoundingClientRect().bottom;
  };
  // The browser rounds a scroll, and may stop up to a pixel short.
  const isWhole = (el: Element): boolean => {
    const card = el.getBoundingClientRect();
    const board = wrap.getBoundingClientRect();
    return (
      card.top >= board.top - 1 &&
      card.bottom <= board.bottom + 1 &&
      card.left >= board.left - 1 &&
      card.right <= board.right + 1
    );
  };
  // On the board as a whole, or no longer where the keyboard is: there is nowhere to go.
  const arrive = (): void => {
    if (
      followed &&
      (isWhole(followed) || followed !== document.activeElement)
    ) {
      followed = undefined;
    }
  };

  // What came over the columns covers their titles and no more: a card under it could not be pressed.
  const cover = (): void => {
    const head = wrap.previousElementSibling;
    if (!(head instanceof HTMLElement)) {
      return;
    }
    if (shift < 0) {
      const cut = -shift - (titlesEnd() - topOf(wrap));
      head.dataset.over = "";
      head.style.setProperty("--bd-cut", `${Math.max(0, cut)}px`);
    } else {
      delete head.dataset.over;
      head.style.removeProperty("--bd-cut");
    }
  };
  const holdColumns = (top: number): void => {
    const next = shift + top - topOf(wrap);
    shift = Math.abs(next) < 0.5 ? 0 : next;
    wrap.style.marginTop = pixels(shift);
  };
  const dropRooms = (): void => {
    over?.style.removeProperty("margin-top");
    below?.style.removeProperty("padding-bottom");
    over = undefined;
    below = undefined;
  };
  const holdLane = (lane: Lane): void => {
    const { column, on, top } = lane;
    held = lane;
    if (!over && !below && Math.abs(topOf(column) - top) < 0.5) {
      // A new card in this lane can move the destination without moving the lane.
      if (on === followed && on.offsetTop !== lane.followedTop) {
        goTo(on);
      }
      return;
    }
    dropRooms();
    const to = wrap.scrollTop + topOf(column) - top;
    const lanes = column.parentElement;
    if (to < 0) {
      over = laneTitle(column);
      over?.style.setProperty("margin-top", `${-to}px`);
    } else if (lanes) {
      // How far the board scrolls by itself. Under zero, how much of the window the lanes leave empty.
      const end =
        wrap.scrollTop +
        lanes.getBoundingClientRect().bottom +
        Number(getComputedStyle(wrap).paddingBottom.replace("px", "")) -
        wrap.getBoundingClientRect().bottom;
      if (to > end) {
        below = lanes;
        below.style.setProperty(
          "padding-bottom",
          `${Math.ceil(to - end) + 1}px`
        );
      }
    }
    wrap.scrollTop = to;
    // That stopped the board on its way to where the arrows took it.
    if (on === followed) {
      goTo(on);
    }
  };

  const isOwing = (): boolean =>
    shift !== 0 ||
    over !== undefined ||
    below !== undefined ||
    led !== undefined;
  // `scrolled` is where the board was as they last saw it.
  const giveBack = (scrolled: number): void => {
    clearTimeout(timer);
    // Where the person scrolled to since, it stays.
    const isLed = led !== undefined && Math.abs(scrolled - led) < 1;
    dropRooms();
    held = undefined;
    led = undefined;
    shift = 0;
    wrap.style.marginTop = "";
    cover();
    if (isLed) {
      wrap.scrollTop = 0;
    }
  };
  const check = (): void => {
    if (!isOwing() || places().length > 0) {
      return;
    }
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      giveBack(wrap.scrollTop);
    } else {
      before();
      giveBack(wrap.scrollTop);
      after();
    }
  };
  const wait = (): void => {
    clearTimeout(timer);
    if (isOwing()) {
      timer = setTimeout(
        () => {
          check();
          wait();
        },
        Math.max(0, usedAt + HERE_MS - performance.now()) + 50
      );
    }
  };

  const listening = new AbortController();
  const heard = { capture: true, passive: true, signal: listening.signal };
  const point = (event: PointerEvent): void => {
    const { clientX, clientY, pointerType, type } = event;
    // A finger is over nothing once it is up. And the browser says that a mouse moved when the page did, under it.
    const isTouch = pointerType === "touch";
    if (
      type === "pointermove" &&
      mouse !== undefined &&
      mouse.x === clientX &&
      mouse.y === clientY
    ) {
      return;
    }
    mouse = isTouch ? undefined : { x: clientX, y: clientY };
    isByMouse = !isTouch;
    usedAt = performance.now();
    // A press may be on the bar that scrolls the board: from then on, it goes where the person takes it.
    if (type === "pointerdown") {
      followed = undefined;
    }
    check();
  };
  addEventListener("pointermove", point, heard);
  addEventListener("pointerdown", point, heard);
  addEventListener(
    "wheel",
    () => {
      isByMouse = true;
      usedAt = performance.now();
      followed = undefined;
    },
    heard
  );
  addEventListener(
    "keydown",
    () => {
      isByMouse = false;
      usedAt = performance.now();
      // Of another card, `follow` is told right after this.
      followed = undefined;
    },
    heard
  );
  // The keyboard is nowhere until it is in the next one, also when the card is drawn again in another place.
  addEventListener(
    "focusout",
    () => {
      setTimeout(check, 0);
    },
    heard
  );
  wrap.addEventListener(
    "scroll",
    () => {
      arrive();
      // The titles are not as tall once the board is scrolled.
      cover();
    },
    { passive: true, signal: listening.signal }
  );
  // Others that came into its own column on the way leave the board short of the card. Not every browser tells that a
  // scroll ended: what comes above the lane is made up for right as it comes, in `holdLane`.
  wrap.addEventListener(
    "scrollend",
    () => {
      arrive();
      if (followed) {
        goTo(followed);
      }
    },
    { signal: listening.signal }
  );
  document.documentElement.addEventListener(
    "pointerleave",
    () => {
      mouse = undefined;
      check();
    },
    { signal: listening.signal }
  );

  return {
    follow: (card) => {
      followed = card;
      goTo(card);
      arrive();
    },
    keep: (view) => {
      const was = seen;
      seen = undefined;
      const isTheirs = lastView !== view;
      lastView = view;
      if (isTheirs || !was) {
        if (isOwing()) {
          giveBack(was?.scrolled ?? wrap.scrollTop);
        }
        return;
      }
      const wasAtTop =
        was.scrolled < 1 ||
        (led !== undefined && Math.abs(was.scrolled - led) < 1);
      holdColumns(was.top);
      // One that went to another column, or that is being dragged, isn't held.
      if (
        was.lane?.column.contains(was.lane.on) === true &&
        !wrap.querySelector(".bd-card.ghost")
      ) {
        holdLane(was.lane);
      }
      led = wasAtTop && wrap.scrollTop >= 1 ? wrap.scrollTop : undefined;
      cover();
      wait();
    },
    look: () => {
      const here = places();
      if (here.length === 0) {
        seen = undefined;
        return;
      }
      // With every lane in one, the columns are only below what stopped, and each scrolls by itself.
      const on =
        wrap.querySelector(".bd-lane") &&
        here
          .map(thingAt)
          .find((el) => el !== null && (el === followed || isInSight(el)));
      const column = on?.closest<HTMLElement>(".bd-col");
      const at = column ? topOf(column) : 0;
      const top =
        held && held.column === column && Math.abs(held.top - at) < 1
          ? held.top
          : at;
      seen = {
        lane:
          on && column
            ? {
                column,
                followedTop: on === followed ? on.offsetTop : undefined,
                on,
                top,
              }
            : undefined,
        scrolled: wrap.scrollTop,
        top: topOf(wrap),
      };
    },
    stop: () => {
      clearTimeout(timer);
      listening.abort();
    },
  };
};

export const useStillBoard = (
  wrap: RefObject<HTMLElement | null>,
  slides: { after: () => void; before: () => void }
): RefObject<StillBoard | null> => {
  const board = useRef<StillBoard | null>(null);
  const before = useEffectEvent(slides.before);
  const after = useEffectEvent(slides.after);
  useLayoutEffect(() => {
    const still =
      wrap.current &&
      stillBoard(wrap.current, {
        after: () => {
          after();
        },
        before: () => {
          before();
        },
      });
    board.current = still;
    return () => {
      still?.stop();
      board.current = null;
    };
  }, [wrap]);
  return board;
};
