// What keeps the history of versions out of the page's scripts, at the end of every build (scripts/standard/opening.ts).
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
    rmSync(path.join(root, "out/renderer/assets/index-AbC.js"));
    rmSync(path.join(root, "out/renderer/assets/Leve-DeF.js"));
    expect(check().status).toBe(1);
  });
});
