// What is over a page whose own keys are heard anywhere on it. A window takes only
// some keys for itself, and the others go on to what is behind it.

// Not every window is `aria-modal`: the wiki's settings, what came of an import and
// the app's search are only `.modal`, as is the wiki's own search, which is no
// window over it.
export const hasWindowOver = (): boolean =>
  document.querySelector(
    '.modal:not(.wk-palette-back), [aria-modal="true"]'
  ) !== null;

// For the keys pressed alone, such as N. The bell's list and an open list of
// choices (Select) are no windows, but they have the keyboard: behind any of
// these, they do nothing and are left to what is there.
export const isPageBehind = (): boolean =>
  hasWindowOver() || document.querySelector(".notices, .select__menu") !== null;
