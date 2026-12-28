// What the phone apps say about the product (docs/branding.md). A text says the name of the server that is open, or the
// product's before there is one (src/app/Brand.ts and Brand.swift), or needs no name. The ones below keep the system or upstream name on
// purpose, and only these: test/brand-messages.test.ts does the same for the page.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

import { checkBrandFile } from "../src/shared/brand";
import { DISPLAY_NAME } from "../src/shared/product";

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

const HOSTED =
  "A gente hospeda o seu Tucano. Entre nele pelo link do e-mail de boas-vindas, no navegador, e abra Configurações › Pessoas › Conectar um celular. Aí é só ler o QR.";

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
  // Tucano Pro and tucano.sh: the paid cloud and the site
  "the upstream's cloud and site": [
    "**Num servidor ou no Tucano Pro:** entre no navegador (no Pro, pelo link do e-mail de boas-vindas) e abra Configurações › Pessoas › Conectar um celular.",
    HOSTED,
    "Conhecer o Tucano em tucano.sh",
    "No computador: Configurações › Celular › Seu iPhone › Conectar meu iPhone. Num servidor ou no Tucano Pro: no navegador, Configurações › Pessoas › Conectar um celular.",
    "Tucano Pro",
    "Tucano Pro · no ar",
  ],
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

test("keeps the hosted service separate from the phone app in English", () => {
  const translation: unknown = expect.stringContaining("We host your Tucano.");
  const ios: unknown = JSON.parse(read("ios/Tucano/Localizable.xcstrings"));
  const android: unknown = JSON.parse(
    read("android/src/generated/strings.json")
  );
  expect(ios).toMatchObject({
    strings: {
      [HOSTED]: {
        localizations: { en: { stringUnit: { value: translation } } },
      },
    },
  });
  expect(android).toMatchObject({
    en: { [HOSTED]: { other: translation } },
  });
});

const files = (folder: string, ending: RegExp): string[] =>
  readdirSync(path.join(mobile, folder), { recursive: true })
    .map((file) => path.join(folder, file.toString()))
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
