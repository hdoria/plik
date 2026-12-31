// On the iPhone a page that scrolls is as wide as what it holds. With a short text that is a narrow strip in the middle
// of the screen, with nothing of the page's background at its sides. The iPhone's screens have no tests, so this reads
// their source: each page with a text of the wiki or of a skill takes the whole width, whatever the text is.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

const APP = path.join(import.meta.dirname, "../mobile/ios/Tucano");
const PAGE = "ScrollView {";
const WHOLE_WIDTH =
  ".padding(20).frame(maxWidth: .infinity, alignment: .leading)";

/** What a page that scrolls holds: `after` starts past the brace that opens it, and this ends at the one that closes it. */
const held = (after: string): string => {
  let depth = 1;
  for (let at = 0; at < after.length; at += 1) {
    if (after[at] === "{") {
      depth += 1;
    } else if (after[at] === "}") {
      depth -= 1;
      if (depth === 0) {
        return after.slice(0, at);
      }
    }
  }
  return after;
};

const scrolling = readdirSync(APP)
  .toSorted()
  .filter((file) => /^(?:Skill|Wiki).*\.swift$/u.test(file))
  .flatMap((file) =>
    readFileSync(path.join(APP, file), "utf-8")
      .split(PAGE)
      .slice(1)
      .map((after) => ({ file, page: held(after) }))
  );
const written = scrolling.filter(({ page }) => page.includes("MarkdownView("));
const waiting = scrolling.filter(({ page }) => page.includes("ProgressView()"));

const files = (pages: typeof scrolling): string[] =>
  pages.map(({ file }) => file);

test("finds each page of the iPhone that shows a text of the wiki or of a skill, or waits for one", () => {
  expect(files(written)).toStrictEqual([
    "SkillScreens.swift",
    "WikiMore.swift",
    "WikiMore.swift",
    "WikiScreens.swift",
  ]);
  expect(files(waiting)).toStrictEqual([
    "WikiReview.swift",
    "WikiScreens.swift",
    "WikiScreens.swift",
  ]);
});

test("a short text doesn't make the page narrow", () => {
  expect(
    files(written.filter(({ page }) => !page.includes(WHOLE_WIDTH)))
  ).toStrictEqual([]);
});

test("nor does the wait for it", () => {
  expect(
    files(
      waiting.filter(({ page }) =>
        /ProgressView\(\)(?!\.frame\(maxWidth: \.infinity\))/u.test(page)
      )
    )
  ).toStrictEqual([]);
});
