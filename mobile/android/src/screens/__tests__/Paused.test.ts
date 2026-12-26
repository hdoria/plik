import { createElement as h } from "react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentsPaused, PausedMention, PausedNow, PausedOver } from "../Paused";
import { onScreen } from "./onScreen";

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("../../app/Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: {} }));
vi.mock("../../ui/L10n", () => ({
  t: (text: string, ...said: string[]) => text.replace("%@", said[0] ?? ""),
}));
vi.mock("../../ui/Theme", () => ({
  body: () => ({}),
  useTheme: () => ({}),
}));

const NOW = "Os agentes estão pausados agora.";
const OUT = "Agentes não respondem neste servidor agora.";
const said = (node: ReactElement): unknown[] =>
  onScreen(node)
    .filter((piece) => piece.type === "Text")
    .map((piece) => piece.props.children);

describe("the pause, as each one sees it", () => {
  let over: string | null;
  let asked: unknown[];
  let lacks: string | null;
  beforeEach(() => {
    over = null;
    lacks = null;
    asked = [];
    phone.store = {
      agent: (id: string) => (id === "a" ? { name: "Clara" } : null),
      agentsOff: "paused",
      conversation: (id: string) => ({
        isChannel: id === "c",
        name: id === "c" ? "team" : "a",
      }),
      isAdmin: false,
      launch: (work: () => unknown) => work(),
      paused: true,
      offOver: () => over,
      serves: (method: string) => method !== lacks,
      setPaused: (on: boolean) => asked.push(on),
    };
  });

  it("is on the tabs for everyone, and only an administrator can end it there", () => {
    expect(said(h(AgentsPaused))).toStrictEqual(["Agentes pausados"]);
    phone.store.isAdmin = true;
    expect(said(h(AgentsPaused))).toStrictEqual([
      "Agentes pausados",
      "Retomar",
    ]);
    onScreen(h(AgentsPaused))
      .find((piece) => piece.type === "Pressable")
      ?.props.onPress?.();
    expect(asked).toStrictEqual([false]);
    phone.store.paused = false;
    expect(said(h(AgentsPaused))).toStrictEqual([]);
  });

  it("offers no way to end it where the server has none", () => {
    phone.store.isAdmin = true;
    lacks = "pauseAgents";
    expect(said(h(AgentsPaused))).toStrictEqual(["Agentes pausados"]);
  });

  it("names the agent in a conversation with one, and is said once", () => {
    const direct = { conversationId: "d", threadRootId: null };
    const channel = { conversationId: "c", threadRootId: null };
    expect([
      said(h(PausedOver, channel)),
      said(h(PausedMention, channel)),
    ]).toStrictEqual([[], [NOW]]);
    over = "paused";
    expect([
      said(h(PausedOver, channel)),
      said(h(PausedMention, channel)),
    ]).toStrictEqual([[NOW], []]);
    expect(said(h(PausedOver, direct))).toStrictEqual([
      "Os agentes estão pausados. Suas mensagens para Clara ficam salvas, mas não vai ter resposta.",
    ]);
  });

  it("gives way to the AI service that is not here, and nothing is said once they answer", () => {
    const direct = { conversationId: "d", threadRootId: null };
    const channel = { conversationId: "c", threadRootId: null };
    phone.store.agentsOff = "service";
    expect([
      said(h(PausedOver, channel)),
      said(h(PausedMention, channel)),
      said(h(PausedNow)),
    ]).toStrictEqual([[], [OUT], [OUT]]);
    over = "service";
    expect([
      said(h(PausedOver, direct)),
      said(h(PausedMention, direct)),
    ]).toStrictEqual([
      [
        "Agentes não respondem neste servidor agora. Suas mensagens para Clara ficam salvas, mas não vai ter resposta.",
      ],
      [],
    ]);
    phone.store.agentsOff = null;
    over = null;
    expect([
      said(h(PausedOver, direct)),
      said(h(PausedMention, channel)),
      said(h(PausedNow)),
    ]).toStrictEqual([[], [], []]);
  });

  it("is told by the reader of the screen where nothing is asked of them, and goes when it ends", () => {
    const [notice] = onScreen(h(PausedNow));
    expect(notice?.props).toMatchObject({
      accessibilityLiveRegion: "polite",
      children: NOW,
    });
    phone.store.agentsOff = null;
    expect(said(h(PausedNow))).toStrictEqual([]);
  });
});
