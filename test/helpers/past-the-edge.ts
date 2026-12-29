// What goes past the right edge of the window, said by name, for a failure to
// tell its cause: which thing, up to where, and how wide the window is.
import type { Page } from "playwright";
import { expect } from "vitest";

// As long as the pages' own waits. The app asks four times in it for a style
// that the network lost (src/renderer/src/lost-styles.ts).
const STYLES_MS = 20_000;
// Of a page with everything past the edge, the first ones are enough.
const SAID = 40;

interface Measure {
  // Styles that the test loses on purpose, and that never come.
  lost?: RegExp;
  // What has to be inside the window even where it doesn't make the page wider,
  // as what is over the page doesn't.
  parts?: string;
}

// The files of style that the page names and doesn't have: on their way, or
// lost, which leaves a sheet with no rules or one that can't be read.
const missingStyles = async (page: Page, lost?: RegExp): Promise<string[]> => {
  const missing = await page.evaluate(() => {
    const links = [
      ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
    ];
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- the page has only what is in here
    const came = ({ sheet }: HTMLLinkElement): boolean => {
      try {
        return (sheet?.cssRules.length ?? 0) > 0;
      } catch {
        return false;
      }
    };
    const here = new Set(links.filter(came).map(({ href }) => href));
    return links.map(({ href }) => href).filter((href) => !here.has(href));
  });
  return missing
    .map((href) => new URL(href).pathname)
    .filter((file) => lost?.test(file) !== true);
};

// Before reading once what the styles decide, as what a folded section hides or
// where something is. Without them the page isn't the app's, and the app asks
// again for one that the network lost, a second later or more. This waits for
// the files and never for what they do: what is still wrong with them is said.
export const stylesCame = async (
  page: Page,
  { lost, timeout = STYLES_MS }: { lost?: RegExp; timeout?: number } = {}
): Promise<void> => {
  await expect
    .poll(async () => await missingStyles(page, lost), {
      message: "the styles that the page still doesn't have",
      timeout,
    })
    .toStrictEqual([]);
};

export const pastTheEdge = async (
  page: Page,
  { lost, parts }: Measure = {}
): Promise<string[]> => {
  // Nearly all of a page without its styles goes past.
  await stylesCame(page, { lost });
  return await page.evaluate(
    ({ said, selector }) => {
      const { innerWidth } = window;
      const edge = innerWidth + 1;
      const wide = document.documentElement.scrollWidth;
      // From where the page begins: bringing something into view scrolls a wide
      // one sideways.
      const scrolled = wide > edge ? window.scrollX : 0;
      const endOf = (what: Element | Range): number =>
        what.getBoundingClientRect().right + scrolled;
      // Words that don't break go past a box that doesn't.
      const wordsEnd = (e: Element): number =>
        Math.max(
          ...[...e.childNodes]
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => {
              const range = document.createRange();
              range.selectNodeContents(n);
              return endOf(range);
            })
        );
      // What is over the page, or inside something that cuts it or scrolls by
      // itself, doesn't make the page wider.
      const isApart = (e: Element): boolean => {
        let at: Element | null = e;
        while (at !== null && at !== document.body) {
          const { overflowX, position } = getComputedStyle(at);
          if (
            position === "fixed" ||
            (at !== e && overflowX !== "visible" && endOf(at) <= edge)
          ) {
            return true;
          }
          at = at.parentElement;
        }
        return false;
      };
      const say = (e: Element, end: number): string =>
        `${e.tagName} ${e.getAttribute("class") ?? ""} "${e.textContent.trim().slice(0, 40)}": ${Math.round(end)} in ${innerWidth}`;
      const boxes = (some: Element[]): string[] =>
        some.filter((e) => endOf(e) > edge).map((e) => say(e, endOf(e)));

      const inside =
        selector === undefined
          ? []
          : boxes([...document.querySelectorAll(selector)]);
      if (wide <= edge) {
        return inside;
      }
      const all = [...document.querySelectorAll("body *")];
      const free = all.filter((e) => !isApart(e));
      const wider = [
        ...boxes(free),
        ...free
          .filter(
            (e) =>
              endOf(e) <= edge &&
              wordsEnd(e) > edge &&
              getComputedStyle(e).overflowX === "visible"
          )
          .map((e) => say(e, wordsEnd(e))),
      ];
      const names = [
        ...new Set([...inside, ...(wider.length > 0 ? wider : boxes(all))]),
      ];
      return [
        `the page: ${wide} in ${innerWidth}`,
        ...names.slice(0, said),
        ...(names.length > said ? [`and ${names.length - said} more`] : []),
        ...(names.length === 0
          ? ["by something with no element of its own, as a ::before"]
          : []),
      ];
    },
    { said: SAID, selector: parts }
  );
};
