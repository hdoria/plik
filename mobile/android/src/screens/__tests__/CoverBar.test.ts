import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { Server } from "../../app/Servers";
import { FullTucano } from "../More";
import { clearScreen, onScreen } from "./onScreen";
import type { Piece } from "./onScreen";

// The picture is required, not imported: only the phone's own bundler reads it.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule(
    "node:module"
  ) as unknown as { _extensions: Record<string, () => void> };
  _extensions[".png"] = () => null;
});
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  Keyboard: { addListener: () => ({ remove: () => null }) },
  Platform: { OS: "android" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, top: 0 }),
}));
vi.mock("expo-image", () => ({}));
vi.mock("../../app/Brand", () => ({}));
vi.mock("../../app/ExportFile", () => ({ useShareVisit: () => ({}) }));
vi.mock("../../app/Help", () => ({}));
vi.mock("../../app/Links", () => ({}));
vi.mock("../../app/Nav", () => ({}));
vi.mock("../../app/Notifications", () => ({}));
vi.mock("../../app/Secrets", () => ({ Secrets: { get: () => null } }));
vi.mock("../../app/Store", () => ({ useStoreRef: () => ({}) }));
vi.mock("../../ui/Components", () => ({}));
vi.mock("../../ui/Design", () => ({ Icons: {} }));
vi.mock("../../ui/L10n", () => ({ t: (words: string) => words }));
vi.mock("../../ui/Over", () => ({ Over: "Over" }));
vi.mock("../../ui/Problem", () => ({ Problem: "Problem" }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../Join", () => ({}));
vi.mock("../WebView", () => ({}));
vi.mock("../YouForms", () => ({}));

type Style = Record<string, number | string | undefined>;
interface Box {
  start: number;
  width: number;
}

const CLOSE = "Fechar";
const NAME = "team.example.com";

const styleOf = (piece: Piece): Style =>
  Object.assign({}, ...[piece.props.style ?? {}].flat()) as Style;
const sum = (widths: number[]): number =>
  widths.reduce((all, width) => all + width, 0);
const edges = (style: Style): [number, number] => [
  Number(style.paddingLeft ?? style.paddingHorizontal ?? 0),
  Number(style.paddingRight ?? style.paddingHorizontal ?? 0),
];

/**
 * Where each piece comes out across the phone, by what the bar uses of its layout: a column is as wide as what it is in,
 * a row gives or takes from each piece as it may grow or shrink, and what floats stays where it says.
 */
const laidOut = (
  pieces: Piece[],
  words: Record<string, number>,
  phone: number
): Map<Piece, Box> => {
  const boxes = new Map<Piece, Box>();
  const floats = (piece: Piece) => styleOf(piece).position === "absolute";
  const inside = (piece: Piece) =>
    pieces.filter(({ within }) => within.at(-1) === piece);
  const wanted = (piece: Piece): number => {
    const style = styleOf(piece);
    if (style.width !== undefined) {
      return Number(style.width);
    }
    const own = inside(piece)
      .filter((each) => !floats(each))
      .map(wanted);
    const around =
      style.flexDirection === "row" ? sum(own) : Math.max(0, ...own);
    const content = words[String(piece.props.children)] ?? around;
    return Math.max(Number(style.minWidth ?? 0), content + sum(edges(style)));
  };
  const place = (piece: Piece, box: Box): void => {
    boxes.set(piece, box);
    const { flexDirection, justifyContent, ...style } = styleOf(piece);
    const [before, after] = edges(style);
    const room = box.width - before - after;
    const own = inside(piece).filter((each) => !floats(each));
    for (const each of inside(piece).filter(floats)) {
      const start = box.start + Number(styleOf(each).left);
      place(each, { start, width: wanted(each) });
    }
    if (flexDirection !== "row") {
      for (const each of own) {
        place(each, { start: box.start + before, width: room });
      }
      return;
    }
    const row = own.map((each) => {
      const { flexBasis, flexGrow, flexShrink, maxWidth } = styleOf(each);
      const width = Number(flexBasis ?? wanted(each));
      return {
        each,
        grows: Number(flexGrow ?? 0),
        shrinks: Number(flexShrink ?? 0),
        width: maxWidth === "100%" ? Math.min(width, room) : width,
      };
    });
    const over = sum(row.map(({ width }) => width)) - room;
    const shares = row.map(({ grows, shrinks, width }) =>
      over > 0 ? shrinks * width : grows
    );
    const widths = row.map(({ width }, i) =>
      sum(shares) > 0
        ? Math.max(0, width - (over * (shares[i] ?? 0)) / sum(shares))
        : width
    );
    const left = justifyContent === "center" ? (room - sum(widths)) / 2 : 0;
    for (const [i, { each }] of row.entries()) {
      const start = box.start + before + left + sum(widths.slice(0, i));
      place(each, { start, width: widths[i] ?? 0 });
    }
  };
  for (const root of pieces.filter(({ within }) => within.length === 0)) {
    place(root, { start: 0, width: phone });
  }
  return boxes;
};

const draw = (): Piece[] =>
  onScreen(
    createElement(FullTucano, {
      onClose: () => null,
      server: { id: "s", name: NAME } as unknown as Server,
    })
  );
const saying = (pieces: Piece[], words: string): Piece => {
  const piece = pieces.find(({ props }) => props.children === words);
  if (!piece) {
    throw new Error(`No ${words} on the bar`);
  }
  return piece;
};

/** The bar of a phone, when Fechar and the name take in one line what is said: where the letters of the name are. */
const bar = (phone: number, close: number, name: number) => {
  const words = { [CLOSE]: close, [NAME]: name };
  // The phone says how wide each piece came out, and what follows it is drawn again.
  for (const [piece, { width }] of laidOut(draw(), words, phone)) {
    const layout = { height: 44, width, x: 0, y: 0 };
    piece.props.onLayout?.({ nativeEvent: { layout } });
  }
  const pieces = draw();
  const boxes = laidOut(pieces, words, phone);
  const title = saying(pieces, NAME);
  const box = boxes.get(title) as Box;
  const button = boxes.get(saying(pieces, CLOSE)) as Box;
  const [before, after] = edges(styleOf(title));
  const room = box.width - before - after;
  const shown = Math.min(name, room);
  const centered = styleOf(title).textAlign === "center";
  const start = box.start + before + (centered ? (room - shown) / 2 : 0);
  return {
    afterClose: start - (button.start + close + 12),
    beforeEnd: phone - start - shown,
    shown,
  };
};
/** How much of the name is seen through all it is inside of. */
const seen = (): number => {
  const title = saying(draw(), NAME);
  return [...title.within, title]
    .map((piece) => Number(styleOf(piece).opacity ?? 1))
    .reduce((all, each) => all * each, 1);
};

beforeEach(() => {
  clearScreen();
});

// "Fechar" and "Close" in the phone's font, with the normal size of text and with twice that.
const BARS = [320, 390].flatMap((phone) =>
  [49, 41, 98, 81].map((close) => ({
    close,
    /** What is left between Fechar and the 16 before the end, where the words stop. */
    room: phone - 4 - (close + 24) - 16,
    /** The widest that fits with as much on each side as Fechar takes. */
    middle: phone - 2 * (4 + close + 24),
    phone,
  }))
);

test.each(BARS)(
  "at $phone, beside a Fechar of $close, the name is whole in the middle while it fits there",
  ({ close, middle, phone }) => {
    const side = 4 + close + 24;
    for (const name of [20, middle]) {
      const left = (phone - name) / 2;
      expect(bar(phone, close, name)).toStrictEqual({
        afterClose: left - side,
        beforeEnd: left,
        shown: name,
      });
    }
  }
);

test.each(BARS)(
  "at $phone, beside a Fechar of $close, a longer name takes the empty room before it loses a letter",
  ({ close, middle, phone, room }) => {
    const beforeEnd = phone - 4 - (close + 24) - (middle + 10);
    expect(bar(phone, close, middle + 10)).toStrictEqual({
      afterClose: 0,
      beforeEnd,
      shown: middle + 10,
    });
    expect(bar(phone, close, room)).toStrictEqual({
      afterClose: 0,
      beforeEnd: 16,
      shown: room,
    });
  }
);

test.each(BARS)(
  "at $phone, beside a Fechar of $close, a name longer than all the room is cut at its end, and not over Fechar",
  ({ close, phone, room }) => {
    expect(bar(phone, close, 600)).toStrictEqual({
      afterClose: 0,
      beforeEnd: 16,
      shown: room,
    });
    expect(saying(draw(), NAME).props).toMatchObject({
      ellipsizeMode: "tail",
      numberOfLines: 1,
    });
  }
);

test("the name is not seen before the bar knows where its middle is, so that it doesn't jump there", () => {
  expect(seen()).toBe(0);
  bar(320, 49, 20);
  expect(seen()).toBe(1);
});
