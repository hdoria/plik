import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Confirm } from "../../ui/Scaffolds";
import { followsFinger } from "../../ui/Standing";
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

// It asks in a window of its own, over any screen: with no server open there is no Store to say anything.
vi.mock("../../app/Store", () => ({
  useStoreRef: () => {
    throw new Error("no Store");
  },
}));

const IGNORED =
  "Toque ignorado: a pergunta tinha acabado de aparecer. Confira e toque de novo.";

/** The clock of the phone, which never goes back. */
let now = 0;
let said: string[] = [];
let message = "";
let visible = true;
const question = (): Piece[] =>
  onScreen(
    createElement(Confirm, {
      action: "Delete",
      message,
      onConfirm: () => said.push("yes"),
      onDismiss: () => said.push("closed"),
      title: "Sure?",
      visible,
    })
  );
const scrolls = (piece: Piece): boolean =>
  piece.within.some((around) => around.type === "ScrollView");
const styleOf = (piece: Piece | undefined): unknown => piece?.props.style;

/** Taps what says `name`, or, with none, what is around the question. */
const press = (name: string): void => {
  const pieces = question();
  const around = pieces.find((piece) => piece.type === "Pressable");
  const button = pieces
    .find((piece) => piece.type === "Text" && piece.props.children === name)
    ?.within.findLast((piece) => piece.type === "Pressable");
  (name === "" ? around : button)?.props.onPress?.();
};
const back = (): void => {
  question()
    .find((piece) => piece.type === "Modal")
    ?.props.onRequestClose?.();
};
/** What it says of a tap that did nothing. */
const ignored = (): Piece[] =>
  question().filter((piece) => piece.props.children === IGNORED);

beforeEach(() => {
  clearScreen();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  now += 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  said = [];
  message = "long ".repeat(100);
  visible = true;
});
afterEach(() => {
  followsFinger.onTouchEnd();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
  question();
  now += 600;
  press("");
  press("Cancelar");
  back();
  expect(said).toStrictEqual(["closed", "closed", "closed"]);
  press("Delete");
  expect(said).toStrictEqual(["closed", "closed", "closed", "closed", "yes"]);
  expect(ignored()).toHaveLength(0);
});

describe("a question that has just come up", () => {
  beforeEach(() => {
    question();
  });

  test.each([
    ["on what it does", "Delete"],
    ["on Cancel", "Cancelar"],
    ["around it", ""],
  ])(
    "is neither answered nor closed by the second tap of a double tap, %s, and says so",
    (_, name) => {
      now += 150;
      press(name);
      expect([said, ignored().length]).toStrictEqual([[], 1]);
      expect(
        ignored()[0]?.within.map((piece) => piece.props.accessibilityLiveRegion)
      ).toContain("assertive");
      now += 449;
      press(name);
      expect([said, ignored().length]).toStrictEqual([[], 1]);
      vi.advanceTimersByTime(7000);
      expect(ignored()).toHaveLength(0);
    }
  );

  test("nor by one that a busy app gets to much later", () => {
    now += 150;
    followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
    now += 900;
    press("Delete");
    expect([said, ignored().length]).toStrictEqual([[], 1]);
  });

  test.each([
    { by: "a finger", does: ["closed", "yes"], name: "Delete" },
    { by: "a finger", does: ["closed"], name: "Cancelar" },
    { by: "a finger", does: ["closed"], name: "" },
    { by: "a screen reader", does: ["closed", "yes"], name: "Delete" },
    { by: "a screen reader", does: ["closed"], name: "Cancelar" },
  ])("hears a tap of its own on '$name', by $by", ({ by, does, name }) => {
    now += 600;
    if (by === "a finger") {
      followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } });
      now += 80;
    }
    press(name);
    expect([said, ignored().length]).toStrictEqual([does, 0]);
  });

  test("closes at once with Back", () => {
    now += 150;
    back();
    expect(said).toStrictEqual(["closed"]);
  });
});

test("a question that asks something else now is not answered by a tap meant for the one before", () => {
  question();
  now += 5000;
  message = "Of another server";
  question();
  now += 150;
  press("Delete");
  expect([said, ignored().length]).toStrictEqual([[], 1]);
  now += 450;
  press("Delete");
  expect(said).toStrictEqual(["closed", "yes"]);
});

describe("once it said that a tap did nothing", () => {
  const down = (pageY: number): void => {
    followsFinger.onTouchStartCapture({
      nativeEvent: { pageY, timestamp: now },
    });
  };
  beforeEach(() => {
    question();
    now += 150;
    press("Delete");
    ignored()[0]
      ?.within.find((piece) => piece.props.onLayout)
      ?.props.onLayout?.({
        nativeEvent: { layout: { height: 60, width: 400, x: 0, y: 50 } },
      });
    now += 1000;
    expect([said, ignored().length]).toStrictEqual([[], 1]);
  });

  test.each([
    ["Delete", ["closed", "yes"]],
    ["Cancelar", ["closed"]],
  ])(
    "a tap on %s right after closing that is heard, and the second one of a double tap on its × is not",
    (name, does) => {
      down(72);
      question()
        .find((piece) => piece.props.accessibilityLabel === "Fechar")
        ?.props.onPress?.();
      followsFinger.onTouchEnd();
      expect(ignored()).toHaveLength(0);
      now += 100;
      down(72);
      press("");
      followsFinger.onTouchEnd();
      expect([said, ignored().length]).toStrictEqual([[], 1]);
      now += 100;
      down(440);
      press(name);
      expect(said).toStrictEqual(does);
    }
  );

  test("it says nothing of that when it comes back after it was put away", () => {
    visible = false;
    question();
    visible = true;
    expect(ignored()).toHaveLength(0);
  });
});
