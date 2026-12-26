import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { Confirm } from "../../ui/Scaffolds";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  Animated: { View: "Animated.View" },
  Easing: {},
  Keyboard: {},
  Modal: "Modal",
  PanResponder: {},
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800, width: 400 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 30, top: 50 }),
}));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: {} }));
vi.mock("../../ui/L10n", () => ({ t: (words: string) => words }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));

let said: string[] = [];
const question = (): Piece[] =>
  onScreen(
    createElement(Confirm, {
      action: "Delete",
      message: "long ".repeat(100),
      onConfirm: () => said.push("yes"),
      onDismiss: () => said.push("closed"),
      title: "Sure?",
    })
  );
const scrolls = (piece: Piece): boolean =>
  piece.within.some((around) => around.type === "ScrollView");
const styleOf = (piece: Piece | undefined): unknown => piece?.props.style;

beforeEach(() => {
  clearScreen();
  said = [];
});

test("what a question says scrolls, and its buttons stay out of what scrolls", () => {
  const words = question().filter((piece) => piece.type === "Text");
  expect(
    words.map((piece) => [String(piece.props.children).trim().slice(0, 6), scrolls(piece)])
  ).toStrictEqual([
    ["Sure?", true],
    ["long l", true],
    ["Cancel", false],
    ["Delete", false],
  ]);
});

test("a question gives up height to stay on the screen, and only what scrolls does", () => {
  const scroll = question().find((piece) => piece.type === "ScrollView");
  const [panel, place] = [...(scroll?.within ?? [])].toReversed();
  expect(styleOf(scroll)).toMatchObject({ flexGrow: 0, flexShrink: 1 });
  expect(styleOf(panel)).toMatchObject({ flexShrink: 1 });
  expect(styleOf(place)).toMatchObject({
    flex: 1,
    paddingBottom: 54,
    paddingTop: 74,
  });
});

test("a tap outside or Back closes it, and its button does what it says", () => {
  const press = (name: string): void => {
    question()
      .find((piece) => piece.type === "Text" && piece.props.children === name)
      ?.within.at(-1)
      ?.props.onPress?.();
  };
  question()
    .find((piece) => piece.type === "Pressable")
    ?.props.onPress?.();
  press("Cancelar");
  expect(said).toStrictEqual(["closed", "closed"]);
  press("Delete");
  expect(said).toStrictEqual(["closed", "closed", "closed", "yes"]);
});
