// What must not come with the page. The history of versions was once inside its
// first script, and everyone downloaded it on every opening: nothing else
// notices when an import brings it back, into any of the page's scripts.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  BUILT_LANGUAGE,
  LANGUAGES_ID,
  languagesIn,
  textsIn,
} from "../../src/shared/page-languages.ts";

const page = path.join("out", "renderer");
const files = readdirSync(page, { encoding: "utf-8", recursive: true });
const scripts = files.filter((file) => file.endsWith(".js"));
if (!scripts.some((file) => path.dirname(file) === "assets")) {
  throw new Error("The build has none of the page's scripts");
}

// By the headings that every version has.
const headings =
  readFileSync("CHANGELOG.md", "utf-8").match(/^## \[\d[^\n\r]*/gmu) ?? [];
if (headings.length === 0) {
  throw new Error("CHANGELOG.md has no version");
}
for (const file of scripts) {
  const script = readFileSync(path.join(page, file), "utf-8");
  if (headings.some((heading) => script.includes(heading))) {
    throw new Error(
      `CHANGELOG.md is inside ${file}: read it with src/renderer/src/changelog.ts`
    );
  }
}
// Apart, whoever shows the news still finds it.
if (!files.some((file) => /CHANGELOG-[^/\\]+\.md$/u.test(file))) {
  throw new Error("CHANGELOG.md isn't among the page's files");
}

// The texts come in one language, the page's own, and the others when someone
// changes to them (scripts/standard/page-languages.ts). All of them were once
// inside the page's first script.
const html = readFileSync(path.join(page, "index.html"), "utf-8");
const block = new RegExp(`id="${LANGUAGES_ID}">(?<list>[^<]*)<`, "u").exec(
  html
);
const languages = languagesIn(block?.groups?.list ?? "{}");
const codes = readdirSync("locales")
  .filter((file) => file.endsWith(".json"))
  .map((file) => path.basename(file, ".json"));
const isCatalog = (value: unknown): value is Record<string, string> =>
  typeof value === "object" && value !== null;
const catalogOf = (code: string): Map<string, string> => {
  const catalog: unknown = JSON.parse(
    readFileSync(path.join("locales", `${code}.json`), "utf-8")
  );
  return new Map(Object.entries(isCatalog(catalog) ? catalog : {}));
};
const pageIds = [...catalogOf("en").keys()].filter((id) =>
  /^(?:ui|shared)\./u.test(id)
);
const textFiles = new Set(
  codes.map((code) => path.normalize(languages[code]?.texts ?? ""))
);
const others = scripts
  .filter((file) => !textFiles.has(file))
  .map((file) => ({
    file,
    script: readFileSync(path.join(page, file), "utf-8"),
  }));

// Of each language, enough messages to notice its catalog anywhere, of those
// that a script writes as they are.
const SAMPLE = 100;
// This one is copied as it was written, and says a few of the messages itself:
// it speaks when the page has no texts.
const WRITTEN = "lost-app.js";
for (const code of codes) {
  const { open = "", texts: address = "" } = languages[code] ?? {};
  const file = files.includes(path.normalize(address))
    ? readFileSync(path.join(page, address), "utf-8")
    : "";
  const texts = textsIn(file, code)?.texts ?? {};
  const missing = pageIds.filter((id) => texts[id] === undefined);
  if (missing.length > 0 || !files.includes(path.normalize(open))) {
    throw new Error(
      `The page can't open in ${code}: ${missing.length} texts are missing`
    );
  }
  const isOpening = html
    .replace(block?.[0] ?? "", "")
    .includes(path.basename(address));
  // What opens in a language brings that one alone, and no other script any.
  const isBrought = others.some(
    ({ file: other, script }) =>
      other !== path.normalize(open) && script.includes(path.basename(address))
  );
  if (isOpening !== (code === BUILT_LANGUAGE) || isBrought) {
    throw new Error(`The page opens with the wrong languages: see ${code}`);
  }
  const plain = [...catalogOf(code)]
    .filter(
      ([id, text]) => id.startsWith("ui.") && /^[\p{L} ,.]{40,}$/u.test(text)
    )
    .map(([, text]) => text);
  const sample = plain.filter(
    (_text, at) => at % Math.ceil(plain.length / SAMPLE) === 0
  );
  const inside = others.find(
    ({ file: other, script }) =>
      other !== WRITTEN && sample.some((text) => script.includes(text))
  );
  if (inside !== undefined) {
    throw new Error(
      `The texts in ${code} are inside ${inside.file}: they come apart (src/renderer/src/languages.ts)`
    );
  }
}
