// What a routine's form asks needs a browser to be placed. On a phone the ways it repeats, the days, who it is for and the
// buttons at its end were lines that neither shrank nor wrapped, wider than the form, and it scrolled sideways.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { L, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type { Agent, Connector, Conversation } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

// Where the app's page is drawn, to be measured in the browser as it comes out.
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
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "a1",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};
const DM: Conversation = {
  id: "d1",
  kind: "dm",
  members: ["a1"],
  name: "a1",
  owner: "ana",
};

// A service with long names, to be read for what is new.
const SUPPORT: Connector = {
  auth: "oauth",
  id: "s1",
  kind: "remote",
  name: "Customer support in Linear",
  status: "connected",
  tools: [
    {
      cls: "read",
      description: "",
      enabled: true,
      highRisk: false,
      isNew: false,
      name: "list_every_open_issue_of_the_team",
    },
  ],
};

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
  if (browser) {
    view = await browser.newPage();
  }
});

afterAll(async () => {
  await closeBrowser(browser);
});

const press = async (button: Element): Promise<void> => {
  await act(async () => {
    button.dispatchEvent(new dom.Event("click", { bubbles: true }));
  });
};
const REPEATS = '.routine-when [role="radio"]';
const STARTS = '.segmented--wide [role="radio"]';
// The form of a new routine, with one of the ways it repeats picked. With no time zone, on a server without PostgreSQL,
// where something else than the clock can start it.
const draw = async (
  lang: Lang,
  picked: number,
  timeZone: string | null,
  start: number
): Promise<string> => {
  setLang(lang);
  setServed(
    timeZone === null
      ? {}
      : { postgres: { methods: ["listRoutines", "saveRoutine"], timeZone } }
  );
  setAgentAccess(
    timeZone === null ? undefined : { manage: true, service: "available" }
  );
  const now = getState();
  state = {
    ...now,
    agents: [LIA],
    connectors: [SUPPORT],
    conversations: [DM],
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
    ready: true,
    settings: { ...now.settings, language: lang },
    you: "ana",
  };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<RoutinesPage />);
  });
  await press(at.querySelector(".phead__actions .btn--primary")!);
  await press(at.querySelectorAll(REPEATS)[picked]!);
  if (start > 0) {
    await press(at.querySelectorAll(STARTS)[start]!);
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
  picked: number,
  timeZone: string | null = "UTC",
  start = 0
): Promise<void> => {
  const drawn = await draw(lang, picked, timeZone, start);
  await view.setViewportSize({ height: 860, width });
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <style>${fonts}${css} * { animation: none !important; transition: none !important }</style>
    <div id="root"><div class="app"><button class="mobile-nav">Menu</button><aside class="sidebar"></aside>
    <main class="main">${drawn}</main></div></div>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
};

interface Thing {
  // How far the middle of its text is from its own.
  aside: number;
  bottom: number;
  // What it is painted with.
  color: string;
  cut: boolean;
  height: number;
  left: number;
  right: number;
  text: string;
  top: number;
  width: number;
}
// What is seen of these, to the pixel. The browser runs it.
const measured = (all: Element[]): Thing[] =>
  all.map((thing) => {
    const box = thing.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(thing);
    const text = range.getBoundingClientRect();
    const aside = (text.left + text.right - box.left - box.right) / 2;
    return {
      aside: Math.round(Math.abs(aside)),
      bottom: Math.round(box.bottom),
      color: getComputedStyle(thing).backgroundColor,
      cut: thing.scrollWidth > thing.clientWidth,
      height: Math.round(box.height),
      left: Math.round(box.left),
      right: Math.round(box.right),
      text: thing.textContent.trim(),
      top: Math.round(box.top),
      width: Math.round(box.width),
    };
  });
const seen = async (what: string): Promise<Thing[]> =>
  await view.locator(what).evaluateAll(measured);
const rows = (things: Thing[]): number =>
  new Set(things.map(({ top }) => top)).size;
const apart = (a: Thing, b: Thing): boolean =>
  a.right <= b.left ||
  b.right <= a.left ||
  a.bottom <= b.top ||
  b.bottom <= a.top;

// The ways that can't be read or reached whole: past an edge of their block, cut, or with another over them.
const lostOf = async (): Promise<string[]> => {
  const ways = await seen(REPEATS);
  const [block] = await seen(".routine-when");
  return ways
    .filter(
      (way) =>
        way.cut ||
        way.left < block!.left ||
        way.right > block!.right ||
        ways.some((other) => other !== way && !apart(other, way))
    )
    .map(({ text }) => text);
};

const LANGS = ["en", "pt", "tr"] as const;
const PICKS = [0, 1, 2, 3] as const;
const inEach = (widths: readonly number[]): [number, Lang, number][] =>
  widths.flatMap((width) =>
    LANGS.flatMap((lang) =>
      PICKS.map((picked): [number, Lang, number] => [width, lang, picked])
    )
  );
const labels = (): string[] => [
  L("ui.routines.everyWeek"),
  L("ui.routines.monthly"),
  L("ui.routines.once"),
  L("ui.routines.onADate"),
];

describe.skipIf(!browser)("how a routine repeats, in its form", () => {
  it.each(inEach([320, 390, 560, 561, 760]))(
    "at %i, in %s, is read whole and reached by a finger, with number %i picked",
    async (width, lang, picked) => {
      await open(width, lang, picked);
      const ways = await seen(REPEATS);
      const [block] = await seen(".routine-when");
      expect(ways.map(({ text }) => text)).toStrictEqual(labels());
      await expect(lostOf()).resolves.toStrictEqual([]);
      // A finger's height, and no more: each label is on one line.
      expect(ways.map(({ height }) => height)).toStrictEqual([44, 44, 44, 44]);
      expect(Math.min(...ways.map((way) => way.width))).toBeGreaterThan(44);
      expect(ways.map(({ aside }) => aside)).toStrictEqual([0, 0, 0, 0]);
      // On one line, or two by two across the whole form: never three and one.
      expect(rows(ways)).toBe(width > 560 ? 1 : 2);
      expect(new Set(ways.map(({ left }) => left)).size).toBe(
        width > 560 ? 4 : 2
      );
      const across =
        ways[0]!.left - block!.left === block!.right - ways[3]!.right;
      expect(across).toBe(width <= 560);
      // The one picked is the only one with a color of its own.
      const others = ways.filter((_, i) => i !== picked);
      expect(new Set(others.map(({ color }) => color)).size).toBe(1);
      expect(ways[picked]!.color).not.toBe(others[0]!.color);
    }
  );

  // A browser may be set to never write smaller than this.
  it.each(inEach([320]))(
    "at %i, in %s, wraps rather than leave the form with larger letters, with number %i picked",
    async (width, lang, picked) => {
      await open(width, lang, picked);
      await view.addStyleTag({
        content: "button { font-size: 16px !important }",
      });
      await expect(lostOf()).resolves.toStrictEqual([]);
    }
  );

  it.each(LANGS)(
    "on a phone, in %s, is read in the order of its options, and is one stop for Tab",
    async (lang) => {
      await open(390, lang, 2);
      const ways = await seen(REPEATS);
      const asRead = ways.toSorted((a, b) => a.top - b.top || a.left - b.left);
      expect(asRead.map(({ text }) => text)).toStrictEqual(labels());
      const focused = view.locator(`${REPEATS}:focus`);
      await view.locator(REPEATS).nth(2).focus();
      await expect(focused.count()).resolves.toBe(1);
      await view.keyboard.press("Tab");
      await expect(focused.count()).resolves.toBe(0);
      await view.keyboard.press("Shift+Tab");
      await expect(focused.textContent()).resolves.toBe(L("ui.routines.once"));
    }
  );

  it.each(LANGS)(
    "on a phone, in %s, leaves the week and the list on one line",
    async (lang) => {
      await open(390, lang, 0);
      const ways = await seen('.rt-bar__views [role="radio"]');
      expect(ways).toHaveLength(2);
      expect(rows(ways)).toBe(1);
      expect(Math.max(...ways.map(({ height }) => height))).toBeLessThan(44);
    }
  );

  // Wider than a phone, as it was.
  it.each(inEach([761, 1280]))(
    "at %i, in %s, is one low line beside its name, with number %i picked",
    async (width, lang, picked) => {
      await open(width, lang, picked);
      const ways = await seen(REPEATS);
      const [name] = await seen(".routine-when__k");
      expect(ways.map(({ text }) => text)).toStrictEqual(labels());
      expect(rows(ways)).toBe(1);
      expect(ways[0]!.height).toBe(27);
      expect(name!.right).toBeLessThan(ways[0]!.left);
      expect(name!.top).toBeLessThan(ways[0]!.bottom);
    }
  );
});

const DAYS = ".days button";
const WHO = '.more-box [role="radio"]';
const ENDS = ".form-foot .btn";
const LARGER = { content: "button { font-size: 16px !important }" };
// The longest name of a place, which the form's end says when it doesn't run every week.
const FAR = "America/Argentina/Buenos_Aires";
// Who it is for: whoever writes it, someone else with a long name, and a name that has nowhere to break.
const LONG = "Maria Aparecida dos Santos Albuquerque";
const NAMES = [
  (): string => L("ui.routines.justForMe"),
  (): string => L("ui.routines.onlyForOwnername", { ownerName: LONG }),
  (): string => LONG.replaceAll(" ", ""),
];

// What is past the room that its block has for it, or has more in it than it shows. The browser runs it.
const past = (all: Element[]): string[] =>
  all
    .filter((thing) => {
      const block = thing.parentElement!.closest(
        ".routine-when, .more-box__fields, .more-box, .card"
      )!;
      const box = thing.getBoundingClientRect();
      const edge = block.getBoundingClientRect();
      const room = getComputedStyle(block);
      const [line, start, end] = [
        room.borderLeftWidth,
        room.paddingLeft,
        room.paddingRight,
      ].map((length) => Number(length.replace("px", "")));
      const isCut =
        thing.clientWidth > 0 &&
        thing.scrollWidth > thing.clientWidth + 1 &&
        getComputedStyle(thing).overflowX === "visible";
      return (
        box.width > 0 &&
        (isCut ||
          box.left < edge.left + line! + start! - 0.5 ||
          box.right > edge.right - line! - end! + 0.5)
      );
    })
    .map((thing) => `${thing.className}: ${thing.textContent.trim()}`);
// The name of the routine is typed a little past the rest, for its words to line up with it. A list cuts the name it shows, on purpose.
const pastOf = async (): Promise<string[]> =>
  await view
    .locator(
      ".routine-form .card :not(.form-title, input, textarea, .select__trigger__value *)"
    )
    .evaluateAll(past);
const sideways = async (): Promise<number> =>
  await view
    .locator(".form-modal")
    .evaluate((form) => form.scrollWidth - form.clientWidth);
const write = async (what: string, words: string): Promise<void> => {
  await view.locator(what).evaluate((thing, said) => {
    thing.textContent = said;
  }, words);
};
// A save that failed says why before the buttons, and the last of them may have another name.
const fail = async (why: string): Promise<void> => {
  await write(`${ENDS}--primary`, L("ui.formDrafts.retry"));
  await view.locator(".form-foot > .row").evaluate((row, said) => {
    const reason = document.createElement("span");
    reason.className = "field__error";
    reason.textContent = said;
    row.prepend(reason);
  }, why);
};
// How many there are on each line.
const perLine = (things: Thing[]): number[] =>
  [...new Set(things.map(({ top }) => top))].map(
    (line) => things.filter(({ top }) => top === line).length
  );
const across = (widths: readonly number[]): [number, Lang][] =>
  widths.flatMap((width) => LANGS.map((lang): [number, Lang] => [width, lang]));
// Each line of these goes from one side of the form to the other.
const fills = async (things: Thing[]): Promise<boolean> => {
  const [block] = await seen(".routine-when");
  return things.every(({ top }) => {
    const line = things.filter((thing) => thing.top === top);
    return (
      Math.min(...line.map(({ left }) => left)) === block!.left &&
      Math.max(...line.map(({ right }) => right)) === block!.right
    );
  });
};

describe.skipIf(!browser)("the rest of a routine's form on a phone", () => {
  it.each(
    across([320, 340, 390, 560, 561, 760]).flatMap(([width, lang]) =>
      [0, 2].map((picked): [number, Lang, number] => [width, lang, picked])
    )
  )(
    "at %i, in %s, is inside it whole, and nothing scrolls sideways, with number %i picked",
    async (width, lang, picked) => {
      await open(width, lang, picked, FAR);
      await expect(pastOf()).resolves.toStrictEqual([]);
      await expect(sideways()).resolves.toBe(0);
      await view.addStyleTag(LARGER);
      await expect(pastOf()).resolves.toStrictEqual([]);
      await expect(sideways()).resolves.toBe(0);
    }
  );

  it.each(across([320, 390, 560, 561, 760]))(
    "at %i, in %s, has days as large as a finger, none over another",
    async (width, lang) => {
      await open(width, lang, 0);
      const days = await seen(DAYS);
      expect(days.map((day) => [day.width, day.height])).toStrictEqual(
        Array.from({ length: 7 }, () => [44, 44])
      );
      expect(perLine(days)).toStrictEqual(width > 560 ? [7] : [4, 3]);
      // Only on the narrowest phone is there no room between them.
      expect(days[1]!.left - days[0]!.right).toBeGreaterThanOrEqual(
        width > 320 ? 4 : 0
      );
      expect(
        days.every((day, i) => days.slice(i + 1).every((d) => apart(day, d)))
      ).toBeTruthy();
    }
  );

  // A window of a computer can be narrower than any phone.
  it("at 280, has smaller days rather than leave the form", async () => {
    await open(280, "pt", 0);
    const days = await seen(DAYS);
    expect(perLine(days)).toStrictEqual([4, 3]);
    expect(days.every(({ height, width }) => height === width)).toBeTruthy();
    await expect(view.locator(DAYS).evaluateAll(past)).resolves.toStrictEqual(
      []
    );
  });

  it.each(
    across([320, 390, 760]).flatMap(([width, lang]) =>
      NAMES.map((_, name): [number, Lang, number] => [width, lang, name])
    )
  )(
    "at %i, in %s, shares a line between who it is for, by name number %i",
    async (width, lang, name) => {
      await open(width, lang, 0);
      const said = NAMES[name]!();
      await write(`${WHO} >> nth=0`, said);
      const [who, channel] = await seen(WHO);
      expect(who!.text).toBe(said);
      expect(who!.top).toBe(channel!.top);
      expect(Math.abs(who!.width - channel!.width)).toBeLessThan(2);
      expect(who!.height).toBe(channel!.height);
      expect(who!.height).toBeGreaterThanOrEqual(44);
      await expect(pastOf()).resolves.toStrictEqual([]);
    }
  );

  it.each(across([320, 390, 560, 561, 640, 760]))(
    "at %i, in %s, has what starts it two by two, on a server that asks",
    async (width, lang) => {
      await open(width, lang, 0, null);
      const starts = await seen(STARTS);
      expect(starts.map(({ text }) => text)).toStrictEqual([
        L("ui.routines.atATime"),
        L("ui.routines.whenSomethingNewShowsUp"),
        L("ui.routines.whenAServiceCalls"),
        L("ui.routines.whenItGoesQuiet"),
      ]);
      expect(perLine(starts)).toStrictEqual([2, 2]);
      expect(
        Math.min(...starts.map(({ height }) => height))
      ).toBeGreaterThanOrEqual(44);
      await expect(pastOf()).resolves.toStrictEqual([]);
      await expect(sideways()).resolves.toBe(0);
    }
  );

  it.each(across([320, 390, 561, 760]))(
    "at %i, in %s, asks for one thing to a line, when something new starts it",
    async (width, lang) => {
      await open(width, lang, 0, null, 1);
      const asked = await seen(".routine-form .grid2 > .field");
      expect(asked).toHaveLength(4);
      expect(perLine(asked)).toStrictEqual([1, 1, 1, 1]);
      await expect(pastOf()).resolves.toStrictEqual([]);
      await expect(sideways()).resolves.toBe(0);
    }
  );

  it.each(across([320, 340, 390, 430, 561, 760]))(
    "at %i, in %s, ends with buttons as wide as the form, under what it says",
    async (width, lang) => {
      await open(width, lang, 0, FAR);
      const [more] = await seen(".more-box");
      const ends = await seen(ENDS);
      await expect(fills(ends)).resolves.toBeTruthy();
      // With nothing to say, no room is kept for it: what is there is what goes under each part of the form.
      expect(ends[0]!.top - more!.bottom).toBeLessThan(22);

      await open(width, lang, 2, FAR);
      const [said] = await seen(".form-foot > .hint");
      const under = await seen(ENDS);
      expect(said!.text).toContain(FAR);
      expect(said!.bottom).toBeLessThan(under[0]!.top);
      await expect(fills(under)).resolves.toBeTruthy();

      // One that would leave room beside it for a button, and the longest.
      await fail(L("ui.formDrafts.prepare"));
      const [reason] = await seen(".form-foot .field__error");
      const after = await seen(ENDS);
      expect(reason!.top).toBeGreaterThan(said!.bottom);
      expect(reason!.bottom).toBeLessThan(after[0]!.top);
      await expect(fills([reason!])).resolves.toBeTruthy();
      await expect(fills(after)).resolves.toBeTruthy();
      await write(".form-foot .field__error", L("ui.rpc.changeNotConfirmed"));
      await expect(pastOf()).resolves.toStrictEqual([]);
      await view.addStyleTag(LARGER);
      await expect(sideways()).resolves.toBe(0);
    }
  );

  // Wider than a phone, as it was.
  it.each(across([761, 1280]))(
    "at %i, in %s, has small days on one line, and its end on another",
    async (width, lang) => {
      await open(width, lang, 0);
      const days = await seen(DAYS);
      expect(days.map((day) => [day.width, day.height])).toStrictEqual(
        Array.from({ length: 7 }, () => [28, 28])
      );
      expect(perLine(days)).toStrictEqual([7]);
      const who = await seen(WHO);
      expect(perLine(who)).toStrictEqual([2]);
      expect(who[0]!.height).toBeLessThan(44);

      await open(width, lang, 2, FAR);
      const [said] = await seen(".form-foot > .hint");
      const ends = await seen(ENDS);
      expect(perLine(ends)).toStrictEqual([2]);
      expect(said!.right).toBeLessThan(ends[0]!.left);
      expect(said!.top).toBeLessThan(ends[0]!.bottom);

      await open(width, lang, 0, null);
      expect(perLine(await seen(STARTS))).toStrictEqual([4]);
    }
  );
});
