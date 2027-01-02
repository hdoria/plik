// When an administrator takes a message's files away to make room, the phone apps say it with the page's own words. The
// iPhone's screen has no tests of its own, so where it says it is read here; Android's is drawn
// (mobile/android/src/screens/__tests__/FilesRemoved.test.ts).
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import { inLang, L } from "../src/shared/lang";
import type { Lang } from "../src/shared/lang";

const KEY = "%lld arquivos saíram daqui para abrir espaço";
const read = (file: string): string =>
  readFileSync(new URL(`../mobile/${file}`, import.meta.url), "utf-8");

const page = (lang: Lang, count: number): string =>
  inLang(lang, () => L("ui.ownMessage.filesRemoved", { count }));
/** What a file of texts has under these keys, with dots between them. */
const under = (file: string, keys: string): unknown => {
  let here: unknown = JSON.parse(read(file));
  for (const key of keys.split(".")) {
    here = new Map(Object.entries(new Object(here))).get(key);
  }
  return here;
};

test.each<[Lang, string, string]>([
  ["en", "en", "en"],
  ["pt", "ptPlurals", "pt-BR"],
])("the phone apps say it as the page does, in %s", (lang, android, ios) => {
  for (const count of [1, 2, 30]) {
    const form = count === 1 ? "one" : "other";
    const app = under(
      "android/src/generated/strings.json",
      `${android}.${KEY}.${form}`
    );
    const iphone = under(
      "ios/Tucano/Localizable.xcstrings",
      `strings.${KEY}.localizations.${ios}.variations.plural.${form}.stringUnit.value`
    );
    const words = page(lang, count);
    expect(
      [app, iphone].map((said) => String(said).replace("%lld", String(count)))
    ).toStrictEqual([words, words]);
  }
});

test("the iPhone says it under a message, whoever wrote it, with no empty bubble", () => {
  const screen = read("ios/Tucano/Chat.swift");
  const part = (from: string, to: string): string =>
    screen.slice(screen.indexOf(from), screen.indexOf(to));
  const mine = part("private var mine: some View", "private func someone(");
  const someone = part(
    "private func someone(",
    "private var system: some View"
  );
  const theirs = part("private var theirs: some View", "private var sources:");
  for (const kind of [mine, someone, theirs]) {
    expect(kind).toMatch(
      /ArtifactStrip\(artifacts: made(?:, side: \.trailing)?\) \}[\s\S]*\n {16}filesRemoved\n[\s\S]* {16}threadChip\n/u
    );
  }
  // Under what I wrote, on my side; under what anybody else did, on theirs.
  const mySide = "ArtifactStrip(artifacts: made, side: .trailing)";
  expect(
    [mine, someone, theirs].map((kind) => kind.includes(mySide))
  ).toStrictEqual([true, false, false]);
  expect(mine).toMatch(
    /if text\.isEmpty, message\.filesRemoved != nil \{\} else [^\n]*\n\s+if !text\.isEmpty \|\| made\.isEmpty \{\n\s+MarkdownView/u
  );
  expect(screen).toContain(`"\\($0) ${KEY.replace("%lld ", "")}"`);
  // An archived thread is named by it, and not by a file that isn't there.
  expect(screen).toContain(
    'first?.name ?? filesRemovedLine ?? String(localized: "Arquivo")'
  );
});
