// Never to merge. The tests of the keyboard in a narrow window (test/search-shortcuts-browser.test.ts), run over a copy of
// the app as it was before (the change taken back), and over copies with one rule broken each. Every run has to fail, and
// what failed in it is said at the end, for a person to read whether it is for the right reason.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

interface Planted {
  file?: string;
  from?: string;
  name: string;
  tests: string;
  to?: string;
}
interface Ran {
  testResults: {
    message?: string;
    assertionResults: {
      failureMessages: string[];
      status: string;
      title: string;
    }[];
  }[];
}

const isRan = (read: unknown): read is Ran =>
  typeof read === "object" && read !== null && "testResults" in read;
const isParts = (read: unknown): read is Planted[][] =>
  Array.isArray(read) && read.every(Array.isArray);

const TEST = "test/search-shortcuts-browser.test.ts";
const PATCH = "test/fixtures/narrow-keyboard.patch";
const NEEDED = [
  "CHANGELOG.md",
  "src",
  "scripts",
  "config",
  "locales",
  "test/fixtures",
  "test/helpers",
  "test/embedded-exceptions.json",
  "test/shard-weights.json",
  TEST,
  "package.json",
  "tsconfig.json",
  "vitest.config.ts",
];
const ROOT = process.cwd();
const MAC = "on .a Mac. the keyboard, once what it was on goes with.*";

const plant = (copy: string, { file, from, to }: Planted): void => {
  if (file === undefined || from === undefined || to === undefined) {
    const back = spawnSync("git", ["apply", "-R", path.join(ROOT, PATCH)], {
      cwd: copy,
      encoding: "utf-8",
    });
    expect(back.stderr).toBe("");
    return;
  }
  const at = path.join(copy, "src/renderer/src", file);
  const code = readFileSync(at, "utf-8");
  expect(code.split(from)).toHaveLength(2);
  writeFileSync(at, code.replace(from, to));
};

const run = (planted: Planted): string => {
  const copy = mkdtempSync(path.join(tmpdir(), "planted-"));
  try {
    mkdirSync(path.join(copy, "test"));
    for (const needed of NEEDED.filter((n) => existsSync(n))) {
      cpSync(needed, path.join(copy, needed), { recursive: true });
    }
    symlinkSync(
      path.join(ROOT, "node_modules"),
      path.join(copy, "node_modules")
    );
    plant(copy, planted);
    const result = path.join(copy, "result.json");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))
    );
    const said = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        TEST,
        "-t",
        `${MAC}${planted.tests}`,
        "--maxWorkers=1",
        "--reporter=json",
        `--outputFile=${result}`,
      ],
      { cwd: copy, encoding: "utf-8", env, timeout: 600_000 }
    );
    if (!existsSync(result)) {
      return `NO RESULT ${said.stderr.slice(-1500)}`;
    }
    const ran: unknown = JSON.parse(readFileSync(result, "utf-8"));
    if (!isRan(ran)) {
      return "NO RESULT, not a report";
    }
    const all = ran.testResults.flatMap((file) => file.assertionResults);
    const failed = all.filter(({ status }) => status === "failed");
    const passed = all.filter(({ status }) => status === "passed");
    if (failed.length + passed.length === 0) {
      const why = ran.testResults.map(({ message }) => message ?? "").join(" ");
      return `NOTHING RAN ${why.slice(0, 600)}`;
    }
    return [
      `${failed.length} failed, ${passed.length} passed`,
      ...failed.map(
        ({ failureMessages, title }) =>
          `  x ${title}: ${failureMessages.join(" ").replaceAll(/\s+/gu, " ").slice(0, 260)}`
      ),
      ...passed.map(({ title }) => `  ok ${title}`),
    ].join("\n");
  } finally {
    rmSync(copy, { force: true, recursive: true });
  }
};

export const plantedNarrow = (part: number): void => {
  const parts: unknown = JSON.parse(
    readFileSync("test/fixtures/narrow-keyboard-planted.json", "utf-8")
  );
  if (!isParts(parts)) {
    throw new Error("No list of defects");
  }
  const said: string[] = [];
  describe.skipIf(process.platform !== "linux")("the proof", () => {
    it.each(parts[part] ?? [])(
      "fails with $name",
      { timeout: 700_000 },
      (planted) => {
        const what = run(planted);
        said.push(`PROBE ${planted.name}: ${what}`);
        expect(what).toMatch(/^[1-9]\d* failed/u);
      }
    );
    it("says what it saw, which is red on purpose", () => {
      expect.fail(said.join("\n"));
    });
  });
};
