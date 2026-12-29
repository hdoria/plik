import { createElement } from "react";
import type { FunctionComponent, ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Agent, Person } from "../../core/Models";
import {
  clearScreen,
  onScreen,
  spoken,
} from "../../screens/__tests__/onScreen";
import { AgentFace, FaceStack, GroupFace, PersonFace } from "../Components";

// What a screen reader makes of the faces themselves. Which ones are alone on a screen is in NamesSaidOnce.test.ts.
const named = vi.hoisted(
  () =>
    (...names: string[]): Record<string, string> =>
      Object.fromEntries(names.map((name) => [name, name]))
);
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
  ...named("ScrollView", "Text", "View"),
  Platform: { OS: "android" },
}));
vi.mock("expo-image", () => named("Image"));
vi.mock("../Avatars", () => named("DrawnAgent"));
vi.mock("../Design", () => named("WorkingRing"));
vi.mock("../L10n", () => ({ t: (text: string) => text }));
vi.mock("../Theme", () => ({
  Theme: { agent: () => "" },
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({}),
}));

const PICTURE = "data:image/png;base64,AAAA";
const agent = (name: string, more: object = {}): Agent =>
  Agent.decode({ handle: name, id: name, name, ...more });
const said = (face: ReactElement): string[] => spoken(onScreen(face));

beforeEach(clearScreen);

describe.each([
  ["an agent with two eyes", AgentFace, { agent: agent("Caio") }, "Caio"],
  [
    "an agent with a picture",
    AgentFace,
    { agent: agent("Caio", { picture: PICTURE }) },
    "Caio",
  ],
  [
    "an agent with a drawn character",
    AgentFace,
    { agent: agent("Caio", { avatar: {} }), working: true },
    "Caio",
  ],
  ["the Tuca", AgentFace, { agent: agent("Tuca", { kind: "tuca" }) }, "Tuca"],
  ["an agent that is gone", AgentFace, { agent: null }, "Agente"],
  [
    "a person with initials",
    PersonFace,
    { person: Person.decode({ id: "b", name: "Bia Souza" }) },
    "Bia Souza",
  ],
  [
    "a person with a picture",
    PersonFace,
    { person: Person.decode({ id: "b", name: "Bia Souza", picture: PICTURE }) },
    "Bia Souza",
  ],
  ["a person who is gone", PersonFace, { person: null }, "Alguém"],
])("the face of %s", (_who, Face, props, name) => {
  const face = (more: { alone?: boolean } = {}): ReactElement =>
    createElement(Face as FunctionComponent<object>, { ...props, ...more });

  it("says nothing beside the name", () => {
    expect(said(face())).toStrictEqual([]);
  });

  it("says the name, and only the name, when it is alone", () => {
    expect(said(face({ alone: true }))).toStrictEqual([name]);
  });

  it("looks the same either way", () => {
    const drawn = (alone: boolean): unknown[] =>
      onScreen(face({ alone })).map(({ props: { style }, type }) => [
        type,
        style,
      ]);
    expect(drawn(true)).toStrictEqual(drawn(false));
  });
});

describe("the faces of a group", () => {
  const team = ["Caio", "Lia", "Téo", "Rafa"].map((name) => agent(name));

  it("say nothing in a row, nor how many more there are: that is beside them", () => {
    const row = createElement(FaceStack, { agents: team });
    expect(said(row)).toStrictEqual([]);
  });

  it("say who is in a channel, each once: beside them is only its name", () => {
    const of = (count: number): string[] =>
      said(createElement(GroupFace, { agents: team.slice(0, count) }));
    expect([of(1), of(2), of(4)]).toStrictEqual([
      ["Caio"],
      ["Caio, Lia"],
      ["Caio, Lia, Téo"],
    ]);
  });

  it("say nothing of a channel with no agent: its # is already in its name", () => {
    expect(said(createElement(GroupFace, { agents: [] }))).toStrictEqual([]);
  });
});
