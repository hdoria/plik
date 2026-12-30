// The keyboard, once what it was on leaves the screen: the browser would leave it
// nowhere, Enter would do nothing, and Tab could start again from the top.
import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

// What asked for the change, when it was a click: `detail` is 0 for one made with
// the keyboard.
export interface Click {
  detail: number;
}

// Where nothing in particular came in its place: Tab goes on from the page, and
// Enter presses nothing there.
export const focusPage = (): void => {
  const page = document.querySelector("main");
  if (page === null) {
    return;
  }
  // Only now: a page that always takes the focus takes it at every click.
  page.tabIndex = -1;
  page.addEventListener(
    "blur",
    () => {
      page.removeAttribute("tabindex");
    },
    { once: true }
  );
  page.focus({ preventScroll: true });
};

// In a narrow window the sidebar is a drawer (styles.css), and closed it waits beside
// the page. It takes a moment to slide there, still in sight: what tells is that it's
// closed, and not where it is.
const isInClosedDrawer = (el: HTMLElement): boolean =>
  el.matches(".app:not(.is-nav-open) .sidebar *") &&
  matchMedia("(max-width: 760px)").matches;

const isOnScreen = (el: HTMLElement): boolean =>
  !isInClosedDrawer(el) &&
  el.getBoundingClientRect().width > 0 &&
  getComputedStyle(el).visibility === "visible";

// The buttons that bring the sidebar out and take it back. One of them at least is
// on the screen, unless the window is that narrow, or the page is a conversation
// that is gone or failed to open.
const SIDEBAR_BUTTONS = [
  ".rail__expand",
  ".sidebar .workspace__actions button",
  ".topbar__peek",
  ".desk-corner button",
];

// What has the keyboard on it, for `useKeepKeyboard`. Nothing for the mouse, which
// leaves the focus wherever it clicks, and where it doesn't show.
export const underKeyboard = (click?: Click): HTMLElement | undefined => {
  const here = document.activeElement;
  const isShown =
    click === undefined
      ? here?.matches(":focus-visible") === true
      : click.detail === 0;
  return isShown && here instanceof HTMLElement ? here : undefined;
};

// The same, only for what goes with the sidebar or comes back with it: the edge that
// makes it wider is beside it (App.tsx).
const underKeyboardInSidebar = (): HTMLElement | undefined =>
  document.activeElement?.matches(".sidebar *, .sidebar-resize") === true
    ? underKeyboard()
    : undefined;

const keepKeyboard = (here: HTMLElement | undefined): void => {
  if (here === undefined || isOnScreen(here)) {
    return;
  }
  const next = SIDEBAR_BUTTONS.flatMap((button) => [
    ...document.querySelectorAll<HTMLElement>(button),
  ]).find((button) => isOnScreen(button));
  if (next === undefined) {
    focusPage();
  } else {
    next.focus({ preventScroll: true });
  }
};

// The button just pressed, or a row of the list, may go with the sidebar or with
// focus mode. The keyboard goes on from the sidebar's button that is there now, so
// that whoever hid it, or showed it, undoes that by pressing again. `beforeRef`:
// what was under the keyboard as either was about to change. Once the page is
// drawn, the focus moves only if that went.
// `auto`: whether the sidebar is hidden for lack of room. It changes by itself, with
// the window or with what is open beside the conversation, and only what the sidebar
// takes along counts then: the field of a thread that closes is the thread's.
export const useKeepKeyboard = (
  beforeRef: RefObject<HTMLElement | undefined>,
  auto: boolean
): void => {
  // Read as the page is about to be drawn: once it is, a button that went took the
  // focus with it. Only this drawing sees it, so one that is dropped leaves nothing.
  const under = underKeyboardInSidebar();
  const autoRef = useRef(auto);
  // Before what opens takes the focus for itself, as the field of a thread does.
  useLayoutEffect(() => {
    const isByItself = autoRef.current !== auto;
    autoRef.current = auto;
    const here = beforeRef.current ?? (isByItself ? under : undefined);
    beforeRef.current = undefined;
    keepKeyboard(here);
  });
};
