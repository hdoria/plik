// What gave way to larger letters stays that way: the letters follow the size chosen in the phone's Settings, and the
// box around them has to follow too. Nothing here is laid out, so the screens are read as they are written.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

const SCREENS = path.join(import.meta.dirname, "..");
const screens = readdirSync(SCREENS)
  .toSorted()
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({
    file,
    source: readFileSync(path.join(SCREENS, file), "utf-8"),
  }));

it("a number or a word isn't in a box that keeps its size", () => {
  const held = screens.flatMap(({ file, source }) =>
    [
      ...source.matchAll(
        /<View style=\{\{(?<style>[^}]*)\}\}>\s*<Text\b[^>]*>(?<words>[^<]*)/gu
      ),
    ]
      .filter(({ groups }) => /\b(?:width|height): \d/u.test(groups?.style ?? ""))
      .map(({ groups }) => `${file}: ${groups?.words}`)
  );

  expect(held).toStrictEqual([]);
});

it("the pill of an agent in test has somewhere to go when the letters are large", () => {
  const beside = screens.flatMap(({ file, source }) =>
    source.split("\n").flatMap((line, at, lines) => {
      if (!line.includes("<TestBadge ")) {
        return [];
      }
      const before = lines.slice(0, at + 1).join("\n");
      const row = before.slice(before.lastIndexOf("<View style="));
      const alone = /^<View [^>]*><TestBadge [^>]*><\/View>/u.test(row);
      const free = alone || /fontScale|flexWrap: 'wrap'/u.test(row);
      return free ? [] : [`${file}: ${row.split("\n")[0]}`];
    })
  );

  expect(beside).toStrictEqual([]);
});
