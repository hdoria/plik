// What keeps the history of versions out of the page's scripts, at the end of every build (scripts/standard/opening.ts).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import manifest from "../package.json";
import { languagesBlock, textsFile } from "../src/shared/page-languages";

const script = fileURLToPath(
  new URL("../scripts/standard/opening.ts", import.meta.url)
);
const HISTORY =
  "# Changelog\n\n## [Unreleased]\n\n## [0.9.0] - 2026-12-24\n\n- **One.** First.\n";
// As the build writes a file imported as text.
const AS_TEXT = `var history=${JSON.stringify(HISTORY)};`;

// A language with a message long enough to be looked for, and how the build
// leaves it.
const SAID = {
  en: "The words of the page in a sentence of some length",
  pt: "As palavras da página numa frase de algum tamanho",
};
const block = languagesBlock({
  en: { open: "./assets/open-en-1.js", texts: "./assets/en-1.js" },
  pt: { open: "./assets/open-pt-1.js", texts: "./assets/pt-1.js" },
});
const PAGE = `${block}<script type="module" src="./assets/open-pt-1.js"></script><link rel="modulepreload" href="./assets/pt-1.js">`;

let root = "";
const put = (file: string, text: string): void => {
  writeFileSync(path.join(root, file), text);
};
const check = (): { said: string; status: number | null } => {
  const { status, stderr } = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf-8",
    timeout: 30_000,
  });
  return { said: stderr, status };
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "popos-opening-"));
  mkdirSync(path.join(root, "out", "renderer", "assets"), { recursive: true });
  put("CHANGELOG.md", HISTORY);
  put("out/renderer/index.html", PAGE);
  mkdirSync(path.join(root, "locales"));
  for (const [code, text] of Object.entries(SAID)) {
    const texts = { "ui.page.words": text };
    put(`locales/${code}.json`, JSON.stringify(texts));
    put(`out/renderer/assets/${code}-1.js`, textsFile({ code, texts }));
    put(`out/renderer/assets/open-${code}-1.js`, `import"./${code}-1.js";`);
  }
  put("out/renderer/lost-app.js", "");
  put("out/renderer/assets/index-AbC.js", 'import"./Leve-DeF.js";');
  put("out/renderer/assets/Leve-DeF.js", 'var at="CHANGELOG-GhI.md";');
  put("out/renderer/assets/CHANGELOG-GhI.md", HISTORY);
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("the scripts of the page", () => {
  it("are checked at the end of every build", () => {
    expect(manifest.scripts.build).toContain(
      "node scripts/standard/opening.ts"
    );
  });

  it("pass with the history of versions in a file of its own", () => {
    expect(check().status).toBe(0);
  });

  // One that isn't in the page's first scripts may still come on every opening.
  it.each(["Leve-DeF.js", "Later-JkL.js"])(
    "fail with the history in %s, and say where",
    (file) => {
      put(`out/renderer/assets/${file}`, AS_TEXT);
      const { said, status } = check();
      expect(status).toBe(1);
      expect(said).toContain(
        `CHANGELOG.md is inside ${path.join("assets", file)}`
      );
    }
  );

  it("fail when the news have no history to read", () => {
    rmSync(path.join(root, "out/renderer/assets/CHANGELOG-GhI.md"));
    expect(check().status).toBe(1);
  });

  it("fail when there is no script to look into", () => {
    rmSync(path.join(root, "out/renderer/assets"), { recursive: true });
    mkdirSync(path.join(root, "out/renderer/assets"));
    expect(check().status).toBe(1);
  });
});

describe("the texts of the page", () => {
  it.each(["en", "pt"] as const)(
    "fail when the ones in %s are inside the app",
    (code) => {
      put(
        "out/renderer/assets/Leve-DeF.js",
        `var t={"ui.page.words":"${SAID[code]}"};`
      );
      const { said, status } = check();
      expect(status).toBe(1);
      expect(said).toContain(
        `The texts in ${code} are inside ${path.join("assets", "Leve-DeF.js")}`
      );
    }
  );

  // Which messages are looked for changes with every one that is added.
  it("pass with one of them in the script that speaks without them", () => {
    put("out/renderer/lost-app.js", `var waiting = "${SAID.en}";`);
    expect(check()).toStrictEqual({ said: "", status: 0 });
  });

  it("fail when the page asks for another language as it opens", () => {
    put(
      "out/renderer/index.html",
      `${PAGE}<link rel="modulepreload" href="./assets/en-1.js">`
    );
    const { said, status } = check();
    expect(status).toBe(1);
    expect(said).toContain("opens with the wrong languages");
  });

  it.each(["open-pt-1.js", "index-AbC.js"])(
    "fail when %s brings another language",
    (file) => {
      put(
        `out/renderer/assets/${file}`,
        'import"./pt-1.js";import"./en-1.js";import"./Leve-DeF.js";'
      );
      const { said, status } = check();
      expect(status).toBe(1);
      expect(said).toContain("opens with the wrong languages");
    }
  );

  it.each([
    ["has a text less", textsFile({ code: "en", texts: {} })],
    ["is another's", textsFile({ code: "pt", texts: { "ui.page.words": "" } })],
    ["isn't one", "<!doctype html>"],
  ])("fail when a language's file %s", (_what, file) => {
    put("out/renderer/assets/en-1.js", file);
    const { said, status } = check();
    expect(status).toBe(1);
    expect(said).toContain("can't open in en: 1 texts are missing");
  });

  it("fail when a language has nothing to open the page with", () => {
    rmSync(path.join(root, "out/renderer/assets/open-en-1.js"));
    expect(check().said).toContain("can't open in en");
  });
});
