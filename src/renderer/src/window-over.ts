// What is over a page whose own keys are heard anywhere on it. A window takes only
// some keys for itself, and the others go on to what is behind it.

// Not every window is `aria-modal`: the wiki's settings, what came of an import and
// the app's search are only `.modal`, as is the wiki's own search, which is no
// window over it.
export const hasWindowOver = (): boolean =>
  document.querySelector(
    '.modal:not(.wk-palette-back), [aria-modal="true"]'
  ) !== null;

// For the keys pressed alone, such as N. The bell's list, an open list of choices
// (Select) and a menu are no windows, but they are what the person is in: behind
// any of these, they do nothing and are left to what is there. The menu of a right
// click too, although it doesn't take the keyboard: it would stay open over what
// the key opens.
export const isPageBehind = (): boolean =>
  hasWindowOver() ||
  document.querySelector('.notices, .select__menu, [role="menu"]') !== null;
