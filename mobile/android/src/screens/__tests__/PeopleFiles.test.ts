import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Artifact, Author, Conversation, Message } from "../../core/Models";
import { GalleryPanel, MessageRow } from "../Chat";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

// The pictures and files that come on a message, whoever sent it: in the conversation, with no empty bubble, and in
// "Mídias e arquivos".
const phone = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  width: 390,
}));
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
  useWindowDimensions: () => ({
    fontScale: 1,
    height: 800,
    width: phone.width,
  }),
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

const files = ["f1", "f2"].map((id, i) => ({
  conversationId: "c",
  createdAt: i,
  id,
  kind: i === 0 ? "image" : "pdf",
  messageId: "m",
  name: `${id}.png`,
  title: `${id}.png`,
}));
const sent = (more: object = {}): Message =>
  Message.decode({
    attachments: files,
    author: { id: "me", kind: "person" },
    conversationId: "c",
    id: "m",
    ...more,
  });
const show = (message: Message): Piece[] =>
  onScreen(
    createElement(MessageRow, {
      grouped: false,
      inThread: false,
      message,
      openThread: () => null,
      tail: true,
    })
  );
const drawn = (pieces: Piece[]): unknown[] =>
  pieces.flatMap(({ type, props }): unknown[] => {
    if (type === "ArtifactStrip") {
      return [(props.artifacts as Artifact[]).map(({ id }) => id)];
    }
    return type === "TalkText" ? [props.text] : [];
  });

beforeEach(() => {
  clearScreen();
  phone.store = {
    agent: () => null,
    allFiles: [],
    artifactsOf: () => [],
    conversation: () => Conversation.decode({ id: "c", kind: "channel" }),
    isFavorite: () => false,
    isMine: (author: Author) => Author.personId(author) === "me",
    keepsInWiki: () => false,
    messageById: () => null,
    name: () => "Bia",
    person: () => null,
    replies: () => 0,
    routines: [],
    serves: () => false,
    working: [],
  };
});

describe.each([
  ["mine", "person", "me"],
  ["someone else's", "person", "bia"],
  ["an agent's", "agent", "lia"],
])("a message: %s", (_whose, kind, id) => {
  const message = (more: object = {}): Message => {
    const one = sent({ author: { id, kind }, ...more });
    phone.store.artifactsOf = () => one.attachments;
    return one;
  };

  it("that is only files shows them, with no empty bubble", () => {
    expect(drawn(show(message()))).toStrictEqual([["f1", "f2"]]);
  });

  it("with words shows both", () => {
    const both = drawn(show(message({ text: "Here it is" })));
    expect(both).toHaveLength(2);
    expect(both).toContain("Here it is");
    expect(both).toContainEqual(["f1", "f2"]);
  });

  it("taken back shows none", () => {
    expect(drawn(show(message({ deletedAt: 5 })))).toStrictEqual([
      "Mensagem apagada",
    ]);
  });

  it("that is the last reply of a thread is said by its first file", () => {
    const last = message();
    phone.store.replies = () => 1;
    phone.store.lastReply = () => last;
    const said = show(sent({ attachments: [], id: "root", text: "?" }))
      .filter(({ type }) => type === "Text")
      .map(({ props }) => String(props.children));
    expect(said).toContain(`${kind === "agent" ? "Agente" : "Bia"}: f1.png`);
  });
});

it.each([
  ["mine", { id: "me", kind: "person" }, 232, true],
  ["someone else's", { id: "bia", kind: "person" }, 222, false],
])("a picture has the room a narrow phone leaves for it: %s", (_, author, room, atEnd) => {
  phone.width = 320;
  const one = sent({ author });
  phone.store.artifactsOf = () => one.attachments;
  const strip = show(one).find(({ type }) => type === "ArtifactStrip");
  phone.width = 390;
  const given = strip?.props as { atEnd?: boolean; room?: number } | undefined;
  expect([given?.room, given?.atEnd ?? false]).toStrictEqual([room, atEnd]);
});

it("the files of a conversation are every one of its own, the last first", () => {
  phone.store.allFiles = [
    ...sent().attachments,
    new Artifact({ conversationId: "other", id: "x", name: "x.png" }),
  ];
  const list = onScreen(
    createElement(GalleryPanel, { chat: "c", close: () => null })
  ).find(({ type }) => type === "FlatList");
  const { data } = list?.props as unknown as { data: Artifact[] };
  expect(data.map((file) => file.id)).toStrictEqual(["f2", "f1"]);
});
