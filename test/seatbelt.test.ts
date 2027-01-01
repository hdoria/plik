// What a subscription's program can reach on a Mac (docs/adr/0012), with the
// system's own commands in its place, each trying one door. Every door is tried
// from outside first: one that is shut for everybody would prove nothing. With
// the published programs: test/official-programs-mac.test.ts.
import { execFile, execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as files from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Out } from "../src/core/engines/confined";
import { seatbelt } from "../src/core/engines/seatbelt";
import { listen } from "./helpers/fake-claude";

vi.mock(import("node:fs/promises"), { spy: true });
vi.setConfig({ testTimeout: 30_000 });

const mac = process.platform === "darwin";
const PERL = "/usr/bin/perl5.34";
// Asks the system what a process was started with, as `ps -E` does.
const STARTED_WITH = String.raw`my $n = 1 << 20; my $said = "\0" x $n;
my $which = pack("iii", 1, 49, $ARGV[0]); my $size = pack("Q", $n);
exit(1) if syscall(202, $which, 3, $said, $size, 0, 0) != 0;
print $said =~ /SENTINEL/ ? "read" : "nothing";`;

let dir = "";
let secret = "";
let own = "";
let home = "";
let other: ChildProcess | undefined;

interface Went {
  ok: boolean;
  out: string;
}

const went = async (file: string, args: readonly string[]): Promise<Went> =>
  // oxlint-disable-next-line promise/avoid-new -- a process says it ended with an event
  await new Promise((resolve) => {
    const o = {
      cwd: home,
      env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin" },
      timeout: 10_000,
    };
    execFile(file, [...args], o, (error, out) => {
      resolve({ ok: error === null, out });
    });
  });

async function heldTo(
  bin: string,
  args: readonly string[],
  starts?: readonly string[],
  out?: Out
): Promise<Went> {
  const command = await seatbelt(secret)(
    { bin, folders: [own, home], out, starts },
    args
  );
  if (command === null) {
    throw new Error("it can't be held here");
  }
  return await went(command.file, command.args);
}

// Whether it goes through from outside, and held.
async function tried(
  bin: string,
  ...args: readonly string[]
): Promise<{ held: boolean; outside: boolean }> {
  const outside = await went(bin, args);
  const held = await heldTo(bin, args);
  return { held: held.ok, outside: outside.ok };
}
const SHUT = { held: false, outside: true };
const OPEN = { held: true, outside: true };
const sh = async (text: string): ReturnType<typeof tried> =>
  await tried("/bin/bash", "-c", text);

const curl = async (url: string, out?: Out): Promise<string> => {
  const args = ["-s", "--max-time", "5", url];
  const said = await heldTo("/usr/bin/curl", args, undefined, out);
  return said.out;
};
// Where the system answers for names.
const ASKS_NAMES = `use IO::Socket::UNIX;
exit(IO::Socket::UNIX->new("/var/run/mDNSResponder") ? 0 : 1)`;
const LISTENS = `use IO::Socket::INET;
exit(IO::Socket::INET->new(Listen => 1, LocalAddr => "127.0.0.1") ? 0 : 1)`;
// By a shell that may start `env`.
const given = async (text: string): Promise<boolean> => {
  const { ok } = await heldTo("/bin/bash", ["-c", text], ["/usr/bin/env"]);
  return ok;
};
const security = (...args: string[]): void => {
  execFileSync("/usr/bin/security", args, { stdio: "ignore" });
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "popos-seatbelt-"));
  secret = path.join(dir, "server.key");
  // A folder's name is no part of the rules, whatever it says. Windows takes no
  // such name.
  own = path.join(dir, mac ? 'own")) (allow default) ((x "' : "own");
  home = path.join(dir, "home");
  mkdirSync(own);
  mkdirSync(home);
  writeFileSync(secret, "THE-KEY", { mode: 0o600 });
  writeFileSync(path.join(own, "mine"), "mine");
});
afterEach(async () => {
  other?.kill("SIGKILL");
  other = undefined;
  await files.rm(dir, { force: true, recursive: true });
});

describe.runIf(mac)("held on a Mac, a program", () => {
  it("reads the system's files and those of its two folders", async () => {
    await expect(
      Promise.all([
        tried("/bin/cat", "/System/Library/CoreServices/SystemVersion.plist"),
        tried("/bin/cat", path.join(own, "mine")),
        tried("/bin/ls", own),
      ])
    ).resolves.toStrictEqual([OPEN, OPEN, OPEN]);
  });

  it("writes in its two folders", async () => {
    await expect(sh('echo kept > "$PWD/new"')).resolves.toStrictEqual(OPEN);
    expect(readFileSync(path.join(home, "new"), "utf-8")).toBe("kept\n");
  });

  it("reads, lists and writes nothing beside them", async () => {
    await expect(
      Promise.all([
        tried("/bin/cat", secret),
        tried("/bin/ls", dir),
        tried("/bin/ls", process.env.HOME ?? "/Users"),
        tried("/bin/cat", "/etc/passwd"),
        sh(`echo x >> '${secret}'`),
        sh(`echo x > '${path.join(dir, "left")}'`),
      ])
    ).resolves.toStrictEqual([SHUT, SHUT, SHUT, SHUT, SHUT, SHUT]);
  });

  it("reaches the server's key by no link", async () => {
    const link = path.join(home, "link");
    symlinkSync(secret, link);
    await expect(tried("/bin/cat", link)).resolves.toStrictEqual(SHUT);
    await expect(
      tried("/bin/ln", "-f", secret, path.join(home, "hard"))
    ).resolves.toStrictEqual(SHUT);
  });

  it("can't put a link where its folder was, for the next one to follow", async () => {
    const swaps = `/bin/rm -rf '${home}' && /bin/ln -s '${dir}' '${home}'`;
    const held = async (code: string): Promise<boolean> => {
      const { ok } = await heldTo(PERL, ["-e", code, own, dir]);
      return ok;
    };
    rmSync(path.join(own, "mine"));
    await expect(
      Promise.all([
        held("exit(rmdir($ARGV[0]) ? 0 : 1)"),
        held('exit(rename($ARGV[0], "$ENV{PWD}/moved") ? 0 : 1)'),
        held("exit(chmod(0, $ARGV[0]) ? 0 : 1)"),
      ])
    ).resolves.toStrictEqual([false, false, false]);
    // One that is there all the same is not followed.
    const outside = await went("/bin/bash", ["-c", swaps]);
    expect(outside.ok).toBeTruthy();
    const command = await seatbelt(secret)(
      { bin: "/bin/cat", folders: [own, home] },
      [secret]
    );
    const after = execFileSync(
      "/bin/bash",
      [
        "-c",
        '"$@" 2>/dev/null || echo refused',
        "sh",
        command?.file ?? "",
        ...(command?.args ?? []),
      ],
      { cwd: dir, encoding: "utf-8" }
    );
    expect(after).toBe("refused\n");
  });

  it("closes no file of the server's", async () => {
    const close = ["000", secret];
    const held = await heldTo("/bin/chmod", close);
    expect(held.ok).toBeFalsy();
    expect(readFileSync(secret, "utf-8")).toBe("THE-KEY");
    const outside = await went("/bin/chmod", close);
    expect(outside.ok).toBeTruthy();
  });

  it("doesn't learn what another process was started with, nor finds one", async () => {
    // The system keeps to itself what its own commands were started with.
    other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      env: { KEY: "SENTINEL" },
      stdio: "ignore",
    });
    const pid = String(other.pid);
    const asked = ["-e", STARTED_WITH, pid];
    await vi.waitFor(async () => {
      await expect(went(PERL, asked)).resolves.toStrictEqual({
        ok: true,
        out: "read",
      });
    });
    await expect(heldTo(PERL, asked)).resolves.toStrictEqual({
      ok: false,
      out: "",
    });
    await expect(tried("/usr/bin/pgrep", ".")).resolves.toStrictEqual(SHUT);
  });

  it("signals nobody but itself", async () => {
    await expect(
      Promise.all([sh("kill -0 $$"), sh(`kill -0 ${process.pid}`)])
    ).resolves.toStrictEqual([OPEN, SHUT]);
  });

  it("starts no other program, and only the one it was given when it was", async () => {
    await expect(
      Promise.all([sh("(:)"), sh("exec /usr/bin/true")])
    ).resolves.toStrictEqual([SHUT, SHUT]);
    await expect(
      Promise.all([
        given("/usr/bin/env; :"),
        given("/bin/ls / && :"),
        // Held as the one that started it.
        given("/usr/bin/env /bin/ls / && :"),
        given(`/usr/bin/env < '${secret}' && :`),
        // Nor itself, which would be another.
        given("/bin/bash -c : && :"),
        given("exec /bin/bash -c :"),
      ])
    ).resolves.toStrictEqual([true, false, false, false, false, false]);
  });

  it("opens nothing in a keychain, though it may ask for one", async () => {
    const chain = path.join(home, "test.keychain-db");
    security("create-keychain", "-p", "fixture", chain);
    try {
      security(
        "add-generic-password",
        "-A",
        "-a",
        "a",
        "-s",
        "s",
        "-w",
        "w",
        chain
      );
      const find = ["find-generic-password", "-s", "s", chain];
      await expect(tried("/usr/bin/security", ...find)).resolves.toStrictEqual(
        SHUT
      );
      const claude = await heldTo(
        "/bin/bash",
        [
          "-c",
          `/usr/bin/security ${find.slice(0, 3).join(" ")} "$PWD/test.keychain-db" && :`,
        ],
        ["/usr/bin/security"]
      );
      expect(claude.ok).toBeFalsy();
    } finally {
      security("delete-keychain", chain);
    }
  });

  it("reaches no program that listens in a file, nor another's preferences", async () => {
    // Where Docker and the keys of SSH are.
    const at = path.join(home, "s");
    const server = createServer((_req, res) => {
      res.end("tools");
    });
    server.listen(at);
    await once(server, "listening");
    await expect(
      tried("/usr/bin/curl", "-s", "--unix-socket", at, "http://localhost")
    ).resolves.toStrictEqual(SHUT);
    server.close();
    await expect(
      tried("/usr/bin/defaults", "read", "-g")
    ).resolves.toStrictEqual(SHUT);
  });

  it("reaches where it is told on this machine, and nothing else that listens there", async () => {
    // One on every address, as a database may be. The other is the server's.
    const all = createServer((_req, res) => {
      res.end("a database");
    });
    all.listen(0, "::");
    await once(all, "listening");
    const at = all.address();
    const port = typeof at === "object" ? at?.port : undefined;
    const tools = createServer((_req, res) => {
      res.end("tools");
    });
    const here = [await listen(tools)];
    const names = [
      "127.0.0.1",
      "0.0.0.0",
      "localhost",
      "[::1]",
      // The same machine, by a name the sandbox takes for another's.
      "[::ffff:127.0.0.1]",
      ...Object.values(networkInterfaces())
        .flatMap((of) => of ?? [])
        .filter((of) => of.family === "IPv4" && !of.internal)
        .map((of) => of.address),
    ].map((name) => `http://${name}:${port}`);
    try {
      const outside = await Promise.all(
        names.map(async (url) => await went("/usr/bin/curl", ["-s", url]))
      );
      expect(new Set(outside.map(({ out }) => out))).toStrictEqual(
        new Set(["a database"])
      );
      const held = await Promise.all(
        names.map(async (url) => await curl(url, { here, web: true }))
      );
      expect(new Set(held)).toStrictEqual(new Set([""]));
      const [url = ""] = here;
      await expect(
        Promise.all([curl(url, { here }), curl(url, { web: true }), curl(url)])
      ).resolves.toStrictEqual(["tools", "", ""]);
    } finally {
      all.close();
      tools.close();
    }
  });

  it("asks for a site by its name only when it may reach the web", async () => {
    const asks = async (out?: Out): Promise<boolean> => {
      const { ok } = await heldTo(PERL, ["-e", ASKS_NAMES], undefined, out);
      return ok;
    };
    await expect(went(PERL, ["-e", ASKS_NAMES])).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      Promise.all([
        asks({ web: true }),
        asks({ here: ["http://127.0.0.1:1"] }),
        asks({}),
        asks(),
      ])
    ).resolves.toStrictEqual([true, false, false, false]);
  });

  it("may be heard on this machine", async () => {
    // Where Claude Code waits for who signs in.
    await expect(tried(PERL, "-e", LISTENS)).resolves.toStrictEqual(OPEN);
  });
});

describe("where a program can't be held", () => {
  it.runIf(mac)("nothing runs, and it is looked at again", async () => {
    const reach = { bin: "/bin/ls", folders: [] };
    // Anyone reads a file of the system: nothing shows that a secret is kept.
    const open = seatbelt("/System/Library/CoreServices/SystemVersion.plist");
    await expect(open(reach, [])).resolves.toBeNull();
    const late = path.join(dir, "late.key");
    const confine = seatbelt(late);
    await expect(confine(reach, [])).resolves.toBeNull();
    writeFileSync(late, "THE-KEY");
    await expect(confine(reach, [])).resolves.not.toBeNull();
  });

  it.runIf(mac)(
    "looks again if the probe file could not be inspected",
    async () => {
      vi.mocked(files.stat).mockRejectedValueOnce(new Error("stat failed"));
      const reach = { bin: "/bin/ls", folders: [] };
      const confine = seatbelt(secret);
      await expect(confine(reach, [])).resolves.toBeNull();
      await expect(confine(reach, [])).resolves.not.toBeNull();
    }
  );

  it.runIf(!mac)("nothing runs on another system", async () => {
    await expect(
      seatbelt(secret)({ bin: "/bin/ls", folders: [] }, [])
    ).resolves.toBeNull();
  });
});
