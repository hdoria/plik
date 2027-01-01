// What the phone apps say about the product (docs/branding.md). A text says the name of the server that is open, or the
// product's before there is one (src/app/Brand.ts and Brand.swift), or needs no name. The ones below keep the system or upstream name on
// purpose, and only these: test/brand-messages.test.ts does the same for the page.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

import { checkBrandFile } from "../src/shared/brand";
import { DISPLAY_NAME, PRODUCT } from "../src/shared/product";

test("keeps the phone labels and Android manifest in sync with the product", () => {
  const product: unknown = JSON.parse(
    readFileSync(path.join(mobile, "../config/product.json"), "utf-8")
  );
  const name = "Plik";
  expect(product).toMatchObject({ displayName: name });
  expect(JSON.parse(read("android/src/generated/product.json"))).toMatchObject({
    displayName: name,
  });
  expect(JSON.parse(read("android/app.json"))).toMatchObject({
    expo: { name },
  });
  expect(read("ios/project.yml")).toContain(`CFBundleDisplayName: ${name}`);
  expect(read("ios/Tucano/Info.plist")).toMatch(
    /<key>CFBundleDisplayName<\/key>\s*<string>Plik<\/string>/u
  );
  for (const language of ["pt-BR", "en"]) {
    expect(JSON.parse(read("ios/Tucano/InfoPlist.xcstrings"))).toMatchObject({
      strings: {
        CFBundleDisplayName: {
          localizations: { [language]: { stringUnit: { value: name } } },
        },
      },
    });
  }
});

const KEPT = {
  // The iPhone and Android write this name beside the permission: a person looks for it there
  "the name the system shows": [
    "Deixe o iPhone no mesmo Wi-Fi do computador, com o computador ligado e o aplicativo aberto nele. Se você negou o acesso à rede local, ligue em Ajustes › Plik › Rede local. Se o computador mudou de rede, volte e leia o QR de novo.",
    "Não achei seu computador. Deixe o iPhone no mesmo Wi-Fi, com o aplicativo aberto no computador. Se o iPhone perguntou sobre a rede local e você não permitiu, ligue em Ajustes › Plik › Rede local e leia o QR de novo.",
    "O Plik não tem acesso à câmera. Libere nas configurações do celular, ou cole um link.",
    "O Plik não tem acesso à câmera. Libere nos Ajustes do iPhone, ou cole um link.",
    "Pra ditar, libere o Microfone pro Plik nas Configurações do Android.",
    "Pra ditar, libere o Microfone pro Plik nos Ajustes do iPhone.",
    "Pra ditar, libere o Reconhecimento de fala pro Plik nos Ajustes do iPhone.",
  ],
  // Where a server says it runs, when it runs there
  "the upstream's cloud": ["Tucano Pro · no ar"],
};
const kept = Object.values(KEPT).flat();

const mobile = path.join(import.meta.dirname, "../mobile");
const read = (file: string): string =>
  readFileSync(path.join(mobile, file), "utf-8");
const NAME = /\b(?:tucanos?|plik)\b/iu;

/** Every word in a value of the catalogs, at any depth. */
const words = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(words)
    : [];
};
const entries = (table: unknown): [string, unknown][] =>
  Object.entries(new Object(table));
/** The keys of a catalog that name the product or upstream, in Portuguese or in a translation. */
const naming = (table: unknown): string[] =>
  entries(table)
    .filter(([key, said]) => [key, ...words(said)].some((w) => NAME.test(w)))
    .map(([key]) => key);

const CATALOGS = {
  Android: () => {
    const said: unknown = JSON.parse(
      read("android/src/generated/strings.json")
    );
    return entries(said).flatMap(([, table]) => naming(table));
  },
  iPhone: () => {
    const said: unknown = JSON.parse(read("ios/Tucano/Localizable.xcstrings"));
    return naming(Reflect.get(new Object(said), "strings"));
  },
};

/** With "/" between the folders on Windows too, as the lists here write them. */
const files = (folder: string, ending: RegExp): string[] =>
  readdirSync(path.join(mobile, folder), { recursive: true })
    .map((file) => path.join(folder, file.toString()).replaceAll(path.sep, "/"))
    .filter((file) => ending.test(file) && !file.includes("__tests__"));
const CODE = {
  Android: () => files("android/src", /\.tsx?$/u),
  iPhone: () => [
    ...files("ios/Tucano", /\.swift$/u),
    ...files("ios/Core/Sources", /\.swift$/u),
  ],
};
const COMMENTS = /\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gmu;
/** The capital name as a word: `tucano.sh`, `TucanoCore` and `Tucano.xcodeproj` are no text. */
const WRITTEN = /\b(?:Tucanos?|Plik)\b/u;

describe.each(["iPhone", "Android"] as const)("the texts of the %s", (app) => {
  it("name the product and upstream only where listed", () => {
    const stray = CATALOGS[app]().filter((key) => !kept.includes(key));
    expect(stray).toStrictEqual([]);
  });

  // A text written in a screen that no catalog has: "Tucano" as what shows when there is no name.
  it("have no other name of it written in the code", () => {
    const stray = CODE[app]().flatMap((file) => {
      let code = read(file).replaceAll(COMMENTS, "");
      for (const text of kept) {
        code = code.replaceAll(text, "");
      }
      return code
        .split("\n")
        .filter((line) => WRITTEN.test(line))
        .map((line) => `${file}: ${line.trim()}`);
    });
    expect(stray).toStrictEqual([]);
  });
});

// The upstream is another company. What someone reports on a server, and where a person looks for help, never goes there
// (docs/branding.md#who-answers): the apps know it only for the notices with the app closed, and to say where a server runs.
const UPSTREAM = /[\w.:/-]*tucano\.sh[\w./-]*/giu;
const KNOWN = {
  Android: [
    "android/src/core/Push.ts: https://tucano.sh/api/push/register",
    "android/src/screens/Onboarding.tsx: .pro.tucano.sh",
  ],
  iPhone: [
    "ios/Tucano/Onboarding.swift: .pro.tucano.sh",
    "ios/Tucano/Push.swift: https://tucano.sh/api/push",
  ],
};
const SAID = {
  Android: () => [
    "android/app.json",
    ...files("android/src/generated", /\.json$/u),
    ...files("android/strings", /\.json$/u),
  ],
  iPhone: () => [
    "ios/project.yml",
    ...files("ios/Tucano", /\.(?:plist|xcstrings)$/u),
  ],
};

test.each(["iPhone", "Android"] as const)(
  "the %s sends people to no address of the upstream",
  (app) => {
    const found = [...CODE[app](), ...SAID[app]()].flatMap((file) =>
      [...read(file).replaceAll(COMMENTS, "").matchAll(UPSTREAM)].map(
        ([address]) => `${file}: ${address}`
      )
    );
    expect(found.toSorted()).toStrictEqual(KNOWN[app]);
  }
);

test("both apps take who publishes them from the product's manifest", () => {
  const { publisher } = PRODUCT;
  expect(JSON.parse(read("android/src/generated/product.json"))).toMatchObject({
    publisher,
  });
  expect(read("ios/project.yml")).toContain("../../config/product.json");
  expect(JSON.stringify(publisher)).not.toMatch(UPSTREAM);
});

describe("the list", () => {
  it("has only texts that an app still says", () => {
    const said = new Set([...CATALOGS.iPhone(), ...CATALOGS.Android()]);
    expect(kept.filter((text) => !said.has(text))).toStrictEqual([]);
  });
});

// Each app reads the name a server says by a rule of its own. A name that only the server took would never show there.
const RULES = {
  Android: {
    file: "android/src/core/Brand.ts",
    longest: /^const LONGEST = (?<said>\d+);$/mu,
    shape: /^const READABLE =\s+\/(?<said>.+)\/u;$/mu,
  },
  iPhone: {
    file: "ios/Core/Sources/TucanoCore/Brand.swift",
    longest: /^ {4}static let longest = (?<said>\d+)$/mu,
    shape: /^ {4}private static let readable = #"(?<said>.+)"#$/mu,
  },
};
/** The iPhone's way to write the same expression: its ends, and a character by its number. */
const asThePage = (shape = ""): string =>
  shape
    .replace(/^\\A/u, "^")
    .replace(/\\z$/u, "$")
    .replaceAll("\\x{", String.raw`\u{`);
const taken = (letters: number): boolean =>
  checkBrandFile({ name: "a".repeat(letters) }).problems.length === 0;

describe("the name of a server", () => {
  it.each(["iPhone", "Android"] as const)(
    "is taken by the %s as the server takes it",
    (app) => {
      const { file, longest, shape } = RULES[app];
      const code = read(file);
      expect(asThePage(shape.exec(code)?.groups?.said)).toBe(
        DISPLAY_NAME.source
      );
      const most = Number(longest.exec(code)?.groups?.said);
      expect([taken(most), taken(most + 1)]).toStrictEqual([true, false]);
    }
  );
});
