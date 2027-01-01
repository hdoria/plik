// The groups where a pick is saved at once, or asks before it is: a permission, a role, whose an account is, a model,
// the look of the app. On each of them, the arrows go through every option and nothing is saved or asked; Space picks.
// In a form, which is saved by a button of its own, they pick, and what was filled in is there on the way back; but who
// gets into a folder is a permission, and there they only move.
import { parseHTML } from "linkedom";
import { act, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Answering } from "../src/renderer/src/components/ChannelAnswers";
import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder } from "../src/shared/docs";
import { setLang } from "../src/shared/lang";
import type {
  Agent,
  Connector,
  Conversation,
  Person,
  Routine,
  Settings,
} from "../src/shared/types";
import { defaultSettings } from "../src/shared/whatsapp";
import type { WhatsAppNumber } from "../src/shared/whatsapp";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const { document, window } = dom;
class Watcher {
  disconnect = vi.fn<() => void>();
  observe = vi.fn<() => void>();
}
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: Watcher,
  Node: window.Node,
  ResizeObserver: Watcher,
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  requestAnimationFrame: vi.fn<() => number>(),
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: {} });
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
const { active, focus, press } = keyboardOf(dom);
let byMouse = false;
focusShows(window, () => byMouse);

// What a page asked of the server, or of the person, and what a part alone was told to change.
const asked = vi.fn<(what: string, how?: unknown) => void>();
const answers: Record<string, unknown> = {
  engineModels: { models: [] },
  harnessMcps: [],
  installedApps: [],
  myDevices: [],
  openApps: [],
  ownApp: { redirectUrl: "" },
  peopleAndRoles: {
    access: { id: "ana", permissions: [], role: "owner", roles: [] },
    members: [],
    people: [],
    roles: [],
  },
  removedPeople: [],
  vaultKeys: [],
  vaultLogins: [],
  voiceStatus: { ownModel: "recommended", ready: true },
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      asked(method, params);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each page reads its own answer
      return answers[method] as never;
    }
  ),
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  ensureTuca: async () => await new Promise<never>(() => {}),
  getState: () => state,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
vi.mock(import("../src/renderer/src/components/Dialogs"), async (original) => ({
  ...(await original()),
  confirmDialog: async () => {
    asked("the person");
    return false;
  },
}));
// The introduction opens with a film.
vi.mock(import("../src/renderer/src/components/Splash"), () => ({
  Splash: ({ onDone }) => {
    useEffect(onDone, [onDone]);
    return null;
  },
}));
vi.mock(import("../src/renderer/src/push"), async (original) => ({
  ...(await original()),
  choosePush: async (level) => {
    asked("choosePush", level);
    return true;
  },
  offersPush: () => true,
  pushLevel: async () => "mine",
  pushPlace: () => "ready",
  refreshPush: vi.fn<() => Promise<void>>(),
}));

const { createRoot } = await import("react-dom/client");
const { AccessPill } =
  await import("../src/renderer/src/components/AccessPill");
const { AutonomyPick } =
  await import("../src/renderer/src/components/AutonomyPick");
const { ChannelAnswersField } =
  await import("../src/renderer/src/components/ChannelAnswers");
const { DesktopLayoutProvider } =
  await import("../src/renderer/src/components/DesktopBar");
const { Intro } = await import("../src/renderer/src/components/Intro");
const { ServicesPage } =
  await import("../src/renderer/src/components/leve/Accounts");
const { Colleague } =
  await import("../src/renderer/src/components/leve/Colleague");
const { LeveSettings } =
  await import("../src/renderer/src/components/leve/LeveSettings");
const { FolderAccessSheet } =
  await import("../src/renderer/src/components/leve/team/FolderAccess");
const { PeoplePage } =
  await import("../src/renderer/src/components/leve/team/People");
const { QuestionPage } =
  await import("../src/renderer/src/components/leve/team/Question");
const { AgentPage, BrowserClickCard, ConnectorDetails, SettingsPage } =
  await import("../src/renderer/src/components/Pages");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { PushCard } = await import("../src/renderer/src/components/PushCard");
const { RoutinesPage } =
  await import("../src/renderer/src/components/Routines");
const { InboundCard } =
  await import("../src/renderer/src/components/WhatsAppParts");
const { getState: initialState } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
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
const TASKS: Connector = {
  auth: "none",
  id: "t1",
  kind: "remote",
  name: "Tasks",
  status: "connected",
  tools: [],
  url: "https://tasks.example/mcp",
};
const SHOP: WhatsAppNumber = {
  access: [],
  chats: [],
  createdAt: 1,
  description: "",
  id: "n1",
  kind: "qr",
  name: "Shop",
  newToday: 0,
  phone: "5511999990000",
  sentToday: 0,
  settings: defaultSettings(),
  status: "connected",
};

interface Screen {
  group: string;
  // The option Space picks, and what comes of it.
  picks: [option: string, ...what: unknown[]];
  settings?: Partial<Settings>;
  show: () => ReactNode;
  state?: Partial<State>;
  // What is pressed for the group to be on the page.
  under?: () => HTMLElement | null | undefined;
}
const inSettings = (tab: string): Pick<Screen, "show" | "state"> => ({
  show: () => (
    <DesktopLayoutProvider
      value={{
        collapsed: false,
        concentrate: vi.fn<() => void>(),
        density: "normal",
        focus: false,
        hide: vi.fn<() => void>(),
        peek: false,
        resize: (density) => {
          asked("resize", density);
        },
        toggle: vi.fn<() => void>(),
      }}
    >
      <SettingsPage />
    </DesktopLayoutProvider>
  ),
  state: { tabs: { settings: tab } },
});
const onAgent = (tab: string): Pick<Screen, "show" | "state"> => ({
  show: () => <AgentPage id="a1" />,
  state: { tabs: { agent: tab } },
});
const lia = (change: Partial<Agent>): unknown => ({
  agent: { ...LIA, ...change },
  channelIds: [],
});
const patch = (change: Partial<Settings>): unknown => ({ patch: change });

const SCREENS: Record<string, Screen> = {
  "a colleague's model": {
    group: "Model",
    picks: ["Haiku", "setAgentModels", { agentIds: ["a1"], modelId: "haiku" }],
    show: () => <Colleague id="a1" />,
    under: () => document.querySelector(".lv-brain__now button"),
  },
  "a person's role": {
    group: "Role",
    picks: ["Looks after", "setRole", { id: "bia", role: "admin" }],
    show: () => <PeoplePage id="bia" />,
  },
  "the agents' autonomy": {
    ...inSettings("agentes"),
    group: "Autonomy",
    picks: ["No guardrails", "the person"],
  },
  "an agent's computer": {
    ...onAgent("ferramentas"),
    group: "This computer",
    picks: [
      "Isolated Linux",
      "saveAgent",
      lia({ computer: true, computerKind: "linux" }),
    ],
  },
  "an agent's effort": {
    ...onAgent("perfil"),
    group: "Reasoning effort",
    picks: ["High", "saveAgent", lia({ effort: "high" })],
  },
  "how far a new agent goes": {
    group: "How much does Lia do on its own?",
    picks: ["Does everything", "the person"],
    show: () => (
      <AutonomyPick
        guard
        name="Lia"
        onPick={(level) => {
          asked("autonomy", level);
        }}
        value="normal"
      />
    ),
  },
  "how the agents' browser finds what to click": {
    group: "Agents’ browser",
    picks: ["With a classifier", "updateSettings"],
    show: () => <BrowserClickCard />,
  },
  "the density of the app": {
    ...inSettings("geral"),
    group: "Display density",
    picks: ["Comfortable", "resize", "roomy"],
  },
  "the dictation model": {
    ...inSettings("geral"),
    group: "Dictation model",
    picks: ["Light", "voiceDownload", { model: "light" }],
  },
  "the language in Settings": {
    ...inSettings("geral"),
    group: "Idioma · Language",
    picks: ["Português", "updateSettings", patch({ language: "pt" })],
  },
  "the language in the introduction": {
    group: "Idioma · Language",
    picks: ["Português", "updateSettings", patch({ language: "pt" })],
    show: () => <Intro />,
  },
  "the look of the app": {
    ...inSettings("geral"),
    group: "Color and landscape",
    picks: ["Beach", "updateSettings", patch({ skin: "praia" })],
  },
  "the theme in Leve": {
    group: "Theme",
    picks: ["Dark", "updateSettings", patch({ theme: "dark" })],
    show: () => <LeveSettings />,
  },
  "the theme in Settings": {
    ...inSettings("geral"),
    group: "Theme",
    picks: ["Dark", "updateSettings", patch({ theme: "dark" })],
  },
  "the theme on the people's page": {
    group: "Theme",
    picks: ["Dark", "setMyTheme", { theme: "dark" }],
    show: () => <PeopleRolesPage />,
  },
  "what a message on WhatsApp does": {
    group: "When a message arrives",
    picks: ["Only keeps it", "settings", { inbound: "store" }],
    show: () => (
      <InboundCard
        n={SHOP}
        onSettings={(change) => {
          asked("settings", change);
        }}
      />
    ),
  },
  "what an agent may do with a service": {
    group: "Tasks",
    picks: ["Writes", "access", "write"],
    show: () => (
      <AccessPill
        label="Tasks"
        onChange={(level) => {
          asked("access", level);
        }}
        options={[
          { label: "Nothing", tone: "off", value: "none" },
          { label: "Reads", tone: "read", value: "read" },
          { label: "Writes", tone: "write", value: "write" },
        ]}
        value="none"
      />
    ),
    under: () => document.querySelector(".pill-pick__btn"),
  },
  "what this device is told of": {
    group: "Notices with the app closed",
    picks: ["Everything", "choosePush", "all"],
    show: () => <PushCard />,
  },
  "which of the two apps it is": {
    ...inSettings("geral"),
    group: "How it looks",
    picks: ["Simple", "updateSettings", patch({ viewMode: "leve" })],
  },
  "whose an account is": {
    group: "Whose account it is",
    picks: [
      "Each person’s",
      "setConnectorScope",
      { id: "t1", scope: "person" },
    ],
    show: () => <ConnectorDetails c={TASKS} onClose={vi.fn<() => void>()} />,
  },
  "whose an account is, in Leve": {
    group: "Whose account it is",
    picks: [
      "Each person’s",
      "setConnectorScope",
      { id: "t1", scope: "person" },
    ],
    show: () => <ServicesPage />,
    under: () =>
      [...document.querySelectorAll("button")].find((b) =>
        b.textContent.includes("Tasks")
      ),
  },
};

let root: Root;
const settled = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const open = async (screen: Omit<Screen, "picks">): Promise<void> => {
  const real = initialState();
  const settings = { ...real.settings, ...screen.settings };
  state = {
    ...real,
    agents: [LIA],
    computers: [],
    connectors: [TASKS],
    isolatedComputers: true,
    people: [ANA, BIA],
    ready: true,
    settings: {
      ...settings,
      engines: {
        ...settings.engines,
        claude: { ...settings.engines.claude, installed: true, loggedIn: true },
      },
      language: "en",
    },
    you: "ana",
    ...screen.state,
  };
  await settled(() => {
    root.render(screen.show());
  });
  await settled(() => {
    screen.under?.()?.click();
  });
};
const nameOf = (group: Element): string | undefined =>
  group.getAttribute("aria-label") ??
  document.querySelector(
    `[id="${group.getAttribute("aria-labelledby") ?? ""}"]`
  )?.textContent;
const groupOf = (name: string): Element =>
  [...document.querySelectorAll('[role="radiogroup"]')].find(
    (group) => nameOf(group) === name
  )!;
// Each option the keys go through.
const walk = async (...keys: string[]): Promise<string[]> => {
  const been: string[] = [];
  for (const key of keys) {
    // oxlint-disable-next-line no-await-in-loop -- one key after the other
    await press(key);
    been.push(active().textContent);
  }
  return been;
};

beforeEach(() => {
  setLang("en");
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  byMouse = false;
  // A window that closed goes on holding back an Enter until it is let go: the next test's too.
  window.dispatchEvent(
    Object.assign(new window.Event("keyup"), { key: "Enter" })
  );
  await focus(undefined);
  await settled(() => {
    root.unmount();
  });
});

describe("where a pick is saved at once, or asks first", () => {
  it.each(Object.entries(SCREENS))(
    "the arrows only move over %s",
    async (_, screen) => {
      await open(screen);
      const group = groupOf(screen.group);
      const options = [
        ...group.querySelectorAll('[role="radio"]:not(:disabled)'),
      ].map((option) => option.textContent);
      const picked = (): (string | null)[] =>
        [...group.querySelectorAll('[role="radio"]')].map((option) =>
          option.getAttribute("aria-checked")
        );
      const before = picked();
      asked.mockClear();
      await focus(group.querySelector('[role="radio"][tabindex="0"]')!);
      const down = await walk(...options.map(() => "ArrowDown"));
      const back = await walk(...options.map(() => "ArrowLeft"));
      expect(new Set(down)).toStrictEqual(new Set(options));
      expect(new Set(back)).toStrictEqual(new Set(options));
      await expect(walk("End", "Home")).resolves.toStrictEqual([
        options.at(-1),
        options[0],
      ]);
      await settled(vi.fn<() => void>());
      expect(asked).not.toHaveBeenCalled();
      expect(picked()).toStrictEqual(before);

      const [option, ...what] = screen.picks;
      const at = options.findIndex((text) => text.startsWith(option));
      await walk(...options.slice(0, at).map(() => "ArrowRight"));
      expect(active().textContent).toBe(options[at]);
      await press(" ");
      await settled(vi.fn<() => void>());
      expect(
        asked.mock.calls.map((call) => call.slice(0, what.length))
      ).toContainEqual(what);
    }
  );
});

describe("in a form", () => {
  it("the arrows pick how a routine repeats, and nothing is saved", async () => {
    await open({
      group: "Repeat",
      show: () => <RoutinesPage />,
      under: () =>
        [...document.querySelectorAll("button")].find((b) =>
          b.textContent.includes("New routine")
        ),
    });
    const group = groupOf("Repeat");
    const picked = (): string | undefined =>
      group.querySelector('[aria-checked="true"]')?.textContent;
    const options = [...group.querySelectorAll('[role="radio"]')].map(
      (option) => option.textContent
    );
    asked.mockClear();
    await focus(group.querySelector('[tabindex="0"]')!);
    expect([active().textContent, picked()]).toStrictEqual([
      options[0],
      options[0],
    ]);
    for (const [key, option] of [
      ["ArrowRight", options[1]],
      ["End", options.at(-1)],
      ["ArrowRight", options[0]],
      ["ArrowLeft", options.at(-1)],
      ["Home", options[0]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one key after the other
      await press(key);
      expect([active().textContent, picked()]).toStrictEqual([option, option]);
    }
    // The field that comes after is one Tab away, whatever option is picked.
    await press("ArrowRight");
    await press("Tab");
    expect(group.contains(active())).toBeFalsy();
    expect(asked).not.toHaveBeenCalled();
  });

  it("the arrows pick the effort of an agent that isn't created yet", async () => {
    await open({ group: "Reasoning effort", show: () => <AgentPage /> });
    const group = groupOf("Reasoning effort");
    asked.mockClear();
    await focus(group.querySelector('[tabindex="0"]')!);
    await press("End");
    expect(group.querySelector('[aria-checked="true"]')).toBe(active());
    expect(asked).not.toHaveBeenCalled();
  });

  // Who gets in is a permission, and in this form the arrows don't pick.
  it("the arrows only move over who gets into a folder, and it still follows the one above", async () => {
    const above: DocFolder = {
      access: { ...noAccess(), everyone: "view" },
      createdAt: 1,
      createdBy: "ana",
      id: "f1",
      name: "Finance",
      needsApproval: false,
      parentId: null,
      privateTo: null,
      rule: "",
    };
    const inside = {
      ...above,
      access: null,
      id: "f2",
      name: "Invoices",
      parentId: "f1",
    };
    const closed = vi.fn<() => void>();
    await open({
      group: "Bia",
      show: () => (
        <FolderAccessSheet
          folder={inside}
          folders={[above, inside]}
          onClose={closed}
        />
      ),
    });
    const groups = [...document.querySelectorAll('[role="radiogroup"]')];
    expect(groups.map(nameOf)).toStrictEqual(
      expect.arrayContaining(["Bia", "The whole company"])
    );
    asked.mockClear();
    for (const group of groups) {
      // oxlint-disable-next-line no-await-in-loop -- one group after the other
      await focus(group.querySelector('[tabindex="0"]')!);
      // oxlint-disable-next-line no-await-in-loop -- one group after the other
      await walk("ArrowRight", "ArrowLeft", "End", "Home");
    }
    await settled(() => {
      button("Done")?.click();
    });
    expect(closed).toHaveBeenCalledOnce();
    expect(asked).not.toHaveBeenCalled();

    await focus(groupOf("Bia").querySelector('[tabindex="0"]')!);
    await expect(walk("ArrowRight")).resolves.toStrictEqual(["Edits"]);
    await press(" ");
    await settled(() => {
      button("Done")?.click();
    });
    expect(asked.mock.calls).toStrictEqual([
      [
        "docFolderSave",
        { accessChange: { people: { bia: "edit" } }, id: "f2" },
      ],
    ]);
  });
});

const button = (text: string): HTMLElement | undefined =>
  [...document.querySelectorAll("button")].find((b) =>
    [b.textContent, b.getAttribute("title")].includes(text)
  );
// Every option of a group, one after the other, until the one it began at.
const around = async (name: string, key: string): Promise<void> => {
  const group = groupOf(name);
  const count = group.querySelectorAll('[role="radio"]').length;
  await focus(group.querySelector('[tabindex="0"]')!);
  const been = await walk(...Array.from({ length: count }, () => key));
  expect(new Set(been).size).toBe(count);
};
const ROOMS = [
  { id: "dm", kind: "dm", members: ["a1"], name: "a1" },
  { id: "sales", kind: "channel", members: ["a1", "a2"], name: "sales" },
  { id: "desk", kind: "channel", members: ["a1", "a2"], name: "desk" },
] satisfies [Conversation, Conversation, Conversation];
const LeadField = (): ReactNode => {
  const [picked, setPicked] = useState<Answering>();
  return (
    <>
      <ChannelAnswersField
        conv={ROOMS[1]}
        now={{ agentId: "a2", answers: "lead" }}
        onChange={setPicked}
        picked={picked}
      />
      <output>{JSON.stringify(picked)}</output>
    </>
  );
};
// What is in the field of a colleague's question for an answer that isn't one of the options.
const written = (): string | undefined =>
  document.querySelector<HTMLInputElement>(".lvt-h-question__other input")
    ?.value;

// The field to find one of a colleague's models.
const find = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(".lv-brain__find")!;

const type = async (into: Element, value: string): Promise<void> => {
  // linkedom gives no type to an input that says none, and React then hears nothing of what is typed in it.
  into.setAttribute("type", into.getAttribute("type") ?? "text");
  await settled(() => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(into, value);
    into.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

// What the form of a routine sends to be saved.
const saved = async (): Promise<unknown> => {
  asked.mockClear();
  await settled(() => {
    button("Save")?.click();
  });
  return asked.mock.calls.find(([method]) => method === "saveRoutine")?.[1];
};

interface Answer {
  refuse: (why: Error) => void;
  save: () => void;
}
// The option that is picked on that screen.
const option = (name: string): Element | undefined => {
  const { group, picks } = SCREENS[name]!;
  return [...groupOf(group).querySelectorAll('[role="radio"]')].find((one) =>
    one.textContent.startsWith(picks[0])
  );
};
const sentTo = (method: string): unknown[] =>
  asked.mock.calls.filter(([what]) => what === method);
// What the server says to it, once the test does.
const answerTo = (method: string): Answer => {
  const answer: Answer = {
    refuse: vi.fn<Answer["refuse"]>(),
    save: vi.fn<Answer["save"]>(),
  };
  answers[method] = new Promise<void>((resolve, reject) => {
    answer.refuse = reject;
    answer.save = resolve;
  });
  return answer;
};
const save = async (
  name: string,
  answer: Answer,
  after: Partial<State>
): Promise<void> => {
  await settled(() => {
    answer.save();
  });
  await settled(() => {
    state = { ...state, ...after };
    root.render(SCREENS[name]!.show());
  });
};
// Up to the pick, with the server yet to answer it.
const pick = async (name: string, method: string): Promise<Answer> => {
  const answer = answerTo(method);
  await open(SCREENS[name]!);
  asked.mockClear();
  await focus(option(name));
  await press(" ");
  expect(sentTo(method)).toHaveLength(1);
  return answer;
};
// Of the roles, which can't be picked.
const off = (): boolean[] =>
  [...groupOf("Role").querySelectorAll('[role="radio"]')].map((one) =>
    one.matches(":disabled")
  );
// The choices of a model given up on, and open again.
const reopen = async (): Promise<void> => {
  await focus(button("Not now"));
  await press("Enter");
  await press("Enter");
};
const pill = (): HTMLElement =>
  document.querySelector<HTMLElement>(".pill-pick__btn")!;
const isOpen = (): boolean => pill().getAttribute("aria-expanded") === "true";
// With the menu open, and the keyboard on an option that Space would pick.
const enter = async (): Promise<void> => {
  await open(SCREENS["what an agent may do with a service"]!);
  asked.mockClear();
  await focus(groupOf("Tasks").querySelector('[tabindex="0"]')!);
  await press("End");
  expect([isOpen(), active().textContent]).toStrictEqual([true, "Writes"]);
};

// The browser takes the keyboard from what is disabled, hidden or taken off the page, and the next Tab starts again from
// the top. Here it stays where the pick was made or, when that goes, on what is there in its place.
describe("the place of whoever picks with the keyboard, where it is saved at once", () => {
  // `after`: what the page is once it is saved. `place`: what has the keyboard by then.
  const SAVED: {
    after: Partial<State>;
    method: string;
    screen: string;
    place: () => Element | null | undefined;
  }[] = [
    {
      after: { connectors: [{ ...TASKS, scope: "person" }] },
      method: "setConnectorScope",
      screen: "whose an account is",
      place: () => option("whose an account is"),
    },
    {
      after: { people: [ANA, { ...BIA, role: "admin" }] },
      method: "setRole",
      screen: "a person's role",
      place: () => option("a person's role"),
    },
    {
      after: { agents: [{ ...LIA, modelId: "haiku" }] },
      method: "setAgentModels",
      screen: "a colleague's model",
      place: () => document.querySelector(".lv-brain__now button"),
    },
  ];
  afterEach(() => {
    for (const { method } of SAVED) {
      Reflect.deleteProperty(answers, method);
    }
  });

  it.each(SAVED)(
    "is kept on $screen while it is saved, and nothing more is sent",
    async ({ after, method, place, screen }) => {
      const answer = await pick(screen, method);
      const picked = option(screen);
      expect(active()).toBe(picked);
      expect(picked?.getAttribute("aria-disabled")).toBe("true");
      await press(" ");
      await press("Enter");
      // Nor on another option, which the arrows still go to.
      await press("ArrowUp");
      expect(active()).not.toBe(picked);
      expect(active().getAttribute("role")).toBe("radio");
      await press(" ");
      await press("ArrowDown");
      expect(active()).toBe(picked);
      expect(sentTo(method)).toHaveLength(1);

      await save(screen, answer, after);
      expect(place()).toBeInstanceOf(window.Element);
      expect(active()).toBe(place());
      expect(active().getAttribute("aria-disabled")).toBeNull();
      // The Enter that picked it, still held down, does nothing more.
      await press("Enter", { repeat: true });
      expect(active()).toBe(place());
      expect(sentTo(method)).toHaveLength(1);
    }
  );

  it.each(SAVED)(
    "is kept on $screen when the server refuses, and it can be picked again",
    async ({ method, screen }) => {
      const answer = await pick(screen, method);
      await settled(() => {
        answer.refuse(new Error("Not now."));
      });
      const picked = option(screen);
      expect(document.body.textContent).toContain("Not now.");
      expect(active()).toBe(picked);
      expect(picked?.getAttribute("aria-checked")).toBe("false");
      expect(picked?.getAttribute("aria-disabled")).toBeNull();
      await press("Enter", { repeat: true });
      expect(sentTo(method)).toHaveLength(1);
      await press("Enter");
      expect(sentTo(method)).toHaveLength(2);
    }
  );

  it.each(SAVED)(
    "is where whoever went on from $screen is by then",
    async ({ after, method, screen }) => {
      const answer = await pick(screen, method);
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      await focus(elsewhere);
      await save(screen, answer, after);
      expect(active()).toBe(elsewhere);
      elsewhere.remove();
    }
  );

  it("goes to the choices of a colleague's model and, given up on, back", async () => {
    await open({ group: "Model", show: () => <Colleague id="a1" /> });
    const change = (): Element | null =>
      document.querySelector(".lv-brain__now button");
    asked.mockClear();
    await focus(change()!);
    await press("Enter");
    const choices = document.querySelector(".lv-brain__pick");
    expect(choices?.contains(active())).toBeTruthy();
    // Still held down, it picks none of them, nor opens the field for another where none is listed yet.
    await press("Enter", { repeat: true });
    expect(change()).toBeNull();
    await focus(document.querySelector(".lv-brain__opt--other")!);
    await press("Enter", { repeat: true });
    expect(document.querySelector(".lv-brain__custom")).toBeNull();
    await focus(button("Not now"));
    await press("Enter", { repeat: true });
    expect(change()).toBeNull();
    await press("Enter");
    expect(active()).toBe(change());
    await press("Enter", { repeat: true });
    expect(active()).toBe(change());
    expect(sentTo("setAgentModels")).toHaveLength(0);
  });

  // With one program and more models than fit, the first thing there is the field to find one.
  it("isn't the field to find a model for a finger, whose phone would open its keyboard", async () => {
    answers.engineModels = {
      models: Array.from({ length: 9 }, (_, at) => `model-${at + 1}`),
    };
    const { engines } = initialState().settings;
    await open({
      ...SCREENS["a colleague's model"]!,
      settings: {
        engines: {
          ...engines,
          claude: { ...engines.claude, route: "gateway" },
        },
      },
    });
    await reopen();
    expect(active()).toBe(find());
    byMouse = true;
    await reopen();
    expect(document.querySelector(".lv-brain__pick")).not.toBeNull();
    expect(active()).toBe(groupOf("Model").querySelector('[tabindex="0"]'));
  });

  it("is kept on the button of a model written by hand", async () => {
    const answer = answerTo("setAgentModels");
    await open(SCREENS["a colleague's model"]!);
    await settled(() => {
      document.querySelector<HTMLElement>(".lv-brain__opt--other")?.click();
    });
    await type(document.querySelector(".lv-brain__custom input")!, "opus-9");
    const use = document.querySelector(".lv-brain__custom button")!;
    await focus(use);
    asked.mockClear();
    const submit = async (): Promise<void> => {
      await settled(() => {
        document
          .querySelector(".lv-brain__custom")!
          .dispatchEvent(
            new window.Event("submit", { bubbles: true, cancelable: true })
          );
      });
    };
    await submit();
    await submit();
    expect(sentTo("setAgentModels")).toHaveLength(1);
    expect(active()).toBe(use);
    await settled(() => {
      answer.save();
    });
    expect(active()).toBe(document.querySelector(".lv-brain__now button"));
  });

  it("is nowhere among the roles for whoever can't give another", async () => {
    await open(SCREENS["a person's role"]!);
    // The owner's is nobody's to give.
    expect(off()).toStrictEqual([true, false, false]);
    const LEO: Person = { about: "", id: "leo", name: "Leo", role: "admin" };
    await open({
      ...SCREENS["a person's role"]!,
      state: { people: [ANA, BIA, LEO], you: "leo" },
    });
    expect(off()).toStrictEqual([true, true, true]);
  });
});

describe("the keyboard's place as the menu of a level closes", () => {
  it.each([" ", "Enter"])(
    "is its button, after a pick with %j",
    async (key) => {
      await enter();
      await press(key);
      expect(asked.mock.calls).toStrictEqual([["access", "write"]]);
      expect(isOpen()).toBeFalsy();
      expect(active()).toBe(pill());
      // Still held down, it doesn't open the menu again.
      await press("Enter", { repeat: true });
      expect(isOpen()).toBeFalsy();
      await press("Enter");
      expect(isOpen()).toBeTruthy();
    }
  );

  it("is its button, after the level it already had", async () => {
    await enter();
    await press("Home");
    await press(" ");
    expect(asked).not.toHaveBeenCalled();
    expect(isOpen()).toBeFalsy();
    expect(active()).toBe(pill());
  });

  it("is its button, after Esc", async () => {
    await enter();
    await press("Escape");
    expect(asked).not.toHaveBeenCalled();
    expect(isOpen()).toBeFalsy();
    expect(active()).toBe(pill());
  });

  it("is its button, after the page moves under it", async () => {
    await enter();
    await settled(() => {
      window.dispatchEvent(new window.Event("scroll"));
    });
    expect(isOpen()).toBeFalsy();
    expect(active()).toBe(pill());
  });

  it("is where whoever left the menu is by then", async () => {
    await enter();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    await focus(elsewhere);
    await press("Escape");
    expect(isOpen()).toBeFalsy();
    expect(active()).toBe(elsewhere);
    elsewhere.remove();
  });

  it("is left to a click outside", async () => {
    await enter();
    await settled(() => {
      document.body.dispatchEvent(
        new window.Event("mousedown", { bubbles: true })
      );
    });
    expect(isOpen()).toBeFalsy();
    expect(active()).not.toBe(pill());
  });
});

// The arrows pick each option they go by, and an option may put other fields under it: whoever goes around them all and
// comes back to where they were finds what was there.
describe("the way back in a form", () => {
  const THEO: Agent = { ...LIA, handle: "theo", id: "a2", name: "Theo" };
  const READS: Connector = {
    ...TASKS,
    tools: ["list_tasks", "read_task"].map((name) => ({
      cls: "read",
      description: "",
      enabled: true,
      highRisk: false,
      isNew: false,
      name,
    })),
  };
  const WEEKLY: Routine = {
    agentId: "a1",
    conversationId: "desk",
    createdAt: 1,
    enabled: false,
    id: "r1",
    name: "Stuck orders",
    owner: "ana",
    prompt: "See what is stuck.",
    schedule: { days: [1, 3], time: "09:00", times: ["09:00", "14:00"] },
    scope: "me",
  };
  const edit = async (
    routine: Routine,
    connectors: Connector[] = [TASKS, { ...READS, id: "t2" }]
  ): Promise<void> => {
    await open({
      group: "",
      show: () => <RoutinesPage />,
      state: {
        agents: [LIA, THEO],
        connectors,
        conversations: ROOMS,
        routines: [routine],
      },
      under: () => button("List"),
    });
    // It is off, so that its line has the button.
    await settled(() => {
      document.querySelector<HTMLElement>(".rt-offbtn")?.click();
    });
    await settled(() => {
      button("Edit")?.click();
    });
  };

  it.each([
    ["Repeat", WEEKLY],
    ["Repeat", { ...WEEKLY, schedule: { ...WEEKLY.schedule, monthDay: 31 } }],
    [
      "Repeat",
      {
        ...WEEKLY,
        schedule: { date: "2099-03-02", days: [1], once: true, time: "09:00" },
      },
    ],
    ["When it runs", WEEKLY],
    [
      "When it runs",
      {
        ...WEEKLY,
        trigger: {
          args: { label: "agent" },
          connectorId: "t2",
          everyMinutes: 60,
          kind: "poll",
          tool: "read_task",
        },
      },
    ],
    ["When it runs", { ...WEEKLY, trigger: { kind: "quiet", minutes: 240 } }],
    ["Who does it", WEEKLY],
    ["Whose it is", { ...WEEKLY, conversationId: "" }],
  ] satisfies [string, Routine][])(
    "leaves a routine as it was after all of %s, %#",
    async (name, routine) => {
      await edit(routine);
      await around(name, "ArrowRight");
      await around(name, "ArrowLeft");
      const { schedule, ...rest } = routine;
      const { time, times = [time] } = schedule;
      await expect(saved()).resolves.toMatchObject({
        routine: {
          ...rest,
          conversationId: routine.conversationId || "dm",
          schedule: { ...schedule, times },
          trigger: routine.trigger,
        },
      });
    }
  );

  it("keeps the times of a routine that goes from a day of the month to days of the week", async () => {
    await edit({ ...WEEKLY, schedule: { ...WEEKLY.schedule, monthDay: 5 } });
    const group = groupOf("Repeat");
    await focus(group.querySelector('[tabindex="0"]')!);
    // Past once and a date, which have one time only.
    await expect(
      walk("ArrowRight", "ArrowRight", "ArrowRight")
    ).resolves.toStrictEqual(["Once", "On a date", "Every week"]);
    await expect(saved()).resolves.toMatchObject({
      routine: {
        schedule: { days: [1, 2, 3, 4, 5], times: ["09:00", "14:00"] },
      },
    });
  });

  it("keeps the time changed on the way, and not the list that began with another", async () => {
    await edit(WEEKLY);
    const group = groupOf("Repeat");
    await focus(group.querySelector('[tabindex="0"]')!);
    await expect(walk("ArrowRight", "ArrowRight")).resolves.toStrictEqual([
      "Monthly",
      "Once",
    ]);
    await type(document.querySelector('input[type="time"]')!, "11:00");
    await focus(group.querySelector('[tabindex="0"]')!);
    await expect(walk("Home")).resolves.toStrictEqual(["Every week"]);
    await expect(saved()).resolves.toMatchObject({
      routine: { schedule: { days: [1, 3], time: "11:00", times: ["11:00"] } },
    });
  });

  it("doesn't keep the channel of an agent for another one", async () => {
    await edit(WEEKLY);
    state = {
      ...state,
      conversations: [
        ...ROOMS,
        { id: "dm-theo", kind: "dm", members: ["a2"], name: "a2" },
      ],
    };
    await focus(groupOf("Who does it").querySelector('[tabindex="0"]')!);
    // Theo is in the channel too, and nobody said he posts there.
    await press("ArrowRight");
    await expect(saved()).resolves.toMatchObject({
      routine: { agentId: "a2", conversationId: "dm-theo" },
    });
  });

  it("keeps what was typed to find a model, for each of a colleague's programs", async () => {
    const { engines } = initialState().settings;
    const ready = {
      installed: true,
      loggedIn: true,
      route: "gateway",
    } as const;
    answers.engineModels = {
      models: Array.from({ length: 9 }, (_, at) => `model-${at + 1}`),
    };
    await open({
      group: "Program",
      settings: {
        engines: {
          ...engines,
          codex: { ...engines.codex, ...ready },
          opencode: { ...engines.opencode, ...ready },
        },
      },
      show: () => <Colleague id="a1" />,
      under: () => document.querySelector(".lv-brain__now button"),
    });
    const listed = (): number =>
      groupOf("Model").querySelectorAll('[role="radio"]').length;
    await focus(groupOf("Program").querySelector('[tabindex="0"]')!);
    const [first, second] = await walk("ArrowRight", "ArrowRight");
    expect(new Set([first, second, "Claude Code"]).size).toBe(3);
    await type(find(), "-3");
    expect(listed()).toBe(1);
    // Each program has its own models: what finds one says nothing of another's.
    await expect(walk("ArrowLeft")).resolves.toStrictEqual([first]);
    expect([find().value, listed()]).toStrictEqual(["", 9]);
    await expect(walk("ArrowRight")).resolves.toStrictEqual([second]);
    expect([find().value, listed()]).toStrictEqual(["-3", 1]);
  });

  it("takes a connector that got there after the option was left", async () => {
    await edit(WEEKLY, []);
    await around("When it runs", "ArrowRight");
    await settled(() => {
      state = { ...state, connectors: [{ ...READS, id: "t2" }] };
      root.render(<RoutinesPage />);
    });
    await press("ArrowRight");
    await expect(saved()).resolves.toMatchObject({
      routine: { trigger: { connectorId: "t2", kind: "poll" } },
    });
  });

  it("brings back the agent that leads a channel", async () => {
    await open({
      group: "",
      show: () => <LeadField />,
      state: { agents: [LIA, THEO] },
    });
    const [group] = document.querySelectorAll('[role="radiogroup"]');
    await focus(group!.querySelector('[tabindex="0"]')!);
    await walk("ArrowRight", "ArrowRight", "ArrowRight");
    expect(
      JSON.parse(document.querySelector("output")!.textContent)
    ).toStrictEqual({ agentId: "a2", answers: "lead" });
  });

  it("keeps an answer written by hand, and sends it only while it is the one picked", async () => {
    await open({
      group: "",
      show: () => <QuestionPage id="q1" />,
      state: {
        inbox: {
          approvals: [],
          questions: [
            {
              agentId: "a1",
              answers: [{ other: "7%" }],
              askedTo: "ana",
              createdAt: 1,
              deadlineAt: 2,
              decisions: [
                {
                  kind: "single",
                  options: [{ label: "5%" }, { label: "10%" }],
                  question: "Which discount?",
                },
              ],
              id: "q1",
              requestedBy: "bia",
              state: "open",
              text: "Which discount?",
            },
          ],
        },
      },
    });
    expect(written()).toBe("7%");
    await around("Which discount?", "ArrowRight");
    expect(written()).toBe("7%");
    await press("ArrowLeft");
    expect([active().textContent, written()]).toStrictEqual(["10%", undefined]);
    asked.mockClear();
    await settled(() => {
      document
        .querySelector("form")!
        .dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true })
        );
    });
    const [, sent] = asked.mock.calls.find(
      ([method]) => method === "answerQuestion"
    )!;
    expect(JSON.stringify(sent)).toContain("10%");
    expect(JSON.stringify(sent)).not.toContain("7%");
  });
});
