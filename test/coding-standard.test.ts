import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { report } from "../scripts/standard/health.ts";

const scripts = path.resolve(import.meta.dirname, "../scripts/standard");
let repo = "";

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "--allow-empty", "-m", message);
}

function write(file: string, content: unknown): void {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  writeFileSync(path.join(repo, file), text);
}

function start(script: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(scripts, script), ...args], {
    cwd: repo,
    encoding: "utf-8",
  });
}

function run(script: string, ...args: string[]) {
  const { status, stderr } = start(script, ...args);
  return { status, stderr };
}

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "coding-standard-"));
  git("init", "-b", "main");
  git("config", "user.name", "Example Person");
  git("config", "user.email", "person@example.com");
  git("config", "commit.gpgsign", "false");
  write("old.ts", "export const old = 1\nexport const other = 2\n");
  write("oxfmt-legacy.json", ["old.ts"]);
  write("oxlint-suppressions.json", { "old.ts": { curly: { count: 2 } } });
  commit("chore: start");
});

afterEach(() => {
  rmSync(repo, { force: true, recursive: true });
});

test("a baseline that stays or shrinks passes", () => {
  expect(run("baseline.ts", "HEAD").status).toBe(0);

  write("oxfmt-legacy.json", []);
  write("oxlint-suppressions.json", { "old.ts": { curly: { count: 1 } } });

  expect(run("baseline.ts", "HEAD").status).toBe(0);
});

test("more findings in a frozen file are refused", () => {
  write("oxlint-suppressions.json", { "old.ts": { curly: { count: 3 } } });

  const { status, stderr } = run("baseline.ts", "HEAD");

  expect(status).toBe(1);
  expect(stderr).toContain("old.ts had 2 curly, now 3");
});

test("a new file cannot enter a baseline, even when it does not grow", () => {
  write("new.ts", "export const fresh = 1\n");
  write("oxfmt-legacy.json", ["new.ts"]);
  git("add", "-A");

  const { status, stderr } = run("baseline.ts", "HEAD");

  expect(status).toBe(1);
  expect(stderr).toContain("new.ts was not listed at the base");
});

test("findings cannot move to another file or rule under the same total", () => {
  write("second.ts", "export const second = 1\n");
  write("oxlint-suppressions.json", {
    "old.ts": { curly: { count: 2 } },
    "second.ts": { curly: { count: 2 } },
  });
  commit("chore: freeze a second file");

  write("oxlint-suppressions.json", {
    "old.ts": { curly: { count: 1 }, eqeqeq: { count: 1 } },
    "second.ts": { curly: { count: 1 } },
  });
  const rule = run("baseline.ts", "HEAD");
  write("oxlint-suppressions.json", { "old.ts": { curly: { count: 3 } } });
  const file = run("baseline.ts", "HEAD");

  expect(rule.stderr).toContain("old.ts had 0 eqeqeq, now 1");
  expect(file.stderr).toContain("old.ts had 2 curly, now 3");
});

test("a file cannot take another's place among the unformatted ones", () => {
  write("clean.ts", "export const clean = 1;\n");
  commit("chore: add a formatted file");
  write("oxfmt-legacy.json", ["clean.ts"]);

  const { status, stderr } = run("baseline.ts", "HEAD");

  expect(status).toBe(1);
  expect(stderr).toContain("clean.ts was not listed at the base");
});

test("a renamed file takes its entries along", () => {
  renameSync(path.join(repo, "old.ts"), path.join(repo, "moved.ts"));
  write("oxfmt-legacy.json", ["moved.ts"]);
  write("oxlint-suppressions.json", { "moved.ts": { curly: { count: 2 } } });
  git("add", "-A");

  expect(run("baseline.ts", "HEAD")).toStrictEqual({ status: 0, stderr: "" });
});

test("a merge from upstream may grow a baseline, and nothing else", () => {
  write("oxlint-suppressions.json", { "old.ts": { curly: { count: 3 } } });
  const grown = run("baseline.ts", "HEAD", "--allow-growth");
  rmSync(path.join(repo, "old.ts"));
  const gone = run("baseline.ts", "HEAD", "--allow-growth");
  const unknown = run("baseline.ts", "nowhere", "--allow-growth");

  expect(grown.status).toBe(0);
  expect(grown.stderr).toContain("old.ts had 2 curly, now 3");
  expect(gone.status).toBe(1);
  expect(unknown.status).not.toBe(0);
});

test("a line for a file that is gone is refused", () => {
  rmSync(path.join(repo, "old.ts"));

  expect(run("baseline.ts", "HEAD").stderr).toContain("old.ts is gone");
});

test("what the base fixed after the branch left is not growth", () => {
  git("switch", "-c", "feature");
  commit("feat: start a branch");
  git("switch", "main");
  write("oxfmt-legacy.json", []);
  write("oxlint-suppressions.json", {});
  commit("style: adopt the standard in old.ts");
  git("switch", "feature");

  expect(run("baseline.ts", "main")).toStrictEqual({ status: 0, stderr: "" });
});

test("a base from before the standard has nothing to compare", () => {
  git("rm", "--cached", "oxfmt-legacy.json", "oxlint-suppressions.json");
  git("commit", "-m", "chore: before the standard");

  expect(run("baseline.ts", "HEAD")).toStrictEqual({ status: 0, stderr: "" });
});

test("a file in the repository that .gitignore hides is refused", () => {
  write(".gitignore", "old*\n");

  expect(run("baseline.ts", "HEAD").stderr).toContain(
    "old.ts matches .gitignore"
  );
});

test("a base that does not exist fails instead of passing", () => {
  expect(run("baseline.ts", "nowhere").status).not.toBe(0);
});

test.each([
  ["fix(web): keep the draft", 0],
  ["feat!: drop the old API", 0],
  ["Merge branch 'main' into feat/teams", 0],
  ["Keep the draft", 1],
  ["fix(web): keep the draft.", 1],
  [`fix: ${"a".repeat(68)}`, 1],
])("the hook reads the message %s", (header, status) => {
  write("message", `${header}\n\nWhy it changed.\n`);

  expect(run("commit-message.ts", "message").status).toBe(status);
});

test("a range counts the branch's own commits, not what a merge brought", () => {
  git("switch", "-c", "upstream");
  commit("Upstream writes it another way");
  git("switch", "-c", "feature", "main");
  commit("feat: add a screen");
  git("merge", "--no-ff", "--no-edit", "upstream");

  const range = run("commit-message.ts", "--range", "main..feature");
  commit("Forget the standard");
  const broken = run("commit-message.ts", "--range", "main..feature");

  expect(range).toStrictEqual({ status: 0, stderr: "" });
  expect(broken.stderr).toContain("Forget the standard");
});

test("the health report compares what the branch has with its base", () => {
  git("switch", "-c", "feature");
  write("new.ts", "export const fresh = 1;\n");
  write("oxlint-suppressions.json", {});
  commit("feat: add a file that follows the standard");

  const { status, stdout } = start("health.ts", "main");

  expect(status).toBe(0);
  expect(stdout).toContain(
    "| Files that follow the whole standard | 0.0% | 50.0% | +50 |"
  );
  expect(stdout).toContain("| Lint findings still frozen | 2 | 0 | -2 |");
  expect(stdout).toContain("| Files still in the old format | 1 | 1 | = |");
  expect(stdout).toContain("| `(root)` | 2 | 50.0% |");
});

test("the health report leaves out the phone apps and what is not code", () => {
  mkdirSync(path.join(repo, "mobile"));
  write("mobile/app.ts", "export const app = 1;\n");
  write("notes.md", "# Notes\n");
  write("oxfmt-legacy.json", []);
  commit("feat: add a phone app");

  expect(start("health.ts", "HEAD").stdout).toContain(
    "| `(root)` | 1 | 0.0% |"
  );
  expect(start("health.ts", "HEAD").stdout).not.toContain("mobile");
});

test("the health report shows no change between two equal numbers", () => {
  const health = {
    areas: new Map(),
    clean: 0,
    files: 0,
    findings: 0,
    sources: 10_000,
    tests: 9856,
    unformatted: 0,
  };

  // 98.56% and 98.64%: both are written 98.6%.
  expect(report(health, { ...health, tests: 9864 })).toContain(
    "| 98.6% | 98.6% | = |"
  );
});

test("a health report without its base fails instead of saying nothing changed", () => {
  expect(start("health.ts", "nowhere").status).not.toBe(0);
});
