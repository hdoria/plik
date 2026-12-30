import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import {
  clearScreen,
  onScreen,
  spoken,
} from "../../screens/__tests__/onScreen";
import { LineNotice } from "../LineNotice";
import { Route } from "../Nav";

// The state of the line is said over what scrolls: over a title, no one could read which screen they are on.
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../Store", () => ({ useStore: () => phone.store }));
vi.mock("../../ui/Design", () => ({ Icon: "Icon", Icons: {} }));
vi.mock("../../ui/L10n", () => ({ t: (words: string) => words }));
vi.mock("../../ui/Theme", () => ({
  alpha: () => "",
  body: () => ({}),
  useTheme: () => ({}),
}));

const SRC = path.join(import.meta.dirname, "../..");
const read = (file: string): string =>
  readFileSync(path.join(SRC, file), "utf-8");
const notice = (edge?: "bottom"): ReturnType<typeof onScreen> =>
  onScreen(createElement(LineNotice, { edge }));

beforeEach(() => {
  clearScreen();
  phone.store = { agents: [], phase: "offline", server: { pin: null } };
});

test.each([
  ["offline", null, 1, "Sem conexão: tentando de novo"],
  [
    "offline",
    "a pin",
    1,
    "Longe do computador: só no Wi-Fi de casa. Se ele mudou de rede, leia o QR de novo.",
  ],
  ["connecting", null, 0, "Conectando ao seu servidor…"],
  ["connecting", null, 1, undefined],
  ["live", null, 1, undefined],
  // It has a button of its own, at the top (AccessGoneBanner).
  ["signedOut", null, 1, undefined],
])("%s, with pin %s and %i agents, says %s", (phase, pin, agents, said) => {
  phone.store = {
    agents: Array.from({ length: agents }),
    phase,
    server: { pin },
  };
  expect(spoken(notice("bottom"))[0]).toBe(said);
});

test("at the tab bar it takes no room and no touch", () => {
  expect(notice("bottom")[0]?.props).toMatchObject({
    pointerEvents: "none",
    style: { bottom: 4, position: "absolute" },
  });
});

test("the slot measures the same hidden words through reconnects", () => {
  for (const phase of ["offline", "connecting", "live"] as const) {
    phone.store.phase = phase;
    const pieces = notice();
    expect(pieces[0]?.props).toMatchObject({
      pointerEvents: "none",
      style: { alignItems: "center" },
    });
    const measuring = pieces
      .filter((piece) => piece.type === "Text")
      .filter((piece) =>
        piece.within.some(
          ({ props }) => props.importantForAccessibility === "no-hide-descendants"
        )
      )
      .map(({ props }) => props.children);
    expect(measuring).toEqual([
      "Sem conexão: tentando de novo",
      "Conectando ao seu servidor…",
    ]);
    const visible = pieces.filter(
      (piece) =>
        piece.type === "Text" &&
        piece.within.every(
          ({ props }) => props.importantForAccessibility !== "no-hide-descendants"
        )
    );
    const words = {
      offline: ["Sem conexão: tentando de novo"],
      connecting: ["Conectando ao seu servidor…"],
      live: [],
    };
    expect(visible.map(({ props }) => props.children)).toEqual(
      words[phase]
    );
  }
});

test("over the tab bar of every screen, but where the screen has something of its own at its bottom", () => {
  // The room of the screens, which ends where the tab bar begins.
  expect(read("app/Root.tsx")).toMatch(
    /\{!ownBottom && !keyboard \? <LineNotice edge="bottom" \/> : null\}\s+<\/View>\s+\{!ownBottom && keyboard \? <LineNotice \/> : null\}/u
  );
  expect(read("app/Root.tsx")).toContain(
    "paddingBottom: ownBottom ? 0 : keyboardHeight"
  );
  expect(read("app/Root.tsx")).toContain(
    "Route.hasOwnBottom(top.route) && (area === null || store.has(area))"
  );
  expect(
    [
      Route.Chat("c"),
      Route.Thread("c", "m"),
      Route.WikiChange("w"),
      Route.Wiki("Hours"),
      Route.Agent("a"),
    ].map((route) => Route.hasOwnBottom(route))
  ).toStrictEqual([true, true, true, false, false]);
});

test.each([
  // The field for the team is under what scrolls.
  ["Today.tsx", /<\/ScrollView>\s+<LineNotice edge="bottom" \/>\s+<\/View>\s+<AskBar /u],
  // The two answers to the change.
  [
    "Wiki.tsx",
    /\{shown\}<LineNotice edge="bottom" \/><\/View>\s+\{WikiChange\.stillWaiting\(c\) !== null \? \(/u,
  ],
])("%s says it itself, over what it has at its bottom", (screen, where) => {
  expect(read(`screens/${screen}`)).toMatch(where);
});

test("the conversation puts its notice under the title and before the viewport", () => {
  expect(read("screens/Chat.tsx")).toMatch(
    /<TopBar[\s\S]*?\s+\/>\s+<LineNotice \/>\s+<View style=\{\{ flex: 1, alignSelf: 'stretch' \}\}>\s+\{here \|\| threadRootId == null \? \(\s+<MessageList/u
  );
});

test("Team makes room for the wiki search when the root reserves room above the keyboard", () => {
  const root = read("app/Root.tsx");
  expect(root).toMatch(/<TabStack[^>]*keyboardShown=\{keyboard\}/u);
  expect(root).toContain("<TeamScreen keyboardShown={keyboardShown} />");
});
