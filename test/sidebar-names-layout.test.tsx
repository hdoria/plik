// How much of a name its row in the sidebar shows, beside what else it says: of a person, and of an agent. The room is
// shared out by the stylesheets, so it needs a browser: whoever had just joined was there without a name, and an agent
// with a long name without its role.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from "../src/renderer/src/sidebar-size";
import type { State } from "../src/renderer/src/store";
import { toAgent } from "../src/shared/agents";
import { L, LANGS, setLang } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type {
  Agent,
  Conversation,
  Invite,
  Message,
  Person,
} from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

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

const pageOf = (drawn: string, width: number, density: string): string =>
  `<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"; --i-display: var(--font)'>
    <style>${fonts}${css} * { animation: none !important }</style>
    <div id="root"><div class="app" data-density="${density}" style="--sidebar-w: ${width}px">${drawn}<main class="main"></main></div></div>`;

let view: View;
beforeAll(async () => {
  if (!browser) {
    return;
  }
  const began = performance.now();
  view = await browser.newPage({ viewport: { height: 700, width: 1280 } });
  // The first case once ran out of its 30 s on a busy Windows, and where isn't known. So the first page, with letters in
  // it, comes in here, where nothing is measured, in what is left of this hook's time. One still on its way after that
  // goes on beside the first case, which has all of its own.
  const left = 25_000 - (performance.now() - began);
  try {
    await view.setContent(pageOf(SHORT, SIDEBAR_DEFAULT, "normal"), {
      timeout: Math.max(1, left),
    });
  } catch (error) {
    process.stderr.write(`The first page isn't in yet: ${String(error)}\n`);
  }
});

// What the case is at, and how far into it that began. One that runs out of time says both.
let stage = "";
let caseBegan = 0;
const reached = (step: string): void => {
  const seconds = (performance.now() - caseBegan) / 1000;
  stage = `${step}, since ${seconds.toFixed(1)} s into the case`;
};
beforeEach(({ onTestFailed }) => {
  stage = "";
  caseBegan = performance.now();
  onTestFailed(({ task }) => {
    process.stderr.write(
      `"${task.name}" was last at: ${stage || "its start"}\n`
    );
  });
});

afterAll(async () => {
  setLang("en");
  await closeBrowser(browser);
});

const SHORT = "Marina";
const LONG = "Maria Fernanda de Albuquerque Cavalcanti Vasconcelos";
const NOW = Date.now();

const sidebarOf = async (lang: Lang, said: Partial<State>): Promise<string> => {
  reached("drawing the sidebar");
  setLang(lang);
  const now = getState();
  state = {
    ...now,
    ready: true,
    settings: { ...now.settings, language: lang },
    you: "ana",
    ...said,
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
const open = async (
  drawn: string,
  width: number,
  density = "normal"
): Promise<void> => {
  reached("the page taking it in");
  await view.setContent(pageOf(drawn, width, density));
  reached("the page getting its letters");
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
  reached("measuring the page");
};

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
  return await sidebarOf(lang, {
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
    inbox: { ...getState().inbox, joined: [{ at: NOW, personId: "joined" }] },
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }, ...others],
  });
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
  const { density, lang, name, unread, width } = shown;
  await open(await draw(lang, name, unread), width, density);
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
        expect(joined.tagWhole).toBeTruthy();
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
    "is read out with the word beside it, and the phrase is in its tooltip, in %s",
    async (lang) => {
      await show({ lang, name: SHORT, unread: 120, width: SIDEBAR_MIN });
      const word = L("ui.sidebar.newHere");
      const row = view.getByRole("button", { name: `${SHORT} ${word} 120` });
      await expect(row.count()).resolves.toBe(1);
      const tag = row.getByTitle(L("ui.sidebar.justJoined"));
      await expect(tag.textContent()).resolves.toBe(word);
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

const LONG_AGENT = "Assistente de Contratos, Licitações e Convênios";
const LONG_ROLE = "Atendimento e relacionamento com clientes";
// An agent for each: its name and its role.
type Pair = "alone" | "both" | "name" | "none" | "role" | "short";
const PAIRS: [Pair, string, string][] = [
  ["alone", "Marina Duarte", "Financeiro"],
  ["both", LONG_AGENT, LONG_ROLE],
  ["name", LONG_AGENT, "Jurídico"],
  ["none", LONG_AGENT, ""],
  ["role", "Lia", LONG_ROLE],
  ["short", "Caio", "Vendas"],
];

// What a row says at its end, for each of the agents to say it.
interface Marks {
  asks?: boolean;
  mac?: boolean;
  spent?: boolean;
  unread?: number;
  works?: boolean;
}
const agentsWith = async (marks: Marks, width: number): Promise<void> => {
  const {
    asks = false,
    mac = false,
    spent = false,
    unread = 0,
    works = false,
  } = marks;
  const agents = PAIRS.map(([id, name, role]): Agent => {
    const agent = toAgent(
      {
        createdAt: 1,
        handle: id,
        id,
        instructions: "",
        name,
        role,
        updatedAt: 1,
        wiki: "none",
      },
      false
    );
    return {
      ...agent,
      ...(mac ? { computer: true, computerKind: "mac" } : {}),
      ...(spent ? { limit: 100, used: 90 } : {}),
    };
  });
  const status = asks ? "waiting_input" : "working";
  const drawn = await sidebarOf("pt", {
    agents,
    conversations: PAIRS.map(([id]): Conversation => ({
      id: `dm-${id}`,
      kind: "dm",
      members: [id],
      name: id,
      unread,
    })),
    inbox: {
      ...getState().inbox,
      questions: asks
        ? PAIRS.map(([id]) => ({
            agentId: id,
            askedTo: "ana",
            createdAt: NOW,
            deadlineAt: NOW,
            id: `said-${id}`,
            requestedBy: "ana",
            state: "open",
            text: "",
          }))
        : [],
    },
    messages: Object.fromEntries(
      asks || works
        ? PAIRS.map(([id]): [string, Message[]] => [
            `dm-${id}`,
            [
              {
                at: NOW,
                author: { id, kind: "agent" },
                conversationId: `dm-${id}`,
                id: `said-${id}`,
                run: { status, steps: [] },
                text: "",
              },
            ],
          ])
        : []
    ),
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
  });
  await open(drawn, width);
};

interface Words {
  // Not all of it fits, and it ends in an ellipsis.
  cut: boolean;
  left: number;
  right: number;
  width: number;
}
interface AgentRow {
  // Where all it holds has to end.
  end: number;
  // Where its words may begin, after its picture, and have to end (`to`): at the first mark, or at the row's end.
  from: number;
  gap: number;
  height: number;
  // Where each mark begins and ends, from the left.
  marks: number[][];
  name: Words;
  role: Words;
  to: number;
}
// The browser runs it.
const agentMeasured = (row: Element): AgentRow => {
  const wordsOf = (part: string): Words => {
    const box = row.querySelector(part)!;
    const { left, right, width } = box.getBoundingClientRect();
    const el = box.firstElementChild ?? box;
    return {
      cut:
        el.scrollWidth > el.clientWidth &&
        getComputedStyle(el).textOverflow === "ellipsis",
      left,
      right,
      width,
    };
  };
  const { columnGap, paddingRight } = getComputedStyle(row);
  const gap = Number(columnGap.replace("px", ""));
  const edge = row.getBoundingClientRect();
  const end = edge.right - Number(paddingRight.replace("px", ""));
  const marks = [
    ...row.querySelectorAll(".dot, .waiting-pill, .working-dots, .badge"),
  ].map((mark) => {
    const { left, right } = mark.getBoundingClientRect();
    return [left, right];
  });
  return {
    end,
    from: row.querySelector(".avatar")!.getBoundingClientRect().right + gap,
    gap,
    height: edge.height,
    marks,
    name: wordsOf(".nav-item__label"),
    role: wordsOf(".nav-item__role"),
    to: marks[0] ? marks[0][0]! - gap : end,
  };
};
// The rows, each measured with the mouse on it when `mouse`: the gear comes, and the row gives it room.
const agentRows = async (mouse = false): Promise<Record<Pair, AgentRow>> => {
  await view.mouse.move(1000, 600);
  const row = async (which: Pair): Promise<AgentRow> => {
    const at = view
      .locator(".agent-row")
      .nth(PAIRS.findIndex(([id]) => id === which));
    if (mouse) {
      await at.hover();
    }
    return await at.locator(".nav-item").evaluate(agentMeasured);
  };
  // One at a time: there is one mouse.
  return {
    alone: await row("alone"),
    both: await row("both"),
    name: await row("name"),
    none: await row("none"),
    role: await row("role"),
    short: await row("short"),
  };
};

// What the row says at its end, and in how many marks.
const MARKS: [string, Marks, number][] = [
  ["nothing else", {}, 0],
  ["3 unread", { unread: 3 }, 1],
  ["the working dots", { works: true }, 1],
  ["a question", { asks: true }, 1],
  ["a computer and 3 unread", { mac: true, unread: 3 }, 1],
  [
    "a question, a limit near and 3 unread",
    { asks: true, spent: true, unread: 3 },
    3,
  ],
];
// The widest bar has room for a long name and a role.
const TIGHT = [SIDEBAR_MIN, SIDEBAR_DEFAULT];

describe.skipIf(!browser)("an agent's role in the sidebar", () => {
  it.each(
    TIGHT.flatMap((width) =>
      MARKS.map(([said, marks, count]) => [width, said, marks, count] as const)
    )
  )(
    "at %i, with %s, is in sight beside a long name, which has most of the room",
    async (width, _said, marks, count) => {
      await agentsWith(marks, width);
      const { both, name, none } = await agentRows();
      expect(none.marks).toHaveLength(count);
      for (const row of [both, name]) {
        const { from, gap, name: called, role, to } = row;
        expect(called.cut).toBeTruthy();
        expect(called.width).toBeGreaterThan(role.width);
        // There is room for the two, but with three marks in the narrowest bar: what is left there is the name's.
        expect(role.width).toBeGreaterThanOrEqual(
          count > 1 && width === SIDEBAR_MIN ? 0 : 20
        );
        expect(role.width === 0 || called.width > 35).toBeTruthy();
        // One after the other, up to the first mark, and the marks where they are with no role to give room to.
        expect(called.left).toBeCloseTo(from, 1);
        expect(role.left - called.right).toBeCloseTo(gap, 1);
        expect(role.right).toBeCloseTo(to, 1);
        expect(row.marks).toStrictEqual(none.marks);
      }
      // However much it has to say.
      expect(both.role.cut).toBeTruthy();
      expect(both.role.width).toBeLessThan((both.to - both.from) * 0.4);
    }
  );

  it.each(WIDTHS)(
    "at %i, takes what a short name leaves, as far as the row goes",
    async (width) => {
      await agentsWith({}, width);
      const { role, short } = await agentRows();
      expect([short.name.cut, short.role.cut]).toStrictEqual([false, false]);
      expect(role.name.cut).toBeFalsy();
      for (const { from, gap, name: called, role: said, to } of [role, short]) {
        expect(called.left).toBeCloseTo(from, 1);
        expect(said.left - called.right).toBeCloseTo(gap, 1);
        expect(said.right).toBeCloseTo(to, 1);
      }
    }
  );

  it.each(TIGHT)(
    "at %i, gives way to the name when there is none",
    async (width) => {
      await agentsWith({}, width);
      const { none } = await agentRows();
      expect(none.name.cut).toBeTruthy();
      expect(none.role.width).toBe(0);
      expect(none.name.right).toBeCloseTo(none.to - none.gap, 1);
    }
  );

  it.each(TIGHT.flatMap((width) => MARKS.map((m) => [width, ...m] as const)))(
    "at %i, with %s, pushes nothing out as the mouse brings the gear",
    async (width, _said, marks) => {
      await agentsWith(marks, width);
      const rows = await agentRows(true);
      for (const { end, marks: at, name, role } of Object.values(rows)) {
        const last = at.at(-1)?.[1] ?? role.right;
        expect(last).toBeLessThan(end + 0.1);
        expect(role.right).toBeLessThan((at[0]?.[0] ?? end) + 0.1);
        expect(name.right).toBeLessThan(role.left + 0.1);
      }
      for (const { name, role } of [rows.both, rows.name]) {
        expect(role.width === 0 || name.width > 35).toBeTruthy();
      }
    }
  );

  it("never cuts a short name that fits, in the narrowest bar", async () => {
    await agentsWith({ unread: 3, works: true }, SIDEBAR_MIN);
    const { short } = await agentRows();
    expect([short.name.cut, short.role.cut]).toStrictEqual([false, true]);
    expect(short.role.right).toBeCloseTo(short.to, 1);
  });

  it("shares the narrowest bar with a name that would fit alone, and both are whole in the usual one", async () => {
    await agentsWith({}, SIDEBAR_MIN);
    const narrow = await agentRows();
    expect([narrow.alone.name.cut, narrow.alone.role.cut]).toStrictEqual([
      true,
      true,
    ]);
    expect(narrow.alone.role.width).toBeGreaterThan(20);
    expect(narrow.alone.name.width).toBeGreaterThan(narrow.alone.role.width);
    await agentsWith({}, SIDEBAR_DEFAULT);
    const { alone } = await agentRows();
    expect([alone.name.cut, alone.role.cut]).toStrictEqual([false, false]);
  });

  it("is whole at the usual width, beside a long name and what is unread", async () => {
    await agentsWith({ unread: 3 }, SIDEBAR_DEFAULT);
    const { name } = await agentRows();
    expect([name.name.cut, name.role.cut]).toStrictEqual([true, false]);
  });

  it.each(TIGHT)(
    "at %i, is within the mouse's reach, which says all of it",
    async (width) => {
      await agentsWith({ unread: 3 }, width);
      const at = PAIRS.findIndex(([id]) => id === "both");
      const row = view.locator(".agent-row").nth(at);
      // The gear comes with the mouse, and the role makes room for it.
      await row.hover();
      const {
        x,
        y,
        height,
        width: wide,
      } = (await row.locator(".nav-item__role").boundingBox())!;
      await view.mouse.move(x + wide / 2, y + height / 2);
      const said = await view.evaluate(() =>
        [...document.querySelectorAll("[title]:hover")]
          .at(-1)
          ?.getAttribute("title")
      );
      expect(said).toBe(LONG_ROLE);
    }
  );

  it("is said once by a screen reader, however little of it shows", async () => {
    await agentsWith({}, SIDEBAR_MIN);
    const said = await view
      .getByRole("button", { name: LONG_ROLE })
      .filter({ hasText: LONG_AGENT })
      .ariaSnapshot();
    expect(said.split(`${LONG_AGENT} ${LONG_ROLE}`)).toHaveLength(2);
    expect(said.split(LONG_ROLE)).toHaveLength(2);
  });

  it("takes no more height", async () => {
    await agentsWith({ unread: 3 }, SIDEBAR_MIN);
    const rows = Object.values(await agentRows());
    expect(new Set(rows.map(({ height }) => height))).toStrictEqual(
      new Set([rows[0]!.height])
    );
    expect(rows[0]!.height).toBe(44);
  });
});
