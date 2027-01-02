// The keyboard, once what it was on leaves the screen: the browser would leave it
// nowhere, Enter would do nothing, and Tab could start again from the top.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefCallback, RefObject } from "react";
import { flushSync } from "react-dom";

import { touchScreen } from "./touch-screen";
import { nearestTo } from "./use-row-focus";

// What asked for the change, when it was a click: `detail` is 0 for one made with
// the keyboard.
export interface Click {
  detail: number;
}

// Takes the keyboard to what isn't there to be pressed: Tab goes on from it, and
// Enter does nothing there.
const land = (el: HTMLElement, options?: FocusOptions): void => {
  // Only now: what always takes the focus takes it at every click.
  if (!el.hasAttribute("tabindex")) {
    el.tabIndex = -1;
    el.addEventListener(
      "blur",
      () => {
        el.removeAttribute("tabindex");
      },
      { once: true }
    );
  }
  el.focus(options);
};

// Where nothing in particular came in its place.
export const focusPage = (): void => {
  const page = document.querySelector("main");
  if (page !== null) {
    land(page, { preventScroll: true });
  }
};

// In a narrow window the sidebar is a drawer (styles.css), and closed it waits beside
// the page. It takes a moment to slide there, still in sight: what tells is that it's
// closed, and not where it is.
const DRAWER = "(max-width: 760px)";
const isInClosedDrawer = (el: HTMLElement): boolean =>
  el.matches(".app:not(.is-nav-open) .sidebar *") && matchMedia(DRAWER).matches;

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

// What goes with the sidebar or comes back with it: the edge that makes it wider is
// beside it (App.tsx).
const WITH_SIDEBAR = ".sidebar *, .sidebar-resize";
// What only one of a narrow window and a wide one has: the buttons of focus mode and what
// is beside the sidebar it brings out (desktop.css), and the button that opens the drawer.
const BY_WIDTH =
  ".topbar__peek, .topbar__focus, .desk-corner button, .desk-shade, .mobile-nav";
const COMES_AND_GOES = `${WITH_SIDEBAR}, ${BY_WIDTH}`;

// The same, only for these.
const underKeyboardIn = (these: string): HTMLElement | undefined =>
  document.activeElement?.matches(these) === true ? underKeyboard() : undefined;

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

// What closes gives the keyboard back `to` what had it before. That may be in the closed
// drawer by now, where the keyboard would still press it unseen, or gone with the list of
// the sidebar or with the width, and then it doesn't take the focus. Nor does the page by
// itself, if that is where the last one to close left the keyboard.
export const giveKeyboardBack = (
  to: HTMLElement,
  options?: FocusOptions
): void => {
  if (isInClosedDrawer(to) || to.localName === "main") {
    focusPage();
    return;
  }
  to.focus(options);
  if (document.activeElement !== to && to.matches(COMES_AND_GOES)) {
    keepKeyboard(to);
  }
};

// In a window that narrows little by little nothing is drawn as the sidebar becomes
// that drawer, nor as it is one no longer: the styles alone take away what had the
// keyboard, and the browser may let go of it before it says that the width changed. So
// it is known from before.
const watchDrawer = (): (() => void) => {
  const drawer = matchMedia(DRAWER);
  let last: HTMLElement | undefined;
  const arrive = (): void => {
    last = underKeyboardIn(COMES_AND_GOES);
  };
  // The mouse leaves the focus where it was when that is what it clicks.
  const click = (): void => {
    last = undefined;
  };
  const cross = (): void => {
    // No longer in the page, it went before and for another reason, as a name's field does.
    if (last?.isConnected !== true) {
      return;
    }
    // On a phone that is turned, a field keeps the keyboard that is on the screen.
    const isTyping = touchScreen() && last.matches("input, textarea");
    // What takes the focus in a window behind another doesn't say so.
    const now = document.activeElement;
    if (!isTyping && (now === last || now === document.body)) {
      keepKeyboard(last);
    }
  };
  document.addEventListener("focusin", arrive, true);
  document.addEventListener("pointerdown", click, true);
  drawer.addEventListener("change", cross);
  return () => {
    document.removeEventListener("focusin", arrive, true);
    document.removeEventListener("pointerdown", click, true);
    drawer.removeEventListener("change", cross);
  };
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
  const under = underKeyboardIn(WITH_SIDEBAR);
  const autoRef = useRef(auto);
  // Before what opens takes the focus for itself, as the field of a thread does.
  useLayoutEffect(() => {
    const isByItself = autoRef.current !== auto;
    autoRef.current = auto;
    const here = beforeRef.current ?? (isByItself ? under : undefined);
    beforeRef.current = undefined;
    keepKeyboard(here);
  });
  useEffect(watchDrawer, []);
};

// What opens beside a conversation: a thread, a file, a piece of work, who is in it.
const BESIDE = ".split > :is(.side-panel, .in-room) *";
const CONVERSATION_FIELD = ".split > .conversation .composer textarea";

// On a tablet with a keyboard too, the field would bring out the one on the screen.
const focusConversation = (): void => {
  const field = touchScreen()
    ? null
    : document.querySelector<HTMLElement>(CONVERSATION_FIELD);
  if (field === null) {
    focusPage();
  } else {
    field.focus({ preventScroll: true });
  }
};

// `here`: what the keyboard was on, if it goes with what closes.
const closeFrom = (
  here: HTMLElement | undefined,
  close: () => void,
  goOn: () => void
): void => {
  if (here === undefined) {
    close();
    return;
  }
  // Drawn at once: over the whole page, what closes hides the conversation until then.
  flushSync(close);
  // Not when it closed nothing, nor when the thread under a file came back and took it.
  if (document.activeElement === document.body) {
    goOn();
  }
};

const ifBeside = (here: HTMLElement | undefined): HTMLElement | undefined =>
  here?.matches(BESIDE) === true ? here : undefined;

// It has no click of its own, and is always the keyboard's.
const ESC: Click = { detail: 0 };

// What is beside a conversation closes, with Esc or with a `click`. The keyboard that was
// in there goes on from the conversation.
export const closeBeside = (close: () => void, click = ESC): void => {
  closeFrom(ifBeside(underKeyboard(click)), close, focusConversation);
};

// The same, once the server answers. Whoever is writing in there by then doesn't go on in
// the conversation, where the next Enter would send the rest to everyone who reads it.
export const closeBesideLater = (close: () => void): void => {
  const here = underKeyboard();
  const isWriting = here?.matches("input, textarea") === true;
  closeFrom(ifBeside(here), close, isWriting ? focusPage : focusConversation);
};

// What has the keyboard on it as something goes by itself. Of what is in a frame, as a PDF
// is, or in a window behind another, the browser doesn't say that its focus shows: there,
// whatever has it counts.
const underKeyboardUnasked = (): HTMLElement | undefined => {
  const here = document.activeElement;
  if (!(here instanceof HTMLElement) || here.matches("body")) {
    return undefined;
  }
  const isUnsaid = here.matches("iframe") || !document.hasFocus();
  return isUnsaid ? here : underKeyboard();
};

// The same, by itself, as with a file someone else deletes. Nobody here asked to leave it,
// so the keyboard goes to the page, also from a menu or a window that it had open.
export const closeByItself = (close: () => void): void => {
  closeFrom(underKeyboardUnasked(), close, focusPage);
};

// The same, as the `ref` of what a new list may take away, or anything else that changes the
// page: there is no one call to wrap. React calls what this returns just before the element
// goes, the last moment the browser still says what is under the keyboard.
export const goesByItself: RefCallback<HTMLElement> =
  (el: HTMLElement) => () => {
    // Maybe in a window that the element had open, and not inside it.
    const here = underKeyboardUnasked();
    const screen = el.closest("main > *");
    // Once the page is drawn, and once what closes with a click took the keyboard on (closeFrom).
    queueMicrotask(() => {
      // Not with the whole screen: where the keyboard goes then is for the next one to say.
      const isGone =
        here?.isConnected === false && screen?.isConnected === true;
      if (isGone && document.activeElement === document.body) {
        focusPage();
      }
    });
  };

// The same, for a screen where some of it is there only for who manages (`manages`), as someone
// else takes that role from who is here, or gives it. Only then: a button that goes for having
// done what it says, as the one that archives a skill does, is for what it did to follow.
export const useKeyboardPastRole = (manages: boolean): void => {
  const [last, setLast] = useState<{
    here: HTMLElement | undefined;
    manages: boolean;
  }>({ here: undefined, manages });
  if (last.manages !== manages) {
    // Read as the page is about to be drawn, as in useKeepKeyboard. Maybe in a window of the screen.
    setLast({ here: underKeyboardUnasked(), manages });
  }
  useLayoutEffect(() => {
    // Once what goes along closed too, and what came instead took the keyboard, if it does.
    queueMicrotask(() => {
      if (
        last.here?.isConnected === false &&
        document.activeElement === document.body
      ) {
        focusPage();
      }
    });
  }, [last]);
};

// A `click` may turn off the button that made it, inside `el`, until the server answers, and the
// browser takes the keyboard off it. It waits on `el`, where Enter does nothing, with the buttons
// after it for whoever has to press again.
export const waitOn = (el: HTMLElement, click: Click): void => {
  const here = underKeyboard(click);
  if (here === undefined) {
    return;
  }
  // Drawn at once: only then is it turned off, or did something else take the keyboard.
  flushSync(() => {
    // What it changed is already on its way.
  });
  const now = document.activeElement;
  if (here.matches(":disabled") && (now === here || now === document.body)) {
    land(el);
  }
};

// A line over the field of a conversation closes with a `click` on its X, or the window it
// opened with one on its button. The keyboard goes on from the field, and never from another
// line, where the next Enter would close that one too, or ask for its answer again.
export const closeOverField = (close: () => void, click: Click): void => {
  closeFrom(underKeyboard(click), close, focusConversation);
};

// What an agent proposed, each on a card (PostgresToolApprovals.tsx), and where a card
// says what it is: its title or, while its words are being changed, their fields.
const PROPOSAL = "[data-proposal]";
const PROPOSED = ".approval__title, .proposal-editor";

// What stands, once a card closes, where the first part of the page that went with it
// was: the name of the next section, or the word that nothing waits. Asked before.
const placeAfter = (card: HTMLElement): (() => HTMLElement | undefined) => {
  const page = card.closest(".page-body");
  // Not a section that is empty by now (useDismissal in NearRow.tsx).
  const parts = (): Element[] =>
    [...(page?.children ?? [])].filter((part) => part.textContent !== "");
  const before = parts();
  return () => {
    const at = before.findIndex((part) => !part.isConnected);
    // The last one, when that was the end of the page.
    const place = parts()
      .slice(0, at + 1)
      .at(-1);
    return place instanceof HTMLElement ? place : undefined;
  };
};

// One of those cards closes with a `click` on its X. The keyboard goes on from the title
// of the card that comes up to its place or, after the last one, of the one before it:
// never from an X, where the next Enter would close another. With no card left, from the
// field in a conversation, and in "For you" from where the card was.
export const closeProposal = (
  id: string,
  close: () => void,
  click: Click
): void => {
  const cards = [...document.querySelectorAll<HTMLElement>(PROPOSAL)];
  const card = cards.find(({ dataset }) => dataset.proposal === id);
  if (card === undefined) {
    close();
    return;
  }
  const place = placeAfter(card);
  closeFrom(underKeyboard(click), close, () => {
    // Another may go along with it.
    const next = nearestTo(card, cards).find((one) => one.isConnected);
    const title = next?.querySelector<HTMLElement>(PROPOSED);
    const there = place();
    if (title) {
      land(title);
    } else if (there) {
      land(there, { preventScroll: true });
    } else {
      focusConversation();
    }
  });
};

// Whether what the keyboard was on, in the card of a proposal, went with the drawing just made,
// as its buttons do once it ends: for an effect of the card to say where it goes on from.
export const useKeyboardGone = (
  cardRef: RefObject<HTMLElement | null>
): RefObject<boolean> => {
  // Read as the page is about to be drawn, as in useKeepKeyboard.
  const under = underKeyboardUnasked();
  const card = under?.closest(PROPOSAL);
  const goneRef = useRef(false);
  useLayoutEffect(() => {
    // Only from this one: a link that opens a conversation goes as the cards there are first drawn.
    goneRef.current = under?.isConnected === false && card === cardRef.current;
  });
  return goneRef;
};
