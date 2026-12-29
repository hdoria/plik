import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

// In the phone apps, as on the page (avatar-names.test.tsx), the face of someone is only a drawing: a screen reader says
// their name where it is written, beside it. A face that asks to be `alone` says the name, because nothing beside it
// does. This reads the source of both apps, for the tests of the iPhone's screens only run on a Mac, by hand; what
// Android says is in Faces.test.ts and NamesSaidOnce.test.ts.
const MOBILE = path.join(import.meta.dirname, "../mobile");
const APPS = {
  android: {
    alone:
      /<\w+Face\b(?:(?!\/>).)*?\s(?:agent|person)=\{(?<whose>[^}]+)\}(?:(?!\/>).)*?\salone(?:=\{(?<when>[^}]+)\})?(?=[\s/])/gsu,
    ends: ".tsx",
    root: "android/src",
  },
  iphone: {
    alone:
      /\b\w+Face\((?:agent|person): (?<whose>[^,]+),(?:(?!Face\().)*?\balone: (?<when>[^,\n]+)\)/gsu,
    ends: ".swift",
    root: "ios/Tucano",
  },
};
const facesThatSay = ({ alone, ends, root }: (typeof APPS)["android"]) =>
  readdirSync(path.join(MOBILE, root), { encoding: "utf-8", recursive: true })
    .filter((file) => file.endsWith(ends) && !file.includes("__"))
    .flatMap((file) =>
      [
        ...readFileSync(path.join(MOBILE, root, file), "utf-8").matchAll(alone),
      ].map(({ groups }) => {
        const when = groups?.when ?? "true";
        return `${path.basename(file, ends)}: ${groups?.whose}${when === "true" ? "" : ` when ${when}`}`;
      })
    )
    .toSorted();

const drawing = (file: string, name: string): string => {
  const source = readFileSync(path.join(MOBILE, "ios/Tucano", file), "utf-8");
  const [, after = ""] = source.split(`struct ${name}: View {`);
  return after.split("\n}\n")[0] ?? "";
};

// One that leaves a list went mute, and whoever doesn't see the screen no longer knows whose face it is. Take it out
// only if the name is now written beside it. A new one, with something else beside it, comes in.
describe("the faces that say the name, because it isn't beside them", () => {
  it("are these on Android", () => {
    expect(facesThatSay(APPS.android)).toStrictEqual([
      // The last message of a group: the name is over the first.
      "Chat: p when grouped",
      // A conversation with a person: its title is only "Conversa".
      "Chats: person",
      // My picture, with the button that changes it.
      "Join: me",
      // The row's label says what it does in place of what is in it.
      "People: me",
      // A routine: beside it is the routine's name.
      "Team: store.agent(r.agentId)",
      // The team's line, whose label is a sentence that names two at most.
      "Today: a when !busy.slice(0, 2).includes(a)",
      "Today: store.agent(routine.agentId)",
    ]);
  });

  it("are these on the iPhone, where an agent has one under the last message too", () => {
    expect(facesThatSay(APPS.iphone)).toStrictEqual([
      "Chat: agent when grouped",
      "Chat: p when grouped",
      "Join: store.me",
      "Screens: p",
      "Screens: store.agent(r.agentId)",
      "Today: store.agent(routine.agentId)",
    ]);
  });
});

test("on the iPhone, a face is hidden from VoiceOver unless it is alone, and a channel's never is", () => {
  // Of its own: a drawn character is hidden, and would leave the name on nothing.
  const own = ".accessibilityElement()";
  const agent = drawing("Components.swift", "AgentFace");
  for (const part of [
    "var alone = false",
    own,
    '.accessibilityLabel(agent?.name ?? String(localized: "Agente"))',
    ".accessibilityHidden(!alone)",
  ]) {
    expect(agent).toContain(part);
  }
  const person = drawing("People.swift", "PersonFace");
  for (const part of [
    "var alone = false",
    '.accessibilityLabel(person?.name ?? String(localized: "Alguém"))',
    ".accessibilityHidden(!alone)",
  ]) {
    expect(person).toContain(part);
  }
  expect(drawing("Components.swift", "FaceStack")).toContain(
    ".accessibilityHidden(true)"
  );
  const channel = drawing("Screens.swift", "GroupFace");
  expect(channel).toContain(own);
  expect(channel).toContain(".accessibilityLabel(agents.prefix(3)");
  expect(channel).not.toContain(".accessibilityHidden");
});
