import { readFileSync } from "node:fs";
import { createElement } from "react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { YouGlyph } from "../../app/TabBar";
import { Person } from "../../core/Models";
import { onScreen } from "../../screens/__tests__/onScreen";
import { PersonFace } from "../Components";
import { alpha, lerp, Theme } from "../Theme";

// The pictures of the app are only read by the phone's own bundler.
await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  createRequire(import.meta.url).extensions[".png"] = () => null;
});
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock("react-native", () => ({
  PixelRatio: { get: () => 2, getFontScale: () => 1 },
  Platform: { OS: "android" },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-svg", () => ({
  Line: "Line",
  Rect: "Rect",
  default: "Svg",
}));
vi.mock("expo-font", () => ({}));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("@expo-google-fonts/nunito", () => ({
  Nunito_400Regular: 0,
  Nunito_500Medium: 0,
  Nunito_600SemiBold: 0,
  Nunito_700Bold: 0,
  Nunito_800ExtraBold: 0,
  Nunito_900Black: 0,
}));
vi.mock("../IconFont", () => ({ MaterialIconsRound: { font: {} } }));
vi.mock("../Avatars", () => ({ DrawnAgent: "DrawnAgent" }));
vi.mock("../Design", () => ({
  Icon: "Icon",
  Icons: {},
  WorkingRing: "WorkingRing",
}));
vi.mock("../L10n", () => ({ t: (text: string) => text }));

/** Someone for each color, in the order of the list, and the color people know them by: the first one the apps gave them. */
const TEAM = [
  { id: "marcos", known: "#3b9eea" },
  { id: "eva", known: "#5b6cf0" },
  { id: "iris", known: "#8b5cf6" },
  { id: "bia", known: "#e5557a" },
  { id: "sara", known: "#d08a08" },
  { id: "ana", known: "#22a35a" },
  { id: "fabio", known: "#14a3a3" },
  { id: "otto", known: "#5d6470" },
] as const;

const channels = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const linear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
/** How much white stands out on a color. */
const whiteOn = (hex: string): number => {
  const [r, g, b] = channels(hex);
  return (
    1.05 /
    (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) + 0.05)
  );
};
const hue = (hex: string): number => {
  const [r, g, b] = channels(hex);
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
};
/** How far apart two hues are around the circle. */
const turn = (one: number, other: number): number =>
  Math.abs(((one - other + 540) % 360) - 180);
/** Told from the others by its hue, and not for being the gray one. */
const isVivid = (hex: string): boolean =>
  Math.max(...channels(hex)) - Math.min(...channels(hex)) > 60;

interface Drawn {
  /** What the initials are written in. */
  readonly ink: string | undefined;
  /** Every color there is under them. */
  readonly under: string[];
}
/** The initials as Android draws them. */
const drawn = (face: ReactElement): Drawn => {
  const words = onScreen(face).find(({ type }) => type === "Text");
  const round = (words?.within.at(-1)?.props.style ?? {}) as {
    backgroundColor?: string;
    backgroundImage?: string;
  };
  const { color } = Object.assign({}, ...[words?.props.style].flat()) as {
    color?: string;
  };
  return {
    ink: color?.toLowerCase(),
    under:
      `${round.backgroundColor} ${round.backgroundImage}`.match(
        /#[\da-f]{6}|rgba\([^)]+\)/gu
      ) ?? [],
  };
};
const people = TEAM.map(({ id }) => Person.decode({ id, name: "Bia Souza" }));
const faces = people.map((person) =>
  drawn(createElement(PersonFace, { person }))
);
const glyphs = people.map((person) =>
  drawn(createElement(YouGlyph, { color: "", person }))
);

/** A color as it is seen: one that lets some of what is behind it through is mixed with it. */
const seen = (color: string, behind: string): string => {
  const share = /,(?<share>[\d.]+)\)$/u.exec(color)?.groups?.share ?? "1";
  return lerp(behind, alpha(color, 1), Number(share));
};

// Nothing here runs the iPhone's app: what it draws is read from its source.
const source = (file: string): string =>
  readFileSync(
    new URL(`../../../../ios/Tucano/${file}`, import.meta.url),
    "utf-8"
  );
const iphone = [
  ...source("People.swift").matchAll(
    /\(0x(?<color>[\dA-F]{6}), 0x(?<deeper>[\dA-F]{6})\)/gu
  ),
].map(({ groups }) =>
  [groups?.color, groups?.deeper].map((hex) => `#${hex?.toLowerCase()}`)
);

describe("the color of a person without a picture", () => {
  it.each(["light", "dark"] as const)(
    "lets their initials read all over it, in the %s theme of Android",
    (mode) => {
      const { bg, chip, ink, panel, raised, sunk } = Theme[mode];
      const read = [...faces, ...glyphs].flatMap((one) =>
        [bg, chip, ink, panel, raised, sunk, "#000000"].flatMap((behind) =>
          one.under.map((color) => ({
            behind,
            color,
            contrast: whiteOn(seen(color, behind)),
          }))
        )
      );
      expect(read.filter(({ contrast }) => contrast < 4.5)).toStrictEqual([]);
    }
  );

  it("is under initials in white: two tones on a face, one on the tab bar", () => {
    const count = ({ ink, under }: Drawn): unknown[] => [ink, under.length];
    expect(faces.map(count)).toStrictEqual(TEAM.map(() => ["#ffffff", 2]));
    expect(glyphs.map(count)).toStrictEqual(TEAM.map(() => ["#ffffff", 1]));
  });

  it("is the same on the tab bar as on their face", () => {
    expect(glyphs.map(({ under }) => under[0])).toStrictEqual(
      faces.map(({ under }) => under[0])
    );
  });

  it("is still the one they are known by", () => {
    const changed = TEAM.flatMap(({ id, known }, i) =>
      (faces[i]?.under ?? [])
        .map((color) => alpha(color, 1))
        .filter(
          (color) =>
            isVivid(color) !== isVivid(known) ||
            turn(hue(color), hue(known)) > 6
        )
        .map((color) => ({ color, id, known }))
    );
    expect(changed).toStrictEqual([]);
  });

  it("is one gray, on both phones, for who invites: an invite says their name and no id", () => {
    const invites = ["Ana", "Ana 🌺", "Bia Souza"].map((name) =>
      drawn(createElement(PersonFace, { person: new Person({ id: "", name }) }))
    );
    const [gray] = invites.map(({ under }) => under);
    expect(invites.map(({ under }) => under)).toStrictEqual(
      invites.map(() => gray)
    );
    expect(gray?.filter((color) => isVivid(color))).toStrictEqual([]);
    // The iPhone's count starts at 7, and an empty id adds nothing to it.
    expect(iphone[7 % iphone.length]).toStrictEqual(gray);
    expect(
      source("Join.swift").match(/PersonFace\(person: Person\([^)]*\)/gu)
    ).toStrictEqual(['PersonFace(person: Person(id: "", name: by)']);
  });

  it("is the same on the iPhone, there too with nothing showing through", () => {
    const [face, you] = [source("People.swift"), source("TabBar.swift")];
    expect(iphone).toStrictEqual(faces.map(({ under }) => under));
    expect(face).toMatch(
      /let n = \(person\?\.id \?\? ""\)\.unicodeScalars\.reduce\(UInt32\(7\)\) \{ \(\$0 &\* 31\) &\+ \$1\.value \}\s+let \(color, deeper\) = palette\[Int\(n % UInt32\(palette\.count\)\)\]\s+return \(Color\(hex: color\), Color\(hex: deeper\)\)/u
    );
    expect(face).toMatch(
      /let tones = Self\.tones\(of: person\)\s+Text\(initials\)[^\n]*\.foregroundStyle\(\.white\)\s+\.frame\([^)]*\)\s+\.background\(LinearGradient\(colors: \[tones\.color, tones\.deeper\], /u
    );
    expect(you).toMatch(
      /Text\(String\(initial\)[^\n]*\.foregroundStyle\(\.white\)\s+\.frame\([^)]*\)\s+\.background\(PersonFace\.tones\(of: person\)\.color, in: Circle\(\)\)/u
    );
  });
});
