import type { KeyboardEvent } from "react";

// What goes on writing in a field, or erasing, for as long as it is held down.
// The arrows and Tab only go through it.
const WRITES = /^(?:.|Backspace|Delete|Enter)$/u;

// For a card whose questions take each other's place: until it is let go, the key
// that answered one goes on, and falls on the next. Held down, a key writes only
// in the field it was pressed in, and Enter presses no button again: by then it
// may be the one that sends. A shortcut goes on wherever it is.
//
// `pressedOn` is the card's: by key, what had the focus as it was pressed. A
// window and a sheet, which come and go whole, follow Enter in held-enter.ts.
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
  const isAnotherPress = target.matches("button") && key === "Enter";
  const writes =
    target.matches("input, textarea") &&
    WRITES.test(key) &&
    !(event.metaKey || event.ctrlKey);
  if (isAnotherPress || (writes && pressedOn.get(code) !== target)) {
    event.preventDefault();
  }
};
