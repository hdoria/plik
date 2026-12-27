import type { MouseEvent } from "react";

// The second click of a double click lands on the button that took the place of
// the first one: it would create the agent, close the dialog, or download a file
// before anyone sees what is in it.
export const isRepeat = (event: MouseEvent): boolean => event.detail > 1;

// For the answer of an item in a list that loses it once answered: the next item
// comes up to its place, and the second click would answer that one, unread.
export const ownClick =
  (act: () => void) =>
  (event: MouseEvent): void => {
    if (!isRepeat(event)) {
      act();
    }
  };

// For the button that sends a form: Enter in one of its fields still sends it, as
// that is no click of a burst.
export const ownSubmit = (event: MouseEvent): void => {
  if (isRepeat(event)) {
    event.preventDefault();
  }
};
