import { createElement } from "react";
import type { FunctionComponent, ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  Agent,
  Artifact,
  Author,
  Conversation,
  Message,
  Person,
  Routine,
} from "../../core/Models";
import { NewConversationSheet } from "../Channels";
import { MessageList } from "../Chat";
import { ChatsScreen } from "../Chats";
import { PeopleContent } from "../People";
import { RoutinesScreen, TeamScreen } from "../Team";
import { clearScreen, onScreen, spoken } from "./onScreen";

// What a screen reader says of the rows with a face: the faces and the rows are the app's, and what is around them isn't.
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
// The pictures of the app are only read by the phone's own bundler.
await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  createRequire(import.meta.url).extensions[".png"] = () => null;
});
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  ...named("ActivityIndicator", "Modal", "Pressable", "RefreshControl"),
  ...named("ScrollView", "Text", "TextInput", "View"),
  Animated: { Value: class {}, View: "Animated.View" },
  AppState: { addEventListener: () => ({ remove: () => null }) },
  Easing: { bezier: () => null },
  // Only its rows, all of them.
  FlatList: ({
    data,
    renderItem,
  }: {
    data: unknown[];
    renderItem: (row: { index: number; item: unknown }) => ReactNode;
  }) => data.map((item, index) => renderItem({ index, item })),
  Keyboard: {},
  Linking: {},
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Rect: "Rect" }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-image", () => named("Image"));
vi.mock("../../app/Help", () => ({ Help: {} }));
vi.mock("../../app/Nav", () => ({
  Route: {},
  useNav: () => ({}),
  useTabShown: () => true,
}));
vi.mock("../../app/ReadAloud", () => ({ useReading: () => false }));
vi.mock("../../app/Servers", () => ({ Servers: {} }));
vi.mock("../../app/Store", () => ({
  Refusal: class {},
  useStore: () => phone.store,
}));
vi.mock("../../ui/Avatars", () => named("DrawnAgent"));
vi.mock("../../ui/Design", () => ({
  ...named("Chip", "Field", "Flow", "Icon", "IconTile", "SoftButton"),
  ...named("WorkingRing"),
  BubbleShape: () => ({}),
  GroupLabel: () => null,
  Icons: { AutoMirrored: { Rounded: {} } },
  card: () => ({}),
}));
vi.mock("../../ui/L10n", () => {
  const t = (text: string, ...said: unknown[]): string =>
    said.reduce<string>((so, one) => so.replace("%@", String(one)), text);
  return { L10n: { locale: "pt-BR" }, t, tp: t };
});
vi.mock("../../ui/Presence", () => ({
  Presence: { isWorking: () => false, line: () => "Livre" },
  Sources: { links: () => [] },
  presence: () => ({ kind: "free" }),
}));
vi.mock("../../ui/Scaffolds", () => ({
  ...named("Confirm", "Empty", "Screen", "Sheet", "TopBar"),
  useKeyboardHeight: () => 0,
}));
vi.mock("../../ui/Theme", () => ({
  Theme: { agent: () => "" },
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({ agentSoft: () => "", agentText: () => "" }),
}));
vi.mock("../../ui/When", () => ({ When: { ago: () => "agora" } }));
vi.mock("../AgentEditor", () => named("AgentEditor"));
vi.mock("../AgentMemories", () => named("AgentMemoriesOf"));
vi.mock("../AgentPanels", () => named("SummarySheet"));
vi.mock("../AgentTest", () =>
  named("AgentInTest", "AgentInTestOver", "TestBadge")
);
vi.mock("../AgentTransfer", () => named("AgentExport", "AgentImport"));
vi.mock("../Artifacts", () => named("ArtifactStrip"));
vi.mock("../Computers", () => ({}));
vi.mock("../Find", () => named("FindResults"));
vi.mock("../Home", () => ({ LocalServersHolder: {} }));
vi.mock("../Invites", () => ({
  ...named("InviteMaker", "InvitesCard", "SharedInviteCard"),
  startsInvites: () => false,
  useInviteAccess: () => ({ rights: () => null }),
}));
vi.mock("../Join", () => named("NameSheet"));
vi.mock("../OpenRoutine", () => ({
  ...named("OpenRoutine"),
  opens: () => false,
}));
vi.mock("../Paused", () => named("AgentsPaused", "PausedNow", "PausedOver"));
vi.mock("../Proposals", () => named("ChatProposal"));
vi.mock("../Replies", () => named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts"));
vi.mock("../RoutineEditor", () => named("RoutineEditor"));
vi.mock("../TalkComposer", () => named("Composer"));
vi.mock("../TalkText", async () => {
  const { createElement: element } =
    await vi.importActual<typeof import("react")>("react");
  return {
    TalkText: ({ text }: { text: string }) => element("Text", null, text),
  };
});
vi.mock("../TeamKit", () => ({
  ...named("FormButton", "FormColumn", "FormError", "FormField", "FormSection"),
  ...named("RoundInkButton", "SegmentedTrack", "SmallButton", "TucanoSwitch"),
  DropdownMenu: () => null,
  MenuChoice: () => null,
  Refreshable: ({ children }: { children: unknown }) =>
    typeof children === "function" ? children(null) : children,
  rememberHaptics: () => ({ selection: () => null }),
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system", () => ({}));
vi.mock("../StartFirstAgent", () => ({}));
vi.mock("../TeamPending", async (original) => ({
  ...(await original<object>()),
  ...named("TeamMeeting", "TeamWikiPart"),
}));
vi.mock("../YouForms", () => ({
  ...named("YouBarIcon", "YouDivider", "YouField", "YouSection"),
  rememberYouSuccess: () => () => undefined,
}));

const team = ["Caio", "Lia"].map((name) =>
  Agent.decode({ handle: name, id: name, name, role: `Papel de ${name}` })
);
const bia = Person.decode({ about: "Vendas", id: "bia", name: "Bia Souza" });
const conversations = [
  { id: "1", kind: "dm", members: ["Caio"], name: "Caio" },
  { id: "2", kind: "dm", members: [], name: "bia" },
  { id: "3", kind: "channel", members: ["Caio", "Lia"], name: "geral" },
  { id: "4", kind: "channel", members: [], name: "vazio" },
].map((conversation) => Conversation.decode(conversation));

const said = <Props extends object>(
  screen: FunctionComponent<Props>,
  props: Props
): string[] => spoken(onScreen(createElement(screen, props) as ReactElement));

beforeEach(() => {
  clearScreen();
  vi.stubGlobal("requestAnimationFrame", () => null);
  phone.store = {
    agent: (id: string) => team.find((one) => one.id === id) ?? null,
    aiLimits: { changes: false, reads: () => false },
    artifactsOf: () => [],
    canEdit: () => false,
    chatPins: new Set(),
    conversation: (id: string) => conversations.find((one) => one.id === id),
    fileRoom: { mine: { show: () => () => null, there: false } },
    focusMessages: new Map(),
    has: () => false,
    isAsking: () => false,
    isFavorite: () => false,
    isMine: () => false,
    isWorking: () => false,
    keepsInWiki: () => false,
    last: () => null,
    me: null,
    name: () => bia.firstName,
    people: [bia],
    person: (id: string) => (id === bia.id ? bia : null),
    places: { keep: () => null, of: () => null, visit: () => ({}) },
    recentConversations: conversations,
    replies: () => 0,
    routines: [Routine.decode({ agentId: "Caio", id: "r", name: "Relatório" })],
    runs: () => false,
    serves: () => false,
    silenced: () => false,
    team,
    title: (one: Conversation) =>
      team.find(({ id }) => id === one.name)?.name ?? "Conversa",
    wholeHistory: new Set(["3"]),
    working: [],
  };
});

describe("a name written beside a face is said once", () => {
  it("in the list of who to talk to", () => {
    expect(
      said(NewConversationSheet, { onDismiss: () => null, opened: () => null })
    ).toStrictEqual(["Caio", "Papel de Caio", "Lia", "Papel de Lia"]);
  });

  it("on the cards of the team", () => {
    expect(said(TeamScreen, {})).toStrictEqual([
      "Time",
      ...["Caio", "Papel de Caio", "Livre"],
      ...["Lia", "Papel de Lia", "Livre"],
    ]);
  });

  it("of each person of the team", () => {
    expect(said(PeopleContent, {}).slice(0, 2)).toStrictEqual([
      bia.name,
      "Vendas",
    ]);
  });
});

it("my own, on the row whose label says what it does in place of it", () => {
  phone.store.me = Person.decode({ id: "ana", name: "Ana Prado" });
  expect(said(PeopleContent, {}).slice(0, 2)).toStrictEqual([
    "Mudar seu nome",
    "Ana Prado",
  ]);
});

it("makes room for the wiki search while typing, even with agents paused", () => {
  phone.store.has = (area: string) => area === "wiki";
  phone.store.paused = true;
  const screen = (keyboardShown: boolean) =>
    onScreen(createElement(TeamScreen, { keyboardShown }));
  expect(screen(true).map(({ type }) => type)).toContain("AgentsPaused");
  const track = screen(false).find(({ type }) => type === "SegmentedTrack");
  (track?.props as { onSelect: (part: number) => void }).onSelect(2);

  for (const phase of ["live", "offline"]) {
    phone.store.phase = phase;
    const pieces = screen(true);
    expect(pieces.some(({ type }) => type === "TeamWikiPart")).toBe(true);
    expect(pieces.some(({ type }) => type === "AgentsPaused")).toBe(false);
    expect(pieces.some(({ type }) => type === "SegmentedTrack")).toBe(false);
    expect(spoken(pieces)).not.toContain("Time");
  }
  expect(screen(false).map(({ type }) => type)).toContain("AgentsPaused");
  expect(screen(false).map(({ type }) => type)).toContain("TeamWikiPart");
});

it.each([
  ["Nota", "O que vale guardar", "Colheita"],
  ["Link", "https://", "https://example.org/"],
])("keeps the %s draft while the keyboard opens and closes", (item, placeholder, draft) => {
  phone.store.has = (area: string) => area === "wiki";
  const screen = (keyboardShown: boolean) =>
    onScreen(createElement(TeamScreen, { keyboardShown }));
  const track = screen(false).find(({ type }) => type === "SegmentedTrack");
  (track?.props as { onSelect: (part: number) => void }).onSelect(2);
  const add = screen(false).find(({ type }) => type === "YouBarIcon");
  const box = add?.within.at(-1)?.props as { ref: { current: object } };
  box.ref.current = {
    measureInWindow: (measured: (...values: number[]) => void) =>
      measured(20, 20, 40, 40),
  };
  add?.props.onClick?.();
  const entry = screen(false).find(({ props }) => props.children === item);
  entry?.within.at(-1)?.props.onPress?.();
  const field = (keyboard: boolean) =>
    screen(keyboard).find(({ props }) => props.placeholder === placeholder)?.props;
  const input = field(false) as { onChange: (value: string) => void };
  input.onChange(draft);
  expect(field(true)?.value).toBe(draft);
  expect(field(false)?.value).toBe(draft);
});

it("a conversation whose last message is only a file says the file's name", () => {
  const files = ["obra_1.png", "b.pdf"].map(
    (name) => new Artifact({ id: name, name })
  );
  const row = (text: string, made = files): string | undefined => {
    clearScreen();
    const last = new Message({
      author: Author.Agent("Caio"),
      conversationId: "1",
      id: "m",
      text,
    });
    phone.store.last = (id: string) => (id === "1" ? last : null);
    phone.store.artifactsOf = (id: string) => (id === "m" ? made : []);
    return said(ChatsScreen, {})[2];
  };
  expect([row(""), row("**Here** it is"), row("", [])]).toStrictEqual([
    "obra_1.png",
    "Here it is",
    "…",
  ]);
});

describe("a name that isn't written beside the face is said by it", () => {
  it("in the conversations, but for an agent's own", () => {
    const last = "Nenhuma mensagem ainda";
    expect(said(ChatsScreen, {})).toStrictEqual([
      ...["Caio", last],
      ...[bia.name, "Conversa", last],
      ...["Caio, Lia", "# geral", last],
      ...["# vazio", last],
    ]);
  });

  it("on a routine's card: beside it is the routine's", () => {
    expect(said(RoutinesScreen, {}).slice(0, 2)).toStrictEqual([
      "Caio",
      "Relatório",
    ]);
  });
});

describe("in a channel, the name is over the first message of a group and the face under the last", () => {
  const MINUTE = 60_000;
  const rows = (kind: string, id: string, minutes: number[]): string[] =>
    said(MessageList, {
      all: minutes.map((at, n) =>
        Message.decode({
          at: at * MINUTE,
          author: { id, kind },
          conversationId: "3",
          id: `m${n}`,
          text: `texto ${n}`,
        })
      ),
      conversationId: "3",
      threadRootId: null,
    }).filter((one) => !one.startsWith("Responder"));

  it("so a person's only message says it once", () => {
    expect(rows("person", bia.id, [1])).toStrictEqual([
      bia.name,
      "agora",
      "texto 0",
    ]);
  });

  it("and the last of several says it too, with no name of its own", () => {
    expect(rows("person", bia.id, [1, 2, 3, 20])).toStrictEqual([
      ...[bia.name, "agora", "texto 0"],
      "texto 1",
      ...[bia.name, "texto 2"],
      ...[bia.name, "agora", "texto 3"],
    ]);
  });

  it("and an agent, with both over the first, is said once", () => {
    expect(rows("agent", "Caio", [1, 2])).toStrictEqual([
      ...["Caio", "agora", "texto 0"],
      "texto 1",
    ]);
  });
});
