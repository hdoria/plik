// The fields where Enter saves or sends what is written. The Enter that only ends a character being composed, such as an
// accent, or a word in Japanese, is the keyboard's: nothing is saved with the word half done, the field keeps the focus,
// and the page leaves the key alone. A new one does what it always did. So where it is Ctrl or ⌘ and Enter. A field in a
// form is sent by the browser itself, which sends nothing with that key. The search and pick lists have
// test/held-enter-ui.test.tsx, and what Esc does while composing test/accent-esc-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Unsent } from "../src/renderer/src/components/TeamCardComments";
import type { State } from "../src/renderer/src/store";
import type { ChangeBoard } from "../src/renderer/src/team-board";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, DocsTree } from "../src/shared/docs";
import { setLang } from "../src/shared/lang";
import type { PeopleAndRoles } from "../src/shared/people-view";
import type { Method, Result } from "../src/shared/rpc";
import type { TeamBoard } from "../src/shared/team-board";
import type { TeamView } from "../src/shared/teams";
import type { Agent, Conversation, Person } from "../src/shared/types";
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
  unobserve = vi.fn<() => void>();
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
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  // Of the link of an invite.
  location: { origin: "https://team.example", pathname: "/" },
  tucano: {},
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
const { active, focus, press } = keyboardOf(dom);
focusShows(window);
Object.assign(window.HTMLElement.prototype, {
  // linkedom leaves the focus where it is.
  blur: () => {
    document.body.focus();
  },
  // Nor does it know of what is selected in a field, which React puts back.
  selectionEnd: 0,
  selectionStart: 0,
  setSelectionRange: vi.fn<() => void>(),
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
// Its name is what the windows that delete it for good ask for.
const CAF: Agent = {
  archived: true,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "caf",
  id: "a1",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "caf",
  role: "",
  used: 0,
};
const SALES: Conversation = {
  createdBy: "ana",
  id: "c1",
  kind: "channel",
  members: [],
  name: "sales",
};
const FOLDER: DocFolder = {
  access: { ...noAccess(), everyone: "edit" },
  createdAt: 1,
  createdBy: "person:ana",
  id: "f1",
  name: "Contracts",
  needsApproval: true,
  parentId: null,
  privateTo: null,
  rule: "",
};
const TREE: DocsTree = {
  can: { f1: "edit" },
  dates: [],
  docs: [],
  folders: [FOLDER],
  forAll: [],
};
const BOARD: TeamBoard = {
  cards: [],
  columns: [],
  id: "t1",
  name: "Sales",
  people: ["ana"],
  right: "cards",
};
const NUMBER: WhatsAppNumber = {
  access: [],
  chats: [],
  createdAt: 1,
  description: "",
  id: "n1",
  kind: "qr",
  name: "Shop",
  newToday: 0,
  revision: "r1",
  sentToday: 0,
  settings: defaultSettings(),
  status: "disconnected",
};
const PEOPLE: PeopleAndRoles = {
  access: {
    id: "ana",
    permissions: ["invite_members", "manage_roles"],
    role: "owner",
    roles: [],
  },
  members: [],
  people: [{ id: "ana", name: "Ana", permissions: [], role: "owner" }],
  roles: [],
};
const TEAM: TeamView = {
  agents: [],
  channels: [],
  createdAt: 1,
  id: "t1",
  name: "caf",
  people: [],
  right: "edit",
  updatedAt: 1,
};
const INVITE = { code: "CODE", expiresAt: 1, id: "i1" };
const WIKI: Result<"wiki"> = {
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
};
const ANSWERS: Record<string, unknown> = {
  createChannel: "c2",
  createInvite: INVITE,
  invitePerson: INVITE,
  openInvites: [],
  peopleAndRoles: PEOPLE,
  saveTeam: TEAM,
  teams: [],
  whatsappConnect: NUMBER,
  whatsappState: { numbers: [NUMBER] },
  wiki: WIKI,
  wikiSources: [],
};
// What was asked of the server.
const asked = vi.fn<(method: string, params?: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      asked(method, params);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each part reads its own answer
      return ANSWERS[method] as never;
    }
  ),
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { AgentArchiveDialog } =
  await import("../src/renderer/src/components/AgentArchive");
const { confirmDeleteAgent, Dialogs } =
  await import("../src/renderer/src/components/Dialogs");
const { DocFolderView } =
  await import("../src/renderer/src/components/docs/DocFolder");
const { InviteDialogs } =
  await import("../src/renderer/src/components/InviteFlow");
const { NameModal } = await import("../src/renderer/src/components/People");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { TeamCardComments } =
  await import("../src/renderer/src/components/TeamCardComments");
const { TeamWhatsApp } =
  await import("../src/renderer/src/components/WhatsApp");
const { DigitsField, DraftText } =
  await import("../src/renderer/src/components/WhatsAppParts");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

// What a page starts with: one test saves the name of the company in it.
const OPENING = getState();
const close = vi.fn<() => void>();
const DeletedForGood: ComponentType = () => (
  <>
    <button
      onClick={() => {
        void confirmDeleteAgent(CAF);
      }}
      type="button"
    >
      Ask
    </button>
    <Dialogs />
  </>
);
const change: ChangeBoard = async (work) => ({
  ok: true,
  value: await work(),
});
const CommentsOfACard: ComponentType = () => {
  const [unsent, setUnsent] = useState<Unsent>({});
  return (
    <TeamCardComments
      board={BOARD}
      change={change}
      names={() => "Ana"}
      opened={{ comments: [], id: "k1" }}
      say={vi.fn<() => void>()}
      setUnsent={setUnsent}
      unsent={unsent}
    />
  );
};

interface Field {
  at: string;
  // The buttons that open it, one after the other.
  opens?: string[];
  // What Enter asks of the server.
  saves: [method: string, params: unknown];
  show: () => ReactNode;
  // Only where the data is in SQLite.
  sqlite?: true;
  state?: Partial<State>;
  // What has to be held down with Enter.
  with?: { ctrlKey: true } | { metaKey: true };
  word?: string;
}
const FIELDS: Record<string, Field> = {
  "a comment on a card of the team": {
    at: ".tb-say textarea",
    saves: [
      "saveTeamCardComment",
      { card: "k1", id: undefined, team: "t1", text: "caf", was: undefined },
    ],
    show: () => <CommentsOfACard />,
    with: { ctrlKey: true },
  },
  "a link for the wiki": {
    at: 'input[aria-describedby="wiki-public-link-notice"]',
    saves: ["wikiAddLink", expect.objectContaining({ url: "caf" })],
    show: () => <WikiView />,
    state: { view: { kind: "wiki", tab: "sources" } },
  },
  "a note for the wiki": {
    at: 'input[placeholder^="Helen"]',
    saves: ["wikiAddNote", expect.objectContaining({ text: "caf" })],
    show: () => <WikiView />,
    state: { view: { kind: "wiki", tab: "sources" } },
  },
  "a number of WhatsApp's limits": {
    at: ".wa-digits",
    saves: ["kept", 25],
    show: () => (
      <DigitsField
        label="A day"
        onCommit={(n) => {
          asked("kept", n);
          return n;
        }}
        value={10}
      />
    ),
    sqlite: true,
    word: "25",
  },
  "a text of a WhatsApp number": {
    at: "input",
    saves: ["kept", "caf"],
    show: () => (
      <DraftText
        label="Name"
        maxLength={60}
        onCommit={(text) => {
          asked("kept", text);
        }}
        value="Shop"
      />
    ),
  },
  "my name, on a new server": {
    at: '[role="dialog"] input',
    saves: ["setMyName", { name: "caf" }],
    show: () => <NameModal />,
    sqlite: true,
    state: { needsName: true },
  },
  "the email of who is invited": {
    at: "#invite-email",
    opens: ["Invite"],
    saves: ["invitePerson", { email: "caf@example.com", role: "member" }],
    show: () => <PeopleRolesPage />,
    word: "caf@example.com",
  },
  "the label of a channel": {
    at: 'input[aria-label="Label (optional)"]',
    saves: ["renameChannel", { id: "c1", label: "caf" }],
    show: () => <Dialogs />,
    state: { dialog: { id: "c1", kind: "settings" } },
  },
  "the name of a new channel": {
    at: '[role="dialog"] input',
    saves: ["createChannel", { name: "caf" }],
    show: () => <Dialogs />,
    state: { dialog: { kind: "new-channel" } },
  },
  "the name of a role": {
    at: '[role="dialog"] input',
    opens: ["New role"],
    saves: ["saveRole", { name: "caf", permissions: [] }],
    show: () => <PeopleRolesPage />,
  },
  "the name of a team": {
    at: '[role="dialog"] input',
    opens: ["New team"],
    saves: ["saveTeam", { name: "caf" }],
    show: () => <PeopleRolesPage />,
  },
  "the name of an agent to delete for good": {
    at: '[role="dialog"] input',
    opens: ["Delete for good"],
    saves: ["deleteAgent", { id: "a1" }],
    show: () => <AgentArchiveDialog id="a1" onClose={close} />,
  },
  "the name of an agent to delete for good, in SQLite": {
    at: '[role="dialog"] input',
    opens: ["Ask"],
    saves: ["deleteAgent", { id: "a1" }],
    show: () => <DeletedForGood />,
    sqlite: true,
  },
  "the name of the company, before the first invite": {
    at: '[role="dialog"] input',
    saves: ["updateSettings", { patch: { workspaceLabel: "caf" } }],
    show: () => <InviteDialogs />,
    sqlite: true,
    state: { dialog: { kind: "invite" } },
  },
  "the phone number to connect": {
    at: ".wa-phone input",
    opens: ["Shop", "Connect with an 8-character code"],
    saves: [
      "whatsappConnect",
      { id: "n1", phone: "5511999990000", revision: "r1" },
    ],
    show: () => <TeamWhatsApp />,
    word: "5511999990000",
  },
  "the rule of a folder": {
    at: ".dc-rule textarea",
    opens: ["Write this folder's rule"],
    saves: ["docFolderSave", { id: "f1", rule: "caf" }],
    show: () => (
      <DocFolderView
        folder={FOLDER}
        tree={TREE}
        upload={{
          dismiss: vi.fn<() => void>(),
          refused: [],
          send: vi.fn<() => Promise<void>>(),
          sending: [],
        }}
        words={{ long: () => "", short: () => "" }}
      />
    ),
    with: { metaKey: true },
  },
  "the topic of a channel": {
    at: "label.field:nth-of-type(3) input",
    saves: ["setTopic", { id: "c1", topic: "caf" }],
    show: () => <Dialogs />,
    state: { dialog: { id: "c1", kind: "settings" } },
  },
  "what someone invited does": {
    at: ".grid2 label:nth-of-type(2) input",
    opens: ["Invite"],
    saves: ["invitePerson", { about: "caf", role: "member" }],
    show: () => <PeopleRolesPage />,
  },
  "what someone invited does, in SQLite": {
    at: ".grid2 label:nth-of-type(2) input",
    saves: ["createInvite", { about: "caf", role: "member" }],
    show: () => <InviteDialogs />,
    sqlite: true,
    state: {
      dialog: { kind: "invite" },
      settings: { ...OPENING.settings, workspaceLabel: "Acme" },
    },
  },
};
const METHODS: Method[] = [
  "archiveAgent",
  "createChannel",
  "deleteAgent",
  "docFolderSave",
  "invitePerson",
  "openInvites",
  "peopleAndRoles",
  "renameChannel",
  "saveRole",
  "saveTeam",
  "saveTeamCardComment",
  "setTopic",
  "teams",
  "whatsappConnect",
  "whatsappState",
  "wiki",
  "wikiAddFile",
  "wikiAddLink",
  "wikiAddNote",
  "wikiSources",
];

let root: Root;
const settled = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const isField = (v: unknown): v is { onChange: (e: unknown) => void } =>
  typeof v === "object" &&
  v !== null &&
  "onChange" in v &&
  typeof v.onChange === "function";
// The test's own document tells React of no typing: what the field does with it is called instead.
const write = async (el: Element, value: string): Promise<void> => {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps"));
  const props: unknown = Reflect.get(el, key ?? "");
  if (!isField(props)) {
    throw new Error("The field takes no words");
  }
  await settled(() => {
    props.onChange({ target: { value } });
  });
};
// What the field has written, or nothing when it isn't there.
const words = (at: string): unknown => {
  const el = document.querySelector(at);
  return el === null ? undefined : Reflect.get(el, "value");
};
const open = async (field: Field, word: string): Promise<void> => {
  const { at, opens = [], show, sqlite } = field;
  state = { ...state, ...field.state };
  const methods = word.includes("@")
    ? [...METHODS, "myEmail" as const]
    : METHODS;
  setServed(sqlite === true ? {} : { postgres: { methods } });
  setAgentAccess({ manage: true, service: "available" });
  await settled(() => {
    root.render(show());
  });
  for (const name of opens) {
    const button = [
      ...document.querySelectorAll('button, [role="button"]'),
    ].find((b) => b.textContent.trim().startsWith(name));
    expect(button).toBeDefined();
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await settled(() => {
      button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  }
  const input = document.querySelector(at);
  if (input === null) {
    throw new Error("The field isn't on the page");
  }
  await focus(input);
  await write(input, word);
};

describe("a field where Enter saves", () => {
  beforeEach(() => {
    setLang("en");
    asked.mockClear();
    state = {
      ...OPENING,
      agents: [CAF],
      conversations: [SALES],
      people: [ANA],
      ready: true,
      you: "ana",
    };
    const place = document.querySelector("#root");
    if (place === null) {
      throw new Error("The page has no root");
    }
    root = createRoot(place);
  });
  afterEach(async () => {
    await settled(() => {
      root.unmount();
    });
    setAgentAccess(undefined);
    setServed({});
    setLang("pt");
  });

  it.each(Object.entries(FIELDS))(
    "%s isn't saved with the Enter that ends a character, but with another one",
    async (_, field) => {
      const { at, saves, word = "caf" } = field;
      await open(field, word);
      asked.mockClear();
      await expect(
        press("Enter", { ...field.with, isComposing: true })
      ).resolves.toBeFalsy();
      expect(asked).not.toHaveBeenCalled();
      expect(words(at)).toBe(word);
      expect(active()).toBe(document.querySelector(at));

      await press("Enter", field.with);
      expect(asked).toHaveBeenCalledWith(...saves);
    }
  );
});
