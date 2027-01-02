// The desktop app on every pull request: what docs/desktop-client.md tells a
// person to run by hand, test/desktop-client.e2e.mjs on the built app. Only on
// GitHub's Windows machines, which already have a screen and a keychain. On
// anyone's computer it would open windows over what they are doing.
import { execFile } from "node:child_process";
import { cpSync } from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { describe, expect, it } from "vitest";

const REPO = path.join(import.meta.dirname, "..");
// Apart from out/, which tells other tests of the same run that the server is
// built. Inside node_modules, where the app finds the packages it loads.
const APP = path.join(REPO, "node_modules", ".cache", "desktop-client");
const MINUTE = 60_000;
const ON_GITHUB =
  process.env.GITHUB_ACTIONS === "true" && process.platform === "win32";

// A program of the repository. One that fails says all that it printed.
const run = async (program: string, ...args: string[]): Promise<string> => {
  const { NODE_ENV: _, ...env } = process.env;
  // oxlint-disable-next-line promise/avoid-new -- a program's end comes in a callback
  return await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.join(REPO, program), ...args],
      { cwd: REPO, env, maxBuffer: 64 * 1024 * 1024, timeout: 3 * MINUTE },
      (error, stdout, stderr) => {
        if (error) {
          const end = error.killed === true ? "took too long" : "failed";
          const said = `${program} ${end}\n${stdout}\n${stderr}`;
          reject(new Error(said, { cause: error }));
        } else {
          resolve(stdout);
        }
      }
    );
  });
};

// CI installs the packages without Electron's program. Its own installer brings
// the version of package-lock.json, checks its sum and does nothing when it is
// already there, so a download that was cut short is asked for again,
// a moment later.
async function electron(tries = 3): Promise<void> {
  try {
    await run("node_modules/electron/install.js");
  } catch (error) {
    if (tries === 1) {
      throw error;
    }
    await pause(10_000);
    await electron(tries - 1);
  }
}

const build = async (): Promise<string> =>
  await run(
    "node_modules/electron-vite/bin/electron-vite.js",
    "build",
    "--outDir",
    path.join(APP, "out")
  );

describe("the built desktop app", () => {
  it(
    "signs in to a server, comes back to it and forgets it",
    async ({ skip }) => {
      skip(
        !ON_GITHUB,
        "It opens the app's windows, so by itself it runs only on GitHub's Windows machines. By hand: npm run build && node test/desktop-client.e2e.mjs"
      );
      for (const part of ["package.json", "build"]) {
        cpSync(path.join(REPO, part), path.join(APP, part), {
          recursive: true,
        });
      }
      await Promise.all([electron(), build()]);
      await expect(run("test/desktop-client.e2e.mjs", APP)).resolves.toMatch(
        /^\d+ checks passed$/mu
      );
    },
    10 * MINUTE
  );
});
