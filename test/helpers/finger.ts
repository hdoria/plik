// A finger on the page, as Safari on an iPhone tells it: each tap says it is a first click, also the second of a double
// tap. Presses `el` and gives what its click says.
import type { parseHTML } from "linkedom";

// Milliseconds from the first tap of a double tap to the second, and to a tap of its own.
export const AGAIN = 200;
export const LATER = 1000;

const HERE = { clientX: 100, clientY: 100 };
export interface Tapped {
  clientX: number;
  clientY: number;
  detail: number;
}

export const fingerOf = ({
  document,
  window,
}: Pick<ReturnType<typeof parseHTML>, "document" | "window">) => {
  let now = 0;
  // linkedom places nothing on the page. A test that needs a button beside another says where each is.
  if (!("elementFromPoint" in document)) {
    Object.assign(document, { elementFromPoint: () => null });
  }
  return (
    el: Element,
    after: number,
    place = HERE,
    pointerType = "touch"
  ): Tapped => {
    now += after;
    el.dispatchEvent(
      Object.assign(new window.Event("pointerdown", { bubbles: true }), {
        ...place,
        pointerType,
        timeStamp: now,
      })
    );
    return { ...place, detail: 1 };
  };
};
