import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

const APP = path.join(import.meta.dirname, "../mobile/ios/Tucano");
const read = (file: string): string =>
  readFileSync(path.join(APP, file), "utf-8");

test("iPhone screens format dates, numbers and lists in the account language", () => {
  const formattedOnThePhone = readdirSync(APP)
    .toSorted()
    .filter((file) => file.endsWith(".swift") && file !== "Language.swift")
    .flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//"))
        .filter((line) =>
          /\.formatted\s*\(|\b(?:DateFormatter|RelativeDateTimeFormatter|NumberFormatter|ListFormatter|ByteCountFormatter)\b|Calendar\.current\.\w*Symbols\b|Text\(.*format: \.dateTime/u.test(
            line
          )
        )
        .map((line) => `${file}: ${line.trim()}`)
    );

  expect(formattedOnThePhone).toStrictEqual([]);
  expect(read("Language.swift")).toContain("language?.locale(on: .current)");
});

test("SwiftUI's live relative times and date pickers inherit the account locale", () => {
  expect(read("Root.swift")).toContain(
    ".environment(\\.locale, Spoken.shared.locale)"
  );
});
