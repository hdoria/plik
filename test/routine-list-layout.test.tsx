// The routines that are on, in the list, need a browser to be placed. On a phone, the name shared one line with the
// time and with buttons nobody saw, and was left with no room, and "Nothing new." with three letters.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import { noNewsPhrase } from "../src/shared/routine-news";
import type { Conversation, Message, Routine } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
class Watcher {
  disconnect = vi.fn<() => void>();
  observe = vi.fn<() => void>();
}
Object.assign(globalThis, {
  Element: dom.Element,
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
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { RoutinesPage } =
  await import("../src/renderer/src/components/Routines");
const { getState } = await import("../src/renderer/src/store");

const HOUR = 3_600_000;
const CHANNEL: Conversation = {
  id: "c1",
  kind: "channel",
  members: ["a1"],
  name: "calls",
};
const agent = toAgent(
  {
    createdAt: 1,
    handle: "harbour",
    id: "a1",
    instructions: "",
    name: "Harbour and warehouse keeper",
    updatedAt: 1,
    wiki: "none",
  },
  false
);
const routine = (id: string, name: string): Routine => ({
  agentId: "a1",
  conversationId: "c1",
  createdAt: 1,
  enabled: true,
  id,
  name,
  nextAt: Date.now() + HOUR,
  prompt: "Say which calls opened",
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
});
const SHORT = "Calls";
const LONG = "Calls that opened overnight at the northern warehouse";
const NEVER = "Late deliveries of the week, by warehouse and by driver";
const ROUTINES: Routine[] = [
  routine("quiet", LONG),
  routine("short", SHORT),
  routine("new", NEVER),
  routine("live", "Closing the month"),
  {
    ...routine("watch", "Watching orders"),
    trigger: { kind: "quiet", minutes: 15 },
  },
];
const askOf = (id: string): Message => ({
  at: Date.now() - HOUR,
  author: { id, kind: "routine" },
  conversationId: "c1",
  id: `run-${id}`,
  ...(id === "live" ? {} : { noNews: true }),
  text: "Say which calls opened",
});

const read = (path: string): Buffer =>
  readFileSync(new URL(`../${path}`, import.meta.url));
// One font in the place of the machine's own: how much room a word takes is the same everywhere.
const fonts = Object.entries({
  latin: "U+0000-00FF, U+0131",
  "latin-ext": "U+0100-0130, U+0132-02BA",
})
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

vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });
let view: View;

// The page's list, with a run of two of its routines that found nothing new.
const draw = async (lang: Lang): Promise<string> => {
  setLang(lang);
  // A local installation also lists routines that watch for events.
  const now = getState();
  state = {
    ...now,
    agents: [agent],
    conversations: [CHANNEL],
    messages: {
      c1: [
        askOf("quiet"),
        askOf("short"),
        askOf("live"),
        {
          at: Date.now(),
          author: { kind: "agent", id: "a1" },
          conversationId: "c1",
          id: "reply",
          run: { status: "working", steps: [] },
          text: "",
          threadId: "run-live",
        },
      ],
    },
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
    ready: true,
    routines: ROUTINES,
    settings: { ...now.settings, language: lang },
    you: "ana",
  };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<RoutinesPage />);
  });
  await act(async () => {
    at.querySelectorAll(".rt-bar__views [role=radio]")[1]!.dispatchEvent(
      new dom.Event("click", { bubbles: true })
    );
  });
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
  });
  return innerHTML;
};
const open = async (width: number, lang: Lang): Promise<void> => {
  const drawn = await draw(lang);
  await view.setViewportSize({ height: 640, width });
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <style>${fonts}${css} * { animation: none !important; transition: none !important }</style>
    <div id="root"><div class="app"><button class="mobile-nav">Menu</button><aside class="sidebar"></aside>
    <main class="main">${drawn}</main></div></div>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
};

interface Part {
  bottom: number;
  cut: boolean;
  left: number;
  right: number;
  text: string;
  top: number;
  width: number;
}
type Row = Record<"acts" | "last" | "name" | "next" | "sub", Part>;
const rowsOf = async (): Promise<Row[]> =>
  await view.locator(".rt-row").evaluateAll((all) =>
    all.map((row) => {
      const part = (what: string): Part => {
        const thing = row.querySelector(`.rt-row__${what}`)!;
        const box = thing.getBoundingClientRect();
        return {
          bottom: box.bottom,
          cut: thing.scrollWidth > thing.clientWidth,
          left: box.left,
          right: box.right,
          text: thing.textContent.trim(),
          top: box.top,
          width: box.width,
        };
      };
      return {
        acts: part("acts"),
        last: part("last"),
        name: part("name"),
        next: part("next"),
        sub: part("sub"),
      };
    })
  );
const over = (a: Part, b: Part): boolean =>
  a.left < b.right - 0.5 &&
  b.left < a.right - 0.5 &&
  a.top < b.bottom - 0.5 &&
  b.top < a.bottom - 0.5;

const LANGS = ["en", "pt", "tr"] as const;
const each = (widths: number[]): [number, Lang][] =>
  widths.flatMap((width) => LANGS.map((lang): [number, Lang] => [width, lang]));

describe.skipIf(!existsSync(chromium.executablePath()))(
  "the routines that are on, in the list",
  () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch();
      view = await browser.newPage({ hasTouch: true });
    });

    afterAll(async () => {
      await closeBrowser(browser);
    });

    it.each(each([320, 360, 390, 760]))(
      "at %i, in %s, show their name and that they found nothing new",
      async (width, lang) => {
        await open(width, lang);
        const rows = await rowsOf();
        expect(rows.map(({ name }) => name.text)).toStrictEqual(
          expect.arrayContaining(ROUTINES.map(({ name }) => name))
        );
        expect(rows.map(({ last }) => last.text)).toStrictEqual(
          expect.arrayContaining([
            L("ui.routines.runningNow2"),
            L("ui.routines.hasntRunYet"),
          ])
        );
        await expect(
          view.locator(".rt-row__next.is-watch").textContent()
        ).resolves.toBe(L("ui.routines.watching"));
        expect(
          rows.filter(({ name }) => name.width < (width >= 360 ? 110 : 100))
        ).toStrictEqual([]);
        // On a touch screen the controls must be usable before the first tap.
        const usable = await view
          .locator(".rt-row__acts")
          .evaluateAll((groups) =>
            groups.map((group) => {
              const style = getComputedStyle(group);
              const buttons = [...group.querySelectorAll("button")];
              return (
                style.opacity === "1" &&
                style.pointerEvents !== "none" &&
                buttons.length === 2 &&
                buttons.every(
                  (button) =>
                    button.clientWidth > 0 &&
                    button.scrollWidth <= button.clientWidth &&
                    button.getBoundingClientRect().right <=
                      group.getBoundingClientRect().right + 0.5
                )
              );
            })
          );
        expect(usable.filter(Boolean)).toHaveLength(ROUTINES.length);
        // How it went, and when it goes next, are whole.
        expect(
          rows.filter(({ last, next }) => last.cut || next.cut)
        ).toStrictEqual([]);
        // Run now and the switch leave the name its room, and end where the time does.
        expect(
          rows.filter(({ acts, next }) => Math.abs(acts.right - next.right) > 1)
        ).toStrictEqual([]);
        const parts = rows.map((row) => Object.values(row));
        expect(parts.flat().filter(({ right }) => right > width)).toStrictEqual(
          []
        );
        expect(
          parts.flatMap((all) =>
            all.flatMap((a, i) =>
              all.slice(i + 1).flatMap((b) => (over(a, b) ? [[a, b]] : []))
            )
          )
        ).toStrictEqual([]);
        expect(
          rows.filter(({ last }) => last.text === noNewsPhrase())
        ).toHaveLength(2);
      }
    );

    // Wider than a phone, as it was.
    it.each(LANGS)("at 761, in %s, are one line each", async (lang) => {
      await open(761, lang);
      for (const { acts, last, name, next, sub } of await rowsOf()) {
        const middles = [acts, last, name, next, sub].map(
          ({ bottom, top }) => (bottom + top) / 2
        );
        expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2);
      }
    });
  }
);
