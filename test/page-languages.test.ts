// One file of texts per language for the page: what the build writes, with the
// app's own catalogs, and how the server opens the page in each. The app here
// is a line that says what it was born with.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pageLanguages } from "../scripts/standard/page-languages";
import { pageIn } from "../src/server/page-language";
import { catalogs, IN_EVERY_LANGUAGE, LANGS } from "../src/shared/lang";
import {
  LANGUAGES_ID,
  languagesIn,
  textsFile,
  textsIn,
} from "../src/shared/page-languages";

const SOURCE = path.join(import.meta.dirname, "../src");
const all = catalogs();
const pageIds = Object.keys(all.en ?? {}).filter((id) =>
  /^(?:ui|shared)\./u.test(id)
);
// One that Turkish doesn't say yet.
const untranslated = pageIds.find(
  (id) => all.tr?.[id] === undefined && !/[{']/u.test(all.en?.[id] ?? "{")
);

let root = "";
let html = "";
const out = (file: string): string => path.join(root, "out", file);
const listed = () =>
  languagesIn(
    new RegExp(`id="${LANGUAGES_ID}">(?<list>[^<]*)<`, "u").exec(html)?.groups
      ?.list ?? "{}"
  );
const fileOf = (code: string): string =>
  readFileSync(out(listed()[code]?.texts ?? ""), "utf-8");

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "popos-page-languages-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(
    path.join(root, "src/index.html"),
    '<!doctype html><html lang="pt-BR"><head></head><body><script type="module" src="./main.ts"></script></body></html>'
  );
  writeFileSync(
    path.join(root, "src/main.ts"),
    `import ${JSON.stringify(path.join(SOURCE, "renderer/src/languages.ts"))};
import { isSaidIn, L, lang } from ${JSON.stringify(path.join(SOURCE, "shared/lang.ts"))};
globalThis.born = {
  known: isSaidIn("shared.devices.alreadyDisconnected", ${JSON.stringify(all.tr?.["shared.devices.alreadyDisconnected"])}),
  lang: lang(),
  save: L("ui.pages.save"),
  untranslated: L(${JSON.stringify(untranslated)}),
};
`
  );
  await build({
    base: "./",
    build: {
      emptyOutDir: true,
      // It looks for a document, which isn't here.
      modulePreload: { polyfill: false },
      outDir: path.join(root, "out"),
    },
    configFile: false,
    logLevel: "error",
    plugins: [pageLanguages(["ui", "shared"])],
    root: path.join(root, "src"),
  });
  html = readFileSync(out("index.html"), "utf-8");
}, 60_000);

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("the built page", () => {
  it("has a file of texts for each language, whole, with English for what one doesn't say", () => {
    expect(Object.keys(listed())).toStrictEqual([...LANGS]);
    for (const code of LANGS) {
      const texts = textsIn(fileOf(code), code)?.texts ?? {};
      expect(Object.keys(texts).toSorted()).toStrictEqual(pageIds.toSorted());
      expect(texts["ui.pages.save"]).toBe(all[code]?.["ui.pages.save"]);
    }
    expect(textsIn(fileOf("tr"), "tr")?.texts[untranslated ?? ""]).toBe(
      all.en?.[untranslated ?? ""]
    );
  });

  it("asks for its own language and no other, and the app has only what is compared in all", () => {
    const { pt, ...others } = listed();
    const page = html.replace(
      /<script type="application\/json".*?<\/script>/u,
      ""
    );
    expect(page).toContain(`src="${pt?.open}"`);
    expect(page).toContain(`href="${pt?.texts}"`);
    for (const other of Object.values(others)) {
      expect(page).not.toContain(other?.texts);
      expect(page).not.toContain(other?.open);
    }
    const app = readdirSync(out("assets")).find((file) =>
      file.startsWith("index-")
    );
    const script = readFileSync(out(`assets/${app}`), "utf-8");
    for (const code of LANGS) {
      expect(script).not.toContain(
        all[code]?.["ui.store.iCouldntSaveTheSetting"]
      );
      for (const id of IN_EVERY_LANGUAGE) {
        expect(script).toContain(all[code]?.[id]);
      }
    }
  });

  it.each(["pt", "en", "tr"])(
    "runs the app in %s from its first line, with one script",
    async (code) => {
      const page = pageIn(html, code);
      const src = /<script type="module" crossorigin src="(?<src>[^"]+)"/u.exec(
        page
      )?.groups?.src;
      expect(page.match(/<script type="module"/gu)).toHaveLength(1);
      expect(src).toBe(listed()[code]?.open);
      // A copy of the page's files for each, so that each runs its own app.
      const copy = path.join(root, `in-${code}`);
      cpSync(path.join(root, "out"), copy, { recursive: true });
      writeFileSync(path.join(copy, "package.json"), '{"type":"module"}');
      await import(pathToFileURL(path.join(copy, src ?? "")).href);
      expect(Reflect.get(globalThis, "born")).toStrictEqual({
        known: true,
        lang: code,
        save: all[code]?.["ui.pages.save"],
        untranslated:
          all[code]?.[untranslated ?? ""] ?? all.en?.[untranslated ?? ""],
      });
    }
  );
});

describe("the page of whoever opens it", () => {
  it("names the texts and the language of that person alone", () => {
    const { en, pt, tr } = listed();
    const page = pageIn(html, "tr");
    expect(page).toContain('<html lang="tr-TR"');
    expect(page).toContain(`href="${tr?.texts}"`);
    expect(page).not.toContain(`href="${pt?.texts}"`);
    expect(page).not.toContain(`href="${en?.texts}"`);
    // The list stays as it was, for the page to find the others.
    expect(page).toContain(JSON.stringify(listed()));
  });

  it("opens the pseudo-language with the English that it is made of", () => {
    expect(pageIn(html, "qps")).toContain(`src="${listed().en?.open}"`);
  });

  it("stays as it is without the list: a page in development", () => {
    const plain = '<html lang="pt-BR"><script src="./main.js"></script></html>';
    expect(pageIn(plain, "pt")).toBe(plain);
  });
});

// The page has the texts of one: said in another, they would be ids.
describe("the page's code", () => {
  it("speaks no other language for a moment: what it knows in all goes by isSaidIn", () => {
    const speaking = ["renderer/src", "shared"].flatMap((folder) =>
      readdirSync(path.join(SOURCE, folder), {
        encoding: "utf-8",
        recursive: true,
      })
        .filter((file) => /\.tsx?$/u.test(file) && file !== "lang.ts")
        .filter((file) =>
          /\binLang\b/u.test(
            readFileSync(path.join(SOURCE, folder, file), "utf-8")
          )
        )
    );
    expect(speaking).toStrictEqual([]);
  });
});

describe("a language's file, read by a page that is open", () => {
  const file = textsFile({ code: "en", texts: { "ui.a": 'He said "hi";' } });

  it("gives its texts", () => {
    expect(textsIn(file, "en")?.texts).toStrictEqual({
      "ui.a": 'He said "hi";',
    });
  });

  it.each([
    ["a part of it", file.slice(0, -9), "en"],
    ["another language's", file, "tr"],
    ["a page in its place", "<!doctype html><title>Sign in</title>", "en"],
    ["nothing", "", "en"],
  ])("isn't %s", (_what, text, code) => {
    expect(textsIn(text, code)).toBeUndefined();
  });
});
