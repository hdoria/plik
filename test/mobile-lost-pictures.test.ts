// The page and each phone app ask again for a picture that the network lost, each with its own copy of the waits. One
// changed alone, and the same conversation gives up sooner on one of them.
import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

const read = (file: string): string =>
  readFileSync(path.join(import.meta.dirname, "..", file), "utf-8");

const numbers = (source: string, list: RegExp): number[] =>
  [...(list.exec(source)?.groups?.numbers ?? "").matchAll(/[\d_]+/gu)].map(
    ([number]) => Number(number.replaceAll("_", ""))
  );

// How long before each new request, how many go by before the person is told, how long the others wait with the one that
// didn't come, and the refusals that end by themselves.
const inScript = (rules: string, line: string) => ({
  passing: numbers(line, /PASSING = new Set\(\[(?<numbers>[^\]]*)\]/u),
  patience: numbers(rules, /PATIENCE = (?<numbers>\d+)/u),
  together: numbers(rules, /TOGETHER_MS = (?<numbers>[\d_]+)/u),
  waits: numbers(rules, /WAITS_MS = \[(?<numbers>[^\]]*)\]/u),
});

const PAGE = read("src/renderer/src/lost-pictures.ts");
const page = inScript(PAGE, PAGE);

test("the page's numbers are read", () => {
  expect(page.waits.length).toBeGreaterThan(page.patience[0] ?? 0);
  expect([page.passing, page.together].map((n) => n.length)).toStrictEqual([
    3, 1,
  ]);
});

test("Android waits as the page does", () => {
  expect(
    inScript(
      read("mobile/android/src/core/LostPictures.ts"),
      read("mobile/android/src/core/Link.ts")
    )
  ).toStrictEqual(page);
});

test("each phone asks for as many at once as the other", () => {
  const [android, iphone] = [
    read("mobile/android/src/core/LostPictures.ts"),
    read("mobile/ios/Core/Sources/TucanoCore/LostPictures.swift"),
  ].map((rules) => numbers(rules, /(?:AT_ONCE|atOnce) = (?<numbers>\d+)/u));
  expect(android).toHaveLength(1);
  expect(iphone).toStrictEqual(android);
});

test("the iPhone waits as the page does", () => {
  const core = "mobile/ios/Core/Sources/TucanoCore";
  const rules = read(`${core}/LostPictures.swift`);
  const seconds = (list: RegExp): number[] =>
    numbers(rules, list).map((second) => second * 1000);
  expect({
    passing: numbers(
      read(`${core}/Link.swift`),
      /PASSING: Set = \[(?<numbers>[^\]]*)\]/u
    ),
    patience: numbers(rules, /let patience = (?<numbers>\d+)/u),
    together: seconds(/let together: TimeInterval = (?<numbers>\d+)/u),
    waits: seconds(/let waits: \[TimeInterval\] = \[(?<numbers>[^\]]*)\]/u),
  }).toStrictEqual(page);
});
