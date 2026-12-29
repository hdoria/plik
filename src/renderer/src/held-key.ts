import type { KeyboardEvent } from "react";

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

// For a button that an Enter still held down would press again and again: one that
// undoes what it has just done, or that got the focus from the same key. The first
// press, Space, which acts as it is let go, and a click are left as they are.
export const pressOnce = (event: KeyboardEvent): void => {
  if (event.key === "Enter" && event.repeat) {
    event.preventDefault();
  }
};

// For a key of the page that takes the keyboard to a field, such as N, called as
// it is pressed: still held down, it would go on and write there. It does nothing
// more until it is let go, or pressed again after it was let go in another program.
// By its `code`: with Shift on the way, the same key has another `key`.
export const dropRepeats = ({
  code,
}: Pick<globalThis.KeyboardEvent, "code">): void => {
  const stop = (): void => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keyup", onKey, true);
  };
  const onKey = (event: globalThis.KeyboardEvent): void => {
    if (event.code !== code) {
      return;
    }
    // Someone who is putting a letter together is typing by now.
    if (event.repeat && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    stop();
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);
};
