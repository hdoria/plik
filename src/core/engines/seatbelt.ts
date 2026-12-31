// What Landlock is on Linux (confined.ts), on a Mac: a subscription's program
// is held to its reach by the system's own sandbox, through `sandbox-exec`
// (docs/adr/0012). All is refused but what is written here. Apple marks that
// command as deprecated and names no other for a program it didn't sign, so it
// is seen to work before anything runs, and where it doesn't, nothing does.
import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";

import type { Command, Confine, Reach } from "./confined";

const SANDBOX = "/usr/bin/sandbox-exec";

// The paths come as parameters, never as part of the rules. Both rules about
// other processes are needed: with either one alone, a program still reads what
// another was started with, keys and passwords included. Codex doesn't start
// where it can't look for its own preferences.
const RULES = `(version 1)
(deny default)
(deny process-info*)
(allow process-info* (target self))
(allow signal (target self))
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.proc"))
(allow file-read-metadata)
(allow file-read*
  (literal "/")
  (subpath "/System/Library")
  (subpath "/System/Volumes/Preboot/Cryptexes")
  (subpath "/usr/lib")
  (subpath "/usr/share")
  (subpath "/private/etc/ssl")
  (literal "/private/etc/hosts")
  (literal "/private/etc/localtime")
  (literal "/private/etc/resolv.conf")
  (subpath "/private/var/db/timezone"))
(allow file-map-executable (subpath "/System/Library") (subpath "/usr/lib"))
(allow file-read* file-write-data file-ioctl
  (literal "/dev/dtracehelper")
  (literal "/dev/null")
  (literal "/dev/random")
  (literal "/dev/urandom")
  (literal "/dev/zero"))
(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))
(allow network-bind network-inbound (local ip "localhost:*"))
(allow system-socket)
(allow mach-lookup
  (global-name "com.apple.cfprefsd.agent")
  (global-name "com.apple.cfprefsd.daemon"))
(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))
(allow user-preference-read (preference-domain "com.openai.codex"))
(allow process-exec file-read* file-map-executable (literal (param "BIN")))
`;

// What it starts is held as it is.
const STARTS = "(allow process-fork)\n";

function held(reach: Reach, args: readonly string[]): Command {
  const starts = reach.starts ?? [];
  const named = [
    ["BIN", reach.bin],
    ...reach.folders.map((folder, i) => [`FOLDER${i}`, folder]),
    ...starts.map((program, i) => [`STARTS${i}`, program]),
  ];
  const rules = [
    RULES,
    ...reach.folders.map(
      (_, i) =>
        `(allow file-read* file-write* (subpath (param "FOLDER${i}")))\n`
    ),
    ...(starts.length > 0 ? [STARTS] : []),
    ...starts.map(
      (_, i) => `(allow process-exec (literal (param "STARTS${i}")))\n`
    ),
  ];
  return {
    args: [
      "-n",
      "10",
      SANDBOX,
      ...named.flatMap(([name, value]) => ["-D", `${name}=${value}`]),
      "-p",
      rules.join(""),
      reach.bin,
      ...args,
    ],
    file: "/usr/bin/nice",
  };
}

const PROBE_MS = 5000;
const probe = async (command: Command): Promise<boolean> =>
  // oxlint-disable-next-line promise/avoid-new -- a process says it ended with an event
  await new Promise((resolve) => {
    const o = { env: { PATH: "/usr/bin:/bin" }, timeout: PROBE_MS };
    execFile(command.file, command.args, o, (error) => {
      resolve(error === null);
    });
  });

const run = async (
  bin: string,
  args: string[],
  starts: string[] = []
): Promise<boolean> => await probe(held({ bin, folders: [], starts }, args));
const shell = async (text: string, starts?: string[]): Promise<boolean> =>
  await run("/bin/bash", ["-c", text], starts);

// Holds only once seen: a confined `cat` opens a file of the system and is
// refused `secret`, which this process can read; `pgrep` finds nobody; and a
// confined shell can't signal this process nor start another, not even when it
// may start one it is told of. Asked again after a failure.
export function seatbelt(secret: string): Confine {
  let holds: Promise<boolean> | undefined;
  const check = async (): Promise<boolean> => {
    try {
      await readFile(secret);
    } catch {
      return false;
    }
    const seen = await Promise.all([
      run("/bin/cat", ["/System/Library/CoreServices/SystemVersion.plist"]),
      shell("kill -0 $$"),
      shell("/usr/bin/true", ["/usr/bin/true"]),
      run("/bin/cat", [secret]),
      run("/usr/bin/pgrep", ["."]),
      shell(`kill -0 ${process.pid}`),
      shell("(:)"),
      shell("/bin/cat /dev/null", ["/usr/bin/true"]),
    ]);
    return seen.join(",") === "true,true,true,false,false,false,false,false";
  };
  return async (reach, args) => {
    if (process.platform !== "darwin") {
      return null;
    }
    holds ??= check();
    if (!(await holds)) {
      holds = undefined;
      return null;
    }
    // The rules are about where a file really is, and `/var` and `/tmp` are links.
    const [bin, folders] = await Promise.all([
      realpath(reach.bin),
      Promise.all(reach.folders.map(async (at) => await realpath(at))),
    ]);
    return held({ ...reach, bin, folders }, args);
  };
}
