// What had the focus as Enter was pressed: null once it is let go, and undefined
// until either happens with the window open. A repeat before that is of a press
// older than the window.
type Pressed = Element | null | undefined;

// Whether an Enter held down since then may still act. Not one older than the
// window. Never on a button: it would press the one that has the focus by now,
// which may be the answer to a question. Nor on what got the focus since: a field
// would send its form. In a longer text it only writes lines.
const goesOn = (pressed: Pressed): boolean => {
  const here = document.activeElement;
  return (
    pressed !== undefined &&
    here?.matches("button") !== true &&
    (here === pressed || here?.matches("textarea") === true)
  );
};

// Follows Enter from when a window (Modal), a sheet (useSheetFocus), a menu or
// the search ("Go to") opens, and returns what to call as it closes. One still
// held down at either moment would act on what has the focus by now: as it opens,
// a field, which would send it before anything is typed, or a button, which may
// answer for the person; as it closes, as a rule what opened it, which would open
// it again. Until it is let go, it does nothing. Nor does it go from one step of a
// window to the next.
// Space needs none of this: it presses a button only as it is let go.
// What it returns takes what to do once Enter is let go, at once when it isn't
// held down: a page of its own, such as a mini app, hears its keys and this
// doesn't, so it can't have the focus before that.
export const followEnter = (): ((onceLetGo?: () => void) => void) => {
  let pressed: Pressed;
  let isDown = false;
  let isClosed = false;
  let whenLetGo: (() => void) | undefined;
  const goOn = (): void => {
    window.removeEventListener("focus", goOn);
    whenLetGo?.();
    whenLetGo = undefined;
  };
  const stop = (): void => {
    window.removeEventListener("keydown", onEnter, true);
    window.removeEventListener("keyup", onEnter, true);
    goOn();
  };
  const onEnter = (event: KeyboardEvent): void => {
    if (event.isComposing) {
      // Someone is typing by now. The Enter that ends a character may come
      // without its name, and then repeat with it.
      pressed = document.activeElement;
    }
    if (event.key !== "Enter") {
      return;
    }
    isDown = event.type === "keydown";
    if (event.repeat && (isClosed || !goesOn(pressed))) {
      event.preventDefault();
      // Nor does it get to the page: a message field sends its draft with Enter.
      event.stopPropagation();
      return;
    }
    pressed = isDown ? document.activeElement : null;
    if (isClosed) {
      // Let go, or pressed again after it was let go in another program.
      stop();
    }
  };
  window.addEventListener("keydown", onEnter, true);
  window.addEventListener("keyup", onEnter, true);
  return (onceLetGo) => {
    isClosed = true;
    whenLetGo = onceLetGo;
    if (isDown) {
      // Let go in another program, such as the browser a link opened in, it is
      // never heard. Back here, nothing else would do it.
      window.addEventListener("focus", goOn);
    } else {
      stop();
    }
  };
};

// Whether a key in the field of a list isn't for the list: any while a character
// is being composed, such as the Enter that ends it, or an Enter still held down,
// which would pick the first one as the list opens, then again and again.
export const isHeldOrComposing = ({
  isComposing,
  key,
  repeat,
}: KeyboardEvent): boolean => isComposing || (key === "Enter" && repeat);
