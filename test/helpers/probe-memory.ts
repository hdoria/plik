/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/ban-ts-comment, typescript/no-unsafe-argument, unicorn/text-encoding-identifier-case, eslint/no-console, unicorn/numeric-separators-style, unicorn/import-style, typescript/strict-void-return, promise/param-names, eslint/no-promise-executor-return, typescript/prefer-for-of, typescript/no-confusing-void-expression, eslint/prefer-named-capture-group, eslint/no-inline-comments, eslint/no-await-in-loop -- a probe for #1878, never to be merged */
// @ts-nocheck
// A probe for #1878, never to be merged.
import { spawnSync } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeHeapSnapshot } from "node:v8";

import { afterAll, afterEach, beforeEach, expect } from "vitest";

const soon = setImmediate;
const DIR = process.env.RUNNER_TEMP ?? "/tmp";
const say = (line) =>
  appendFileSync(join(DIR, "probe-memory.txt"), `${line}\n`);
let n = 0;
let first = 0;
let last = 0;
let peak = 0;
const file = () =>
  /probe-([\w-]+)\.test/u.exec(expect.getState().testPath ?? "")?.[1] ?? "?";
const isWho = () => file().includes("quem-segura");
const used = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((r) => soon(r));
    globalThis.gc();
  }
  return process.memoryUsage().heapUsed / 1048576;
};
const alive = () =>
  (globalThis.pages1878 ?? []).filter((p) => p.deref() !== undefined).length;
beforeEach((t) => {
  if (isWho() && n >= 4) {
    t.skip();
  }
});
afterEach(async () => {
  if (isWho() && n >= 4) {
    return;
  }
  n += 1;
  peak = Math.max(peak, process.memoryUsage().heapUsed / 1048576);
  if (n === 1 || n % 10 === 0 || (isWho() && n === 4)) {
    last = await used();
    first ||= last;
    await new Promise((r) => soon(r));
    say(
      `${process.platform} ${file()} caso ${n}: ${last.toFixed(1)} MB, paginas ${alive()} vivas de ${globalThis.pages1878?.length}`
    );
  }
  if (isWho() && n === 4 && process.platform === "linux") {
    const at = join(DIR, `${file()}.heapsnapshot`);
    writeHeapSnapshot(at);
    const { stderr, stdout } = spawnSync(
      process.execPath,
      ["--max-old-space-size=8000", "test/helpers/probe-paths.mjs", at],
      { encoding: "utf8", maxBuffer: 1e8 }
    );
    say(`${file()} quem segura:\n${stdout}\n${stderr.slice(0, 2000)}`);
    rmSync(at);
  }
});
afterAll(async () => {
  last = await used();
  say(
    `RESUMO ${process.platform} ${file()}: ${n} casos, ${globalThis.pages1878?.length} paginas, primeiro ${first.toFixed(0)} MB, fim ${last.toFixed(0)} MB, pico ${peak.toFixed(0)} MB, vivas ${alive()}`
  );
});
