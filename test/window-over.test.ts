// What counts as over a page (window-over.ts), for the keys of the wiki, the routines and the report. In a real browser,
// with what the app has: test/wiki-keys-browser.test.ts and test/routine-keys-browser.test.ts.
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hasWindowOver, isPageBehind } from "../src/renderer/src/window-over";

describe("what is over a page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { behind: false, over: "", what: "nothing", window: false },
    {
      behind: true,
      over: '<div class="modal"><div class="search" role="dialog"></div></div>',
      what: "a window that doesn't say it is one",
      window: true,
    },
    {
      behind: true,
      over: '<div class="lightbox" role="dialog" aria-modal="true"></div>',
      what: "a picture over everything",
      window: true,
    },
    {
      behind: false,
      over: '<div class="modal wk-palette-back"></div>',
      what: "the wiki's own search",
      window: false,
    },
    {
      behind: true,
      over: '<div class="notices" role="dialog"></div>',
      what: "the bell's list",
      window: false,
    },
    {
      behind: true,
      over: '<div class="select__menu"><div role="listbox"></div></div>',
      what: "an open list of choices",
      window: false,
    },
    {
      behind: true,
      over: '<div class="menu" role="menu"><button role="menuitem"></button></div>',
      what: "an open menu",
      window: false,
    },
    {
      behind: false,
      over: '<div class="coach__card" role="dialog" aria-modal="false"></div>',
      what: "a tip beside what it is about",
      window: false,
    },
  ])("$what", ({ behind, over, window }) => {
    const { document } = parseHTML(
      `<!doctype html><html><body><main></main>${over}</body></html>`
    );
    vi.stubGlobal("document", document);
    expect(hasWindowOver()).toBe(window);
    expect(isPageBehind()).toBe(behind);
  });
});
