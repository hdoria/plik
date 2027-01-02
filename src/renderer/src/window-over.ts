// What is over a page whose own keys are heard anywhere on it. A window takes only
// some keys for itself, and the others go on to what is behind it.

// Not every window is `aria-modal`: the wiki's settings, what came of an import and
// the app's search are only `.modal`, as is the wiki's own search, which is no
// window over it.
export const hasWindowOver = (): boolean =>
  document.querySelector(
    '.modal:not(.wk-palette-back), [aria-modal="true"]'
  ) !== null;

// For what leads to another screen from anywhere on the page, such as ⌘[ (App.tsx): this one would go with the window over
// it, and with what is written there. The app's own search is no window then: what it has leads to another screen too.
// The card open on a team's board doesn't say that it is one, and covers the page as any other.
export const hasWindowToLose = (): boolean =>
  document.querySelector(
    '.modal:not(.wk-palette-back):not(.app-search), [aria-modal="true"], .bd-scrim'
  ) !== null;

// For the keys pressed alone, such as N. The bell's list, an open list of choices
// (Select) and a menu are no windows, but they are what the person is in: behind
// any of these, they do nothing and are left to what is there. The menu of a right
// click too, although it doesn't take the keyboard: it would stay open over what
// the key opens.
export const isPageBehind = (): boolean =>
  hasWindowOver() ||
  document.querySelector('.notices, .select__menu, [role="menu"]') !== null;
