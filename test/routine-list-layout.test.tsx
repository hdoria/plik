// The routines that are on, in the list, need a browser to be placed. On a phone, the name shared one line with the
// time and with buttons nobody saw, and was left with no room, and "Nothing new." with three letters. One that failed or
// waits for someone kept about four letters of its name beside what happened.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { State } from "../src/renderer/src/store";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import { noNewsPhrase } from "../src/shared/routine-news";
import type {
  Conversation,
  Message,
  Routine,
  RunStatus,
} from "../src/shared/types";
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

interface Shown {
  messages: Message[];
  // The one that needs you to open, by its name: the first is open by itself.
  opened?: string;
  routines: Routine[];
}
const COMING_UP: Shown = {
  messages: [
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
  routines: ROUTINES,
};

// The ones that need you, in their order. At noon, whatever the time here: some failed yesterday and not a day ago.
const NOON = new Date(2027, 0, 6, 12).getTime();
const ONE_WORD = "Warehousereconciliationreportoftheeveningshift";
// What a service said, with a part that has no place to break.
const CODE = `request_${"0f3a9c71".repeat(8)}`;
interface Need {
  clock?: string;
  error?: string;
  hoursAgo: number;
  name: string;
  status: RunStatus;
}
const NEEDS: Need[] = [
  { hoursAgo: 1, name: SHORT, status: "waiting_input" },
  { hoursAgo: 2, name: LONG, status: "waiting_approval" },
  { clock: "11:00", hoursAgo: 1, name: "Closing the month", status: "failed" },
  {
    clock: "16:00",
    error: `The service refused ${CODE}`,
    hoursAgo: 20,
    name: ONE_WORD,
    status: "failed",
  },
  { clock: "15:00", hoursAgo: 21, name: NEVER, status: "failed" },
];
const NEED_YOU: Shown = {
  messages: NEEDS.flatMap(({ error, hoursAgo, name, status }): Message[] => {
    const at = NOON - hoursAgo * HOUR;
    return [
      { ...askOf(name), at, noNews: undefined },
      {
        at,
        author: { id: "a1", kind: "agent" },
        conversationId: "c1",
        id: `reply-${name}`,
        run: { ...(error === undefined ? {} : { error }), status, steps: [] },
        text: "",
        threadId: `run-${name}`,
      },
    ];
  }),
  // The last one watches: it has no time of its own.
  routines: NEEDS.map(({ name }) => ({
    ...routine(name, name),
    ...(name === NEVER ? { trigger: { kind: "quiet", minutes: 15 } } : {}),
  })),
};
const whatHappened = ({ clock, hoursAgo, status }: Need): string => {
  if (status === "waiting_input") {
    return L("ui.routinesView.waitingForYourAnswer");
  }
  if (status === "waiting_approval") {
    return L("ui.routinesView.waitingForYourApproval");
  }
  return hoursAgo > 12
    ? L("ui.routinesView.failedYesterdayAtClock", { clock })
    : L("ui.routinesView.failedAtClock", { clock });
};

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

// The page's list.
const draw = async (
  lang: Lang,
  { messages, opened, routines }: Shown
): Promise<string> => {
  setLang(lang);
  // A local installation also lists routines that watch for events.
  const now = getState();
  state = {
    ...now,
    agents: [agent],
    conversations: [CHANNEL],
    messages: { c1: messages },
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
    ready: true,
    routines,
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
  if (opened !== undefined) {
    await act(async () => {
      [...at.querySelectorAll(".rt-need__head")]
        .find((head) => head.textContent.includes(opened))!
        .dispatchEvent(new dom.Event("click", { bubbles: true }));
    });
  }
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
  });
  return innerHTML;
};
const open = async (
  width: number,
  lang: Lang,
  shown = COMING_UP
): Promise<void> => {
  const drawn = await draw(lang, shown);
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
// What each one that needs you shows: its name, when it runs, what happened and, in the open one, why and the buttons.
const needsOf = async (): Promise<{ edge: number; parts: Part[] }[]> =>
  await view.locator(".rt-need").evaluateAll((all) =>
    all.map((need) => ({
      edge: need.querySelector(".rt-need__head")!.getBoundingClientRect().right,
      parts: [
        ...need.querySelectorAll(
          ".rt-row__name, .rt-row__sub, .rt-need__what, .rt-need__body p, .rt-need__acts button"
        ),
      ].map((thing) => {
        const box = thing.getBoundingClientRect();
        return {
          bottom: box.bottom,
          cut:
            thing.scrollWidth > thing.clientWidth ||
            thing.scrollHeight > thing.clientHeight + 1,
          left: box.left,
          right: box.right,
          text: thing.textContent.trim(),
          top: box.top,
          width: box.width,
        };
      }),
    }))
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

    describe("the ones that need you", () => {
      beforeEach(() => {
        vi.setSystemTime(NOON);
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it.each(
        each([320, 360, 390, 760]).flatMap(([width, lang]) =>
          [SHORT, LONG, ONE_WORD].map((opened): [number, Lang, string] => [
            width,
            lang,
            opened,
          ])
        )
      )(
        "at %i, in %s, show their name and what happened, with %s open",
        async (width, lang, opened) => {
          // The first is open by itself, and a click would close it.
          await open(
            width,
            lang,
            opened === SHORT ? NEED_YOU : { ...NEED_YOU, opened }
          );
          const needs = await needsOf();
          expect(
            needs.map(({ parts: [name, , what] }) => [name!.text, what!.text])
          ).toStrictEqual(NEEDS.map((need) => [need.name, whatHappened(need)]));
          // Only when it runs may end with an ellipsis: the name is whole, and so is the rest.
          expect(
            needs.flatMap(({ parts }) =>
              parts.filter(({ cut }, i) => cut && i !== 1)
            )
          ).toStrictEqual([]);
          expect(
            needs.filter(({ parts: [name] }) => name!.width < 110)
          ).toStrictEqual([]);
          // What happened is under the name, where the name begins.
          expect(
            needs.filter(({ parts: [name, sub, what] }) =>
              [sub!, what!].some(
                ({ left, top }) =>
                  Math.abs(left - name!.left) > 0.5 || top < name!.bottom - 0.5
              )
            )
          ).toStrictEqual([]);
          expect(
            needs.flatMap(({ edge, parts }) =>
              parts.filter(({ right }) => right > edge + 0.5)
            )
          ).toStrictEqual([]);
          expect(
            needs.flatMap(({ parts }) =>
              parts.flatMap((a, i) =>
                parts.slice(i + 1).flatMap((b) => (over(a, b) ? [[a, b]] : []))
              )
            )
          ).toStrictEqual([]);
          // On most phones its buttons are one line.
          const lines = needs.flatMap(({ parts }) =>
            parts.slice(4).map(({ top }) => top)
          );
          expect(width < 390 ? 1 : new Set(lines).size).toBe(1);
          // The open one says why, and has its buttons: one that failed can also run now.
          expect(needs.map(({ parts }) => parts.length - 3)).toStrictEqual(
            NEEDS.map(({ name, status }) => {
              if (name !== opened) {
                return 0;
              }
              return status === "failed" ? 4 : 3;
            })
          );
        }
      );

      it("keep a name that is too long to two lines", async () => {
        const [first, ...rest] = NEED_YOU.routines;
        await open(320, "en", {
          ...NEED_YOU,
          routines: [{ ...first!, name: `${LONG}, ${NEVER}` }, ...rest],
        });
        const needs = await needsOf();
        const [tooLong, twoLines] = needs.map(({ parts: [name] }) => name!);
        expect([tooLong!.cut, twoLines!.cut]).toStrictEqual([true, false]);
        expect(tooLong!.bottom - tooLong!.top).toBeCloseTo(
          twoLines!.bottom - twoLines!.top,
          1
        );
      });

      // Wider than a phone, as it was: what happened ends the line.
      it.each(LANGS)("at 761, in %s, are one line each", async (lang) => {
        await open(761, lang, NEED_YOU);
        for (const { edge, parts } of await needsOf()) {
          const line = parts.slice(0, 3);
          const middles = line.map(({ bottom, top }) => (bottom + top) / 2);
          expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2);
          expect(Math.abs(line[2]!.right - edge)).toBeLessThan(0.5);
        }
      });
    });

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
