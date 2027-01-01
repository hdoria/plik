import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const root = process.cwd();
export const components = "mobile/ios/Tucano/Components.swift";
export const chat = "mobile/ios/Tucano/Chat.swift";
export const talk = "mobile/android/src/screens/TalkText.tsx";

/** Runs the test of the colors on a copy of both apps, with one piece of the code changed, and says which cases fail. */
export function failing(name: string, file = components, from = "", to = "") {
  const copy = path.join(root, "probe-copies", name);
  rmSync(copy, { force: true, recursive: true });
  mkdirSync(copy, { recursive: true });
  for (const part of ["mobile/android/src", "mobile/ios/Tucano"]) {
    cpSync(path.join(root, part), path.join(copy, part), { recursive: true });
  }
  const text = readFileSync(path.join(copy, file), "utf-8");
  if (!text.includes(from)) {
    throw new Error(`not in ${file}: ${from}`);
  }
  writeFileSync(path.join(copy, file), text.replace(from, to));
  writeFileSync(
    path.join(copy, "mobile/android/tsconfig.json"),
    '{ "compilerOptions": { "jsx": "react-jsx", "module": "esnext", "moduleResolution": "bundler", "target": "esnext" } }'
  );
  writeFileSync(
    path.join(copy, "vitest.config.mjs"),
    "export default { test: { include: ['mobile/android/src/ui/__tests__/Theme.test.ts'], environment: 'node' } }\n"
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST"))
  );
  const args = [
    path.join(root, "node_modules/vitest/vitest.mjs"),
    "run",
    "--root",
    copy,
    "--maxWorkers=1",
    "--reporter=tap-flat",
  ];
  const ran = spawnSync(process.execPath, args, {
    cwd: copy,
    encoding: "utf-8",
    env,
  });
  const cases = [
    ...ran.stdout.matchAll(
      /^(?<not>not )?ok \d+ - (?<title>.*?)(?: # time=.*)?$/gmu
    ),
  ];
  const failed = cases
    .filter(({ groups }) => groups?.not !== undefined)
    .map(({ groups }) => groups?.title ?? "");
  const why = ran.stdout
    .split("\n")
    .filter((line) => /^not ok |^\s+message: /u.test(line));
  process.stderr.write(
    `\nPLANTED ${name} | ${failed.length} failed of ${cases.length} | exit ${ran.status}\n${why.join("\n")}\n${cases.length === 0 ? ran.stdout + ran.stderr : ""}\n`
  );
  rmSync(copy, { force: true, recursive: true });
  return { failed, total: cases.length };
}
