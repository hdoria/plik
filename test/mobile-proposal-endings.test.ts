import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Why nothing came of a proposal that lost what it needed is said on the page and on the phone in the same words, each
// with its own texts. It is here because the phones' suites don't run when only the page's texts change.
//
// It reads the sources: which sentence each proposal gets is in the tests of the apps' core.

const root = path.join(import.meta.dirname, "..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");
const parsed = (file: string): unknown => JSON.parse(read(file));

const page = {
  en: parsed("locales/en.json"),
  pt: parsed("locales/pt.json"),
  tr: parsed("locales/tr.json"),
};
const onPage = (language: keyof typeof page, name: string): string =>
  String(
    Reflect.get(new Object(page[language]), `ui.toolApprovals.${name}`)
  ).replaceAll("’", "'");

/** What the phones say in English, by the words in Portuguese: the iPhone's own, and what Android makes of it. */
const iphone = parsed("mobile/ios/Tucano/Localizable.xcstrings");
const android = parsed("mobile/android/src/generated/strings.json");

describe.each([
  ["revoked", "revokedCreated"],
  ["memoryRevoked", "revokedKept"],
  ["pageRevoked", "revokedSaved"],
])("%s, on the phone", (name, ending) => {
  const words = onPage("pt", name);

  it("is said in Portuguese as on the page", () => {
    expect(read("mobile/ios/Tucano/Proposals.swift")).toContain(
      `case .${ending}: String(localized: "${words}")`
    );
    expect(read("mobile/android/src/ui/ProposalEnding.ts")).toContain(
      `${ending}: t('${words}')`
    );
  });

  it("is said in English as on the page", () => {
    const value = onPage("en", name);
    expect(iphone).toMatchObject({
      strings: {
        [words]: { localizations: { en: { stringUnit: { value } } } },
      },
    });
    expect(android).toMatchObject({ en: { [words]: { other: value } } });
  });

  // The agent may have left the channel, or another may answer there, with the person's own access as it was.
  it("never blames only the person's access, in any language", () => {
    expect(words).toContain("o seu acesso, ou o do agente, mudou");
    expect(onPage("en", name)).toContain(
      "your access, or the agent's, changed"
    );
    expect(onPage("tr", name)).toContain("senin ya da ajanın erişimi değişti");
  });
});
