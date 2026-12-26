// What keeps the history of versions out of the page's opening, at the end of every build (scripts/standard/opening.ts).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import manifest from "../package.json";

const script = fileURLToPath(
  new URL("../scripts/standard/opening.ts", import.meta.url)
);
const HISTORY =
  "# Changelog\n\n## [Unreleased]\n\n## [0.9.0] - 2026-12-24\n\n- **One.** First.\n";
// As the build writes a file imported as text.
const AS_TEXT = `var history=${JSON.stringify(HISTORY)};`;
const PAGE = `<script src="./lost-app.js"></script>
<script type="module" crossorigin src="./assets/index-AbC.js"></script>
<link rel="modulepreload" crossorigin href="./assets/Leve-DeF.js">`;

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
  put("out/renderer/lost-app.js", "");
  put("out/renderer/assets/index-AbC.js", 'import"./Leve-DeF.js";');
  put("out/renderer/assets/Leve-DeF.js", 'var at="CHANGELOG-GhI.md";');
  put("out/renderer/assets/CHANGELOG-GhI.md", HISTORY);
});
afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("what the page opens with", () => {
  it("is checked at the end of every build", () => {
    expect(manifest.scripts.build).toContain(
      "node scripts/standard/opening.ts"
    );
  });

  it("passes with the history of versions apart, or in a script that comes later", () => {
    put("out/renderer/assets/Later-JkL.js", AS_TEXT);
    expect(check()).toStrictEqual({ said: "", status: 0 });
  });

  it.each(["index-AbC.js", "Leve-DeF.js"])(
    "fails with the history in %s, and says where",
    (file) => {
      put(`out/renderer/assets/${file}`, AS_TEXT);
      const { said, status } = check();
      expect(status).toBe(1);
      expect(said).toContain(
        `CHANGELOG.md comes with the page again, in assets/${file}`
      );
    }
  );

  it("fails when the news have no history to read", () => {
    rmSync(path.join(root, "out/renderer/assets/CHANGELOG-GhI.md"));
    expect(check().status).toBe(1);
  });

  it("fails when it can't tell what the page opens with", () => {
    put("out/renderer/index.html", "<p>Another page</p>");
    expect(check().status).toBe(1);
  });
});
