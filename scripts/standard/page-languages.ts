// One file of texts per language for the page, which opens with the person's
// alone (src/shared/page-languages.ts): together they were a third of what an
// opening downloads. Only in the build: in development the app has them all.
import { createHash } from "node:crypto";
import path from "node:path";

import type { Plugin } from "vite";

import {
  catalogs,
  IN_EVERY_LANGUAGE,
  SOURCE_LANG,
} from "../../src/shared/lang";
import {
  BUILT_LANGUAGE,
  languagesBlock,
  textsFile,
} from "../../src/shared/page-languages";
import type { PageLanguage } from "../../src/shared/page-languages";

const CATALOG = /[\\/]locales[\\/][^\\/]+\.json$/u;
const APP = /<script type="module" crossorigin src="\.\/(?<file>[^"]+)">/u;

type Texts = Readonly<Record<string, string>>;

const only = (texts: Texts, isKept: (id: string) => boolean): Texts =>
  Object.fromEntries(Object.entries(texts).filter(([id]) => isKept(id)));

// Under assets/ with its content in the name, so that browsers keep it for good
// (isHashed in src/server/app-files.ts).
const addressOf = (name: string, source: string): string =>
  `assets/${name}-${createHash("sha256").update(source).digest("base64url").slice(0, 8)}.js`;

const imported = (file: string): string =>
  `import"./${path.posix.basename(file)}";`;

// `groups`: the ids that the page may ask for, by how they start.
export const pageLanguages = (groups: readonly string[]): Plugin => ({
  apply: "build",
  enforce: "pre",
  generateBundle: {
    handler(_options, bundle) {
      const page = bundle["index.html"];
      const html = page?.type === "asset" ? String(page.source) : "";
      const app = APP.exec(html)?.groups?.file;
      if (page?.type !== "asset" || app === undefined) {
        this.error("The page has no script of the app to open with a language");
      }
      const write = (name: string, source: string): string => {
        const fileName = addressOf(name, source);
        this.emitFile({ fileName, source, type: "asset" });
        return `./${fileName}`;
      };
      const all = catalogs();
      const filesOf = (code: string): PageLanguage => {
        // What a language doesn't say yet is in English in its own file.
        const texts = only({ ...all[SOURCE_LANG], ...all[code] }, (id) =>
          groups.includes(id.slice(0, id.indexOf(".")))
        );
        const at = write(code, textsFile({ code, texts }));
        return {
          open: write(`open-${code}`, `${imported(at)}${imported(app)}\n`),
          texts: at,
        };
      };
      const languages = Object.fromEntries(
        Object.keys(all).map((code) => [code, filesOf(code)])
      );
      const built = languages[BUILT_LANGUAGE];
      if (built === undefined) {
        this.error(`There is no ${BUILT_LANGUAGE} for the page to open in`);
      }
      const ahead = [built.texts, `./${app}`]
        .map((file) => `<link rel="modulepreload" crossorigin href="${file}">`)
        .join("\n    ");
      page.source = html.replace(
        /<script type="module"[^>]*><\/script>/u,
        `${languagesBlock(languages)}\n    <script type="module" crossorigin src="${built.open}"></script>\n    ${ahead}`
      );
    },
    order: "post",
  },
  name: "popos-page-languages",
  transform(_code, id) {
    if (!CATALOG.test(id)) {
      return null;
    }
    const kept: readonly string[] = IN_EVERY_LANGUAGE;
    const texts = only(catalogs()[path.basename(id, ".json")] ?? {}, (text) =>
      kept.includes(text)
    );
    return { code: JSON.stringify(texts), map: null };
  },
});
