// What the phone apps say about the product (docs/branding.md). A text says the name of the server that is open, or the
// product's before there is one (src/app/Brand.ts and Brand.swift), or needs no name. The ones below keep "Tucano" on
// purpose, and only these: test/brand-messages.test.ts does the same for the page.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const KEPT = {
  // The iPhone and Android write this name beside the permission: a person looks for it there
  "the name the system shows": [
    "Deixe o iPhone no mesmo Wi-Fi do computador, com o computador ligado e o aplicativo aberto nele. Se você negou o acesso à rede local, ligue em Ajustes › Tucano › Rede local. Se o computador mudou de rede, volte e leia o QR de novo.",
    "Não achei seu computador. Deixe o iPhone no mesmo Wi-Fi, com o aplicativo aberto no computador. Se o iPhone perguntou sobre a rede local e você não permitiu, ligue em Ajustes › Tucano › Rede local e leia o QR de novo.",
    "O Tucano não tem acesso à câmera. Libere nas configurações do celular, ou cole um link.",
    "O Tucano não tem acesso à câmera. Libere nos Ajustes do iPhone, ou cole um link.",
    "Pra ditar, libere o Microfone pro Tucano nas Configurações do Android.",
    "Pra ditar, libere o Microfone pro Tucano nos Ajustes do iPhone.",
    "Pra ditar, libere o Reconhecimento de fala pro Tucano nos Ajustes do iPhone.",
  ],
  // Tucano Pro and tucano.sh: the paid cloud and the site
  "the upstream's cloud and site": [
    "**Num servidor ou no Tucano Pro:** entre no navegador (no Pro, pelo link do e-mail de boas-vindas) e abra Configurações › Pessoas › Conectar um celular.",
    "A gente hospeda o seu Tucano. Entre nele pelo link do e-mail de boas-vindas, no navegador, e abra Configurações › Pessoas › Conectar um celular. Aí é só ler o QR.",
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
const NAME = /\btucanos?\b/iu;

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
/** The keys of a catalog that name Tucano, in Portuguese or in a translation. */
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
const WRITTEN = /\bTucanos?\b/u;

describe.each(["iPhone", "Android"] as const)("the texts of the %s", (app) => {
  it("name Tucano only where it is on the list", () => {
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
