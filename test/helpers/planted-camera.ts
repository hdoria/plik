// Never to merge: runs the tests of the camera's question over one broken rule at a time.
import { spawnSync } from "node:child_process";

import { expect, it } from "vitest";

import { plantedAt } from "./planted-files";

export const planted = (...which: number[]): void => {
  it.each(which)("defect %i", { timeout: 300_000 }, (n) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))
    );
    const { stderr, stdout } = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "test/server-media.test.ts",
        "test/server-questions.test.ts",
        "--maxWorkers=1",
        "--testTimeout=8000",
        "--reporter=default",
      ],
      {
        encoding: "utf-8",
        env: { ...env, NO_COLOR: "1", PLANTED: String(n) },
        timeout: 280_000,
      }
    );
    const all = `${stdout}${stderr}`;
    const count = /Tests +(?<count>.+)/u.exec(all)?.groups?.count ?? "";
    const fell = [...new Set(all.match(/FAIL +test.+/gu))].slice(0, 9);
    const why = (all.match(/(?:AssertionError|Error): .+/gu) ?? []).slice(0, 2);
    process.stdout.write(
      `PLANTED ${plantedAt(n).name} | ${count || all.slice(-800)}\n${[...fell, ...why].map((one) => `  PLANTED-FELL ${one.slice(0, 260)}\n`).join("")}`
    );
    expect(count).toMatch(n === 0 ? /^\d+ passed/u : /^[1-9]\d* failed/u);
  });
};
