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
/** The bar of a phone 320 wide, without the 4 it leaves on each side. */
const BAR = 312;
/**
 * Where the title comes out between two actions as wide as said, when its words take `words` in one line: what is wider
 * than its limit comes down to it, and what is over is taken from each piece as it may shrink. With no room for a few
 * letters between the two, the second action is on a line of its own, and what it takes isn't beside the title.
 */
const between = (cancel: number, confirm: number, words: number) => {
  const before = bar();
  laidOut(saying(before, CANCEL), { height: 44, width: cancel });
  laidOut(saying(before, CONFIRM), { height: 44, width: confirm });
  const pieces = bar();
  const title = saying(pieces, TITLE).within.at(-1);
  const [cell] = insideBar(saying(pieces, TITLE));
  const { justifyContent, minWidth, paddingRight } = styleOf(cell);
  const beside = cancel + Number(minWidth) + confirm > BAR ? 0 : confirm;
  const room = BAR - cancel - beside - Number(paddingRight);
  const row = pieces
    .filter((piece) => piece.within.at(-1) === cell)
    .map((piece) => {
      const style = styleOf(piece);
      const wanted = piece === title ? words : Number(style.width);
      return {
        shrinks: Number(style.flexShrink ?? 0),
        width: style.maxWidth === "100%" ? Math.min(wanted, room) : wanted,
      };
    });
  const over = row.reduce((sum, { width }) => sum + width, -room);
  const gives = row.reduce(
    (sum, { shrinks, width }) => sum + shrinks * width,
    0
  );
  const [left = 0, shown = 0, right = 0] = row.map(({ shrinks, width }) =>
    over > 0 && gives > 0
      ? Math.max(0, width - (over * shrinks * width) / gives)
      : width
  );
  const start = justifyContent === "center" ? Math.max(0, -over) / 2 : 0;
  const middle = cancel + start + left + shown / 2;
  return { left, middle, right, shown };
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
  (_, cancel, confirm, [left, right]) => {
    // 312 less 150 on each side: the last width that fits in the middle.
    for (const words of [5, 12]) {
      expect(between(cancel, confirm, words)).toStrictEqual({
        left,
        middle: BAR / 2,
        right,
        shown: words,
      });
    }
  }
);

test.each([
  ["a little over the middle", 160, { left: 0, right: 49 }],
  ["as wide as all the room", 209, { left: 0, right: 0 }],
])(
  "a title %s is whole, in the room that the side with no action leaves empty",
  (_, words, sides) => {
    expect(between(91, 12, words)).toMatchObject({ ...sides, shown: words });
    const { left, right } = sides;
    expect(between(12, 91, words)).toMatchObject({
      left: right,
      right: left,
      shown: words,
    });
  }
);

test("with the second action on a line of its own, the title is in the middle, and only leaves it for lack of room", () => {
  // From 140 to the 12 before the end: 160, where what is as far from the middle on both sides is 32.
  expect(between(140, 200, 30)).toMatchObject({ middle: BAR / 2, shown: 30 });
  expect(between(140, 200, 60)).toMatchObject({ middle: 170, shown: 60 });
  expect(between(140, 200, 160)).toMatchObject({ left: 0, right: 0, shown: 160 });
});

test("a title longer than all the room is cut there, with nothing left empty beside it", () => {
  expect(between(91, 12, 400)).toMatchObject({ left: 0, right: 0, shown: 209 });
  expect(between(91, 80, 400)).toMatchObject({ left: 0, right: 0, shown: 141 });
});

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
