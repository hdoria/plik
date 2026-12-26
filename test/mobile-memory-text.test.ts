// After a change whose answer was lost, the phone apps look in the list for the words as they were typed. They leave out
// of both what memoryText may change, so it can't start to change anything else without them. The iPhone's sameWords
// (mobile/ios/Core/Sources/TucanoCore/AgentMemories.swift) is the same.
import { beforeAll, expect, test } from "vitest";

import { memoryText } from "../src/shared/tool-approvals";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneApp } from "./helpers/phone-app";

// Every plane with signs of its own, the tags, and a few of the last planes, which are all for private use.
const SIGNS = [
  [0, 0x4_00_00],
  [0xe_00_00, 0xe_10_00],
  [0xf_00_00, 0xf_00_20],
] as const;

let app: PhoneApp;
const kept = (typed: string): boolean =>
  app.sameWords(memoryText(typed) ?? "", typed);
beforeAll(async () => {
  app = await phoneApp();
}, 120_000);

test.each([
  "  On  the\t7th \n",
  "On\u00A0the\u30007th\uFEFF",
  "One\r\ntwo\rthree\u2028four\u2029five\u000Bsix\fseven\u0085eight",
  "One\n\ntwo\n\n\nthree\n \t\n\u00A0\n\nfour",
  "Open\n\uFE0F\n\u0378\n\uE000\n\uFFFC\n\u{1D159}\nClosed",
  "a\u0000b\u200Bc\u00ADd\u202Ee\u2800f\u115Fg\u{E0041}h\uD800i",
  "👩\u200D👧 ❤\uFE0F\uFE0F\u200D\u200D🔥 ك\u200Cا\uFE0E\uFE0F\u200C",
  "\u06DD12 \u0600 \u{110BD}",
  `a${"\u0301".repeat(2)}${" ".repeat(90)}b${"\uE000 ".repeat(60)}\nc`,
  "x".repeat(500),
  "\u200D\uFE0F",
])("finds in the phone apps what the server keeps of %j", (typed) => {
  expect(kept(typed)).toBeTruthy();
});

test("finds in the phone apps what the server keeps of every sign there is", () => {
  const lost: string[] = [];
  const groups = SIGNS.flatMap(([from, to]) =>
    Array.from({ length: (to - from) / 32 }, (_, i) => from + i * 32)
  );
  for (const first of groups) {
    const signs = Array.from({ length: 32 }, (_, i) =>
      String.fromCodePoint(first + i)
    );
    // Between letters, twice together, alone on lines that may look empty, and in a gap long enough to be cut.
    const at = [
      signs.map((sign) => `a${sign}`).join(""),
      signs.map((sign) => `${sign}${sign}b`).join(""),
      ...signs.map((sign) => `a\n${sign}\n${sign}\nb${sign.repeat(90)}c`),
    ];
    if (!at.every(kept)) {
      lost.push(first.toString(16));
    }
  }
  expect(lost).toStrictEqual([]);
}, 60_000);

test("tells other words apart", () => {
  expect(app.sameWords("On the 7th", "On the 8th")).toBeFalsy();
  expect(app.sameWords("On the 7th", "on the 7th")).toBeFalsy();
  expect(app.sameWords("On the 7th", "On the 7th.")).toBeFalsy();
});
