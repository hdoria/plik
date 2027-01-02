// What counts as over a page (window-over.ts), for the keys of the wiki, the routines and the report, and for what leads to
// another screen. In a real browser, with what the app has: test/wiki-keys-browser.test.ts,
// test/routine-keys-browser.test.ts and test/screen-shortcuts-browser.test.ts.
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasWindowOver,
  hasWindowToLose,
  isPageBehind,
} from "../src/renderer/src/window-over";

describe("what is over a page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { behind: false, lost: false, over: "", what: "nothing", window: false },
    {
      behind: true,
      lost: true,
      over: '<div class="modal"><div class="form-modal"></div></div>',
      what: "a window that doesn't say it is one",
      window: true,
    },
    {
      behind: true,
      lost: false,
      over: '<div class="modal app-search"><div class="search" role="dialog"></div></div>',
      what: "the app's search",
      window: true,
    },
    {
      behind: true,
      lost: true,
      over: '<div class="modal app-search"></div><div class="modal"><div role="dialog" aria-modal="true"></div></div>',
      what: "a question over the app's search",
      window: true,
    },
    {
      behind: true,
      lost: true,
      over: '<div class="lightbox" role="dialog" aria-modal="true"></div>',
      what: "a picture over everything",
      window: true,
    },
    {
      behind: false,
      lost: false,
      over: '<div class="modal wk-palette-back"></div>',
      what: "the wiki's own search",
      window: false,
    },
    {
      behind: true,
      lost: false,
      over: '<div class="notices" role="dialog"></div>',
      what: "the bell's list",
      window: false,
    },
    {
      behind: true,
      lost: false,
      over: '<div class="select__menu"><div role="listbox"></div></div>',
      what: "an open list of choices",
      window: false,
    },
    {
      behind: true,
      lost: false,
      over: '<div class="menu" role="menu"><button role="menuitem"></button></div>',
      what: "an open menu",
      window: false,
    },
    {
      behind: false,
      lost: true,
      over: '<div class="bd-scrim"></div><aside class="bd-side" role="dialog"></aside>',
      what: "the card open on a team's board",
      window: false,
    },
    {
      behind: false,
      lost: false,
      over: '<aside class="bd-side" role="dialog"></aside>',
      what: "the card open beside your own board",
      window: false,
    },
    {
      behind: false,
      lost: false,
      over: '<div class="coach__card" role="dialog" aria-modal="false"></div>',
      what: "a tip beside what it is about",
      window: false,
    },
  ])("$what", ({ behind, lost, over, window }) => {
    const { document } = parseHTML(
      `<!doctype html><html><body><main></main>${over}</body></html>`
    );
    vi.stubGlobal("document", document);
    expect(hasWindowOver()).toBe(window);
    expect(hasWindowToLose()).toBe(lost);
    expect(isPageBehind()).toBe(behind);
  });
});
