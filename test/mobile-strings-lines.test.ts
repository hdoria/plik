// `npm run strings` in mobile/android gathers what the Android app says in one file, and the "Mobile" check holds that
// file to its script. On a single line, any two branches that added a text each came into conflict.
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const ONE_TEXT = /^"(?:[^"\\]|\\.)*":\{[^\n]+\},?$/u;

test("keeps each text of the Android app on a line of its own", () => {
  const file = readFileSync(
    new URL("../mobile/android/src/generated/strings.json", import.meta.url),
    "utf-8"
  );
  const said: unknown = JSON.parse(file);
  const texts = Object.values(new Object(said)).flatMap((table: unknown) =>
    Object.keys(new Object(table))
  );
  expect(texts.length).toBeGreaterThan(1000);
  const lines = file.split("\n").filter((line) => ONE_TEXT.test(line));
  expect(lines).toHaveLength(texts.length);
});
