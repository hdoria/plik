// What the wiki's panel has at its top is under the two buttons in its corner, which takes a browser to be placed. They
// were over "Approve all": on a phone, a press on a third of it closed the panel.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { MAX_SERVER_DOC_BYTES } from "../src/shared/docs";
import { L, LANGS, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { WikiChange, WikiFinding, WikiSource } from "../src/shared/types";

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

// No line of a phone holds it.
const LONG = "relacionamento".repeat(6);
const FILE = `${LONG}.pdf`;
const refuse = (): never => {
  throw new Error(`${FILE}: couldn't be read.`);
};
let changes: WikiChange[] = [];
let findings: WikiFinding[] = [];
let sources: WikiSource[] = [];
let failed = false;
let unread = false;
// What the server doesn't answer, said as the app says it, and then a word that fills the line it is in.
const unanswered = (): never => {
  throw new Error(`${L("ui.rpc.notAnswered")} ${FILE}`);
};
type Answers = { [M in Method]?: (params: Params<M>) => Result<M> };
const answers: Answers = {
  wiki: () => ({
    dir: "",
    findings: 0,
    graph: { edges: [], nodes: [] },
    kinds: [],
    log: [],
    pages: [],
    pending: 0,
    recent: [],
    server: true,
    sources: 0,
  }),
  wikiApplyChange: refuse,
  wikiApplyWaiting: refuse,
  wikiChanges: (asked) =>
    unread
      ? unanswered()
      : changes.filter(({ state: at }) => at === (asked?.state ?? at)),
  wikiReview: () =>
    unread
      ? unanswered()
      : { at: 1, findings, running: false, ...(failed && { error: FILE }) },
  wikiRunReview: refuse,
  wikiSource: unanswered,
  wikiSources: () => sources,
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
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  getState: () => state,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { setServed } = await import("../src/renderer/src/served");
const actualStore = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");
const opening = actualStore.getState();

const read = (path: string): Buffer =>
  readFileSync(new URL(`../${path}`, import.meta.url));

// One font in the place of the machine's own, which the app writes with: how much room a word takes is the same everywhere.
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
  "leve",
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

let view: View;
beforeAll(async () => {
  if (!browser) {
    return;
  }
  view = await browser.newPage();
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <style>${fonts}${css} * { animation: none !important }</style>
    <div id="root"><div class="app"><button class="mobile-nav">Menu</button><aside class="sidebar"></aside>
    <main class="main"></main></div></div>`);
  await view.evaluate(async () => {
    await Promise.all(
      [...document.fonts].map(async (font) => await font.load())
    );
  });
});

afterAll(async () => {
  await browser?.close();
});

const METHODS: Method[] = [
  "wiki",
  "wikiAddFile",
  "wikiAddLink",
  "wikiAddNote",
  "wikiApplyChange",
  "wikiApplyWaiting",
  "wikiChanges",
  "wikiDismissFinding",
  "wikiRedoChange",
  "wikiRefuseChange",
  "wikiReview",
  "wikiRunReview",
  "wikiSource",
  "wikiSources",
];
const proposal = (id: string, word: string): WikiChange => ({
  at: 1,
  by: "ana",
  id,
  ops: [
    { op: "append", page: word, section: word, text: `${word}, once more.` },
  ],
  reason: word,
  source: { file: "fontes/manual", id: "s1", title: word },
  state: "pending",
});

// Each status, and none. No kind has a longer word than "conversation".
const SOURCES: Pick<WikiSource, "changes" | "kind" | "status">[] = [
  { kind: "note", status: "reading" },
  { kind: "note", status: "done" },
  { changes: 1, kind: "note", status: "done" },
  { changes: 12, kind: "note", status: "done" },
  { kind: "note", status: "failed" },
  { kind: "note" },
  { kind: "conversation", status: "reading" },
  { changes: 12, kind: "conversation", status: "done" },
];

type Tab = "pending" | "review" | "sources";
interface Shown {
  /** With pages that changed after the proposals. */
  conflict?: boolean;
  /** In Leve, which has buttons of its own. */
  leve?: boolean;
  /** With its letters twice as large, and nothing else. */
  large?: boolean;
  /** How many proposals wait. */
  many?: number;
  /** After all it was asked to do with a file was refused. */
  refused?: boolean;
  /** To someone who decides nothing in it. */
  member?: boolean;
  /** With one source open, that isn't answered. */
  source?: boolean;
  tab?: Tab;
  /** With no answer but an error to what waits, and to what its care found. */
  unread?: boolean;
  /** With the panel over the whole map. */
  wide?: boolean;
  /** What its proposals, findings and sources are about. */
  word?: string;
}
// What asks for it in each tab, and how many answers it shows.
const ASKS: Record<Tab, { on: string; said: number }> = {
  pending: { on: ".wk-pane .btn--primary", said: 3 },
  // The last review's own error is there before.
  review: { on: ".wk-pane-head .btn--primary", said: 2 },
  sources: { on: "input[type=file]", said: 1 },
};
const ask = (at: Element, tab: Tab): void => {
  for (const what of at.querySelectorAll(ASKS[tab].on)) {
    // The page itself refuses a file this large, and says its name.
    const files = [{ name: FILE, size: MAX_SERVER_DOC_BYTES + 1 }];
    Object.defineProperty(what, "files", { value: files });
    const does = tab === "sources" ? "change" : "click";
    what.dispatchEvent(new dom.Event(does, { bubbles: true }));
  }
};
const draw = async (lang: Lang, shown: Shown): Promise<string> => {
  const { many = 4, tab = "pending", wide = false, word = "Holidays" } = shown;
  failed = shown.refused ?? false;
  unread = shown.unread ?? false;
  setLang(lang);
  setServed({ postgres: { methods: METHODS, timeZone: "UTC" } });
  // Who can ask for a change to be made again, on the newer page.
  setAgentAccess({ manage: true, service: "available" });
  changes = Array.from({ length: many }, (_, id) => ({
    ...proposal(`w${id}`, word),
    state: (shown.conflict ?? false) ? "conflict" : "pending",
  }));
  findings = [
    {
      at: 1,
      id: "f1",
      kind: "missing",
      name: word,
      pages: [word],
      text: `**${word}** is [[${word}]]`,
    },
  ];
  sources = SOURCES.map((source, id) => ({
    addedAt: 1,
    addedBy: "ana",
    file: "fontes/manual",
    id: `s${id}`,
    origin: {},
    title: word,
    ...source,
  }));
  state = {
    ...opening,
    people: [
      {
        about: "",
        id: "ana",
        name: "Ana",
        role: (shown.member ?? false) ? "member" : "owner",
      },
    ],
    ready: true,
    settings: { ...opening.settings, language: lang },
    view:
      (shown.source ?? false)
        ? { kind: "wiki", source: "fontes/manual" }
        : { kind: "wiki", tab },
    you: "ana",
  };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<WikiView />);
  });
  if (wide) {
    await act(async () => {
      at.querySelector(".wk-panel__btn")!.dispatchEvent(
        new dom.Event("click", { bubbles: true })
      );
    });
  }
  if (failed) {
    await act(async () => {
      ask(at, tab);
    });
  }
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
  });
  return innerHTML;
};
// The same at every width: only the browser lays it out.
const drawings = new Map<string, Promise<string>>();
const drawn = async (lang: Lang, shown: Shown): Promise<string> => {
  const key = JSON.stringify([lang, shown]);
  const drawing = drawings.get(key) ?? draw(lang, shown);
  drawings.set(key, drawing);
  return await drawing;
};

interface Box {
  bottom: number;
  left: number;
  right: number;
  top: number;
}
interface Source {
  badge: Box;
  /** What is under the title, line by line: its kind and its date. */
  kind: Box[];
  row: Box;
  status: Box | undefined;
  /** The words of its status, line by line, and what turns beside them. */
  state: Box[];
  title: Box;
  /** How wide the longest word of its kind and date is. */
  word: number;
}
interface Panel {
  /** Words of the pane that go on in a second line. */
  broken: string[];
  /** The two in the corner. */
  buttons: Box[];
  /** What the head does: "Approve all", or a new review. And whether it holds its own words. */
  action: (Box & { holds: boolean }) | undefined;
  /** The buttons of its cards, and whether each holds its own words. */
  choices: { holds: boolean; words: string }[];
  corner: Box;
  errors: string[];
  icon: Box;
  /** The title and the words under it, line by line. */
  lines: Box[];
  /** What passes the pane's edge, or is cut in its card. */
  lost: string[];
  /** The place of the title and of the words under it. */
  said: Box;
  sources: Source[];
}
// Where each is in the panel. The browser runs it.
const measured = (panel: Element): Panel => {
  const from = panel.getBoundingClientRect();
  const placed = ({ bottom, left, right, top }: DOMRect): Box => ({
    bottom: bottom - from.top,
    left: left - from.left,
    right: right - from.left,
    top: top - from.top,
  });
  const box = (of: Element): Box => placed(of.getBoundingClientRect());
  const one = (what: string): Element => {
    const found = panel.querySelector(what);
    if (!found) {
      throw new Error(`nothing to see as ${what}`);
    }
    return found;
  };
  const action = panel.querySelector(".wk-pane-head__actions .btn");
  const said = one(".wk-pane-head > :nth-child(2)");
  const pane = one(".wk-pane");
  // As far from the right side as the icon is from the left one.
  const edge = box(pane).right - box(one(".wk-pane-head__icon")).left;
  const texts = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  const broken: string[] = [];
  while (texts.nextNode()) {
    const { currentNode: text } = texts;
    for (const { 0: word, index } of (text.textContent ?? "").matchAll(
      /[\p{L}\p{N}]+/gu
    )) {
      const letters = document.createRange();
      letters.setStart(text, index);
      letters.setEnd(text, index + word.length);
      // A title cut with an ellipsis has more than one box, all on its line.
      const [first, ...rest] = letters.getClientRects();
      if (rest.some(({ top }) => top > first!.top + first!.height / 2)) {
        broken.push(word);
      }
    }
  }
  const cards = ".wiki-change, .wk-finding, .wk-source, .wk-add__tile";
  // The buttons that hold their own words.
  const whole = new Set(
    [...panel.querySelectorAll(".btn")].filter(
      ({ clientHeight, clientWidth, scrollHeight, scrollWidth }) =>
        scrollHeight <= clientHeight + 1 && scrollWidth <= clientWidth + 1
    )
  );
  const written = (words: Element): Box[] => {
    const range = document.createRange();
    range.selectNodeContents(words);
    return [...range.getClientRects()].map(placed);
  };
  return {
    action: action ? { ...box(action), holds: whole.has(action) } : undefined,
    broken,
    buttons: [...panel.querySelectorAll(".wk-panel__btn")].map(box),
    choices: [
      ...pane.querySelectorAll(".wk-finding .btn, .wiki-change .btn"),
    ].map((button) => ({
      holds: whole.has(button),
      words: button.textContent ?? "",
    })),
    corner: box(one(".wk-panel__tools")),
    errors: [...pane.querySelectorAll(".field__error")].map(
      (error) => error.textContent ?? ""
    ),
    icon: box(one(".wk-pane-head__icon")),
    lines: [...said.children].flatMap(written),
    lost: [...pane.querySelectorAll("*")]
      .filter(
        (thing) =>
          box(thing).right > edge + 0.5 ||
          (thing.matches(cards) && thing.scrollWidth > thing.clientWidth)
      )
      .map((thing) => `${thing.tagName} ${thing.getAttribute("class") ?? ""}`),
    said: box(said),
    sources: [...pane.querySelectorAll(".wk-source")].map((row) => {
      const [badge, main, status] = row.children;
      const [title, kind] = main!.children;
      const narrowest = document.createElement("small");
      narrowest.textContent = kind!.textContent;
      narrowest.style.cssText = "position: absolute; width: min-content";
      main!.append(narrowest);
      const word = narrowest.getBoundingClientRect().width;
      narrowest.remove();
      return {
        badge: box(badge!),
        kind: written(kind!),
        row: box(row),
        state: status
          ? [...written(status), ...[...status.children].map(box)]
          : [],
        status: status ? box(status) : undefined,
        title: box(title!),
        word,
      };
    }),
  };
};
// What a browser does to a page when only its text is at 200%.
const enlarge = (panel: Element): void => {
  const letters = [...panel.querySelectorAll<HTMLElement>("*")].map(
    (thing) => [thing, getComputedStyle(thing).fontSize] as const
  );
  for (const [thing, size] of letters) {
    thing.style.fontSize = `calc(${size} * 2)`;
  }
};
const show = async (width: number, lang: Lang, shown: Shown): Promise<void> => {
  const html = await drawn(lang, shown);
  await view.setViewportSize({ height: 700, width });
  await view.locator("main").evaluate(
    (main, inside) => {
      main.innerHTML = inside;
    },
    (shown.leve ?? false)
      ? `<div class="lv" style="--lv-font: var(--font)"><div class="lv-inside">${html}</div></div>`
      : html
  );
  if (shown.large ?? false) {
    await view.locator(".wk-panel").evaluate(enlarge);
  }
};
const panelOf = async (
  width: number,
  lang: Lang,
  shown: Shown = {}
): Promise<Panel> => {
  await show(width, lang, shown);
  return await view
    .locator(".wk-panel")
    .evaluate(measured, undefined, { timeout: 5000 });
};

interface Alone {
  corner: Box;
  /** From where it is said, line by line. */
  lines: Box[];
  role: string | null;
  width: number;
}
// All that a panel says when there is nothing to show in it. The browser runs it.
const saidAlone = (panel: Element): Alone => {
  const from = panel.getBoundingClientRect();
  const placed = ({ bottom, left, right, top }: DOMRect): Box => ({
    bottom: bottom - from.top,
    left: left - from.left,
    right: right - from.left,
    top: top - from.top,
  });
  const [said, ...more] = panel.querySelectorAll("p");
  if (!said || more.length > 0) {
    throw new Error(`${more.length} more things said`);
  }
  const words = document.createRange();
  words.selectNodeContents(said);
  return {
    corner: placed(
      panel.querySelector(".wk-panel__tools")!.getBoundingClientRect()
    ),
    lines: [...words.getClientRects()].map(placed),
    role: said.getAttribute("role"),
    width: from.width,
  };
};

const apart = (a: Box, b: Box, by = 0): boolean =>
  a.right + by <= b.left ||
  b.right + by <= a.left ||
  a.bottom + by <= b.top ||
  b.bottom + by <= a.top;
const widthOf = ({ left, right }: Box): number => right - left;
const heightOf = ({ bottom, top }: Box): number => bottom - top;
// A finger that misses one button by a little doesn't press the other.
const ROOM = 8;

// Over that many, they are approved one by one.
const MOST = 200;

const across = (widths: number[]): (readonly [number, Lang])[] =>
  widths.flatMap((width) => LANGS.map((lang) => [width, lang] as const));
const everywhere = across([320, 390, 760, 1280]);
const sizes = everywhere.flatMap(([width, lang]) =>
  [4, MOST].flatMap((many) =>
    [false, true].map((wide) => [width, lang, many, wide] as const)
  )
);
// It is the panel's width that counts, and not the window's: at 800 the sidebar leaves the panel less than at 760, where
// there is none.
const narrow = across([320, 390, 800]);
const roomy = across([760, 1280]);
// The title's line is the longest just before it takes a second one, which each language does at a width of its own.
const phones = across(Array.from({ length: 11 }, (_, more) => 320 + more * 2));

describe.skipIf(!browser)("the changes that wait, in the wiki's panel", () => {
  it.each(sizes)(
    "at %i, in %s, have the button to approve %i off the corner's (wide: %s)",
    async (width, lang, many, wide) => {
      const at = await panelOf(width, lang, { many, wide });
      expect(at.action).toBeDefined();
      // On one line.
      expect(heightOf(at.action!)).toBeCloseTo(28, 0);
      expect(apart(at.action!, at.corner, ROOM)).toBeTruthy();
      expect(at.lines.filter((line) => !apart(line, at.corner))).toStrictEqual(
        []
      );
      expect(at.lost).toStrictEqual([]);
    }
  );

  it.each(narrow)(
    "at %i, in %s, have as much room for the words above them as with no button",
    async (width, lang) => {
      const alone = await panelOf(width, lang, { many: 1 });
      const at = await panelOf(width, lang);
      expect(alone.action).toBeUndefined();
      expect(widthOf(at.said)).toBeCloseTo(widthOf(alone.said), 0);
      // The button goes under them, and they stay beside their icon.
      expect(at.action!.top).toBeGreaterThanOrEqual(at.said.bottom);
      expect(at.said.top).toBe(at.icon.top);
    }
  );

  it.each(phones)(
    "at %i, in %s, have the title off the corner's",
    async (width, lang) => {
      const { corner, lines } = await panelOf(width, lang, { many: 1 });
      expect(lines.filter((line) => !apart(line, corner))).toStrictEqual([]);
    }
  );

  it.each(roomy)(
    "at %i, in %s, have the button on the title's line",
    async (width, lang) => {
      const beside = await panelOf(width, lang);
      const wide = await panelOf(width, lang, { wide: true });
      for (const at of [beside, wide]) {
        expect(at.action!.top).toBe(at.said.top);
        expect(widthOf(at.said)).toBeGreaterThan(widthOf(at.action!));
      }
    }
  );
});

describe.skipIf(!browser)("the panes of the wiki", () => {
  it.each(roomy)(
    "at %i, in %s, have what the care of it does on the title's line",
    async (width, lang) => {
      const at = await panelOf(width, lang, { tab: "review" });
      expect(at.action!.top).toBe(at.said.top);
    }
  );

  const tabs: Tab[] = ["pending", "review", "sources"];
  const panes = everywhere.flatMap(([width, lang]) =>
    tabs.map((tab) => [width, lang, tab] as const)
  );

  const inPortuguese = panes.filter((pane) => pane[1] === "pt");

  // The list of sources, with each title on one line, cuts it.
  it.each(inPortuguese)(
    "at %i, in %s, break a word that no line holds, in %s",
    async (width, lang, tab) => {
      const at = await panelOf(width, lang, { tab, word: LONG });
      expect(at.lost).toStrictEqual([]);
    }
  );

  it.each(inPortuguese)(
    "at %i, in %s, break the name of a file that was refused, in %s",
    async (width, lang, tab) => {
      const at = await panelOf(width, lang, { many: 2, refused: true, tab });
      expect(at.errors).toHaveLength(ASKS[tab].said);
      expect(at.errors.filter((said) => !said.includes(FILE))).toStrictEqual(
        []
      );
      expect(at.lost).toStrictEqual([]);
    }
  );

  it.each([320, 390])(
    "at %i, break it also when the care of it couldn't be read",
    async (width) => {
      await show(width, "pt", { tab: "review", unread: true });
      const panel = view.locator(".wk-panel");
      await expect(
        panel.locator(".field__error").textContent()
      ).resolves.toContain(FILE);
      const past = await panel.evaluate(
        ({ clientWidth, scrollWidth }) => scrollWidth - clientWidth
      );
      expect(past).toBe(0);
    }
  );

  // With nothing else to show, that is all there is in the panel.
  const nothing: [string, Shown][] = [
    ["what waits couldn't be read", { unread: true }],
    ["the care of it couldn't be read", { tab: "review", unread: true }],
    ["a source couldn't be read", { source: true }],
    ["only an admin decides", { member: true }],
  ];
  const alone = across([320, 390, 1280]).flatMap(([width, lang]) =>
    nothing.map(([why, shown]) => [width, lang, why, shown] as const)
  );

  it.each(alone)(
    "at %i, in %s, say that %s off the corner's buttons, and off the edges",
    async (width, lang, _why, shown) => {
      await show(width, lang, shown);
      const at = await view
        .locator(".wk-panel")
        .evaluate(saidAlone, undefined, { timeout: 5000 });
      expect(at.lines.length).toBeGreaterThan(0);
      expect(at.lines.filter((line) => !apart(line, at.corner))).toStrictEqual(
        []
      );
      // What the other panes have at their sides, and over them.
      const past = at.lines.filter(
        ({ left, right, top }) => left < 32 || right > at.width - 32 || top < 30
      );
      expect(past).toStrictEqual([]);
      expect(at.role).toBe((shown.member ?? false) ? null : "alert");
    }
  );

  it.each(panes)(
    "at %i, in %s, keep each word that has room on one line, in %s",
    async (width, lang, tab) => {
      const at = await panelOf(width, lang, { tab });
      expect(at.broken).toStrictEqual([]);
    }
  );

  it.each(panes.filter((pane) => pane[2] !== "pending"))(
    "at %i, in %s, keep their head off the corner's buttons, in %s",
    async (width, lang, tab) => {
      const at = await panelOf(width, lang, { tab });
      const under = [...at.lines, ...(at.action ? [at.action] : [])].filter(
        (thing) => !apart(thing, at.corner)
      );
      expect(at.action === undefined).toBe(tab === "sources");
      expect(under).toStrictEqual([]);
      expect(at.lost).toStrictEqual([]);
      expect(at.said.top).toBe(at.icon.top);
    }
  );

  // A button that says how many wait is the widest there is in a head.
  const heads: [Tab, number][] = [
    ["pending", 1],
    ["pending", 4],
    ["pending", MOST],
    ["review", 1],
    ["sources", 1],
  ];
  const large = across([320, 360, 390]).flatMap(([width, lang]) =>
    heads.map(([tab, many]) => [width, lang, tab, many] as const)
  );

  it.each(large)(
    "at %i, in %s, with letters twice as large, keep their title off the corner's buttons, in %s (%i)",
    async (width, lang, tab, many) => {
      const at = await panelOf(width, lang, { large: true, many, tab });
      // The title is in 20 pixels, and now in 40.
      expect(heightOf(at.lines[0]!)).toBeGreaterThan(40);
      const under = [...at.lines, ...(at.action ? [at.action] : [])].filter(
        (thing) => !apart(thing, at.corner)
      );
      expect(under).toStrictEqual([]);
    }
  );

  const pressed = across([320, 360, 390]).flatMap(([width, lang]) =>
    (["pending", "review"] as const).flatMap((tab) =>
      [false, true].map((leve) => [width, lang, tab, leve] as const)
    )
  );

  it.each(pressed)(
    "at %i, in %s, with letters twice as large, hold the button of their head, in %s (in Leve: %s)",
    async (width, lang, tab, leve) => {
      const at = await panelOf(width, lang, {
        large: true,
        leve,
        many: MOST,
        tab,
      });
      expect(at.action?.holds).toBeTruthy();
      expect(at.action!.left).toBeGreaterThanOrEqual(at.icon.left);
      expect(
        at.lost.filter((thing) => /btn--primary/u.test(thing))
      ).toStrictEqual([]);
    }
  );

  // A finding to write a page for, and a change to make again: at rest, no card has a longer button.
  const cards = across([320, 360, 390]).flatMap(([width, lang]) =>
    (["pending", "review"] as const).flatMap((tab) =>
      [false, true].map((leve) => [width, lang, tab, leve] as const)
    )
  );

  it.each(cards)(
    "at %i, in %s, with letters twice as large, hold the buttons of a card, in %s (in Leve: %s)",
    async (width, lang, tab, leve) => {
      const at = await panelOf(width, lang, {
        conflict: true,
        large: true,
        leve,
        many: 1,
        tab,
      });
      expect(at.choices).toHaveLength(2);
      expect(at.choices.filter(({ holds }) => !holds)).toStrictEqual([]);
      const cut = at.lost.filter((thing) =>
        /wk-finding|wiki-change/u.test(thing)
      );
      expect(cut).toStrictEqual([]);
    }
  );

  const corners = [320, 390, 760, 1280].flatMap((width) =>
    [false, true].map((larger) => [width, larger] as const)
  );

  it.each(corners)(
    "at %i, have two buttons in their corner that a finger can press (large letters: %s)",
    async (width, larger) => {
      const { buttons } = await panelOf(width, "pt", { large: larger });
      expect(buttons.map(widthOf)).toStrictEqual([30, 30]);
    }
  );
});

// The least a status leaves of a title beside it.
const TITLE = 52;
// What a row has at its two sides, and between what is in it.
const SIDE = 14;
const GAP = 12;
// What a status has beside its words.
const EDGE = 9;
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;
const within = (a: Box, b: Box, by = 0): boolean =>
  a.left >= b.left + by - 0.5 && a.right <= b.right - by + 0.5;
const goesUnder = ({ row, status, title, word }: Source): boolean =>
  status !== undefined &&
  row.right - SIDE - widthOf(status) - GAP - title.left < Math.max(TITLE, word);

describe.skipIf(!browser)("the wiki's list of sources", () => {
  const lists = across([320, 344, 360, 375, 390, 760, 1280]).flatMap(
    ([width, lang]) =>
      ["Holidays", LONG].map((word) => [width, lang, word] as const)
  );

  it.each(lists)(
    "at %i, in %s, have no status over the title, the kind or the date of %s",
    async (width, lang, word) => {
      const at = await panelOf(width, lang, { tab: "sources", word });
      expect(at.sources).toHaveLength(SOURCES.length);
      const covered = at.sources.filter(({ kind, status, title }) =>
        [title, ...kind].some(
          (words) => status !== undefined && !apart(words, status, 4)
        )
      );
      expect(covered).toStrictEqual([]);
      const cut = at.sources.filter(({ title }) => widthOf(title) < TITLE);
      expect(cut).toStrictEqual([]);
    }
  );

  it.each(lists)(
    "at %i, in %s, have a status under the title only where there is no room beside %s",
    async (width, lang, word) => {
      const at = await panelOf(width, lang, { tab: "sources", word });
      const astray = at.sources.filter((source) => {
        const { badge, row, status, title } = source;
        const end = row.right - SIDE;
        const under = goesUnder(source);
        // Under it, its words begin where the title does.
        const from = under ? title.left - EDGE : end - widthOf(status ?? title);
        return !(
          near(badge.left, row.left + SIDE) &&
          near(title.left, badge.right + GAP) &&
          near((status ?? title).left, from) &&
          near(title.right, status && !under ? status.left - GAP : end)
        );
      });
      expect(astray).toStrictEqual([]);
    }
  );

  it.each(across([320, 360, 390]))(
    "at %i, in %s, with letters twice as large, have every status whole inside its row",
    async (width, lang) => {
      const at = await panelOf(width, lang, { large: true, tab: "sources" });
      expect(at.sources).toHaveLength(SOURCES.length);
      const cut = at.sources.filter(
        ({ row, state: words, status }) =>
          status !== undefined &&
          !(
            within(status, row, SIDE) &&
            words.every((line) => within(line, status))
          )
      );
      expect(cut).toStrictEqual([]);
      // What turns while it is read keeps its shape beside words that take a second line.
      const turning = at.sources[0]!.state.at(-1)!;
      expect(widthOf(turning)).toBe(heightOf(turning));
    }
  );

  it.each(LANGS)(
    "at 320, in %s, have only the status of the one saved beside its title",
    async (lang) => {
      const { sources: rows } = await panelOf(320, lang, { tab: "sources" });
      // The one being read, the one saved, and those that became changes.
      expect(rows.slice(0, 4).map(goesUnder)).toStrictEqual([
        true,
        false,
        true,
        true,
      ]);
    }
  );

  it.each(across([760, 1280]))(
    "at %i, in %s, have every status beside the title",
    async (width, lang) => {
      const at = await panelOf(width, lang, { tab: "sources" });
      expect(at.sources.filter(goesUnder)).toStrictEqual([]);
    }
  );
});
