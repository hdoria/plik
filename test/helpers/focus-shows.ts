// linkedom doesn't know `:focus-visible`. Here what has the focus shows it, as a
// browser does to who uses the keyboard, unless the mouse gave it.
export const focusShows = (
  {
    document,
    Element,
    HTMLElement,
  }: Pick<typeof globalThis, "document" | "Element" | "HTMLElement">,
  byMouse: () => boolean = () => false
): void => {
  Object.defineProperty(HTMLElement.prototype, "matches", {
    configurable: true,
    value(this: HTMLElement, selector: string) {
      return selector === ":focus-visible"
        ? this === document.activeElement && !byMouse()
        : Element.prototype.matches.call(this, selector);
    },
  });
};
