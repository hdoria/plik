import { createElement } from "react";
import { expect, test, vi } from "vitest";

import { onScreen } from "../../screens/__tests__/onScreen";
import type { Store } from "../Store";
import { TabBar } from "../TabBar";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Line: "Line", Rect: "Rect" }));
vi.mock("../../ui/L10n", () => ({ t: (text: string) => text }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  softShadow: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../../ui/Components", () => ({ pictureOf: () => null }));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: { Outlined: {} } }));

// Four places share the width: with the phone's largest text, "Conversas" went past its place, and its ends were dark on
// the dark bar. The iPhone's stop growing too (TextStyles.swift, `tab`).
test("the words of the bar stop growing before they leave their place", () => {
  const store = {
    conversations: [{ unread: 1 }],
    me: null,
    waitingCount: 3,
  } as unknown as Store;
  const words = onScreen(
    createElement(TabBar, { reselect: vi.fn(), select: vi.fn(), store, tab: 1 })
  ).filter(({ type }) => type === "Text");
  expect(
    words.map(({ props }) => {
      const { children, maxFontSizeMultiplier } = props as Record<
        string,
        unknown
      >;
      return [children, maxFontSizeMultiplier];
    })
  ).toStrictEqual([
    ["Hoje", 1.2],
    ["3", 1.2],
    ["Conversas", 1.2],
    ["Time", 1.2],
    ["Você", 1.2],
  ]);
});
