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
  // Every animation is over as soon as it starts.
  class Value {
    at: number;
    constructor(at: number) {
      this.at = at;
    }
    setValue(at: number): void {
      this.at = at;
    }
  }
  const animation = (value: Value, { toValue }: { toValue: number }) => ({
    start: () => value.setValue(toValue),
  });
  return {
    ActivityIndicator: "ActivityIndicator",
    Animated: {
      Value,
      View: "Animated.View",
      parallel: (all: { start: () => void }[]) => ({
        start: (done?: () => void) => {
          for (const one of all) {
            one.start();
          }
          done?.();
        },
      }),
      spring: animation,
      timing: animation,
    },
    Easing: { in: () => null },
    Keyboard: { addListener: () => ({ remove: () => null }) },
    Modal: "Modal",
    PanResponder: {
      create: (asked: Record<string, unknown>) => ({
        panHandlers: Object.fromEntries(
          Object.entries(asked).map(([name, answer]) => [
            name.replace("PanResponder", "Responder"),
            answer,
          ])
        ),
      }),
    },
    Platform: { OS: "android" },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Text: "Text",
    View: "View",
    useWindowDimensions: () => ({ height: 800, width: 400 }),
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

interface Gesture {
  dx: number;
  dy: number;
  vy: number;
}
type Answer = (event: null, gesture: Gesture) => unknown;
interface Touched {
  accessibilityRole?: string;
  accessible?: boolean;
  onMoveShouldSetResponder?: Answer;
  onPress?: () => void;
  onResponderMove?: Answer;
  onResponderRelease?: Answer;
  onStartShouldSetResponder?: Answer;
}

const CANCEL = "Cancelar";
const CONFIRM = "Salvar";
const CONTENT = "Todo dia";
const TITLE = "Nova rotina";
const PULL: Gesture = { dx: 0, dy: 700, vy: 0.5 };

let said: string[];
const sheet = (given: Partial<ComponentProps<typeof Sheet>> = {}): Piece[] =>
  onScreen(
    createElement(
      Sheet,
      {
        confirm: CONFIRM,
        onCancel: () => said.push("cancel"),
        onConfirm: () => said.push("confirm"),
        onDismiss: () => said.push("closed"),
        title: TITLE,
        ...given,
      },
      createElement("Text", null, CONTENT)
    )
  );

const styleOf = (piece: Piece | undefined): Record<string, unknown> =>
  Object.assign({}, ...[piece?.props.style ?? {}].flat()) as Record<
    string,
    unknown
  >;
const found = (piece: Piece | undefined, what: string): Piece => {
  if (piece === undefined) {
    throw new Error(`No ${what} on the sheet`);
  }
  return piece;
};
const saying =
  (words: string) =>
  (pieces: Piece[]): Piece =>
    found(
      pieces.find(
        ({ props, type }) => type === "Text" && props.children === words
      ),
      words
    );
const title = saying(TITLE);
const cancel = saying(CANCEL);
const confirm = saying(CONFIRM);
const besideTitle = (pieces: Piece[]): Piece =>
  found(title(pieces).within.at(-1), "room beside the title");
const handle = (pieces: Piece[]): Piece =>
  found(
    pieces.find((piece) => styleOf(piece).height === 5),
    "handle"
  );
const spinner = (pieces: Piece[]): Piece =>
  found(
    pieces.find(({ type }) => type === "ActivityIndicator"),
    "spinner"
  );
/** How far down the sheet is. */
const down = (pieces: Piece[]): number => {
  const moved = found(
    pieces.find((piece) => "transform" in styleOf(piece)),
    "sheet that moves"
  );
  const [{ translateY }] = styleOf(moved).transform as [
    { translateY: { at: number } },
  ];
  return translateY.at;
};

/** What a piece answers to a touch. React Native gives a Modal and a Pressable answers of their own. */
const answers = ({ props, type }: Piece): Touched => {
  const given = props as Touched & Piece["props"];
  if (type === "Modal") {
    return { onStartShouldSetResponder: () => true };
  }
  if (type === "Pressable") {
    return {
      onResponderRelease: () => given.onPress?.(),
      onStartShouldSetResponder: () => given.disabled !== true,
    };
  }
  return given;
};
/**
 * A finger goes down on `piece`, moves and leaves. This follows React Native's rule for who answers it
 * (ReactNativeResponder.js, 0.88): the first to want it from the piece up, and then, as it moves, only what is around
 * the one that has it. The emulator is what shows that the phone does the same.
 */
const finger = (piece: Piece, ...moves: Gesture[]): void => {
  const upward = [...piece.within, piece].toReversed().map(answers);
  const still = { dx: 0, dy: 0, vy: 0 };
  let has = upward.findIndex(
    (one) => one.onStartShouldSetResponder?.(null, still) === true
  );
  for (const move of moves) {
    const next = upward.findIndex(
      (one, i) =>
        i > has && one.onMoveShouldSetResponder?.(null, move) === true
    );
    has = next === -1 ? has : next;
    upward[has]?.onResponderMove?.(null, move);
  }
  upward[has]?.onResponderRelease?.(null, moves.at(-1) ?? still);
};

const BAR = [
  ["the title", title],
  ["the room beside the title", besideTitle],
  ["the handle", handle],
  ["Cancel", cancel],
  ["the action", confirm],
] as const;

beforeEach(() => {
  clearScreen();
  said = [];
});

test.each(BAR)("a pull down from %s closes the sheet", (_, from) => {
  finger(from(sheet()), PULL);
  expect(said).toStrictEqual(["closed"]);
});

test("a pull down from an action that is off closes the sheet", () => {
  finger(confirm(sheet({ confirmEnabled: false })), PULL);
  expect(said).toStrictEqual(["closed"]);
});

test.each(BAR)(
  "with something to lose, a pull down from %s asks and the sheet goes back up",
  (_, from) => {
    const pieces = sheet({ dismissable: false });
    finger(from(pieces), PULL);
    expect(said).toStrictEqual(["cancel"]);
    expect(down(pieces)).toBe(0);
  }
);

test.each([
  ["the title", title],
  ["the room beside the title", besideTitle],
  ["the handle", handle],
  ["Cancel", cancel],
  ["the spinner", spinner],
])("while busy, a pull down from %s does nothing", (_, from) => {
  for (const dismissable of [true, false]) {
    const pieces = sheet({ busy: true, dismissable });
    finger(from(pieces), PULL);
    expect(said).toStrictEqual([]);
    expect(down(pieces)).toBe(0);
  }
});

test.each([
  ["the title does nothing", title, []],
  ["Cancel cancels once", cancel, ["cancel"]],
  ["the action acts once", confirm, ["confirm"]],
])("a tap on %s", (_, on, says) => {
  finger(on(sheet()));
  expect(said).toStrictEqual(says);
});

test.each(BAR)("a short pull from %s goes back up", (_, from) => {
  const pieces = sheet();
  finger(from(pieces), { dx: 0, dy: 60, vy: 0.2 });
  expect(said).toStrictEqual([]);
  expect(down(pieces)).toBe(0);
});

test.each([
  ["the title", title],
  ["the room beside the title", besideTitle],
  ["the handle", handle],
])("a move to the side from %s does not take the sheet along", (_, from) => {
  finger(from(sheet()), { dx: 300, dy: 250, vy: 1.5 });
  expect(said).toStrictEqual([]);
});

test("a pull down on the content is not the sheet's", () => {
  finger(saying(CONTENT)(sheet()), PULL);
  expect(said).toStrictEqual([]);
});

test("a screen reader finds the title as a title, and nothing around it to press", () => {
  const { props, within } = title(sheet());
  expect(props).toMatchObject({ accessibilityRole: "header" });
  for (const around of [props, ...within.map((piece) => piece.props)]) {
    const { accessible, onPress } = around as Touched;
    expect(accessible).toBeUndefined();
    expect(onPress).toBeUndefined();
  }
});
