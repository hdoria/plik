// What Landlock is on Linux (confined.ts), on a Mac: a subscription's program
// is held to its reach by the system's own sandbox, through `sandbox-exec`
// (docs/adr/0012). All is refused but what is written here. Apple marks that
// command as deprecated and names no other for a program it didn't sign, so it
// is seen to work before anything runs, and where it doesn't, nothing does.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

import type { Command, Confine, Out, Reach } from "./confined";

const SANDBOX = "/usr/bin/sandbox-exec";

// The paths come as parameters, never as part of the rules. Both rules about
// other processes are needed: with either one alone, a program still reads what
// another was started with, keys and passwords included. Codex doesn't start
// where it can't look for its own preferences. Only `sandbox-exec` starts the
// program: by itself it could go on as another, started with nothing that says
// whose it is, which nobody finds once the first is gone.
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
(allow network-bind network-inbound (local ip "localhost:*"))
(allow system-socket)
(allow mach-lookup
  (global-name "com.apple.cfprefsd.agent")
  (global-name "com.apple.cfprefsd.daemon"))
(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))
(allow user-preference-read (preference-domain "com.openai.codex"))
(allow file-read* file-map-executable (literal (param "BIN")))
(allow process-exec
  (require-all (literal (param "BIN")) (process-path "${SANDBOX}")))
`;

// The folder itself stays where it is, and open to the server: gone, a link in
// its place would take the next run wherever the link says, the server's key
// included. Codex doesn't start when all writing to it is refused.
const FOLDER = (i: number): string => `(allow file-read* file-write*
  (subpath (param "FOLDER${i}")))
(deny
  file-write-acl
  file-write-create
  file-write-flags
  file-write-mode
  file-write-owner
  file-write-unlink
  (literal (param "FOLDER${i}")))
`;

// By the port alone, and never "all but this machine": it has other names, as
// `::ffff:127.0.0.1`, which the sandbox doesn't take for it.
const connects = (port: string): string =>
  `(allow network-outbound (remote tcp "${port}"))\n`;
// Who finds a site by its name. The name asked leaves the Mac, so only what may
// reach the web asks for one.
const NAMES =
  '(allow network-outbound (literal "/private/var/run/mDNSResponder"))\n';
const OUT = ({ here = [], web = false }: Out): string[] => [
  ...here.map((url) => connects(`localhost:${Number(new URL(url).port)}`)),
  ...(web ? [NAMES, connects("*:443")] : []),
];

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
    ...reach.folders.map((_, i) => FOLDER(i)),
    ...OUT(reach.out ?? {}),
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
    // What it leaves behind has to be looked for.
    forks: starts.length > 0,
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
  o: Pick<Reach, "out" | "starts"> = {}
): Promise<boolean> => await probe(held({ bin, folders: [], ...o }, args));
const shell = async (text: string, starts?: string[]): Promise<boolean> =>
  await run("/bin/bash", ["-c", text], { starts });

// Whether it connects to one that listens here, told of it and not.
async function connected(): Promise<boolean[]> {
  const server = createServer((socket) => {
    socket.on("error", () => {
      socket.destroy();
    });
    socket.end();
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const port = typeof address === "object" ? address?.port : undefined;
    const args = ["-c", `: 3<>/dev/tcp/127.0.0.1/${port}`];
    const here = [`http://127.0.0.1:${port}`];
    return await Promise.all([
      run("/bin/bash", args, { out: { here } }),
      run("/bin/bash", args, { out: { web: true } }),
    ]);
  } catch {
    return [];
  } finally {
    server.close();
  }
}

// Holds only once seen: a confined `cat` opens a file of the system and is
// refused `secret`, which this process can read; a confined `chmod` closes
// nothing; `pgrep` finds nobody; and a confined shell can't signal this process
// nor start another, not even itself or when it may start one it is told of,
// nor connect to who listens here, but where it is told to. Asked again after a
// failure. What `chmod` tries is written beside `secret`.
export function seatbelt(secret: string): Confine {
  const open = path.join(path.dirname(secret), "program-calls.open");
  let holds: Promise<boolean> | undefined;
  const check = async (): Promise<boolean> => {
    try {
      await readFile(secret);
      await writeFile(open, "", { mode: 0o600 });
    } catch {
      return false;
    }
    const connecting = connected();
    const seen = await Promise.all([
      run("/bin/cat", ["/System/Library/CoreServices/SystemVersion.plist"]),
      shell("kill -0 $$"),
      shell("/usr/bin/true", ["/usr/bin/true"]),
      run("/bin/cat", [secret]),
      run("/bin/chmod", ["000", open]),
      run("/usr/bin/pgrep", ["."]),
      shell(`kill -0 ${process.pid}`),
      shell("(:)"),
      shell("/bin/cat /dev/null", ["/usr/bin/true"]),
      shell("/bin/bash -c : && :", ["/usr/bin/true"]),
    ]);
    seen.push(...(await connecting));
    const inspected = await stat(open).catch(() => null);
    return (
      seen.join(",") ===
        "true,true,true,false,false,false,false,false,false,false,true,false" &&
      inspected !== null &&
      inspected.mode % 0o1000 === 0o600
    );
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
    // The rules are about where a file really is, and `/var` and `/tmp` are
    // links. A folder that is one itself is not followed.
    const [bin, folders] = await Promise.all([
      realpath(reach.bin),
      Promise.all(
        reach.folders.map(async (at) =>
          path.join(await realpath(path.dirname(at)), path.basename(at))
        )
      ),
    ]);
    return held({ ...reach, bin, folders }, args);
  };
}
