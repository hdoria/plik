// The account's language can be another than the phone's. A date or a number asked for with no locale comes in the
// phone's, in the middle of a sentence in the account's.
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { L10n } from "../L10n";

const phone = vi.hoisted(() => ({ uses24hourClock: true as boolean | null }));
vi.mock("expo-localization", () => ({
  getCalendars: () => [phone],
  getLocales: () => [{ languageCode: "en", languageTag: "en-US" }],
}));

const SRC = path.join(import.meta.dirname, "../..");

afterEach(() => L10n.setLanguage(null));

it.each([true, false, null])(
  "uses the phone's clock preference (%s) with the account's language",
  (uses24hourClock) => {
    phone.uses24hourClock = uses24hourClock;
    L10n.setLanguage("pt");
    const written = new Date(2027, 11, 29, 14, 15).toLocaleString(L10n.locale, {
      dateStyle: "long",
      hour12: L10n.hour12,
      timeStyle: "short",
    });
    expect(written).toContain("dezembro");
    expect(written).toContain(uses24hourClock === false ? "2:15" : "14:15");
    expect(L10n.hour12).toBe(
      uses24hourClock === null ? undefined : !uses24hourClock
    );
  }
);

it("every date and number names the app's locale", () => {
  const others = globSync("**/*.{ts,tsx}", { cwd: SRC })
    .toSorted()
    .filter((file) => !file.includes("__"))
    .flatMap((file) => {
      const source = readFileSync(path.join(SRC, file), "utf-8");
      const asked = source.matchAll(
        /\.toLocale\w*\(\s*(?<by>[^,)]*)|\bnew Intl\.\w+\(\s*(?<on>[^,)]*)/gu
      );
      return [...asked]
        .map(({ groups }) => groups?.by ?? groups?.on ?? "")
        .filter((locale) => locale !== "L10n.locale")
        .map((locale) => `${file}: ${locale}`);
    });

  // The date at the top of Hoje, whose order of words is written for each of the two languages.
  expect(others).toStrictEqual([
    "screens/Today.tsx: 'en-US'",
    "screens/Today.tsx: 'pt-BR'",
    "screens/Today.tsx: 'pt-BR'",
  ]);
});
