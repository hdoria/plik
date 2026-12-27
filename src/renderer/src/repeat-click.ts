import type { ChangeEvent, MouseEvent } from "react";

import { isTapAgain } from "./repeat-press";

type Click = Pick<MouseEvent, "clientX" | "clientY" | "detail">;

// The second click of a double click lands on the button that took the place of
// the first one: it would create the agent, close the dialog, or download a file
// before anyone sees what is in it.
//
// `detail` is which click of the burst it is, and 0 for one that Enter, Space or
// the code makes. In Safari on an iPhone each tap is the first, unless what is
// tapped listens for a double click, so the page counts the taps by itself.
export const isRepeat = (event: Click): boolean =>
  event.detail > 1 || (event.detail === 1 && isTapAgain(event));

// For the answer of an item in a list that loses it once answered: the next item
// comes up to its place, and the second click would answer that one, unread.
export const ownClick =
  (act: () => void) =>
  (event: MouseEvent): void => {
    if (!isRepeat(event)) {
      act();
    }
  };

// For a box to tick in such an item: React tells of a click on it as a change.
const isClick = (event: object): event is Click => "detail" in event;
export const ownTick =
  (tick: (on: boolean) => void) =>
  ({ nativeEvent, target }: ChangeEvent<HTMLInputElement>): void => {
    if (!(isClick(nativeEvent) && isRepeat(nativeEvent))) {
      tick(target.checked);
    }
  };

// For the button that sends a form: Enter in one of its fields still sends it, as
// that is no click of a burst. Also for the words of a box to tick, whose click the
// browser passes on to the box.
export const ownSubmit = (event: MouseEvent): void => {
  if (isRepeat(event)) {
    event.preventDefault();
  }
};
