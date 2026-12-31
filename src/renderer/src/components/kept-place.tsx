// What stays of cards that leave the page while the server is asked again who
// reads them, and come back once it answers (TeamHistory.tsx): where the
// keyboard was and how tall they were, never what was in them.
import { useCallback, useMemo } from "react";
import type { ReactNode, RefObject } from "react";

import { Place, useLeaving } from "./agent-answer";

// A row is known by whose it is (`data-person-id`), and a field or button by
// its name (`data-spot`), in the card it is in (`data-spots`).
interface Spot {
  card: string;
  name?: string | undefined;
  // Of the row it is in. `inRow`: on its button, not on the row itself.
  inRow: boolean;
  personId?: string | undefined;
}

export interface KeptPlace {
  // The cards came back whole: from here on they are as tall as they are.
  arrived: () => void;
  // After each time a card is drawn. `sentence` has the keyboard when what had
  // it isn't there, once the card is `settled`.
  back: (
    card: string,
    sentence: RefObject<HTMLElement | null>,
    settled: boolean
  ) => void;
  box: (el: HTMLElement | null) => void;
  forget: () => void;
  // What a screen reader hears, from cards that are here. It goes with them.
  hears: (el: HTMLElement | null) => void;
  // The cards are about to leave.
  leaves: (cards: HTMLElement) => void;
  says: (words: string) => () => void;
  // The button that someone used in a person's row is about to leave it.
  staysIn: (personId: string) => void;
}

const spotOf = (focused: Element): Spot | undefined => {
  const near = (what: string): string | undefined =>
    focused.closest(`[${what}]`)?.getAttribute(what) ?? undefined;
  const card = near("data-spots");
  return card === undefined
    ? undefined
    : {
        card,
        inRow: !focused.matches("[data-person-id]"),
        name: near("data-spot"),
        personId: near("data-person-id"),
      };
};

// Nowhere is the page itself.
const inFocus = (): Element => document.activeElement ?? document.body;

const newPlace = (): KeptPlace => {
  let box: HTMLElement | null = null;
  let voice: HTMLElement | null = null;
  let spot: Spot | undefined;
  const say = (words: string): void => {
    if (voice !== null) {
      voice.textContent = words;
    }
  };
  // While the cards are away, what is around the box has the keyboard (Place).
  const waits = (): boolean => box !== null && inFocus() === box.parentElement;
  const one = (what: string, value?: string): HTMLElement | undefined =>
    value === undefined
      ? undefined
      : [...(box?.querySelectorAll<HTMLElement>(`[${what}]`) ?? [])].find(
          (el) => el.getAttribute(what) === value
        );
  return {
    arrived: () => {
      box?.style.removeProperty("min-height");
      box?.style.removeProperty("overflow-anchor");
      // Laid out right away, as tall as it is now. What is above the box may
      // change again before the page is drawn, and a browser doesn't make up for
      // that in the same layout as a change of the box's height.
      box?.getBoundingClientRect();
    },
    back: (card, { current: sentence }, settled) => {
      if (spot?.card !== card) {
        return;
      }
      if (!waits() && inFocus() !== sentence) {
        // Whoever went elsewhere meanwhile stays there.
        spot = undefined;
        return;
      }
      const row = one("data-person-id", spot.personId);
      const to =
        (spot.inRow ? row?.querySelector("button") : undefined) ??
        row ??
        one("data-spot", spot.name) ??
        (settled ? sentence : null);
      if (to !== null) {
        spot = undefined;
        if (to === sentence) {
          to.setAttribute("tabindex", "-1");
        }
        to.focus({ preventScroll: true });
      }
    },
    box: (el) => {
      box = el;
    },
    forget: () => {
      spot = undefined;
    },
    hears: (el) => {
      voice = el;
    },
    leaves: (cards) => {
      const focused = inFocus();
      if (cards.contains(focused)) {
        spot = spotOf(focused);
      } else if (!waits()) {
        spot = undefined;
      }
      // The page stays as tall, and what is below as far down.
      if (box !== null && box.offsetHeight > 0) {
        box.style.setProperty("min-height", `${box.offsetHeight}px`);
        box.style.setProperty("overflow-anchor", "none");
      }
    },
    says: (words) => {
      say(words);
      return () => {
        say("");
      };
    },
    staysIn: (personId) => {
      const here = spotOf(inFocus());
      if (here?.personId === personId) {
        spot = here;
      }
    },
  };
};

export const useKeptPlace = (): KeptPlace => useMemo(() => newPlace(), []);

// Around the cards, and there with them only.
const Cards = ({
  children,
  place,
}: {
  children: ReactNode;
  place: KeptPlace;
}): ReactNode => {
  const leaving = useLeaving();
  const leaves = useCallback(
    (el: HTMLDivElement | null) => {
      const left = leaving(el);
      return () => {
        if (el !== null) {
          place.leaves(el);
        }
        left();
      };
    },
    [leaving, place]
  );
  return (
    <div ref={leaves} style={{ display: "contents" }}>
      {children}
    </div>
  );
};

// Where the cards say something to a screen reader (`says`) is on the page all
// along: it has to be there before what it says.
export const Kept = ({
  children,
  className,
  place,
  shown,
}: {
  children: ReactNode;
  className: string;
  place: KeptPlace;
  shown: boolean;
}): ReactNode => (
  <Place name={undefined}>
    <div className={className} ref={place.box}>
      {shown && <Cards place={place}>{children}</Cards>}
      <p className="sr-only" ref={place.hears} role="status" />
    </div>
  </Place>
);
