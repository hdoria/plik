import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// What an agent may have read before it asked for a call to a service, that the same call was made before, and why what it
// proposed can only be refused for now, are said on the page and on the phone in the same words, each with its own texts. It is here because the phones'
// suites don't run when only the page's texts change.
//
// It reads the sources: which sentence each request gets is in the tests of the apps' core.

const root = path.join(import.meta.dirname, "..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");

const parsed = (file: string): unknown => JSON.parse(read(file));
const page = {
  en: parsed("locales/en.json"),
  pt: parsed("locales/pt.json"),
};

/** The page has the data below its sentence, and the phone's card above it. */
const onPhone = (language: keyof typeof page, name: string): string => {
  const words: unknown = Reflect.get(
    new Object(page[language]),
    `ui.toolApprovals.${name}`
  );
  return String(words).replace(/ (?:abaixo|below)\.$/u, ".");
};

/** What the phones say in English, by the words in Portuguese. */
const catalog = parsed("mobile/ios/Tucano/Localizable.xcstrings");

describe.each(["serviceAfterCode", "serviceAfterReading", "serviceAfterBoth"])(
  "%s, on the phone",
  (name) => {
    const words = onPhone("pt", name);

    it("is said in Portuguese as on the page", () => {
      expect(words).toContain("pode ter");
      expect(read("mobile/ios/Tucano/Proposals.swift")).toContain(
        `case .${name}: String(localized: "${words}")`
      );
      expect(read("mobile/android/src/screens/Proposals.tsx")).toContain(
        `${name}: t('${words}')`
      );
    });

    it("is said in English as on the page", () => {
      const value = onPhone("en", name);
      expect(value).toContain("may have");
      expect(catalog).toMatchObject({
        strings: {
          [words]: { localizations: { en: { stringUnit: { value } } } },
        },
      });
    });
  }
);

describe("serviceRepeats, on the phone", () => {
  const words = onPhone("pt", "repeats");

  it("is said in Portuguese as on the page", () => {
    expect(words).toContain("já pediu isto antes");
    expect(read("mobile/ios/Tucano/Proposals.swift")).toContain(
      `case .serviceRepeats: String(localized: "${words}")`
    );
    expect(read("mobile/android/src/screens/Proposals.tsx")).toContain(
      `serviceRepeats: t('${words}')`
    );
  });

  it("is said in English as on the page", () => {
    const value = onPhone("en", "repeats");
    expect(value).toContain("already asked for this");
    expect(catalog).toMatchObject({
      strings: {
        [words]: { localizations: { en: { stringUnit: { value } } } },
      },
    });
  });
});

describe.each(["cantApproveNow", "cantApprovePaused"])(
  "%s, on the phone",
  (name) => {
    const words = onPhone("pt", name);

    it("is said in Portuguese as on the page", () => {
      expect(words).toContain("para aprovar");
      expect(read("mobile/ios/Tucano/Proposals.swift")).toContain(
        `String(localized: "${words}")`
      );
      expect(read("mobile/android/src/screens/Proposals.tsx")).toContain(
        `t('${words}')`
      );
    });

    it("is said in English as on the page", () => {
      const value = onPhone("en", name);
      expect(value).toContain("approve this");
      expect(catalog).toMatchObject({
        strings: {
          [words]: { localizations: { en: { stringUnit: { value } } } },
        },
      });
    });
  }
);
