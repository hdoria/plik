// install.sh on a Mac, which the Terminal command downloads: Plik.app goes in whole, PopOS.app, its earlier name, goes
// only after that, and a copy that fails leaves what was there. Stand-ins take the place of what only macOS has.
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

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.join(import.meta.dirname, "..", "install.sh");

let dir = "";
let apps = "";

const put = (file: string, text: string, mode = 0o644): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
};
const command = (name: string, body: string): void => {
  put(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, 0o755);
};
const has = (app: string, version: string): void => {
  put(path.join(apps, app, "Contents/version"), version);
};
const version = (app: string): string =>
  readFileSync(path.join(apps, app, "Contents/version"), "utf-8");
const install = (): { status: number | null; stdout: string } => {
  const { status, stdout } = spawnSync("sh", [SCRIPT], {
    encoding: "utf-8",
    env: {
      ...process.env,
      LANG: "en_US.UTF-8",
      PATH: `${path.join(dir, "bin")}:${process.env.PATH ?? ""}`,
      TUCANO_DEST: apps,
      TUCANO_ZIP: path.join(dir, "app.zip"),
    },
    timeout: 20_000,
  });
  return { status, stdout };
};
// Unpacking makes the new app; copying adds to a folder that is there already, as ditto does.
const ditto = (copy: string): void => {
  command(
    "ditto",
    `if [ "$1" = -x ]; then mkdir -p "$4/Plik.app/Contents" && printf new > "$4/Plik.app/Contents/version"; exit; fi
     ${copy}`
  );
};

describe.skipIf(process.platform === "win32")("install.sh on a Mac", () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "install-sh-"));
    apps = path.join(dir, "Applications");
    mkdirSync(apps);
    put(path.join(dir, "app.zip"), "");
    command("uname", "echo Darwin");
    command("sysctl", "echo 1");
    command("osascript", "exit 0");
    command("sleep", "exit 0");
    command("pgrep", "exit 1");
    command("xattr", "exit 0");
    ditto('mkdir -p "$2" && cp -R "$1/." "$2/"');
  });
  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it.each(["Plik.app", "PopOS.app"])("takes the place of %s", (before) => {
    has(before, "old");
    const { status, stdout } = install();
    expect(status).toBe(0);
    expect(stdout).toContain("Installed in");
    expect(version("Plik.app")).toBe("new");
    expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
  });

  it.each(["Plik.app", "PopOS.app"])(
    "leaves %s as it was when the copy fails",
    (before) => {
      has(before, "old");
      ditto(
        'mkdir -p "$2/Contents" && printf half > "$2/Contents/version"; exit 1'
      );
      expect(install().status).not.toBe(0);
      expect(version(before)).toBe("old");
      expect(readdirSync(apps)).toStrictEqual([before]);
    }
  );

  it.each(["Plik.app", "PopOS.app"])(
    "leaves %s as it was when the new one can't take its place",
    (before) => {
      has(before, "old");
      command(
        "mv",
        'case "$1" in *.installing.app) exit 1 ;; *) exec /bin/mv "$@" ;; esac'
      );
      expect(install().status).not.toBe(0);
      expect(version(before)).toBe("old");
      expect(readdirSync(apps)).toStrictEqual([before]);
    }
  );

  it("closes the app under its earlier name before it goes", () => {
    has("PopOS.app", "old");
    command(
      "pgrep",
      `case "$2" in *"/PopOS.app/Contents/MacOS/PopOS$") ;; *) exit 1 ;; esac
       cat "${apps}/PopOS.app/Contents/version" >> "${dir}/seen"; test ! -e "${dir}/quit"`
    );
    command("osascript", `touch "${dir}/quit"`);
    expect(install().status).toBe(0);
    expect(readFileSync(path.join(dir, "seen"), "utf-8")).toMatch(
      /^(?:old)+$/u
    );
    expect(readdirSync(apps)).toStrictEqual(["Plik.app"]);
  });

  it("is done even when the old app can't be taken away", () => {
    has("PopOS.app", "old");
    command(
      "rm",
      'case "$*" in *PopOS.app*) exit 1 ;; *) exec /bin/rm "$@" ;; esac'
    );
    const { status, stdout } = install();
    expect(status).toBe(0);
    expect(stdout).toContain("Installed in");
    expect(version("Plik.app")).toBe("new");
  });
});
