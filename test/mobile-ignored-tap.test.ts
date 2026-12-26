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
  const [, takes = ""] = read("mobile/ios/Tucano/Standing.swift").split(
    "func takes(_ store: Store) -> Bool {"
  );
  const lines = takes.split("\n").map((line) => line.trim());
  expect(lines.slice(1, 4)).toStrictEqual([
    "if takes(at: ProcessInfo.processInfo.systemUptime) { return true }",
    `store.tell(String(localized: "${WORDS}"), well: false, lost: true)`,
    "return false",
  ]);
  expect(read("mobile/android/src/ui/Standing.ts")).toContain(
    `store.tell(t('${WORDS}'), false, true)`
  );
});

test.each([
  ["Today", 3],
  ["Proposals", 1],
  ["Documents", 1],
])(
  "every decision of the iPhone's %s asks whether the tap was meant for it",
  (screen, decisions) => {
    const source = read(`mobile/ios/Tucano/${screen}.swift`);
    expect(
      source.split("guard standing.takes(store) else { return }")
    ).toHaveLength(decisions + 1);
  }
);
