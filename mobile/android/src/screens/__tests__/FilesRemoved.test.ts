import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Artifact, Author, Conversation, Message } from "../../core/Models";
import { MessageRow } from "../Chat";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

// What a message shows once an administrator took its files away to make room: the line the page has, whoever wrote it,
// and never a bubble with nothing in it.
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  ...named("ActivityIndicator", "FlatList", "Modal", "Pressable"),
  ...named("ScrollView", "Text", "TextInput", "View"),
  Animated: { Value: class {}, View: "Animated.View" },
  AppState: { addEventListener: () => ({ remove: () => null }) },
  Easing: { bezier: () => null },
  Keyboard: {},
  Linking: {},
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ fontScale: 1, height: 800, width: 400 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({}));
// The app's own words, with their plurals.
vi.mock("expo-localization", () => ({
  getCalendars: () => [],
  getLocales: () => [{ languageCode: "pt" }],
}));
vi.mock("../../app/Help", () => ({ Help: {} }));
vi.mock("../../app/Nav", () => ({ Route: {}, useTabShown: () => true }));
vi.mock("../../app/ReadAloud", () => ({}));
vi.mock("../../app/Store", () => ({
  Refusal: class {},
  useStore: () => phone.store,
}));
vi.mock("../../ui/Components", () => ({
  ...named("AgentFace", "PersonFace"),
  useOpenUrl: () => () => null,
}));
vi.mock("../../ui/Design", () => ({
  ...named("Field", "Flow", "GroupLabel", "Icon", "SoftButton"),
  BubbleShape: () => ({}),
  Icons: { AutoMirrored: { Rounded: {} } },
}));
vi.mock("../../ui/Presence", () => ({ Sources: { links: () => [] } }));
vi.mock("../../ui/Scaffolds", () => named("Confirm", "Sheet"));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({ agentText: () => "" }),
}));
vi.mock("../../ui/When", () => ({ When: { ago: () => "agora" } }));
vi.mock("../AgentPanels", () => named("SummarySheet"));
vi.mock("../AgentTest", () => named("AgentInTest", "AgentInTestOver"));
vi.mock("../Artifacts", () => named("ArtifactStrip"));
vi.mock("../Channels", () => named("ChannelSettings"));
vi.mock("../Paused", () => named("PausedNow", "PausedOver"));
vi.mock("../Proposals", () => named("ChatProposal"));
vi.mock("../Replies", () =>
  named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts")
);
vi.mock("../TalkComposer", () => named("Composer"));
vi.mock("../TalkText", () => named("TalkText"));
vi.mock("../TeamKit", () => named("MenuChoice"));

const ONE = "Um arquivo saiu daqui para abrir espaço";
const WRITERS: [string, Author][] = [
  ["mine", Author.Person("me")],
  ["someone else's", Author.Person("bia")],
  ["an agent's", Author.Agent("lia")],
];
let files: Artifact[] = [];

const show = (more: Partial<Parameters<Message["copy"]>[0]>): Piece[] =>
  onScreen(
    createElement(MessageRow, {
      grouped: false,
      inThread: false,
      message: new Message({ conversationId: "c", id: "m", ...more }),
      openThread: () => null,
      tail: true,
    })
  );
const lines = (pieces: Piece[]): unknown[] =>
  pieces
    .filter(({ type }) => type === "Text")
    .map(({ props }) => props.children)
    .filter((said) => /arquivo/iu.test(String(said)));
const bubbles = (pieces: Piece[]): unknown[] =>
  pieces
    .filter(({ type }) => type === "TalkText")
    .map(({ props }) => props.text);
const strips = (pieces: Piece[]): number =>
  pieces.filter(({ type }) => type === "ArtifactStrip").length;

beforeEach(() => {
  clearScreen();
  files = [];
  phone.store = {
    agent: () => null,
    artifactsOf: () => files,
    conversation: () => Conversation.decode({ id: "c", kind: "channel" }),
    isFavorite: () => false,
    isMine: (author: Author) => Author.personId(author) === "me",
    keepsInWiki: () => false,
    name: () => "Bia",
    person: () => null,
    replies: () => 0,
    routines: [],
    serves: () => false,
  };
});

describe.each(WRITERS)("a message of %s", (whose, author) => {
  it("that was only files says how many went, with no empty bubble", () => {
    const one = show({ author, filesRemoved: 1 });
    expect([lines(one), bubbles(one), strips(one)]).toStrictEqual([
      [ONE],
      [],
      0,
    ]);
    expect(lines(show({ author, filesRemoved: 3 }))).toStrictEqual([
      "3 arquivos saíram daqui para abrir espaço",
    ]);
  });

  it("keeps its words over the line", () => {
    const pieces = show({ author, filesRemoved: 1, text: "Here it is" });
    expect([bubbles(pieces), lines(pieces)]).toStrictEqual([
      ["Here it is"],
      [ONE],
    ]);
    expect(pieces.findIndex(({ type }) => type === "TalkText")).toBeLessThan(
      pieces.findIndex(({ props }) => props.children === ONE)
    );
  });

  it("shows the files that stayed and the line", () => {
    files = [new Artifact({ id: "f", messageId: "m", name: "a.pdf" })];
    const pieces = show({ author, filesRemoved: 1 });
    expect([strips(pieces), lines(pieces), bubbles(pieces)]).toStrictEqual([
      1,
      [ONE],
      [],
    ]);
  });

  it("says nothing of files when none was taken away, or when it was taken back", () => {
    const whole = show({ author });
    expect([lines(whole), bubbles(whole)]).toStrictEqual([
      [],
      whose === "mine" ? [""] : [],
    ]);
    const back = show({ author, deleted: true, filesRemoved: 2 });
    expect([lines(back), bubbles(back)]).toStrictEqual([
      [],
      ["Mensagem apagada"],
    ]);
  });

  it("names its archived thread by the line, and not by a file that isn't there", () => {
    const thread = { author, threadArchivedAt: 5 };
    expect(lines(show({ ...thread, filesRemoved: 1 }))).toStrictEqual([ONE]);
    expect(lines(show(thread))).toStrictEqual(["Arquivo"]);
  });
});
