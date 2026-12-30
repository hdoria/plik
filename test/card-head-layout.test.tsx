// The top of a card: its title and, on many screens, a button at the end of the line, which goes under the title where the
// two don't fit. How much room each one takes is up to the stylesheets and the letters, so it needs a browser.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as Tab } from "playwright";
import type { ReactNode } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";

import { toAgent } from "../src/shared/agents";
import { inLang, L, LANGS } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";
import { ALL_CHATS } from "../src/shared/whatsapp";
import type { WhatsAppNumber } from "../src/shared/whatsapp";

// Where the app's components are drawn, to be measured in the browser as they come out.
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.window, { tucano: { connect: vi.fn<() => void>() } });
Object.assign(globalThis, {
  document: dom.document,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  window: dom.window,
});

const LIA = toAgent(
  {
    createdAt: 1,
    handle: "lia",
    id: "lia",
    instructions: "",
    look: { color: "teal" },
    name: "Lia",
    role: "",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const OWNER: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    useStore: (select) =>
      select({
        ...real.getState(),
        agents: [LIA],
        people: [OWNER],
        you: OWNER.id,
      }),
  };
});
const { flushSync } = await import("react-dom");
const { createRoot } = await import("react-dom/client");
const { Card, Page } = await import("../src/renderer/src/components/Pages");
const { PostgresAgentPage } =
  await import("../src/renderer/src/components/PostgresAgentPage");
const { SettingsSubjectTitle } =
  await import("../src/renderer/src/components/SettingsLayout");
const { Icon } = await import("../src/renderer/src/components/ui");
const { AccessCard } =
  await import("../src/renderer/src/components/WhatsAppParts");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { setServed } = await import("../src/renderer/src/served");
const { setTab } = await import("../src/renderer/src/store");

const METHODS = [
  "connections",
  "docs",
  "listRoutines",
  "listSkills",
  "peopleAndRoles",
  "saveSkill",
  "updateAgent",
  "whatsappState",
] satisfies Method[];
setServed({ postgres: { methods: METHODS } });
setAgentAccess({ manage: true, service: "available" });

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
vi.setConfig({ hookTimeout: 60_000, testTimeout: 60_000 });

afterAll(async () => {
  await browser?.close();
});

const drawn = (lang: Lang, what: () => ReactNode): string =>
  inLang(lang, () => {
    const at = dom.document.createElement("div");
    const root = createRoot(at);
    flushSync(() => {
      root.render(what());
    });
    const { innerHTML } = at;
    root.unmount();
    return innerHTML;
  });

// A tab of an agent's page, where the cards lead to the screen where each thing is settled.
const agentPage =
  (tab: string) =>
  (lang: Lang): string => {
    setTab("agent", tab);
    return drawn(lang, () => <PostgresAgentPage id="lia" />);
  };

// The title and the button of the cards of the other screens.
const others = (): [string, string][] => [
  [L("ui.computers.title"), L("ui.computers.connect")],
  [L("ui.webSearchKey.title"), L("ui.webSearchKey.add")],
  [L("ui.connections.title"), L("ui.connections.connect")],
  [L("ui.peopleRoles.yourAccess"), L("ui.personExit.leave")],
  [L("ui.peopleRoles.invites"), L("ui.people.invite")],
  [L("ui.peopleRoles.customRoles"), L("ui.peopleRoles.newRole")],
  [L("ui.companySignIn.title"), L("ui.companySignIn.connect")],
  [
    L("ui.people.peopleInThisTucano", { hasTeam: false }),
    L("ui.people.invite"),
  ],
  [L("ui.people.connectAPhone"), L("ui.people.makeACode")],
  [L("ui.teams.title"), L("ui.teams.newTeam")],
  [L("ui.aiProviders.title"), L("ui.aiProviders.add")],
  [L("ui.whatsApp.whatsappNumbers"), L("ui.whatsApp.addANumber")],
  ["Harnesses", L("ui.pages.checkAgain")],
];
const Cards = (): ReactNode =>
  others().map(([title, does]) => (
    <Card
      action={
        <button className="btn btn--primary btn--sm" type="button">
          <Icon name="plus" size={14} /> {does}
        </button>
      }
      key={title}
      title={title}
    >
      <p>.</p>
    </Card>
  ));
const onPage = (lang: Lang): string =>
  drawn(lang, () => (
    <Page title="Lia">
      <Cards />
    </Page>
  ));
const inSettings = (lang: Lang): string =>
  drawn(lang, () => (
    <Page title="Lia">
      <div className="settings-page">
        <SettingsSubjectTitle.Provider value="Lia">
          <Cards />
        </SettingsSubjectTitle.Provider>
      </div>
    </Page>
  ));
// Where the cards are, and how many of them have a button.
const PLACES = [
  ["an agent's tools", 3, agentPage("ferramentas")],
  ["an agent's channels", 2, agentPage("canais")],
  ["an agent's people", 1, agentPage("pessoas")],
  ["the other pages", 13, onPage],
  ["the settings", 13, inSettings],
] as const;
const SCREENS = [320, 360, 390, 1280] as const;
const EACH = PLACES.flatMap(([place, count, page]) =>
  LANGS.flatMap((lang) =>
    SCREENS.map((screen) => [place, lang, screen, count, page] as const)
  )
);

interface Box {
  bottom: number;
  left: number;
  right: number;
  top: number;
}
interface Head {
  button: Box;
  // Its words are wider than it is.
  cut: boolean;
  line: Box;
  // How many lines the title takes, and where it goes on to the next one.
  lines: number;
  // The widest word of the title.
  longest: number;
  reach: number;
  says: string;
  title: Box;
}

const shown = async (main: string, screen: number): Promise<Tab> => {
  const phone = screen < 700;
  const view = await browser?.newPage({
    hasTouch: phone,
    isMobile: phone,
    viewport: { height: 800, width: screen },
  });
  if (!view) {
    throw new Error("no browser");
  }
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"'>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${fonts}${css} * { animation: none !important }</style>
    <div id="root"><div class="app"><aside class="sidebar"></aside><main class="main">${main}</main></div></div></html>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
  return view;
};

const headsOf = async (main: string, screen: number): Promise<Head[]> => {
  const view = await shown(main, screen);
  const heads = await view.evaluate(() =>
    [
      ...document.querySelectorAll(
        ":is(.card__head > .row--between, .settings-group__head) > .btn"
      ),
    ].map((button): Head => {
      const line = button.parentElement!;
      const title = line.querySelector("h2, h3")!;
      const range = document.createRange();
      const words = [...title.textContent.matchAll(/\S+/gu)].map(
        ({ 0: word, index }) => {
          range.setStart(title.firstChild!, index);
          range.setEnd(title.firstChild!, index + word.length);
          return range.getBoundingClientRect().width;
        }
      );
      range.selectNodeContents(title);
      const [pressed, along, written] = [button, line, range].map((el): Box => {
        const { bottom, left, right, top } = el.getBoundingClientRect();
        return { bottom, left, right, top };
      });
      return {
        button: pressed!,
        cut: button.scrollWidth > button.clientWidth,
        line: along!,
        lines: range.getClientRects().length,
        longest: Math.max(...words),
        reach: title.getBoundingClientRect().right,
        says: `${title.textContent} | ${button.textContent.trim()}`,
        title: written!,
      };
    })
  );
  await view.close();
  return heads;
};

const near = (one: number, other: number): boolean => Math.abs(one - other) < 1;
const middle = ({ bottom, top }: Box): number => (bottom + top) / 2;
// The space between the two is 8px, and 12px in the settings.
const fits = ({ button, line, longest }: Head): boolean =>
  longest + 12.5 + button.right - button.left <= line.right - line.left;
const failing = (heads: Head[], holds: (head: Head) => boolean): string[] =>
  heads.filter((head) => !holds(head)).map(({ says }) => says);

describe.skipIf(!browser)("the button at the top of a card", () => {
  it.each(EACH)(
    "stays inside it, beside the title where the two fit: %s, in %s at %i",
    async (_place, lang, screen, count, page) => {
      const heads = await headsOf(page(lang), screen);
      expect(heads).toHaveLength(count);
      expect({
        cut: failing(heads, ({ cut }) => !cut),
        notAtTheEnd: failing(heads, ({ button, line }) =>
          near(button.right, line.right)
        ),
        outside: failing(heads, ({ button, line }) => button.left >= line.left),
        // A title in two lines goes as far as the button, or the end of the line.
        narrow: failing(
          heads,
          ({ button, line, lines, reach }) =>
            lines === 1 || near(reach, line.right) || button.left - reach < 13
        ),
        overTheTitle: failing(
          heads,
          ({ button, title }) =>
            title.right <= button.left || title.bottom <= button.top
        ),
        underWithRoomBeside: failing(
          heads,
          (head) => !fits(head) || near(middle(head.button), middle(head.title))
        ),
      }).toStrictEqual({
        cut: [],
        narrow: [],
        notAtTheEnd: [],
        outside: [],
        overTheTitle: [],
        underWithRoomBeside: [],
      });
    }
  );
});

// Who can use a number on WhatsApp: there, what is at the end of the line is a box to choose the next agent from.
const NUMBER: WhatsAppNumber = {
  access: [{ agentId: LIA.id, chat: ALL_CHATS, level: "read", send: "ask" }],
  chats: [],
  createdAt: 1,
  description: "",
  id: "n1",
  kind: "qr",
  name: "Support",
  newToday: 0,
  sentToday: 0,
  settings: {
    dailyLimit: 100,
    inbound: "store",
    markRead: false,
    newChatsLimit: 10,
    pauseOnHumanMin: 0,
  },
  status: "connected",
};
const whoCanUseIt = (lang: Lang): string =>
  drawn(lang, () => (
    <Page title="Lia">
      <AccessCard
        agents={[LIA, { ...LIA, handle: "bia", id: "bia", name: "Bia" }]}
        confirm={async () => await Promise.resolve(false)}
        n={NUMBER}
        onAccess={vi.fn<() => void>()}
        onPick={vi.fn<() => void>()}
        onRevoke={vi.fn<() => void>()}
      />
    </Page>
  ));

// Where the box is, beside the words of the title, and how many lines they take.
const choiceOf = async (
  lang: Lang,
  screen: number
): Promise<{ box: Box; line: Box; lines: number; title: Box }> => {
  const view = await shown(whoCanUseIt(lang), screen);
  const found = await view
    .locator(".card__head > .row--between")
    .evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line.querySelector("h2")!);
      const [along, box, written] = [
        line,
        line.querySelector(".wa-select")!,
        range,
      ].map((el): Box => {
        const { bottom, left, right, top } = el.getBoundingClientRect();
        return { bottom, left, right, top };
      });
      return {
        box: box!,
        line: along!,
        lines: range.getClientRects().length,
        title: written!,
      };
    });
  await view.close();
  return found;
};

describe.skipIf(!browser)("the box to choose from at the top of a card", () => {
  // At 320 the two don't fit as they are. A button may go under the title there. The box never does: both get narrower.
  it.each(
    LANGS.flatMap((lang) => SCREENS.map((screen) => [lang, screen] as const))
  )("stays beside the title, in %s at %i", async (lang, screen) => {
    const { box, line, title } = await choiceOf(lang, screen);
    expect({
      atTheEnd: near(box.right, line.right),
      beside: near(middle(box), middle(title)),
    }).toStrictEqual({ atTheEnd: true, beside: true });
  });

  it.each(LANGS)(
    "takes only the room that the title leaves, in %s on a phone",
    async (lang) => {
      const { box, lines, title } = await choiceOf(lang, 390);
      expect({
        lines,
        nextToIt: near(box.left - title.right, 8),
      }).toStrictEqual({ lines: 1, nextToIt: true });
    }
  );
});
