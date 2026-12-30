import { readFileSync } from "node:fs";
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
