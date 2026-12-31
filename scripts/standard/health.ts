// How much of the code already follows the standard, against a base commit, as Markdown:
// `npm run standard:health -- <base>`. It only informs: baseline.ts is what refuses a step back.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

import { FORMAT, LINT, readFindings, readLegacy } from "./frozen.ts";

export const MARKER = "<!-- repository-health -->";

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
// oxlint.config.ts and oxfmt.config.ts leave these out too.
const ELSEWHERE = /^(?:mobile|vendor)\//u;
const TEST = /(?:^test\/|\.test\.)/u;

interface Area {
  clean: number;
  files: number;
}

interface Health {
  areas: Map<string, Area>;
  clean: number;
  files: number;
  findings: number;
  sources: number;
  tests: number;
  unformatted: number;
}

function git(...args: string[]): string {
  return execFileSync("git", args, {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
  });
}

function areaOf(file: string): string {
  const [top = "", second = ""] = file.split("/");
  if (!file.includes("/")) {
    return "(root)";
  }
  return top === "src" ? `${top}/${second}` : top;
}

function measure(commit: string): Health {
  const files = git("ls-tree", "-r", "-z", "--name-only", commit)
    .split("\0")
    .filter((file) => CODE.test(file) && !ELSEWHERE.test(file));
  const legacy = new Set(readLegacy(git("show", `${commit}:${FORMAT}`)));
  const findings = readFindings(git("show", `${commit}:${LINT}`));
  const areas = new Map<string, Area>();
  let clean = 0;
  for (const file of files) {
    const area = areas.get(areaOf(file)) ?? { clean: 0, files: 0 };
    const follows = !legacy.has(file) && !findings.has(file);
    area.files += 1;
    area.clean += Number(follows);
    clean += Number(follows);
    areas.set(areaOf(file), area);
  }
  const counts = [...findings.values()].flatMap((rules) => [...rules.values()]);
  return {
    areas,
    clean,
    files: files.length,
    findings: counts.reduce((sum, count) => sum + count, 0),
    sources: files.filter((file) => file.startsWith("src/") && !TEST.test(file))
      .length,
    tests: files.filter((file) => file.includes(".test.")).length,
    unformatted: legacy.size,
  };
}

const number = new Intl.NumberFormat("en-US");

function percent(part: number, whole: number): number {
  return whole === 0 ? 100 : (100 * part) / whole;
}

function change(before: number, after: number, digits = 0): string {
  const difference = Number((after - before).toFixed(digits));
  if (difference === 0) {
    return "=";
  }
  const size = Math.abs(difference).toLocaleString("en-US");
  return `${difference > 0 ? "+" : "-"}${size}`;
}

function countRow(name: string, before: number, after: number): string {
  return `| ${name} | ${number.format(before)} | ${number.format(after)} | ${change(before, after)} |`;
}

function shareRow(
  name: string,
  before: [number, number],
  after: [number, number]
): string {
  // Rounded first, so that the change is the one between the two numbers shown.
  const was = Number(percent(...before).toFixed(1));
  const is = Number(percent(...after).toFixed(1));
  return `| ${name} | ${was.toFixed(1)}% | ${is.toFixed(1)}% | ${change(was, is, 1)} |`;
}

export function report(before: Health, after: Health): string {
  const areas = [...after.areas].toSorted(
    ([, a], [, b]) => percent(a.clean, a.files) - percent(b.clean, b.files)
  );
  return [
    MARKER,
    "## Repository health",
    "",
    "| | Base | This pull request | Change |",
    "| --- | ---: | ---: | ---: |",
    shareRow(
      "Files that follow the whole standard",
      [before.clean, before.files],
      [after.clean, after.files]
    ),
    countRow("Lint findings still frozen", before.findings, after.findings),
    countRow(
      "Files still in the old format",
      before.unformatted,
      after.unformatted
    ),
    shareRow(
      "Test files for each source file",
      [before.tests, before.sources],
      [after.tests, after.sources]
    ),
    "",
    "<details><summary>By area, furthest from the standard first</summary>",
    "",
    "| Area | Files | Follow the standard |",
    "| --- | ---: | ---: |",
    ...areas.map(
      ([name, area]) =>
        `| \`${name}\` | ${number.format(area.files)} | ${percent(area.clean, area.files).toFixed(1)}% |`
    ),
    "",
    "</details>",
    "",
    "This only informs. `Coding standard` is the check that refuses a step back.",
    "",
  ].join("\n");
}

// Not import.meta.main, which the first Node 24s don't have: there this would measure nothing and say nothing.
if (
  realpathSync(process.argv[1] ?? "") === realpathSync(import.meta.filename)
) {
  const [base = "origin/main"] = process.argv.slice(2);
  const from = git("merge-base", base, "HEAD").trim();
  process.stdout.write(report(measure(from), measure("HEAD")));
}
