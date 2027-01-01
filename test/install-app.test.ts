// `npm run install-app`: the new app takes the old one's place whole, and whatever stops it halfway leaves the old one
// there. The script runs with /Applications in a temporary folder and stand-ins for what only macOS has.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

const SCRIPT = readFileSync(
  path.join(import.meta.dirname, "..", "scripts", "install-app.sh"),
  "utf-8"
);

let dir = "";
let apps = "";

const put = (file: string, text: string, mode = 0o644): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
};
const command = (name: string, body: string): void => {
  put(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, 0o755);
};
const installed = (file: string): string => path.join(apps, "Plik.app", file);
const version = (): string =>
  readFileSync(installed("Contents/version"), "utf-8");
const install = (): { status: number | null; stderr: string } => {
  const script = path.join(dir, "install-app.sh");
  writeFileSync(script, SCRIPT.replaceAll("/Applications/", `${apps}/`));
  const { status, stderr } = spawnSync("sh", [script], {
    encoding: "utf-8",
    env: {
      ...process.env,
      HOME: dir,
      PATH: `${path.join(dir, "bin")}:${process.env.PATH ?? ""}`,
    },
    timeout: 20_000,
  });
  return { status, stderr };
};

describe.skipIf(process.platform === "win32")(
  "installing the built app",
  () => {
    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), "install-app-"));
      apps = path.join(dir, "Applications");
      const built = path.join(
        dir,
        "Library/Caches/popos/dist/mac-arm64/Plik.app"
      );
      put(path.join(built, "Contents/version"), "new");
      put(path.join(built, "Contents/Resources/new-chunk.js"), "new");
      put(installed("Contents/version"), "old");
      put(installed("Contents/Resources/old-chunk.js"), "old");
      // As ditto does: into a folder that is there already, it adds and replaces, and takes nothing away.
      command("ditto", 'mkdir -p "$2" && cp -R "$1/." "$2/"');
      command("osascript", "exit 0");
      command("sleep", "exit 0");
      command("pgrep", "exit 1");
    });

    it("puts it there the first time", () => {
      rmSync(installed(""), { recursive: true });
      expect(install()).toStrictEqual({ status: 0, stderr: "" });
      expect(version()).toBe("new");
      expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
    });

    it("leaves nothing of the version it replaces", () => {
      expect(install()).toStrictEqual({ status: 0, stderr: "" });
      expect(version()).toBe("new");
      expect(readdirSync(installed("Contents/Resources"))).toStrictEqual([
        "new-chunk.js",
      ]);
      expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
    });

    it("shows a search of the Mac no other name for the app", () => {
      // What Finder and Spotlight see at each step: `ls` leaves out hidden names, as they do.
      const look = `ls "${apps}" >> "${dir}/names"`;
      command("ditto", `mkdir -p "$2" && cp -R "$1/." "$2/"; ${look}`);
      command("mv", `/bin/mv "$@"; ${look}`);
      expect(install().status).toBe(0);
      const names = readFileSync(path.join(dir, "names"), "utf-8");
      expect(new Set(names.split("\n").filter(Boolean))).toStrictEqual(
        new Set(["Plik.app"])
      );
    });

    it("takes away what a stopped install left under the names of before", () => {
      put(path.join(apps, "PopOS.app.installing/Contents/version"), "half");
      put(path.join(apps, "PopOS.app.previous/Contents/version"), "older");
      expect(install()).toStrictEqual({ status: 0, stderr: "" });
      expect(version()).toBe("new");
      expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
    });

    it("takes the place of the app under its earlier name, once that one has closed", () => {
      rmSync(installed(""), { recursive: true });
      put(path.join(apps, "PopOS.app/Contents/version"), "old");
      command(
        "pgrep",
        `case "$2" in *"/PopOS.app/Contents/MacOS/PopOS$") ;; *) exit 1 ;; esac
         cat "${apps}/PopOS.app/Contents/version" >> "${dir}/seen"; test ! -e "${dir}/quit"`
      );
      command("osascript", `touch "${dir}/quit"`);
      expect(install()).toStrictEqual({ status: 0, stderr: "" });
      expect(readFileSync(path.join(dir, "seen"), "utf-8")).toMatch(
        /^(?:old)+$/u
      );
      expect(version()).toBe("new");
      expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
    });

    it("leaves the app under its earlier name when the new one cannot take its place", () => {
      rmSync(installed(""), { recursive: true });
      put(path.join(apps, "PopOS.app/Contents/version"), "old");
      command("mv", "exit 1");
      expect(install().status).toBe(1);
      expect(readdirSync(apps)).toStrictEqual(["PopOS.app"]);
    });

    it("replaces the app only once it has closed", () => {
      // Open until asked to quit, and with the old version in place all that time.
      command(
        "pgrep",
        `cat "${installed("Contents/version")}" >> "${dir}/seen"; test ! -e "${dir}/quit"`
      );
      command("osascript", `touch "${dir}/quit"`);
      expect(install().status).toBe(0);
      expect(readFileSync(path.join(dir, "seen"), "utf-8")).toMatch(
        /^(?:old)+$/u
      );
      expect(version()).toBe("new");
    });

    it.each([
      { body: "exit 0", name: "the app does not close", tool: "pgrep" },
      {
        body: 'mkdir -p "$2/Contents" && echo half > "$2/Contents/version"; exit 1',
        name: "the copy fails halfway",
        tool: "ditto",
      },
      {
        body: 'case "$1" in *.installing.app) exit 1 ;; *) exec /bin/mv "$@" ;; esac',
        name: "the new app cannot take its place",
        tool: "mv",
      },
    ])("leaves the old app as it was when $name", ({ body, tool }) => {
      command(tool, body);
      expect(install().status).toBe(1);
      expect(version()).toBe("old");
      expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
    });
  }
);
