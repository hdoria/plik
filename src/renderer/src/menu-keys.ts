// The arrows in a menu that has the keyboard: from one item to the next, around the
// ends. Home and End go to the first and the last.
import type { KeyboardEvent } from "react";

const STEPS: Record<string, (at: number, count: number) => number> = {
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (Math.max(at, 0) - 1 + count) % count,
  End: (_, count) => count - 1,
  Home: () => 0,
};

export const itemsOf = (menu: HTMLElement | null): HTMLElement[] => [
  ...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []),
];

// For the element with the `menu` role.
export const stepInMenu = (event: KeyboardEvent<HTMLElement>): void => {
  const items = itemsOf(event.currentTarget);
  const { activeElement } = document;
  const at =
    activeElement instanceof HTMLElement ? items.indexOf(activeElement) : -1;
  const next = STEPS[event.key]?.(at, items.length);
  if (next !== undefined) {
    event.preventDefault();
    items[next]?.focus();
  }
};
