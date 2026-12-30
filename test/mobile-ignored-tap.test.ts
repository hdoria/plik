import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

// A tap on a card that just came up decides nothing, and both apps say so in the same words. The iPhone's screens have
// no tests, so it reads their source: whether a tap is early is in the tests of the core, and what Android says of one
// in mobile/android/src/screens/__tests__/Today.test.ts.

const root = path.join(import.meta.dirname, "..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");

const WORDS =
  "Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.";

test("an ignored tap is said on the iPhone, and in the same words on Android", () => {
  const standing = read("mobile/ios/Tucano/Standing.swift");
  const after = (start: string, lines: number): string[] =>
    (standing.split(start)[1] ?? "")
      .split("\n")
      .slice(1, lines + 1)
      .map((line) => line.trim());
  expect(
    after("func takes(_ store: Store, place: Standing? = nil) -> Bool {", 3)
  ).toStrictEqual([
    "if takes(at: ProcessInfo.processInfo.systemUptime, place: place) { return true }",
    "store.tellIgnoredTap()",
    "return false",
  ]);
  // The lines of the replies that ended say it too, so the words are in one place.
  expect(after("func tellIgnoredTap() {", 1)).toStrictEqual([
    `tell(String(localized: "${WORDS}"), well: false, lost: true)`,
  ]);
  expect(read("mobile/android/src/ui/Standing.ts")).toContain(
    `store.tell(t('${WORDS}'), false, true)`
  );
});

// In a conversation, what is under a request moves it too, and it asks that of the tap with the rest.
test.each([
  ["Today", 3, "standing.takes(store)"],
  ["Proposals", 1, "standing.takes(store, place: place?.wrappedValue)"],
  ["Documents", 1, "standing.takes(store)"],
  ["WikiReview", 1, "standing.takes(store)"],
])(
  "every decision of the iPhone's %s asks whether the tap was meant for it",
  (screen, decisions, asks) => {
    const source = read(`mobile/ios/Tucano/${screen}.swift`);
    expect(source.split(`guard ${asks} else { return }`)).toHaveLength(
      decisions + 1
    );
  }
);

// A conversation stays alive under another screen of its tab, and in a tab that is not shown. What is over it may go by
// itself, as the page of an agent that someone else deleted, and a tap meant for that falls on a card that was there all
// along. That a card counts again once it is uncovered is in mobile/ios/Core/Tests/TucanoCoreTests/StandingTests.swift.

/** Each struct of the iPhone's screens that asks whether a tap was meant for it, by name, with its source. */
const cards = readdirSync(path.join(root, "mobile/ios/Tucano"))
  .filter((file) => file.endsWith(".swift"))
  .flatMap((file) =>
    read(`mobile/ios/Tucano/${file}`).split(/^(?=(?:private )?struct )/mu)
  )
  .filter((source) => source.includes("standing.takes(store"))
  .map((source) => ({
    name: /struct (?<name>\w+)/u.exec(source)?.groups?.name,
    source,
  }));
/** Of the cards, the ones whose source is not so. */
const but = (so: (source: string) => boolean): (string | undefined)[] =>
  cards.filter((card) => !so(card.source)).map((card) => card.name);

const UNCOVERED =
  "standing.uncovered(at: ProcessInfo.processInfo.systemUptime)";

test("every card of the iPhone that a tap decides counts again once its screen is back in sight", () => {
  expect(new Set(cards.map((card) => card.name))).toStrictEqual(
    new Set([
      "AgentInTestOnPage",
      "AgentInTestOver",
      "DocumentReview",
      "ProposalView",
      "TodayScreen",
      "WikiChangeScreen",
    ])
  );
  expect(
    but((source) => source.includes(".stands($standing, among: "))
  ).toStrictEqual([]);
  const standing = read("mobile/ios/Tucano/Standing.swift");
  for (const line of [
    "func stands(_ standing: Binding<Standing>, among: String) -> some View { modifier(Stands(standing: standing, among: among)) }",
    ".onChange(of: among, initial: true) { standing.seen(among, at: ProcessInfo.processInfo.systemUptime) }",
    `.onChange(of: tabShown) { ${UNCOVERED} }`,
    `.onChange(of: screenChanges) { ${UNCOVERED} }`,
  ]) {
    expect(standing).toContain(line);
  }
});

test("the screens of the iPhone's tabs say when they come up and when they are gone, and no card that a list scrolls to does", () => {
  expect(read("mobile/ios/Tucano/Standing.swift")).toContain(
    "onAppear { changes.wrappedValue += 1 }.onDisappear { changes.wrappedValue += 1 }"
  );
  const app = read("mobile/ios/Tucano/Root.swift");
  expect(app).toContain(
    ".environment(\\.screenChanges, covers + screenChanges[i])"
  );
  // The one a tab opens on, and each one that opens over it.
  const stack = app.slice(app.indexOf("NavigationStack(path:"));
  const screens = stack
    .slice(0, stack.indexOf("OpenURLAction"))
    .split(".navigationDestination(for: Route.self)");
  expect(
    screens.map(
      (screen) => screen.split(".countsAsScreen($screenChanges[i])").length - 1
    )
  ).toStrictEqual([1, 1]);
  expect(but((source) => !source.includes(".countsAsScreen("))).toStrictEqual(
    []
  );
});

test("what covers more than a screen of the iPhone's tabs, and goes by itself, says so too", () => {
  // The camera, an invite, the wait for a server and the questions about a link: as each begins to go, and once it is gone.
  const home = read("mobile/ios/Tucano/Home.swift");
  expect(home).toContain(
    ".environment(\\.screenChanges, screenChanges).onChange(of: over) { screenChanges += 1 }"
  );
  expect(home).toMatch(
    /private func openArrived\(\) \{\s+screenChanges \+= 1\n/u
  );
  expect(home.match(/\.fullScreenCover\(/gu)).toHaveLength(2);
  expect(home).toMatch(
    /isPresented: \$scanning, onDismiss: \{[^{}]*(?:\{[^{}]*\}[^{}]*)*openArrived\(\)/u
  );
  expect(home).toContain("item: $inviting, onDismiss: openArrived)");
  // Whatever is open, for a notification that was tapped.
  expect(read("mobile/ios/Tucano/Root.swift")).toMatch(
    /private func closeCovers\(\) \{\s+[^\n]+\.dismiss\(animated: false\)\s+screenChanges\[tab\] \+= 1\n/u
  );
  // A request read whole, which closes when what it says is no longer that.
  expect(read("mobile/ios/Tucano/Proposals.swift")).toContain(
    `.sheet(item: $opened, onDismiss: { ${UNCOVERED} })`
  );
});
