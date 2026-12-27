import type { KeyboardEvent } from "react";

// An Esc for the field it is pressed in, to close it or to clear it. The one that
// gives up on a character being composed, such as an accent, is the keyboard's. Still
// held down, it comes again, by then out of the composition, and is nobody's.
export const isNewEscape = (event: KeyboardEvent): boolean =>
  event.key === "Escape" && !event.repeat && !event.nativeEvent.isComposing;

// What goes on writing in a field, or erasing, for as long as it is held down.
// The arrows and Tab only go through it.
const WRITES = /^(?:.|Backspace|Delete|Enter)$/u;

// For what comes up in the place of what was pressed: the next question of a card,
// or the field a button turns into. Until it is let go, the key that brought it
// goes on, and falls on it. Held down, a key writes only in the field it was
// pressed in, and Enter neither presses a button again, which by then may be the
// one that sends, nor sends again the form of a field of one line. Any other
// shortcut goes on wherever it is.
//
// `pressedOn` is the card's or the form's: by key, what had the focus as it was
// pressed. A window and a sheet, which come and go whole, follow Enter in
// held-enter.ts.
export const stopHeldKey = (
  event: KeyboardEvent,
  pressedOn: Map<string, EventTarget>
): void => {
  const { code, key, target } = event;
  if (!event.repeat || event.nativeEvent.isComposing) {
    // While a letter is put together, the first press may not come to the page.
    pressedOn.set(code, target);
    return;
  }
  if (!(target instanceof HTMLElement)) {
    return;
  }
  const isAnotherPress = target.matches("button, input") && key === "Enter";
  const writes =
    target.matches("input, textarea") &&
    WRITES.test(key) &&
    !(event.metaKey || event.ctrlKey);
  if (isAnotherPress || (writes && pressedOn.get(code) !== target)) {
    event.preventDefault();
  }
};
