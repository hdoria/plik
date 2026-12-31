// A probe, never for a pull request: the phone apps' tests of the wiki's model with the code of before and with one defect at a
// time, in copies of mobile/android/ on this machine. Each has to fail them.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { expect, test } from "vitest";

import probe from "./fixtures/planted-wiki-model.json";

const root = path.join(import.meta.dirname, "..");
const TESTS = [...new Set(probe.plants.map((p) => p.test))];

const copy = async (): Promise<string> => {
  const to = await mkdtemp(path.join(tmpdir(), "planted-"));
  await cp(path.join(root, "mobile"), path.join(to, "mobile"), {
    recursive: true,
  });
  const names = await readdir(root);
  await Promise.all(
    names
      .filter((name) => name !== "mobile" && name !== ".git")
      .map(async (name) => {
        await symlink(path.join(root, name), path.join(to, name));
      })
  );
  // Without expo's own configuration, which only the app's packages have.
  await writeFile(
    path.join(to, "mobile/android/tsconfig.json"),
    JSON.stringify({ compilerOptions: { jsx: "react-jsx", strict: true } })
  );
  return path.join(to, "mobile");
};

// Without what tells the outer vitest's own workers apart.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => name !== "CI" && !name.startsWith("VITEST")
  )
);
const run = async (mobile: string, files: string[]): Promise<string> => {
  const said = { err: "", out: "" };
  const child = spawn(
    path.join(root, "node_modules/.bin/vitest"),
    [
      "run",
      ...files,
      `--maxWorkers=${files.length === 1 ? 1 : 4}`,
      "--reporter=default",
    ],
    { cwd: path.join(mobile, "android"), env, timeout: 300_000 }
  );
  child.stdout.on("data", (part) => {
    said.out += String(part);
  });
  child.stderr.on("data", (part) => {
    said.err += String(part);
  });
  await once(child, "close");
  return stripVTControlCharacters(said.out + said.err);
};
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const count = (out: string): string =>
  /^ +Tests +(?<said>\d.*)$/mu.exec(out)?.groups?.said ?? out.slice(-1500);
const failed = (out: string): string[] => [
  ...new Set(
    [...out.matchAll(/^ FAIL +(?<name>.+)$/gmu)].map(
      (m) => m.groups?.name ?? ""
    )
  ),
];

test("PROBE as it is, every test of the Android app passes", async () => {
  const out = await run(await copy(), []);
  say(`PROBE as it is | ${count(out)} | ${failed(out).join(" ; ")}`);
  expect(count(out)).toMatch(/^\d+ passed/u);
}, 400_000);

test("PROBE with the code of before, the new tests fail", async () => {
  const mobile = await copy();
  await Promise.all(
    Object.entries(probe.old).map(async ([file, code]) => {
      await writeFile(path.join(mobile, file), code);
    })
  );
  const out = await run(mobile, TESTS);
  say(
    `PROBE of before | ${count(out)}\n${failed(out)
      .map((name) => `BEFORE ${name}`)
      .join("\n")}`
  );
  expect(count(out)).toMatch(/^\d+ failed/u);
}, 400_000);

test.concurrent.each(probe.plants)(
  "PLANTED $name",
  async (plant) => {
    const mobile = await copy();
    const file = path.join(mobile, plant.file);
    let code = await readFile(file, "utf-8");
    for (const { now, was } of plant.edits) {
      expect(code.split(was)).toHaveLength(2);
      code = code.replace(was, () => now);
    }
    await writeFile(file, code);
    const out = await run(mobile, [plant.test]);
    const [why = "no assertion"] = /^AssertionError: .*$/mu.exec(out) ?? [];
    say(
      `PLANTED ${plant.name} | ${count(out)} | ${failed(out).slice(0, 2).join(" ; ")} | ${why}`
    );
    expect(why).not.toBe("no assertion");
    expect(count(out)).toMatch(/^\d+ failed/u);
  },
  400_000
);
