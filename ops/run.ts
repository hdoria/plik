// `node ops/run.ts tsx@<version> <program> [options]` is `npx -y tsx@<version>
// <program> [options]`, without npx once npm has that tsx. npx writes in npm's
// cache at every run, also with nothing to download, so on a disk that is full
// or read-only it ends before the program begins. And that is when the alerts
// have something to tell (ops/alerts.ts). Node runs this file by itself.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [spec = "", program = "", ...options] = process.argv.slice(2);

// What `node --import tsx` would load, if npx left that tsx in this folder.
function loaderIn(folder: string): string | undefined {
  const loader = path.join(folder, "dist", "loader.mjs");
  try {
    const about: unknown = JSON.parse(
      readFileSync(path.join(folder, "package.json"), "utf-8")
    );
    const isThat =
      typeof about === "object" &&
      about !== null &&
      "version" in about &&
      spec === `tsx@${String(about.version)}`;
    return isThat && existsSync(loader) ? loader : undefined;
  } catch {
    return undefined;
  }
}

// `npm run` says where its cache is.
function loaderThere(): string | undefined {
  const cache = process.env.npm_config_cache;
  const all = path.join(cache ?? "", "_npx");
  if (cache === undefined || !existsSync(all)) {
    return undefined;
  }
  return readdirSync(all)
    .map((one) => loaderIn(path.join(all, one, "node_modules", "tsx")))
    .find((loader) => loader !== undefined);
}

const loader = loaderThere();
if (loader === undefined) {
  const { error, status } = spawnSync(
    "npx",
    ["-y", spec, program, ...options],
    { stdio: "inherit" }
  );
  if (error) {
    throw error;
  }
  process.exitCode = status ?? 1;
} else {
  // Or it would keep in the temporary folder what it made of each file.
  process.env.TSX_DISABLE_CACHE = "1";
  const file = path.resolve(program);
  process.argv.splice(1, 3, file);
  await import(pathToFileURL(loader).href);
  await import(pathToFileURL(file).href);
}
