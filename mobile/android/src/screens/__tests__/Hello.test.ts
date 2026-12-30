import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { Agent } from "../../core/Models";
import { Hello } from "../Chat";
import { clearScreen, onScreen } from "./onScreen";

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
  ...named(
    "ActivityIndicator",
    "FlatList",
    "Modal",
    "Pressable",
    "RefreshControl",
    "Text",
    "View"
  ),
  Easing: { bezier: () => null },
  Platform: { OS: "android" },
}));
vi.mock("react-native-safe-area-context", () => ({}));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({
  AndroidHaptics: {},
  performAndroidHapticsAsync: async () => await Promise.resolve(),
}));
vi.mock("../../app/Help", () => ({ Help: {} }));
vi.mock("../../app/Nav", () => ({ Route: {}, useTabShown: () => true }));
vi.mock("../../app/ReadAloud", () => ({}));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Components", () => named("AgentFace"));
vi.mock("../../ui/Design", () => ({
  ...named("Flow", "Icon"),
  BubbleShape: class {},
  Icons: {},
}));
vi.mock("../../ui/L10n", () => ({ t: (text: string) => text }));
vi.mock("../../ui/Presence", () => ({
  Greeting: { line: () => "Oi!" },
  Suggestions: { examples: () => ["Resuma a semana"] },
}));
vi.mock("../../ui/Scaffolds", () => named("Sheet", "TopBar"));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({ agentSoft: () => "", agentText: () => "" }),
}));
vi.mock("../../ui/When", () => ({ When: {} }));
vi.mock("../AgentPanels", () => named("SummarySheet"));
vi.mock("../AgentTest", () => named("AgentInTestOver"));
vi.mock("../Artifacts", () => named("ArtifactStrip"));
vi.mock("../Channels", () => named("ChannelSettings"));
vi.mock("../Proposals", () => named("ChatProposal"));
vi.mock("../Replies", () => named("FinishedWork", "GoingReplies", "NoNews", "ReplyAttempts"));
vi.mock("../TalkComposer", () => named("Composer"));
vi.mock("../TalkText", () => named("TalkText"));

beforeEach(clearScreen);

test("a suggestion goes with the ids that a doubt keeps, once for two quick taps", () => {
  const send = vi.fn<(...sent: unknown[]) => Promise<boolean>>(
    async () => await Promise.resolve(false)
  );
  const suggestedSends = {};
  phone.store = {
    launch: (work: () => Promise<unknown>) => void work(),
    me: null,
    offOver: () => null,
    send,
    suggestedSends,
  };
  const tap = onScreen(
    createElement(Hello, {
      agent: Agent.decode({ handle: "lia", id: "a", name: "Lia" }),
      conversationId: "d",
    })
  ).find(({ type }) => type === "Pressable")?.props.onPress;
  tap?.();
  tap?.();
  expect(send.mock.calls).toStrictEqual([
    ["Resuma a semana", "d", suggestedSends],
  ]);
});

test("what to ask first waits for the pause to end, and for an AI service", () => {
  let off: string | null = null;
  phone.store = {
    me: null,
    offOver: (id: string) => (id === "d" ? off : null),
  };
  const said = (): unknown[] =>
    onScreen(
      createElement(Hello, {
        agent: Agent.decode({ handle: "lia", id: "a", name: "Lia" }),
        conversationId: "d",
      })
    )
      .filter(({ type }) => type === "Text")
      .map(({ props }) => props.children);
  expect(said()).toStrictEqual(["Oi!", "Resuma a semana"]);
  for (const why of ["paused", "service"]) {
    off = why;
    expect(said()).toStrictEqual(["Oi!"]);
    off = null;
    expect(said()).toStrictEqual(["Oi!", "Resuma a semana"]);
  }
});
