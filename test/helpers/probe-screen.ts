// PROBE ONLY, never to merge: a virtual display and Electron itself on GitHub's
// Linux, for the cases of the desktop app that the proof skips there.
import { execSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

export default async function setup(): Promise<void> {
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.POSTGRES_PROOF !== "1" ||
    process.env.POSTGRES_EMBEDDED === "1"
  ) {
    return;
  }
  const {
    ELECTRON_SKIP_BINARY_DOWNLOAD: _,
    NODE_OPTIONS: __,
    ...env
  } = process.env;
  const run = (command: string): void => {
    execSync(command, { env, stdio: "inherit" });
  };
  run(
    "sudo apt-get update -q && sudo apt-get install -y -q --no-install-recommends xvfb openbox"
  );
  run("sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0");
  run("node node_modules/electron/install.js");
  spawn("Xvfb", [":99", "-screen", "0", "1366x900x24"], {
    detached: true,
    stdio: "ignore",
  }).unref();
  while (!existsSync("/tmp/.X11-unix/X99")) {
    // oxlint-disable-next-line no-await-in-loop -- until it is up
    await setTimeout(100);
  }
  process.env.DISPLAY = ":99";
  spawn("openbox", [], { detached: true, stdio: "ignore" }).unref();
}
