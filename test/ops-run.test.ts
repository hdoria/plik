// ops/run.ts: a program of ops/ with the tsx that npm already has, and with npx
// only when npm doesn't have it. The whole command is in installations.test.ts.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const RUN = path.join(import.meta.dirname, "../ops/run.ts");

let base = "";
const cache = (): string => path.join(base, "cache");

// As npx leaves it, with a loader that only says that it was there, and whether
// it was told to keep nothing in the temporary folder.
const leaveTsx = (folder: string, version: string, isWhole = true): void => {
  const tsx = path.join(cache(), "_npx", folder, "node_modules", "tsx");
  mkdirSync(path.join(tsx, "dist"), { recursive: true });
  writeFileSync(path.join(tsx, "package.json"), JSON.stringify({ version }));
  if (isWhole) {
    writeFileSync(
      path.join(tsx, "dist", "loader.mjs"),
      `globalThis.loader = ${JSON.stringify(folder)} + ", no cache: " + process.env.TSX_DISABLE_CACHE;\n`
    );
  }
};

const run = (...options: string[]): { code: number | null; out: string } => {
  const { status, stderr, stdout } = spawnSync(
    process.execPath,
    [RUN, "tsx@1.2.3", "program.mjs", ...options],
    {
      cwd: base,
      encoding: "utf-8",
      env: { PATH: path.join(base, "bin"), npm_config_cache: cache() },
    }
  );
  return { code: status, out: stdout + stderr };
};

// The commands are for Linux and macOS.
describe.skipIf(process.platform === "win32")("a program of ops", () => {
  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), "ops-run-")));
    mkdirSync(path.join(base, "bin"));
    writeFileSync(
      path.join(base, "bin", "npx"),
      '#!/bin/sh\necho "npx: $*"\nexit 4\n',
      { mode: 0o755 }
    );
    writeFileSync(
      path.join(base, "program.mjs"),
      "console.log(globalThis.loader, ...process.argv.slice(1));\nprocess.exitCode = 3;\n"
    );
  });
  afterEach(() => {
    rmSync(base, { force: true, recursive: true });
  });

  it("goes without npx when npm has that tsx, and ends as it ends", () => {
    leaveTsx("a-older", "1.2.2");
    leaveTsx("b-half", "1.2.3", false);
    leaveTsx("c-whole", "1.2.3");
    expect(run("--root", "/srv/my popos")).toStrictEqual({
      code: 3,
      out: `c-whole, no cache: 1 ${path.join(base, "program.mjs")} --root /srv/my popos\n`,
    });
  });

  it.each([
    ["no cache", () => {}],
    [
      "another version",
      () => {
        leaveTsx("one", "1.2.4");
      },
    ],
    [
      "half of it",
      () => {
        leaveTsx("one", "1.2.3", false);
      },
    ],
  ])("goes with npx when npm has %s", (_what, leave) => {
    leave();
    expect(run("--json")).toStrictEqual({
      code: 4,
      out: "npx: -y tsx@1.2.3 program.mjs --json\n",
    });
  });

  it("says why when there is no npx either", () => {
    rmSync(path.join(base, "bin", "npx"));
    const { code, out } = run();
    expect(out).toContain("ENOENT");
    expect(code).toBe(1);
  });
});
