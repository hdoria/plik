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
  // It asks both since when the card is there and since when nothing else is over the app.
  expect(
    after("func takes(_ store: Store, place: Standing? = nil) -> Bool {", 4)
  ).toStrictEqual([
    "let now = ProcessInfo.processInfo.systemUptime",
    "if takes(at: now, place: place), InSight.shared.takes(at: now) { return true }",
    "store.tellIgnoredTap()",
    "return false",
  ]);
  // Stop says it too, so the words are in one place.
  expect(after("func tellIgnoredTap() {", 1)).toStrictEqual([
    `tell(String(localized: "${WORDS}"), well: false, lost: true)`,
  ]);
  expect(read("mobile/android/src/ui/Standing.ts")).toContain(
    `store.tell(t('${WORDS}'), false, true)`
  );
});

// In a conversation, what is under a request moves it too, and it asks that of the tap with the rest.
test.each([
  ["AiLimits", 1, "standing.takes(store)"],
  ["FileRoom", 1, "standing.takes(store)"],
  ["Today", 3, "standing.takes(store)"],
  ["Proposals", 1, "standing.takes(store, place: place?.wrappedValue)"],
  ["Documents", 1, "standing.takes(store)"],
  ["WikiReview", 1, "standing.takes(store)"],
  // The x of a reply that failed, which is gone unread as it is put away.
  ["Replies", 1, "standing.takes(store)"],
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

/** The iPhone's screens, cut before each struct: by its name, with its source. */
const parts = readdirSync(path.join(root, "mobile/ios/Tucano"))
  .filter((file) => file.endsWith(".swift"))
  .flatMap((file) =>
    read(`mobile/ios/Tucano/${file}`).split(/^(?=(?:private )?struct )/mu)
  )
  .map((source) => ({
    name: /struct (?<name>\w+)/u.exec(source)?.groups?.name,
    source,
  }));
/** The ones that ask whether a tap was meant for them. */
const cards = parts.filter((part) =>
  part.source.includes("standing.takes(store")
);
const UNCOVERED =
  "standing.uncovered(at: ProcessInfo.processInfo.systemUptime)";

test("every card of the iPhone that a tap decides counts again once its screen is back in sight", () => {
  expect(new Set(cards.map((card) => card.name))).toStrictEqual(
    new Set([
      "AgentInTestOnPage",
      "AgentInTestOver",
      "LimitsNearCard",
      "DocumentReview",
      "ProposalView",
      "ReplyAttempts",
      "RoomNearCard",
      "TodayScreen",
      "WikiChangeScreen",
    ])
  );
  expect(
    cards.filter((card) => !card.source.includes(".stands($standing, among: "))
  ).toStrictEqual([]);
  const standing = read("mobile/ios/Tucano/Standing.swift");
  for (const line of [
    "func stands(_ standing: Binding<Standing>, among: String) -> some View { modifier(Stands(standing: standing, among: among)) }",
    ".onChange(of: among, initial: true) { standing.seen(among, at: ProcessInfo.processInfo.systemUptime) }",
    `.onChange(of: tabShown) { ${UNCOVERED} }`,
    `.onChange(of: screenChanges.count) { ${UNCOVERED} }`,
  ]) {
    expect(standing).toContain(line);
  }
});

test("the screens of the iPhone's tabs say when they come up and when they are gone, and no card that a list scrolls to does", () => {
  expect(read("mobile/ios/Tucano/Standing.swift")).toContain(
    "content.onAppear { screenChanges.oneMore() }.onDisappear { screenChanges.oneMore() }"
  );
  const says = parts.flatMap(({ name, source }) =>
    source
      .split("\n")
      .flatMap((line, at, lines) =>
        line.includes(".countsAsScreen()")
          ? [`${name}: ${lines[at - 1]?.trim()} ${line.trim()}`]
          : []
      )
  );
  expect(says).toStrictEqual([
    // The screen a tab opens on, and each one that opens over it.
    "RootView: .safeAreaInset(edge: .bottom, spacing: 0) { bar(shown: !keyboard) } .countsAsScreen()",
    "RootView: .safeAreaInset(edge: .bottom, spacing: 0) { bar(shown: !keyboard && !route.isConversation) } .countsAsScreen()",
  ]);
  expect(read("mobile/ios/Tucano/Root.swift")).toContain(
    ".environment(\\.screenChanges, ScreenChanges(count: covers.count + screenChanges[i], inTab: $screenChanges[i]))"
  );
});

test("what covers all of the iPhone's app says so too, as it begins to go and once it is gone", () => {
  // The camera, an invite, the wait for a server and the questions about a link.
  const home = read("mobile/ios/Tucano/Home.swift");
  expect(home).toContain(
    ".environment(\\.screenChanges, ScreenChanges(count: screenChanges)).onChange(of: over) { screenChanges += 1 }"
  );
  expect(home).toMatch(
    /private func openArrived\(\) \{\s+screenChanges \+= 1\n/u
  );
  expect(home.match(/\.fullScreenCover\(/gu)).toHaveLength(2);
  expect(home).toMatch(
    /isPresented: \$scanning, onDismiss: \{[^{}]*(?:\{[^{}]*\}[^{}]*)*openArrived\(\)/u
  );
  expect(home).toContain("item: $inviting, onDismiss: openArrived)");
});

// The notice on top of the iPhone is in a window of its own, which no card asks about, and it goes at the first tap on its x.
test("the iPhone's notice takes the taps in its place until it has been gone long enough", () => {
  const overlay = read("mobile/ios/Tucano/Overlay.swift");
  for (const line of [
    // With the banner up, what is under it is not on screen, and so takes no tap.
    'if up { under = Standing() } else { under.seen("", at: ProcessInfo.processInfo.systemUptime) }',
    "guard banner.contains(point), !under.takes(at: ProcessInfo.processInfo.systemUptime) else { return nil }",
    "ProblemBanner(window: w)",
    // On its way out it moves, and the finger does not.
    "action: { if store.problem != nil { window?.banner = $0 } }",
    ".onChange(of: store.problem != nil, initial: true) { window?.shows(banner: store.problem != nil) }",
  ]) {
    expect(overlay).toContain(line);
  }
});

// The photos, the files, a page of the web and the app's own sheets close at the first tap on them, and the conversation
// under them hears nothing of it. Nor does any of them have to say so, which the next one would forget: what is up is read
// from the phone, for all of them and for the app away and back. What it makes of that is in StandingTests.swift.
test("all that a screen of the iPhone presents is seen, and the app away and back, from its start and at each tap", () => {
  const seen = /^@MainActor final class InSight \{\n(?<code>[^]*?)^\}/mu.exec(
    read("mobile/ios/Tucano/Standing.swift")
  )?.groups?.code;
  // Again before each wait of the app, after all else, also while a list scrolls.
  expect(seen).toMatch(
    /func start\(\) \{\s+let look = CFRunLoopObserverCreateWithHandler\(nil, CFRunLoopActivity\.beforeWaiting\.rawValue, true, \.max\) \{ _, _ in\s+MainActor\.assumeIsolated \{ InSight\.shared\.look\(\) \}\s+\}\s+CFRunLoopAddObserver\(CFRunLoopGetMain\(\), look, \.commonModes\)\n/u
  );
  expect(seen).toMatch(
    /func takes\(at now: TimeInterval\) -> Bool \{\s+look\(\)[^\n]*\n\s+return sight\.takes\(at: now\)\n/u
  );
  // All that is up over each window of the app, whether it is on its way out, and how the app itself is.
  for (const line of [
    "scenes.flatMap(\\.windows).compactMap(\\.rootViewController).flatMap { root in",
    "sequence(first: root, next: { $0.presentedViewController }).dropFirst()",
    "Over(app: UIApplication.shared.applicationState.rawValue, windows: up.map { Over.Window($0, leaving: $0.isBeingDismissed) })",
    "sight.seen(over, at: ProcessInfo.processInfo.systemUptime)",
  ]) {
    expect(seen).toContain(line);
  }
  expect(read("mobile/ios/Tucano/Push.swift")).toMatch(
    /didFinishLaunchingWithOptions[^\n]*\{\n(?: {8}[^\n]+\n)* {8}InSight\.shared\.start\(\)\n/u
  );
});
