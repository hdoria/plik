import { useLayoutEffect, useRef, useState } from "react";
import type { FocusEventHandler, RefObject } from "react";

// The card that the keys of the board act on: the one the keyboard is in, on the
// card itself or on a button in it, whether Tab, the arrows or a click took it
// there. With the keyboard anywhere else there is none, and no key answers,
// starts or opens anything. A question asked about a card is over the page, and
// has the keyboard for that card: it keeps its mark meanwhile.
export const cardAt = (place: EventTarget | null): string | null => {
  const at =
    place instanceof HTMLElement
      ? place.closest<HTMLElement>("[data-card], [data-about]")
      : null;
  return at?.dataset.card ?? at?.dataset.about ?? null;
};

// `open` is what is open beside the board. Its card keeps the mark meanwhile, and
// has the keyboard again once it closes.
export const useBoardFocus = (
  columns: RefObject<HTMLElement | null>,
  open: string | null
): {
  // Where the arrows go on from while the keyboard is in no card.
  last: RefObject<string | null>;
  mark: (card: string | null) => void;
  // The card with the mark around it.
  marked: string | null;
  // For the element that has the cards.
  watch: { onBlur: FocusEventHandler; onFocus: FocusEventHandler };
} => {
  const [marked, setMarked] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  // Drawn again in another place, a card loses the keyboard, and so does what was
  // open beside the board as it closes. React tells nobody of either. It goes back
  // to that card and, if the card is gone, to no other.
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- a card may be drawn elsewhere whenever the board is
  useLayoutEffect(() => {
    if (open !== null) {
      return;
    }
    const { activeElement, body } = document;
    const isNowhere = activeElement === null || activeElement === body;
    const card =
      marked !== null && isNowhere
        ? [
            ...(columns.current?.querySelectorAll<HTMLElement>("[data-card]") ??
              []),
          ].find((el) => el.dataset.card === marked)
        : undefined;
    if (card) {
      card.focus({ preventScroll: true });
    } else {
      // oxlint-disable-next-line react/set-state-in-effect -- only the page knows where the keyboard is by now
      setMarked(cardAt(activeElement));
    }
  });
  return {
    last,
    mark: setMarked,
    marked,
    watch: {
      onBlur: ({ relatedTarget, target }) => {
        // Whoever is in another window is still here for the page.
        if (open !== null || document.activeElement === target) {
          return;
        }
        // A button that is off while its answer is on the way loses it to
        // nothing else: it stays on the card around it.
        if (relatedTarget === null && target.matches(":disabled")) {
          target
            .closest<HTMLElement>("[data-card]")
            ?.focus({ preventScroll: true });
        } else if (cardAt(relatedTarget) === null) {
          setMarked(null);
        }
      },
      onFocus: ({ target }) => {
        const card = cardAt(target);
        last.current = card ?? last.current;
        if (open === null) {
          setMarked(card);
        }
      },
    },
  };
};
