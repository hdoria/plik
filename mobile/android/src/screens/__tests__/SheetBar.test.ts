import { createElement } from "react";
import type { ComponentProps } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { Sheet } from "../../ui/Scaffolds";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => {
  const animation = { start: () => null };
  return {
    ActivityIndicator: "ActivityIndicator",
    Animated: {
      Value: class {
        setValue = () => null;
      },
      View: "Animated.View",
      parallel: () => animation,
      spring: () => animation,
      timing: () => animation,
    },
    Easing: {},
    Keyboard: { addListener: () => ({ remove: () => null }) },
    Modal: "Modal",
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Platform: { OS: "android" },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Text: "Text",
    View: "View",
    useWindowDimensions: () => ({ height: 800, width: 320 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: {} }));
vi.mock("../../ui/L10n", () => ({ t: (words: string) => words }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));

interface Room {
  height: number;
  width: number;
}
type Style = Record<string, number | string | undefined>;

const CANCEL = "Cancelar";
const CONFIRM = "Conferir e salvar";
const TITLE = "Nova chave";

const bar = (given: Partial<ComponentProps<typeof Sheet>> = {}): Piece[] =>
  onScreen(
    createElement(Sheet, {
      confirm: CONFIRM,
      onDismiss: () => null,
      title: TITLE,
      ...given,
    })
  );
const styleOf = (piece: Piece | undefined): Style =>
  Object.assign({}, ...[piece?.props.style ?? {}].flat()) as Style;
const saying = (pieces: Piece[], words: string): Piece => {
  const piece = pieces.find(
    ({ props, type }) => type === "Text" && props.children === words
  );
  if (piece === undefined) {
    throw new Error(`No ${words} on the bar`);
  }
  return piece;
};
/** From the bar, not included, down to the piece itself. */
const insideBar = (piece: Piece): Piece[] => {
  const line = [...piece.within, piece];
  return line.slice(
    line.findIndex((around) => styleOf(around).minHeight === 52) + 1
  );
};
/** The phone lays out the cell of the bar that `piece` is in. */
const laidOut = (piece: Piece, layout: Room): void => {
  const [cell] = insideBar(piece);
  const { onLayout } = cell?.props as {
    onLayout: (event: { nativeEvent: { layout: Room } }) => void;
  };
  onLayout({ nativeEvent: { layout } });
};
/** The room left empty on each side of the title. */
const besideTitle = (pieces: Piece[]): unknown[] => {
  const [cell] = insideBar(saying(pieces, TITLE));
  return pieces
    .filter((piece) => piece.within.at(-1) === cell && typeof styleOf(piece).width === "number")
    .map((piece) => styleOf(piece));
};

beforeEach(() => {
  clearScreen();
});

test("the title is what gives way, never the words of the two actions", () => {
  const pieces = bar();
  for (const words of [CANCEL, CONFIRM]) {
    const action = saying(pieces, words);
    expect(action.props.numberOfLines).toBeUndefined();
    for (const piece of insideBar(action)) {
      const style = styleOf(piece);
      expect(style).not.toHaveProperty("flex");
      expect(style).not.toHaveProperty("flexBasis");
      expect(style).not.toHaveProperty("flexShrink");
      expect(style).not.toHaveProperty("maxWidth");
      expect(style).not.toHaveProperty("width");
    }
  }
  const title = saying(pieces, TITLE);
  expect(title.props.numberOfLines).toBe(1);
  expect(styleOf(insideBar(title)[0])).toMatchObject({
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
  });
});

test("with no room for a few letters of the title between the two actions, the second goes to the end of a line of its own", () => {
  const pieces = bar();
  expect(styleOf(insideBar(saying(pieces, TITLE))[0]).minWidth).toBe(64);
  const confirm = saying(pieces, CONFIRM);
  const [cell] = insideBar(confirm);
  const row = confirm.within[confirm.within.indexOf(cell as Piece) - 1];
  expect(styleOf(row)).toMatchObject({
    alignContent: "center",
    flexDirection: "row",
    flexWrap: "wrap",
  });
  expect(styleOf(cell)).toMatchObject({ marginLeft: "auto" });
});

test.each([
  ["the first", 150, 90, [0, 60]],
  ["the second", 90, 150, [60, 0]],
])(
  "the title stays in the middle of the bar when %s action is the longer, while there is room",
  (_, cancel, confirm, [before, after]) => {
    const pieces = bar();
    laidOut(saying(pieces, CANCEL), { height: 44, width: cancel });
    laidOut(saying(pieces, CONFIRM), { height: 44, width: confirm });
    expect(besideTitle(bar())).toStrictEqual([
      { flexShrink: 1, width: before },
      { flexShrink: 1, width: after },
    ]);
  }
);

test("a title cut short stops where the words of the actions do, also with no action beside it", () => {
  const cellOf = (pieces: Piece[]): Style =>
    styleOf(insideBar(saying(pieces, TITLE))[0]);
  const alone = bar({ cancel: null, confirm: null });
  const bare = alone.filter(
    (piece) => styleOf(piece.within.at(-1)).minHeight === 52
  );
  expect(bare.map((piece) => styleOf(piece).minWidth)).toStrictEqual([
    12, 64, 12,
  ]);

  const pieces = bar();
  laidOut(saying(pieces, CANCEL), { height: 44, width: 156 });
  laidOut(saying(pieces, CONFIRM), { height: 44, width: 92 });
  expect(cellOf(bar()).paddingRight).toBe(0);
  laidOut(saying(pieces, CONFIRM), { height: 44, width: 93 });
  expect(cellOf(bar()).paddingRight).toBe(12);
});

test("the spinner takes the room of the word it replaces", () => {
  laidOut(saying(bar(), CONFIRM), { height: 54, width: 150 });
  const spinner = bar({ busy: true }).find(
    ({ type }) => type === "ActivityIndicator"
  );
  expect(styleOf(spinner?.within.at(-1))).toMatchObject({
    minHeight: 54,
    minWidth: 150,
  });
});

test("an action that runs and may be left shows the spinner, and the sheet still closes", () => {
  let closed = 0;
  const pieces = bar({ onDismiss: () => (closed += 1), working: "Bringing it" });
  const spinner = pieces.find(({ type }) => type === "ActivityIndicator");
  expect(spinner?.props).toMatchObject({ accessibilityLabel: "Bringing it" });
  const cancel = saying(pieces, CANCEL).within.at(-1);
  expect(cancel?.props.disabled).toBe(false);
  cancel?.props.onPress?.();
  expect(closed).toBe(1);
});

test("each action has at least 44 points of height for the finger", () => {
  const actions = bar().filter(
    ({ props, type }) =>
      type === "Pressable" &&
      (props as { accessibilityRole?: string }).accessibilityRole === "button"
  );
  expect(
    actions.map((action) => Number(styleOf(action).minHeight) >= 44)
  ).toStrictEqual([true, true]);
});
