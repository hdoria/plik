// How much of a person's name their row in the sidebar shows, beside what else it says of them. The room is shared out by
// the stylesheets, so it needs a browser: whoever had just joined was there without a name.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from "../src/renderer/src/sidebar-size";
import type { State } from "../src/renderer/src/store";
import { L, LANGS, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type { Conversation, Invite, Person } from "../src/shared/types";

// Where the sidebar is drawn, to be measured in the browser as it comes out.
const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: dom.Node,
  document: dom.document,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window: dom.window,
});
Object.assign(dom.window, { __TUCANO_WEB__: true, tucano: {} });
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));

let state: State;
let invites: Invite[] = [];
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useInvites: () => invites,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { Sidebar } = await import("../src/renderer/src/components/Sidebar");
const { getState } = await import("../src/renderer/src/store");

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
const css = ["styles", "skins", "desktop", "rail", "completo"]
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
    view = await browser.newPage({ viewport: { height: 700, width: 1280 } });
  }
});

afterAll(async () => {
  setLang("en");
  await browser?.close();
});

const SHORT = "Marina";
const LONG = "Maria Fernanda de Albuquerque Cavalcanti Vasconcelos";
const NOW = Date.now();

// The same name four times: nothing said of the person, they just joined, their role, and an invite not used yet.
const ROWS = {
  invited: ".invite-item",
  joined: ".person-item:has(.person-item__new)",
  plain:
    ".person-item:not(:has(.person-item__new)):not(:has(.person-item__role))",
  role: ".person-item:has(.person-item__role)",
};
const draw = async (
  lang: Lang,
  name: string,
  unread: number
): Promise<string> => {
  setLang(lang);
  const now = getState();
  const others: Person[] = [
    { about: "", id: "plain", name, role: "member" },
    { about: "", id: "joined", name, role: "member" },
    { about: "", id: "role", name, role: "owner" },
  ];
  invites = [
    {
      about: "",
      createdAt: NOW,
      createdBy: "ana",
      expiresAt: NOW + 86_400_000,
      id: "i1",
      name,
      role: "member",
    },
  ];
  state = {
    ...now,
    conversations: others.map(({ id }): Conversation => ({
      id: `pair-${id}`,
      kind: "channel",
      members: [],
      name: "",
      pair: true,
      people: [
        { id: "ana", since: NOW },
        { id, since: NOW },
      ],
      unread,
    })),
    inbox: { ...now.inbox, joined: [{ at: NOW, personId: "joined" }] },
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }, ...others],
    ready: true,
    settings: { ...now.settings, language: lang },
    you: "ana",
  };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<Sidebar />);
  });
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
  });
  return innerHTML;
};

interface Row {
  height: number;
  // How much of the name is seen, and whether that is all of it.
  name: { seen: number; whole: boolean };
  // Something in the row goes past its edges.
  spills: boolean;
  // Whether what is said of the person is seen whole.
  tagWhole: boolean;
}
// The browser runs it.
const measured = (row: Element): Row => {
  const [name, tag] = [
    ".nav-item__label",
    ".person-item__new, .person-item__role, .invite-item__sent",
  ].map((part) => {
    const el = row.querySelector(part);
    if (!el) {
      return { seen: 0, whole: true };
    }
    const words = document.createRange();
    words.selectNodeContents(el);
    const { width } = words.getBoundingClientRect();
    return {
      seen: Math.round(Math.min(width, el.clientWidth)),
      whole: el.scrollWidth <= el.clientWidth,
    };
  });
  const edge = row.getBoundingClientRect();
  return {
    height: Math.round(edge.height),
    name: name!,
    spills: [...row.querySelectorAll("*")].some((el) => {
      const box = el.getBoundingClientRect();
      return (
        box.left < edge.left ||
        box.right > edge.right ||
        box.top < edge.top ||
        box.bottom > edge.bottom
      );
    }),
    tagWhole: tag!.whole,
  };
};

interface Shown {
  density?: string;
  lang: Lang;
  name: string;
  unread: number;
  width: number;
}
const show = async (shown: Shown): Promise<Record<keyof typeof ROWS, Row>> => {
  const { density = "normal", lang, name, unread, width } = shown;
  const drawn = await draw(lang, name, unread);
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <style>${fonts}${css} * { animation: none !important }</style>
    <div id="root"><div class="app" data-density="${density}" style="--sidebar-w: ${width}px">${drawn}<main class="main"></main></div></div>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
  const row = async (which: keyof typeof ROWS): Promise<Row> =>
    await view.locator(ROWS[which]).evaluate(measured);
  return {
    invited: await row("invited"),
    joined: await row("joined"),
    plain: await row("plain"),
    role: await row("role"),
  };
};

const WIDTHS = [SIDEBAR_MIN, SIDEBAR_DEFAULT, SIDEBAR_MAX];
const CASES = WIDTHS.flatMap((width) =>
  LANGS.flatMap((lang) =>
    [0, 3, 120].map((unread): [number, Lang, number] => [width, lang, unread])
  )
);

describe.skipIf(!browser)("a person's name in the sidebar", () => {
  it.each(CASES)(
    "at %i, in %s, with %i unread, is seen as if nothing else were said of them",
    async (width, lang, unread) => {
      const short = await show({ lang, name: SHORT, unread, width });
      const long = await show({ lang, name: LONG, unread, width });
      expect(short.plain.name.whole).toBeTruthy();
      for (const { joined, plain, role } of [short, long]) {
        expect(joined.name).toStrictEqual(plain.name);
        expect(role.name).toStrictEqual(plain.name);
        expect([joined.spills, role.spills]).toStrictEqual([false, false]);
        expect([joined.height, role.height]).toStrictEqual([
          plain.height,
          plain.height,
        ]);
      }
    }
  );

  it.each(
    WIDTHS.flatMap((width) => LANGS.map((lang) => [width, lang] as const))
  )(
    "at %i, in %s, is seen the same in an invite not used yet",
    async (width, lang) => {
      const short = await show({ lang, name: SHORT, unread: 0, width });
      const long = await show({ lang, name: LONG, unread: 0, width });
      for (const { invited, plain } of [short, long]) {
        expect(invited).toStrictEqual(plain);
      }
    }
  );

  it.each(LANGS)(
    "leaves the whole phrase in sight at the usual width, in %s",
    async (lang) => {
      const { joined } = await show({
        lang,
        name: LONG,
        unread: 120,
        width: SIDEBAR_DEFAULT,
      });
      expect(joined.tagWhole).toBeTruthy();
    }
  );

  it.each(LANGS)(
    "is read out with the whole phrase where only part of it fits, in %s",
    async (lang) => {
      await show({ lang, name: SHORT, unread: 120, width: SIDEBAR_MIN });
      const phrase = L("ui.sidebar.justJoined");
      const row = view.getByRole("button", {
        name: `${SHORT} ${phrase} 120`,
      });
      await expect(row.count()).resolves.toBe(1);
      await expect(row.getByTitle(phrase).count()).resolves.toBe(1);
    }
  );

  it("takes no more height in the compact list", async () => {
    const { invited, joined, plain, role } = await show({
      density: "compact",
      lang: "pt",
      name: LONG,
      unread: 0,
      width: SIDEBAR_MIN,
    });
    expect([invited, joined, role].map(({ height }) => height)).toStrictEqual([
      plain.height,
      plain.height,
      plain.height,
    ]);
  });
});
