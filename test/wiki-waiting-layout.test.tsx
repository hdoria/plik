// What waits for a person at the top of the wiki, each with the reason for it: one that has no room for all of it ends with
// an ellipsis, inside the line. How much fits is up to the stylesheets and the letters, so it needs a browser.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { act } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { L, LANGS, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { WikiChange, WikiSource } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

// Where the wiki is drawn, to be measured in the browser as it comes out.
const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
class Watcher {
  disconnect = vi.fn<() => void>();
  observe = vi.fn<() => void>();
}
Object.assign(globalThis, {
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: dom.Node,
  ResizeObserver: Watcher,
  cancelAnimationFrame: vi.fn<() => void>(),
  document: dom.document,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: vi.fn<() => number>(),
  window: dom.window,
});
Object.assign(dom.window, { tucano: {} });

// Both are wider than the 300px that a reason has at most. The second one is a single word.
const REASON = "The shops outside the city open earlier on Saturdays now.";
const WORD = "openinghours".repeat(5);
const SHORT = "Returns";
const proposal = (reason: string): WikiChange => ({
  at: 1,
  by: "ana",
  id: reason,
  ops: [{ op: "append", page: "Shops", section: "Hours", text: "At eight." }],
  reason,
  source: { file: "fontes/manual", id: "s1", title: "Manual" },
  state: "pending",
});
const source = (title: string): WikiSource => ({
  addedAt: 1,
  addedBy: "ana",
  file: "fontes/manual",
  id: title,
  kind: "file",
  origin: {},
  status: "reading",
  title,
});
type Answers = { [M in Method]?: (params: Params<M>) => Result<M> };
const answers: Answers = {
  wiki: () => ({
    dir: "",
    findings: 12,
    graph: { edges: [], nodes: [] },
    kinds: [],
    log: [],
    pages: [],
    pending: 4,
    recent: [],
    server: true,
    sources: 2,
  }),
  // One more than the line shows.
  wikiChanges: (asked) =>
    asked?.state === "pending"
      ? [REASON, WORD, SHORT, "Holidays"].map(proposal)
      : [],
  wikiSources: () => [REASON, WORD].map(source),
};
const fakeCall = async <M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> => {
  const answer: Answers[M] = answers[method];
  return answer
    ? await Promise.resolve(answer(params!))
    : await new Promise<never>(vi.fn<() => void>());
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));
let state: State;
const { getState: baseline } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  getState: (): State => state ?? baseline(),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { setServed } = await import("../src/renderer/src/served");

const read = (path: string): Buffer =>
  readFileSync(new URL(`../${path}`, import.meta.url));
// The font the app writes with, in the place of the machine's own: how much room a word takes is the same everywhere.
const LETTERS = {
  latin: "U+0000-00FF, U+0131",
  "latin-ext": "U+0100-0130, U+0132-02BA",
};
const fonts = Object.entries(LETTERS)
  .map(([set, range]) => {
    const file = read(
      `node_modules/@fontsource-variable/inter/files/inter-${set}-opsz-normal.woff2`
    );
    return `@font-face { font-family: "Inter Variable"; font-weight: 100 900; unicode-range: ${range};
      src: url(data:font/woff2;base64,${file.toString("base64")}) }`;
  })
  .join("\n");
const css = [
  "styles",
  "skins",
  "desktop",
  "rail",
  "docs",
  "completo",
  "postgres-agents",
]
  .map((name) => read(`src/renderer/src/${name}.css`).toString("utf-8"))
  .join("\n");

// Playwright's own Chromium, or the Chrome that a CI runner has. With neither, there is nothing to measure.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });

afterAll(async () => {
  await closeBrowser(browser);
});

// The wiki as its owner sees it, where files are read too: all that the line may have is there.
const drawn = async (lang: Lang): Promise<string> => {
  setLang(lang);
  setServed({});
  const now = baseline();
  state = {
    ...now,
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
    ready: true,
    settings: { ...now.settings, language: lang },
    view: { kind: "wiki" },
    you: "ana",
  };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<WikiView />);
  });
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
  });
  return innerHTML;
};

interface Chip {
  /** How far it is from each side of the line, or of the screen. Less than nothing is past it. */
  after: number;
  before: number;
  /** Its words don't all fit, and an ellipsis says so. */
  cut: boolean;
  /** The dot, or what turns while a file is read. */
  mark: { height: number; width: number } | undefined;
  /** Its words pass its own edge. */
  spills: boolean;
  text: string;
  /** How wide its words are drawn. */
  width: number;
}
const chipsAt = async (lang: Lang, screen: number): Promise<Chip[]> => {
  const main = await drawn(lang);
  const phone = screen < 700;
  const view = await browser!.newPage({
    hasTouch: phone,
    isMobile: phone,
    viewport: { height: 800, width: screen },
  });
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${fonts}${css} * { animation: none !important }</style>
    <div id="root"><div class="app"><button class="mobile-nav">Menu</button><aside class="sidebar"></aside>
    <main class="main">${main}</main></div></div></html>`);
  await view.evaluate(async () => {
    await Promise.all(
      [...document.fonts].map(async (font) => await font.load())
    );
  });
  const chips = await view.locator(".wk-watch").evaluate((line, edge) => {
    const along = line.getBoundingClientRect();
    return [...line.querySelectorAll("button")].map((chip): Chip => {
      const box = chip.getBoundingClientRect();
      const mark = chip.querySelector("i, .wk-spin")?.getBoundingClientRect();
      const words = chip.querySelector("span:not(.wk-spin)") ?? chip;
      return {
        after: Math.min(along.right, edge) - box.right,
        before: box.left - Math.max(along.left, 0),
        cut:
          words.scrollWidth > words.clientWidth &&
          getComputedStyle(words).textOverflow === "ellipsis",
        mark: mark && { height: mark.height, width: mark.width },
        spills:
          chip.scrollWidth > chip.clientWidth ||
          words.getBoundingClientRect().right > box.right,
        text: chip.textContent,
        width: words.getBoundingClientRect().width,
      };
    });
  }, screen);
  await view.close();
  return chips;
};

const reading = (title: string): string => L("ui.wiki.readingTitle", { title });
const care = (): string =>
  L("ui.wiki.findingsThingsToLookAfter", { findings: 12 });
const DOT = { height: 6, width: 6 };
const TURNING = { height: 9, width: 9 };
const SCREENS = [320, 360, 1280] as const;

describe.skipIf(!browser)("what waits at the top of the wiki", () => {
  it.each(
    LANGS.flatMap((lang) => SCREENS.map((screen) => [lang, screen] as const))
  )(
    "ends inside its line, with an ellipsis where the reason has more: in %s at %i",
    async (lang, screen) => {
      const chips = await chipsAt(lang, screen);
      expect(
        chips.map(({ cut, mark, text }) => ({ cut, mark, text }))
      ).toStrictEqual([
        { cut: true, mark: DOT, text: REASON },
        { cut: true, mark: DOT, text: WORD },
        { cut: false, mark: DOT, text: SHORT },
        { cut: false, mark: undefined, text: "+1" },
        { cut: true, mark: TURNING, text: reading(REASON) },
        { cut: true, mark: TURNING, text: reading(WORD) },
        { cut: false, mark: DOT, text: care() },
      ]);
      expect(
        chips.filter(
          ({ after, before, spills }) => after < -0.5 || before < -0.5 || spills
        )
      ).toStrictEqual([]);
    }
  );

  it.each(LANGS)(
    "has up to 300px for a reason where there is room, in %s",
    async (lang) => {
      const chips = await chipsAt(lang, 1280);
      expect(
        chips.filter(({ cut }) => cut).map(({ width }) => width)
      ).toStrictEqual([300, 300, 300, 300]);
    }
  );
});
