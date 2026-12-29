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
const notice = (edge: "bottom" | "top" = "bottom"): ReturnType<typeof onScreen> =>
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
  expect(spoken(notice())[0]).toBe(said);
});

test.each(["bottom", "top"] as const)(
  "at the %s it takes no room and no touch: nothing moves when it comes or goes",
  (edge) => {
    const [around] = notice(edge);
    expect(around?.props).toMatchObject({
      pointerEvents: "none",
      style: { [edge]: 4, position: "absolute" },
    });
  }
);

test("over the tab bar of every screen, but where the screen has something of its own at its bottom", () => {
  // The room of the screens, which ends where the tab bar begins.
  expect(read("app/Root.tsx")).toMatch(
    /\{ownBottom \? null : <LineNotice edge="bottom" \/>\}\s+<\/View>\s+\{showBar \? \(/u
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
    /\{shown\}<LineNotice edge="bottom" \/><\/View>\s+\{c\?\.state === 'pending' \? \(/u,
  ],
  // The field is at the bottom, with the latest message over it: here it goes under the bar at the top.
  [
    "Chat.tsx",
    /<TopBar[\s\S]*?<View style=\{\{ flex: 1, alignSelf: 'stretch' \}\}>[\s\S]{0,700}<LineNotice edge="top" \/>\s+<\/View>/u,
  ],
])("%s says it itself, over what it has at its bottom", (screen, where) => {
  expect(read(`screens/${screen}`)).toMatch(where);
});
