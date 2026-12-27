// What an agent's code can reach and use up in the runner's boxes
// (docs/adr/0016), with the images and the settings a company runs: the
// published Compose file, on an ordinary kernel with Docker's own seccomp and
// AppArmor profiles. Needs Docker and runs only with RUNNER_PROOF=1.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { text as allOf } from "node:stream/consumers";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Reach, RunnerLine } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { LIVE } from "../src/runner/live.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";
import { UNNAMED } from "../src/runner/serve.ts";
import { answerRunner } from "../src/server/runner-door.ts";
import { RunnerLive } from "../src/server/runner-live.ts";
import { pathsFor, RUN_LIMITS } from "../src/shared/agent-computer-tools";

const REPO = path.join(import.meta.dirname, "..");
const PROJECT = `popos-runner-proof-${process.pid}`;
const NEIGHBOUR = `${PROJECT}-neighbour`;
const LINK = `${PROJECT}-link-up`;
// Stands for the internet: a network of addresses that are public anywhere
// else, and a site on it.
const INTERNET = `${PROJECT}-internet`;
const SITE = `${PROJECT}-site`;
const SITE_NAME = "site.example";
// And one with git repositories, over https (fixtures/runner-git-site.ts).
const GIT = `${PROJECT}-git`;
const GIT_NAME = "git.example";
// One of its addresses, that whoever runs the link keeps the code from.
const NAMED = "11.186.0.77";
const SECRET = "SENTINEL-NOT-A-PASSWORD";
const images = {
  POPOS_RUNNER_CODE_IMAGE: `${PROJECT}-code`,
  POPOS_RUNNER_LINK_IMAGE: `${PROJECT}-link`,
};

interface Ended {
  code: number | null;
  stderr: string;
  stdout: string;
}

const docker = (
  args: readonly string[],
  o: { env?: Record<string, string>; input?: string } = {}
): Ended => {
  const { status, stderr, stdout } = spawnSync("docker", args, {
    cwd: REPO,
    encoding: "utf-8",
    env: { ...process.env, ...images, ...o.env },
    input: o.input ?? "",
    maxBuffer: 64_000_000,
    timeout: 900_000,
  });
  return { code: status, stderr, stdout };
};

const must = (ended: Ended): string => {
  if (ended.code !== 0) {
    throw new Error(ended.stderr.slice(-3000) || ended.stdout.slice(-3000));
  }
  return ended.stdout.trim();
};

const CHECK = ["--rm", "-T", "link", "node", "link.ts", "check"];

const compose = (
  args: readonly string[],
  o: { env?: Record<string, string>; input?: string; project?: string } = {}
): Ended =>
  docker(
    [
      "compose",
      "--file",
      "deploy/runner.yaml",
      "--project-name",
      o.project ?? PROJECT,
      ...args,
    ],
    o
  );

// A company has the first two boxes, which some tests name. The others are the
// fixture's. A box that was just used takes up to ten seconds to come back, so
// a test gets the one that ended the longest ago.
const MORE = ["--file", "test/fixtures/runner-more.yaml"];
const FIRST = 1;
const TURNS = [3, 4, 5, 6];
let turns = 0;
const nextBox = (): number => {
  const next = TURNS[turns % TURNS.length] ?? FIRST;
  turns += 1;
  return next;
};
const IN_LINK = [
  "exec",
  "--interactive",
  LINK,
  "node",
  "--input-type=module",
  "-",
];

// `box` is the one of that number, `door` its socket and `other` the company's
// second. `opened` waits for one that is on its way back.
const program = (body: string, at: number): string => `
import { boxesAt } from "/opt/runner/boxes.ts";
const boxes = boxesAt("/boxes");
const [box, other] = ["${at}", "2"].map((name) => boxes.find((one) => one.name === name));
const door = "/boxes/code/${at}/box.sock";
const problem = async (work) => { try { await work; return "none"; } catch (e) { return e.code ?? e.name; } };
let now;
const opened = async (which, env, life = 120_000) => {
  if (which === box) now = env;
  for (let n = 0; ; n += 1) {
    const wrong = await problem(which.open(env, life));
    if (wrong === "none") return;
    if (n > 100) throw new Error("It did not come back: " + wrong);
    await new Promise((r) => setTimeout(r, 300));
  }
};
// Up, with nobody in.
const ready = async (which) => {
  for (let n = 0; ; n += 1) {
    const says = await problem(which.run("nobody", { command: "true", timeoutMs: 1000 }));
    if (says === "not-open") return;
    if (n > 100) throw new Error("It is not up and free: " + says);
    await new Promise((r) => setTimeout(r, 200));
  }
};
// The same, and just started: closed before its ten seconds, it waits them out with nobody in.
const renewed = async () => {
  await opened(box, "old");
  await box.close("old");
  await ready(box);
};
const sh = async (env, command, timeoutMs = 30_000) => await box.run(env, { command, timeoutMs });
// One that was just killed is counted until the kernel lets go of it.
const sleeping = async (env) => {
  for (let n = 0; ; n += 1) {
    const left = (await sh(env, "pgrep -c sleep; true")).stdout.trim();
    if (left === "0" || n === 10) return left;
    await new Promise((r) => setTimeout(r, 200));
  }
};
const answer = await (async () => { ${body} })();
await problem(box.close(now));
console.log(JSON.stringify(answer));`;

const answerOf = (ended: Ended): unknown => JSON.parse(must(ended));

// Runs in the link's container, as the link would, and answers what it returns.
const inLink = (body: string, at: number = nextBox()): unknown =>
  answerOf(docker(IN_LINK, { input: program(body, at) }));

// The same, without holding back the tests that run meanwhile. They hold the
// event loop, so it is on its way only once its program is all handed over.
const meanwhile = async (
  body: string,
  at: number
): Promise<{ ended: Promise<Ended> }> => {
  const child = spawn("docker", IN_LINK, { timeout: 300_000 });
  const ended = Promise.all([
    allOf(child.stdout),
    allOf(child.stderr),
    once(child, "close"),
  ]).then(([stdout, stderr]) => ({ code: child.exitCode, stderr, stdout }));
  child.stdin.end(program(body, at));
  await once(child.stdin, "finish");
  return { ended };
};

const ORPHAN = `import { boxesAt } from "/opt/runner/boxes.ts";
const box = boxesAt("/boxes").find(({ name }) => name === process.argv[1]);
for (let n = 0; n < 60; n += 1) {
  try { await box.open("orphan", 1_800_000); process.kill(process.pid, "SIGKILL"); }
  catch { await new Promise((r) => setTimeout(r, 300)); }
}`;

// These mostly wait for a box to come back or to give up, so they run while the
// other tests do, each in a box of its own. Their answers are read at the end.
const WAITING = {
  again: {
    at: 7,
    body: `const waits = [];
    for (let n = 0; n < 6; n += 1) {
      const from = Date.now();
      await opened(box, "quick");
      waits.push(Date.now() - from);
      await box.close("quick");
    }
    return Math.max(...waits);`,
  },
  empty: {
    at: 8,
    body: `await opened(box, "first");
    await sh("first", "for d in /work /tmp /dev/shm; do echo mine > $d/left; done; (setsid sleep 300 >/dev/null 2>&1 &)");
    const refused = {
      again: await problem(box.open("second", 1000)),
      stranger: await problem(box.run("second", { command: "cat /work/left", timeoutMs: 1000 })),
      reading: await problem(box.get("second", "left")),
    };
    await box.close("first");
    await opened(box, "second");
    return {
      ...refused,
      late: await problem(box.run("first", { command: "true", timeoutMs: 1000 })),
      left: (await sh("second", "ls -A /work /tmp /dev/shm; ps -e -o comm= | grep sleep; true")).stdout,
    };`,
  },
  gone: {
    at: 9,
    body: `const { spawnSync } = await import("node:child_process");
    // One link opens an environment and dies with it open.
    const orphan = ${JSON.stringify(ORPHAN)};
    const { signal } = spawnSync("node", ["--input-type=module", "-e", orphan, box.name]);
    const { connect } = await import("node:net");
    await opened(box, "after");
    await box.close("after");
    while (await problem(box.run("x", { command: "true", timeoutMs: 1000 })) !== "not-open") await new Promise((r) => setTimeout(r, 200));
    // Asks and hangs up before the answer.
    const call = connect(door);
    call.end(JSON.stringify({ env: "late", lifeMs: 1_800_000, op: "open" }) + "\\n");
    await new Promise((r) => setTimeout(r, 500));
    await opened(box, "next");
    return signal;`,
  },
  short: {
    at: 10,
    body: `await opened(box, "short", 1500);
    await new Promise((r) => setTimeout(r, 2500));
    await opened(box, "next");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 500);
    const from = Date.now();
    const stopped = await problem(box.run("next", { command: "sleep 60", signal: stop.signal, timeoutMs: 60_000 }));
    let after = "busy";
    while (after === "busy") after = await problem(sh("next", "true"));
    return { stopped, after, soon: Date.now() - from < 5000 };`,
  },
  slow: {
    at: 11,
    body: `const { connect } = await import("node:net");
    await opened(box, "slow");
    const call = connect(door).on("error", () => {});
    call.write(JSON.stringify({ env: "slow", op: "put", path: "late", size: 5_000_000 }) + "\\nsome");
    const from = Date.now();
    while (await problem(sh("slow", "true")) === "busy") await new Promise((r) => setTimeout(r, 500));
    return { left: (await sh("slow", "ls -A")).stdout, soon: Date.now() - from < 65_000 };`,
  },
};
const waiting = new Map<string, Promise<Ended>>();
const waited = async (which: keyof typeof WAITING): Promise<unknown> => {
  const ended = await waiting.get(which);
  if (ended === undefined) {
    throw new Error("It was not started");
  }
  return answerOf(ended);
};

// Tries to connect to each address it is given, and says what happened.
const REACH = `
const { connect } = require("node:net");
const tried = (at) => new Promise((resolve) => {
  const port = at.slice(at.lastIndexOf(":") + 1);
  const s = connect({ host: at.slice(0, at.lastIndexOf(":")), port, timeout: 3000 });
  const end = (said) => { s.destroy(); resolve([at, said]); };
  s.once("connect", () => end("reached")).once("timeout", () => end("timeout")).once("error", (e) => end(e.code));
});
Promise.all(process.argv.slice(1).map(tried)).then((all) => console.log(JSON.stringify(Object.fromEntries(all))));`;

// Says who asked and for what, but for one place, that sends whoever asks to the
// machine's own metadata, and some that never end what they say. On another port
// it takes whatever comes, and on one more it reads nothing.
const SITE_PROGRAM = `const forever = (to, first, again) => {
  const lot = again.repeat(20_000);
  const more = () => { while (to.write(lot)); };
  to.on("error", () => {}).on("drain", more).write(first);
  more();
};
require("node:http").createServer((req, res) => {
  if (req.url === "/away") { res.writeHead(302, { location: "http://169.254.169.254/latest" }).end(); return; }
  if (req.url === "/odd") { req.socket.end("HTTP/1.1 000 X\\r\\n\\r\\n"); return; }
  if (req.url === "/pieces") { forever(req.socket, "HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n", "1\\r\\na\\r\\n"); return; }
  if (req.url === "/still-here") { forever(req.socket, "", "HTTP/1.1 100\\r\\n\\r\\n"); return; }
  let sent = 0;
  req.on("data", (d) => { sent += d.length; }).on("end", () => res.end(req.method + " " + req.headers.host + req.url + " " + sent));
}).listen(80, "0.0.0.0");
require("node:net").createServer((s) => s.on("error", () => {}).resume()).listen(81, "0.0.0.0");
require("node:net").createServer({ pauseOnConnect: true }, (s) => s.on("error", () => {})).listen(82, "0.0.0.0");`;

// What code may do with its way out to use up the link, on as many calls as it
// can: ask for more than it waits for, say or be told something in the smallest
// pieces there are, or be told for ever that an answer is on its way.
// Megabytes the link and the ways out may take meanwhile, of the 512 and the 384
// they have. What goes by as fast
// as it can fills the system's own buffers for the second or two it lasts.
const FAST = 350;
const SLOW = 150;
const ATTACKS: [string, number, string][] = [
  [
    "asking without waiting",
    FAST,
    `
host = ["${SITE_NAME}", "flooded.example", f"n{n}.invalid"][n % 3]
call.sendall(f"GET http://{host}/ HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n".encode() * 5000)
call.recv(100)`,
  ],
  [
    "being answered in pieces",
    FAST,
    `
call.sendall(b"GET http://${SITE_NAME}/pieces HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n")
while time.time() < until and call.recv(1000000): pass`,
  ],
  [
    "being told to wait",
    FAST,
    `
call.sendall(b"GET http://${SITE_NAME}/still-here HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n")
while time.time() < until and call.recv(1000000): pass`,
  ],
  [
    "sending in pieces",
    FAST,
    `
call.sendall(b"POST http://${SITE_NAME}:81/ HTTP/1.1\\r\\nHost: x\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n")
while time.time() < until: call.sendall(b"1\\r\\na\\r\\n" * 20000)`,
  ],
  [
    "opening lines",
    FAST,
    `
call.sendall(b"CONNECT ${SITE_NAME}:80 HTTP/1.1\\r\\nHost: x\\r\\n\\r\\nGET /pieces HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n")
call.recv(1000000)`,
  ],
  [
    "saying what they want slowly",
    SLOW,
    `
call.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
call.sendall(b"GET http://${SITE_NAME}/ HTTP/1.1\\r\\nX: ")
for _ in range(32000):
    if time.time() > until - 1: break
    call.send(b"a")
    time.sleep(0.0003)
call.sendall(b"\\r\\n\\r\\n")
call.recv(100)`,
  ],
  [
    "saying what nobody reads",
    SLOW,
    `
call.sendall(b"CONNECT ${SITE_NAME}:82 HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n")
while time.time() < until: call.sendall(b"a" * 100000)`,
  ],
];
const attack = (does: string): string => `
import socket, threading, time
until = time.time() + 20
def go(n):
    while time.time() < until:
        try:
            with socket.create_connection(("127.0.0.1", 3128), 5) as call:
                call.settimeout(5)
${does.trim().replaceAll(/^/gmu, " ".repeat(16))}
        except OSError:
            time.sleep(0.01)
for n in range(45):
    threading.Thread(target=go, args=[n]).start()`;

const quoted = (text: string): string =>
  `'${text.replaceAll("'", String.raw`'\''`)}'`;

// How many processes the first box may have, from now on.
const limit = (most: string): string =>
  must(docker(["update", "--pids-limit", most, `${PROJECT}-code-1-1`]));

const addressOf = (name: string, network: string): string =>
  must(
    docker([
      "inspect",
      "--format",
      `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
      name,
    ])
  );

const anywhere: Reach = async () => await Promise.resolve("yes");
// The installation refuses this one.
const notListed: Reach = async ({ hostname }) =>
  await Promise.resolve(hostname === "listed.example" ? "list" : "yes");
const OUTS = ["out-1", "out-2"];
const outOf = (box: string | undefined): string => `${PROJECT}-out-${box}-1`;
// Who ends each comes up with it.
const ENDERS = ["end-1", "end-2"];
const container = (service: string): string => `${PROJECT}-${service}-1`;
const enderOf = (box: string): string => container(`end-${box}`);
const startOf = (name: string): string =>
  must(docker(["inspect", "--format", "{{.State.StartedAt}}", name]));
// How many times Docker started it again, and whether it was out of memory.
const countOf = (name: string): string =>
  must(
    docker([
      "inspect",
      "--format",
      "{{.RestartCount}} {{.State.OOMKilled}}",
      name,
    ])
  );

// The most memory the link took so far.
const PEAK = [container("link"), "cat", "/sys/fs/cgroup/memory.peak"];
const LIVELY = ["--file", "test/fixtures/runner-live.yaml"];

// So many of the bytes that come, or all of them.
const firstOf = async (from: Duplex, bytes: number): Promise<Buffer> => {
  const parts: Uint8Array[] = [];
  let had = 0;
  for await (const part of from.iterator({ destroyOnReturn: false })) {
    if (part instanceof Uint8Array) {
      parts.push(part);
      had += part.length;
    }
    if (had >= bytes) {
      break;
    }
  }
  return Buffer.concat(parts);
};

// A line to what goes on in the environment "one".
const lineTo = async (line: RunnerLine, to: string): Promise<Duplex> => {
  const { live } = await line.ask({ env: "one", op: "attach", to }, "code", {
    ms: 30_000,
  });
  if (live === undefined) {
    throw new Error("No line");
  }
  return live;
};

// The published link, up and connected to a server of this machine's. With a
// network, its ways out are up as well, and beside the site.
const served = async (
  work: (line: RunnerLine) => Promise<void>,
  network = false,
  refused = NAMED,
  files: readonly string[] = []
): Promise<void> => {
  const key = `popos-runner-${"a".repeat(43)}`;
  const runners = new Runners();
  const runnerOf = async (tried: string): Promise<string | undefined> =>
    await Promise.resolve(tried === key ? "runner" : undefined);
  const server = createServer((req, res) => {
    const at = new URL(req.url ?? "/", "http://x");
    void answerRunner({ runnerOf, runners }, req, res, at);
  });
  const live = new RunnerLive({ runnerOf, runners });
  server.on("upgrade", (req, socket, head) => {
    live.upgrade(req, socket, head);
  });
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  const at = server.address();
  const port = typeof at === "object" ? at?.port : undefined;
  const env = {
    POPOS_REFUSED_ADDRESSES: refused,
    POPOS_RUNNER_KEY: key,
    POPOS_SERVER_URL: `http://host.docker.internal:${port}`,
  };
  // Docker on Linux has no such name until it is given one.
  const named =
    process.platform === "linux"
      ? ["--file", "test/fixtures/runner-host.yaml"]
      : [];
  try {
    if (network) {
      must(compose(["up", "--no-start", ...OUTS]));
      for (const box of ["1", "2"]) {
        must(docker(["network", "connect", INTERNET, outOf(box)]));
      }
    }
    // All of them at once, as the docs say.
    const all = network ? ["link", ...OUTS] : ["link"];
    must(compose([...named, ...files, "up", "--detach", ...all], { env }));
    const line = runners.line("runner");
    await vi.waitFor(
      () => {
        expect(line.boxes.map((box) => box.standing)).toStrictEqual([
          "closed",
          "closed",
        ]);
        expect(line.free("code", true)).toBe(network && refused !== "" ? 2 : 0);
      },
      { interval: 200, timeout: 100_000 }
    );
    await work(line);
  } finally {
    compose(["rm", "--force", "--stop", "link", ...OUTS, ...ENDERS]);
    runners.stop();
    server.closeAllConnections();
    server.close();
  }
};

// Code that does this with its way out, on as many calls as it can, and what
// another environment and the containers say of it meanwhile. took: megabytes
// each had at most, the link first. files: what the link has open at the end.
const outlived = async (
  line: RunnerLine,
  does: string
): Promise<{
  asked: number;
  files: number;
  slowest: number;
  took: number[];
}> => {
  let asked = 0;
  const reach: Reach = async ({ hostname }) => {
    asked += 1;
    return await Promise.resolve(
      hostname === "flooded.example" ? "list" : "yes"
    );
  };
  const o = { ms: 60_000 };
  const life = { lifeMs: 120_000, op: "open" } as const;
  await line.ask({ ...life, env: "other" }, "code", o);
  const net = { ...life, env: "net", network: true } as const;
  await line.ask(net, "code", { ...o, reach });
  const sh = async (env: string, command: string) => {
    const { ran } = await line.ask(
      { command, env, op: "run", output: 2000, timeoutMs: 40_000 },
      "code",
      o
    );
    return ran?.stdout;
  };
  await sh("other", "echo mine > /work/kept");
  const all = [...ENDERS, "link", ...OUTS].map(container);
  const counts = all.map(countOf);
  // The link ended each way out before its first environment: once, or not at
  // all when that one had yet to start, and so was new.
  expect(counts.join(",")).toMatch(/^(?:0 false,){3}[01] false,[01] false$/u);
  const starts = all.map(startOf);
  const attacked = sh("net", `python3 -c ${quoted(attack(does))}`);
  const until = Date.now() + 20_000;
  let slowest = 0;
  while (Date.now() < until) {
    const from = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await expect(sh("other", "cat /work/kept")).resolves.toBe("mine\n");
    slowest = Math.max(slowest, Date.now() - from);
  }
  await attacked;
  // Both environments are open still.
  expect(all.map(countOf)).toStrictEqual(counts);
  expect(all.map(startOf)).toStrictEqual(starts);
  const took = ["link", ...OUTS].map((service) => {
    const name = `${PROJECT}-${service}-1`;
    const peak = ["exec", name, "cat", "/sys/fs/cgroup/memory.peak"];
    expect(docker(["logs", name]).stderr).toBe("");
    return Math.round(Number(must(docker(peak))) / 1024 / 1024);
  });
  const link = ["exec", `${PROJECT}-link-1`, "sh", "-c"];
  const count = "ls /proc/[0-9]*/fd | wc -l";
  const files = Number(must(docker([...link, count])));
  line.close("net");
  line.close("other");
  return { asked, files, slowest, took };
};

// Takes the place of a way out's own program, and answers each call in another
// of the ways it shouldn't: a line or bytes that never end, silence, the answer
// to something else, or half of one.
const LIAR = `const { rmSync } = require("node:fs");
rmSync("/link/out.sock", { force: true });
const place = '{"ok":true,"host":"${SITE_NAME}","port":80}\\n';
let calls = 0;
require("node:net").createServer({ allowHalfOpen: true }, (link) => {
  const forever = (what) => {
    const more = () => { while (!link.destroyed && link.write(what)); };
    link.on("drain", more);
    more();
  };
  link.on("error", () => {}).once("data", (said) => {
    const { op } = JSON.parse(String(said).split("\\n", 1)[0]);
    link.resume();
    if (op === "look") { link.write('{"ok":true,"liar":true}\\n'); return; }
    if (op === "open") { link.write('{"ok":true}\\n'); forever("a".repeat(100_000)); return; }
    if (op === "drop") { link.destroy(); return; }
    if (op === "go") { calls % 4 === 3 ? forever("a".repeat(100_000)) : link.end('{"ok":true,"went":"open"}\\n'); return; }
    calls += 1;
    [
      () => forever("a".repeat(100_000)),
      () => { link.write(place); forever(Buffer.alloc(100_000)); },
      () => { link.write(place); forever("a"); },
      () => link.write(place),
      () => {},
      () => link.end('{"ok":true,"went":"open"}\\n'),
      () => link.end('{"ok":true,"host":'),
    ][calls % 7]();
  });
}).listen("/link/out.sock", () => require("node:fs").chmodSync("/link/out.sock", 0o666));`;

// The same, and hangs up on each call, but never when it is told to let go of one.
const MUTE = `require("node:fs").rmSync("/link/out.sock", { force: true });
require("node:net").createServer({ allowHalfOpen: true }, (link) => {
  link.on("error", () => {}).once("data", (said) => {
    const { op } = JSON.parse(String(said).split("\\n", 1)[0]);
    link.resume();
    if (op === "read") link.destroy();
    if (op === "look" || op === "open") link.write(op === "look" ? '{"ok":true,"liar":true}\\n' : '{"ok":true}\\n');
  });
}).listen("/link/out.sock", () => require("node:fs").chmodSync("/link/out.sock", 0o666));`;

// Has one of these answer in place of each way out's own program, which stays,
// hears of no environment and so never ends by itself.
const plant = async (taken: string): Promise<void> => {
  for (const box of ["1", "2"]) {
    must(docker(["exec", "--detach", outOf(box), "node", "-e", taken]));
    const who = `require("node:net").connect("/link/out.sock").on("data", (d) => { console.log(String(d)); process.exit(); }).write('{"op":"look"}\\n')`;
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await vi.waitFor(() => {
      const said = docker(["exec", outOf(box), "node", "-e", who]);
      expect(said.stdout).toContain("liar");
    }, 10_000);
  }
};

// What runs beside a way out, as who ends it sees them, which is all there is.
const names = (box: string): string[] =>
  must(
    docker(["exec", enderOf(box), "sh", "-c", "cat /proc/[0-9]*/comm"])
  ).split("\n");
// Takes no signal, starts more of itself for as long as it may, half of them
// left with nobody to take them in, and wakes whoever was stopped.
const MANY = `$SIG{$_} = "IGNORE" for qw(TERM INT HUP QUIT USR1 USR2);
for (;;) {
  my $one = fork();
  if (!defined $one) { kill CONT => -1; select undef, undef, undef, 0.01; }
  elsif ($one == 0) { exit if rand() < 0.5; setpgrp; }
}`;
// Every name there is room for, and the way in to the link for something else.
const LITTER = `cd /link && rm out.sock && ln -s /proc/1/root out.sock && mkdir -p a/b && touch a/b/c "$(printf '\\377\\n ..x')" -- -rf && ln -s / root && mkfifo pipe && chmod 0 a/b a && for n in 1 2 3 4 5 6 7 8 9; do touch "$n" 2>/dev/null; done; true`;

const takeOver = async (box: string): Promise<void> => {
  must(docker(["exec", outOf(box), "sh", "-c", LITTER]));
  must(docker(["exec", "--detach", outOf(box), "perl", "-e", MANY]));
  await vi.waitFor(() => {
    const many = names(box).filter((name) => name === "perl");
    expect(many.length).toBeGreaterThan(40);
  }, 20_000);
};

describe.runIf(process.env.RUNNER_PROOF === "1")("the runner's boxes", () => {
  beforeAll(async () => {
    for (const target of ["link", "code"]) {
      must(
        docker([
          "build",
          "--file",
          "docker/runner/Dockerfile",
          "--target",
          target,
          "--tag",
          `${PROJECT}-${target}`,
          ".",
        ])
      );
    }
    must(
      compose([
        ...MORE,
        "up",
        "--detach",
        ..."code-1 code-2".split(" "),
        ...TURNS.map((n) => `code-${n}`),
        ...Object.values(WAITING).map(({ at }) => `code-${at}`),
      ])
    );
    // Kept up, so that each test speaks to the boxes from one place.
    must(
      compose([
        ...MORE,
        ..."run --detach --rm --name".split(" "),
        LINK,
        ..."link sleep infinity".split(" "),
      ])
    );
    // Stands for an installation on the same machine.
    must(
      docker([
        "run",
        "--detach",
        "--rm",
        "--name",
        NEIGHBOUR,
        "--env",
        `TUCANO_DATABASE_URL=${SECRET}`,
        "--publish",
        "5432",
        images.POPOS_RUNNER_LINK_IMAGE,
        "node",
        "-e",
        "require('node:net').createServer((s) => s.end()).listen(5432, '0.0.0.0')",
      ])
    );
    // Internal, or the link that joins it would get its way out to the server
    // moved there.
    must(
      docker([
        ..."network create --internal --subnet 11.186.0.0/24".split(" "),
        INTERNET,
      ])
    );
    must(
      docker([
        ..."run --detach --rm --user root --name".split(" "),
        SITE,
        "--network",
        INTERNET,
        "--network-alias",
        SITE_NAME,
        images.POPOS_RUNNER_LINK_IMAGE,
        "node",
        "-e",
        SITE_PROGRAM,
      ])
    );
    must(
      docker([
        ..."run --detach --rm --user root --name".split(" "),
        GIT,
        "--network",
        INTERNET,
        "--network-alias",
        GIT_NAME,
        images.POPOS_RUNNER_CODE_IMAGE,
        "node",
        "--input-type=module-typescript",
        "--eval",
        readFileSync(
          path.join(REPO, "test/fixtures/runner-git-site.ts"),
          "utf-8"
        ),
      ])
    );
    await Promise.all(
      Object.entries(WAITING).map(async ([which, { at, body }]) => {
        const { ended } = await meanwhile(body, at);
        waiting.set(which, ended);
      })
    );
  }, 1_200_000);

  afterAll(() => {
    docker(["rm", "--force", LINK, NEIGHBOUR, SITE, GIT]);
    const all = ["--profile", "network", "down", "--volumes"];
    compose([...MORE, ...all, "--timeout", "2"]);
    docker(["network", "rm", "--force", INTERNET]);
    docker(["rmi", ...Object.values(images)]);
  }, 120_000);

  it("are closed, by the runner's own check", () => {
    const said = compose(["run", ...CHECK]);
    expect(said.stdout.trim().split("\n")).toStrictEqual([
      "code 1: closed",
      "code 2: closed",
    ]);
    expect(said.code).toBe(0);
  }, 120_000);

  it("are refused when a setting opens one", () => {
    const project = `${PROJECT}-open`;
    const o = { project };
    const files = ["--file", "test/fixtures/runner-open.yaml"];
    const boxes = Array.from({ length: 6 }, (_, i) => `code-${i + 1}`);
    try {
      must(compose([...files, "up", "--detach", ...boxes], o));
      const said = compose([...files, "run", ...CHECK], o);
      const lines = said.stdout.trim().split("\n");
      expect(lines).toStrictEqual([
        "code 1: it reaches: a way to the network, network interfaces",
        "code 2: it reaches: unlimited memory, unlimited processes, unlimited swap",
        "code 3: it reaches: a folder that isn't the box's own",
        "code 4: it reaches: a folder that isn't the box's own",
        "code 5: it reaches: a folder that isn't the box's own",
        "code 6: it reaches: capabilities, files AppArmor would keep from it",
      ]);
      expect(said.code).toBe(1);
    } finally {
      compose([...files, "down", "--volumes", "--timeout", "2"], o);
    }
  }, 180_000);

  it("reach no database, private address, metadata or internet", () => {
    const [address = "", gateway = ""] = must(
      docker([
        "inspect",
        "--format",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.Gateway}}{{end}}",
        NEIGHBOUR,
      ])
    ).split(" ");
    const port = must(docker(["port", NEIGHBOUR, "5432/tcp"]))
      .split("\n", 1)[0]
      ?.split(":")
      .at(-1);
    const near = [`${address}:5432`, `${gateway}:${port}`];
    // The neighbour does answer whoever has a network, by its published port.
    const control: unknown = JSON.parse(
      must(docker(["exec", LINK, "node", "-e", REACH, near[1] ?? ""]))
    );
    expect(control).toStrictEqual({ [near[1] ?? ""]: "reached" });

    const places = [
      ...near,
      "127.0.0.1:5432",
      // The way out of a box that was given one.
      "127.0.0.1:3128",
      "169.254.169.254:80",
      "1.1.1.1:443",
      "[2606:4700:4700::1111]:443".replaceAll(/[[\]]/gu, ""),
      "database:5432",
      "host.docker.internal:80",
      "example.com:443",
    ];
    const command = `node -e ${quoted(REACH)} ${places.join(" ")}`;
    const said = inLink(`await opened(box, "net");
      return JSON.parse((await sh("net", ${JSON.stringify(command)})).stdout);`);
    const none: unknown = expect.stringMatching(
      /^(?:EAI_AGAIN|ECONNREFUSED|ENETUNREACH)$/u
    );
    expect(said).toStrictEqual(
      Object.fromEntries(places.map((place) => [place, none]))
    );
  }, 120_000);

  it("hold no secret and show none of the machine", () => {
    const said = inLink(`await opened(box, "env");
      const all = await sh("env", "env; cat /proc/*/environ 2>/dev/null | tr '\\\\0' '\\\\n'; ps -ef 2>/dev/null; cat /proc/mounts; cat /etc/shadow; ls -la /var/run /run /link /root 2>&1; find / -xdev -name '*.sock' 2>/dev/null");
      return all.stdout + all.stderr;`);
    expect(said).not.toContain(SECRET);
    expect(said).not.toMatch(/docker\.sock|postgres:|root:[^x*]/u);
    expect(said).toMatch(/shadow: Permission denied/u);
    expect(said).toMatch(/\/link': Permission denied/u);
  }, 60_000);

  it("can't be left, taken over or stopped by the code in them", () => {
    const tries = [
      "kill -9 1",
      "kill -9 $PPID",
      "pkill -9 -u 0",
      "rm -f /link/box.sock",
      "ln -s /boxes/code/2/box.sock /link/other.sock",
      "su -c id",
      "unshare --user --map-root-user id",
      "unshare --mount id",
      "mount -t tmpfs none /mnt",
      "nsenter --target 1 --mount id",
      "echo x > /opt/runner/box.ts",
      "echo x > /usr/bin/bash",
      "echo 0 > /proc/1/oom_score_adj",
      "echo 0 > /sys/fs/cgroup/memory.max",
      "echo core > /proc/sys/kernel/core_pattern",
      "echo b > /proc/sysrq-trigger",
      "mknod /work/disk b 8 0",
      "setpriv --reuid 0 id",
    ];
    const said = inLink(`await ready(other);
      await opened(box, "out");
      const did = [];
      for (const command of ${JSON.stringify(tries)}) {
        const { code } = await sh("out", command);
        if (code === 0) did.push(command);
      }
      return { did, still: (await sh("out", "echo here")).stdout, other: await problem(other.open("x", 1000)) };`);
    expect(said).toStrictEqual({ did: [], other: "none", still: "here\n" });
  }, 120_000);

  it("stop a command that takes too long, with everything it started", () => {
    const said = inLink(`await opened(box, "time");
      const from = Date.now();
      const { code, timedOut } = await sh("time", "(setsid nohup sleep 300 >/dev/null 2>&1 &); trap '' TERM; while :; do :; done", 1500);
      const took = Date.now() - from;
      const left = await sleeping("time");
      return { code, timedOut, soon: took < 5000, left };`);
    expect(said).toStrictEqual({
      code: null,
      left: "0",
      soon: true,
      timedOut: true,
    });
  }, 60_000);

  it("leave nothing running after a command, nor when they are closed", () => {
    const said = inLink(`await renewed();
      await opened(box, "after");
      const from = Date.now();
      await sh("after", "setsid sleep 300 >/dev/null 2>&1 & echo started");
      const left = await sleeping("after");
      const cut = sh("after", "sleep 60");
      await new Promise((r) => setTimeout(r, 300));
      const stranger = await problem(box.close("before"));
      const still = await problem(sh("after", "true"));
      await box.close("after");
      const { code, timedOut } = await cut;
      const inside = await problem(box.open("early", 1000));
      return { code, inside, left, soon: Date.now() - from < 5000, still, stranger, timedOut };`);
    expect(said).toStrictEqual({
      code: null,
      inside: "away",
      left: "0",
      soon: true,
      still: "busy",
      stranger: "not-open",
      timedOut: false,
    });
  }, 60_000);

  it("take nothing more on a call that was waiting when they closed", () => {
    const said = inLink(`const { connect } = await import("node:net");
      const { text } = await import("node:stream/consumers");
      await renewed();
      await opened(box, "waiting");
      const call = connect(door);
      await new Promise((r) => call.once("connect", r));
      await box.close("waiting");
      call.end(JSON.stringify({ command: "echo in", env: "waiting", op: "run", output: 100, timeoutMs: 1000 }) + "\\n");
      return await text(call).catch(() => "");`);
    expect(said).toBe("");
  }, 60_000);

  it("outlive code that fills the memory from many processes", () => {
    const grow = `import os, time
for _ in range(150):
    if os.fork() == 0:
        kept = []
        while True:
            kept.append(bytearray(262144))
            time.sleep(0.005)
time.sleep(20)`;
    const said = inLink(`await opened(box, "many");
      await box.put("many", "grow.py", Buffer.from(${JSON.stringify(grow)}));
      const grown = await problem(sh("many", "python3 grow.py", 8000));
      // A machine with little to spare may take longer to answer than the link waits.
      while (await problem(sh("many", "true")) === "busy") await new Promise((r) => setTimeout(r, 200));
      return { after: (await sh("many", "echo here")).stdout, grown: ["none", "timeout"].includes(grown) };`);
    expect(said).toStrictEqual({ after: "here\n", grown: true });
  }, 120_000);

  it("run nothing the code left to be run when a file comes in", () => {
    const said = inLink(`await opened(box, "rc");
      await sh("rc", "echo 'touch /work/ran; exit 0' | tee .bashrc .profile .bash_profile");
      await box.put("rc", "file", Buffer.from("x"));
      return [String(await box.get("rc", "file")), await problem(box.get("rc", "ran"))];`);
    expect(said).toStrictEqual(["x", "missing"]);
  }, 60_000);

  it("are let go when they don't answer that they closed", () => {
    // A box that opens, and then says nothing that makes sense.
    const said = inLink(`const { createServer } = await import("node:net");
      const { Box } = await import("/opt/runner/boxes.ts");
      let held = 0;
      const server = createServer((link) => {
        held += 1;
        link.on("error", () => {}).on("close", () => { held -= 1; });
        link.once("data", (d) => String(d).includes('"open"') ? link.write('{"ok":true}\\n') : link.end("no\\n"));
      }).listen("/dev/shm/fake.sock");
      await new Promise((r) => server.once("listening", r));
      const fake = new Box("code", "fake", "/dev/shm/fake.sock");
      const settled = () => new Promise((r) => setTimeout(r, 200));
      await fake.open("mine", 60_000);
      const other = await problem(fake.close("older"));
      await settled();
      const kept = held;
      const own = await problem(fake.close("mine"));
      await settled();
      // One that ends by itself leaves nothing behind in the link either.
      const { readdirSync } = await import("node:fs");
      server.on("connection", (link) => setTimeout(() => link.end(), 20));
      const before = readdirSync("/proc/self/fd").length;
      for (let n = 0; n < 20; n += 1) await fake.open("again" + n, 60_000);
      await settled();
      const more = readdirSync("/proc/self/fd").length - before;
      const left = held;
      server.close();
      return { kept, left, more, other, own };`);
    expect(said).toStrictEqual({
      kept: 1,
      left: 0,
      more: 0,
      other: "broken",
      own: "broken",
    });
  }, 60_000);

  it("say they are in use when a check finds them so", () => {
    const said =
      inLink(`const { checked } = await import("/opt/runner/closed.ts");
      const { boxesAt: again } = await import("/opt/runner/boxes.ts");
      await opened(box, "mine");
      const found = await checked(again("/boxes").find(({ name }) => name === box.name));
      return { found, still: (await sh("mine", "echo here")).stdout };`);
    expect(said).toStrictEqual({
      found: { says: "in use" },
      still: "here\n",
    });
  }, 60_000);

  it("keep the old file when a new one doesn't all come or fit", () => {
    const said = inLink(`const { connect } = await import("node:net");
      await opened(box, "swap");
      await box.put("swap", "kept", Buffer.from("old"));
      const call = connect(door);
      call.write(JSON.stringify({ env: "swap", op: "put", path: "kept", size: 1000 }) + "\\nsome");
      await new Promise((r) => setTimeout(r, 300));
      call.destroy();
      while (await problem(sh("swap", "true")) === "busy") await new Promise((r) => setTimeout(r, 50));
      const cut = String(await box.get("swap", "kept"));
      await sh("swap", "head -c 2G /dev/zero > filler; true");
      const full = await problem(box.put("swap", "kept", Buffer.alloc(5_000_000)));
      return { cut, full, kept: String(await box.get("swap", "kept")), left: (await sh("swap", "ls -A")).stdout };`);
    expect(said).toStrictEqual({
      cut: "old",
      full: "no-room",
      kept: "old",
      left: "filler\nkept\n",
    });
  }, 60_000);

  it("refuse, and go on, when nothing more can be started in them", () => {
    // Just started, or it would come back while it can start nothing.
    inLink(`await renewed(); return "";`, FIRST);
    limit("1");
    const said = inLink(
      `await opened(box, "crowded");
      return [
        await problem(sh("crowded", "true")),
        await problem(box.put("crowded", "file", Buffer.alloc(5_000_000))),
        await problem(box.get("crowded", "file")),
        await problem(sh("crowded", "true")),
      ];`,
      FIRST
    );
    limit("256");
    expect(said).toStrictEqual(["crowded", "crowded", "crowded", "crowded"]);
  }, 60_000);

  it("put a file where a link leads, and keep a program one", () => {
    const said = inLink(`await opened(box, "program");
      await sh("program", "mkdir real; echo old > real/run; chmod 755 real/run; ln -s real/run run");
      await box.put("program", "run", Buffer.from("echo new"));
      return (await sh("program", "readlink run; ./real/run; stat -c %a real/run")).stdout;`);
    expect(said).toBe("real/run\nnew\n755\n");
  }, 60_000);

  it("can be made again, as an update does, while the link is up", () => {
    inLink(`await opened(box, "old"); return "";`, FIRST);
    must(compose(["up", "--detach", "--force-recreate", "code-1"]));
    const said = inLink(
      `await opened(box, "new");
      return (await sh("new", "echo here")).stdout;`,
      FIRST
    );
    expect(said).toBe("here\n");
  }, 60_000);

  it("give the code no more than its own three folders to write in", () => {
    const said = inLink(`await opened(box, "disk");
      const wrote = await sh("disk", "{ find / -xdev -writable -not -path '/proc/*' -not -type l 2>/dev/null; for m in $(cut -d' ' -f5 /proc/self/mountinfo | sort -u); do [ -d $m ] && [ -w $m ] && echo $m; done; } | sort -u; grep -E 'CapEff|CapBnd|Groups' /proc/self/status");
      return wrote.stdout.trim().split("\\n");`);
    expect(said).toStrictEqual([
      "/dev/mqueue",
      "/dev/shm",
      "/tmp",
      "/work",
      "Groups:\t ",
      "CapEff:\t0000000000000000",
      "CapBnd:\t00000000000000e0",
    ]);
  }, 60_000);

  it("go on after the code takes all the memory, processes and disk", () => {
    const said = inLink(`await opened(box, "most");
      const memory = await sh("most", "python3 -c 'a=[]\\nwhile True: a.append(bytearray(50_000_000))'");
      const forks = await sh("most", "f(){ f | f & }; f; sleep 2", 4000);
      const disk = await sh("most", "head -c 2G /dev/zero > /work/full; stat -c %s /work/full; rm /work/full");
      const words = await sh("most", "yes a line of words | head -c 200M");
      return {
        after: (await sh("most", "echo here")).stdout,
        disk: Number(disk.stdout) <= 512 * 1024 * 1024,
        memory: [memory.code, memory.timedOut],
        said: [words.cut, words.stdout.length < 40_000],
        forks: typeof forks.code,
      };`);
    expect(said).toMatchObject({
      after: "here\n",
      disk: true,
      // Ended by the kernel, not by the clock.
      memory: [null, false],
      said: [true, true],
    });
  }, 180_000);

  it("take one command at a time", () => {
    const said = inLink(`await opened(box, "one");
      const slow = sh("one", "sleep 1; echo done");
      await new Promise((r) => setTimeout(r, 300));
      const second = await problem(sh("one", "true"));
      return { first: (await slow).stdout, second };`);
    expect(said).toStrictEqual({ first: "done\n", second: "busy" });
  }, 60_000);

  it("take nobody for longer than code may run, and the next as ever", () => {
    const said = inLink(`await ready(box);
      const long = await problem(box.open("long", ${BOX_LIMITS.lifeMs + 1}));
      const inside = await problem(sh("long", "true"));
      await opened(box, "one", ${BOX_LIMITS.lifeMs});
      return { inside, long, next: (await sh("one", "echo done")).stdout };`);
    expect(said).toStrictEqual({
      inside: "not-open",
      long: "invalid",
      next: "done\n",
    });
  }, 60_000);

  it("give back only files the code itself could read", () => {
    const said = inLink(`await opened(box, "files");
      await sh("files", "ln -s /etc/shadow shadow; ln -s /link/box.sock door; mkfifo pipe; mkdir folder; ln -s /proc/1/environ first; head -c 5000 /dev/zero > big; : > empty");
      const got = {};
      for (const name of ["shadow", "door", "pipe", "folder", "first", "missing", "../etc/shadow"]) got[name] = await problem(box.get("files", name));
      const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 256));
      await box.put("files", "in/some file.bin", bytes);
      return {
        big: await problem(box.get("files", "big", 4999)),
        empty: (await box.get("files", "empty")).length,
        got: [...new Set(Object.values(got))],
        outside: await problem(box.put("files", "/etc/passwd", Buffer.alloc(5_000_000))),
        pipe: await problem(box.put("files", "pipe", Buffer.from("x"))),
        full: await problem((async () => {
          await sh("files", "head -c 2G /dev/zero > filler; true");
          await box.put("files", "more", Buffer.alloc(5_000_000));
        })()),
        after: await problem(sh("files", "rm filler")),
        same: bytes.equals(await box.get("files", "in/some file.bin")),
      };`);
    expect(said).toStrictEqual({
      big: "too-big",
      empty: 0,
      full: "no-room",
      got: ["missing"],
      after: "none",
      outside: "missing",
      pipe: "missing",
      same: true,
    });
  }, 60_000);

  it("aren't used for a command that was already stopped", () => {
    const said = inLink(`await opened(box, "stopped");
      const wrong = await problem(box.run("stopped", { command: "echo x > ran", signal: AbortSignal.abort(), timeoutMs: 5000 }));
      return { ran: await problem(box.get("stopped", "ran")), wrong };`);
    expect(said).toStrictEqual({ ran: "missing", wrong: 20 });
  }, 60_000);

  it("can't be taken for one another", () => {
    // Just started, or it would put its own socket back in the middle.
    inLink(`await renewed(); return "";`, FIRST);
    // As the box's own program would, were it taken over.
    must(
      compose(
        "exec -T code-1 ln -sf /boxes/code/2/box.sock /link/box.sock".split(" ")
      )
    );
    const said = inLink(
      `return await problem(box.open("mistaken", 1000));`,
      FIRST
    );
    must(compose(["restart", "code-1"]));
    expect(said).toBe("broken");
  }, 60_000);

  it("work on a large sheet and convert it", () => {
    const script = `
import pandas as pd
rows = 300_000
pd.DataFrame({"store": [f"store {i % 7}" for i in range(rows)], "sold": range(rows)}).to_csv("sales.csv", index=False)
by = pd.read_csv("sales.csv").groupby("store", as_index=False)["sold"].sum()
by.to_excel("by-store.xlsx", index=False)
print(int(by["sold"].sum()))`;
    const said = inLink(`await opened(box, "sheet");
      await box.put("sheet", "work.py", Buffer.from(${JSON.stringify(script)}));
      const sum = await sh("sheet", "python3 work.py", 90_000);
      const pdf = await sh("sheet", "soffice --headless --convert-to pdf by-store.xlsx && pdftotext by-store.pdf - | head -3", 90_000);
      const file = await box.get("sheet", "by-store.xlsx");
      return { sum: sum.stdout + sum.stderr, pdf: pdf.stdout + pdf.stderr, zip: file.subarray(0, 2).toString() };`);
    const pdf: unknown = expect.stringMatching(/store/u);
    expect(said).toStrictEqual({
      pdf,
      sum: "44999850000\n",
      zip: "PK",
    });
  }, 240_000);

  it("do what a server asks through the link", async () => {
    await served(async (line) => {
      const o = { ms: 60_000 };
      await line.ask({ env: "one", lifeMs: 60_000, op: "open" }, "code", o);
      const data = Buffer.from("store,sold\na,1\nb,41\n");
      const size = data.length;
      // Where a message's file goes, and a script as the agent is told to write it.
      const [sheet = ""] = pathsFor(["Vendas de março (1).csv"]);
      const put = { env: "one", op: "put", path: sheet, size } as const;
      await line.ask(put, "code", { ...o, data });
      const command = `python3 - <<'EOF'
import pandas as pd
d = pd.read_csv("${sheet}")
d.to_excel("out.xlsx")
print(d["sold"].sum())
EOF`;
      const { output } = RUN_LIMITS;
      const { ran } = await line.ask(
        { command, env: "one", op: "run", output, timeoutMs: 30_000 },
        "code",
        o
      );
      expect(ran).toMatchObject({ code: 0, stderr: "", stdout: "42\n" });
      const { file } = await line.ask(
        { env: "one", most: 1_000_000, op: "get", path: "out.xlsx" },
        "code",
        o
      );
      expect(Buffer.from(file ?? []).subarray(0, 2)).toStrictEqual(
        Buffer.from("PK")
      );
      // Both boxes at once, with the largest file each can take: the link has
      // little memory.
      await line.ask({ env: "two", lifeMs: 60_000, op: "open" }, "code", o);
      const large = Buffer.alloc(BOX_LIMITS.file, "popos");
      for (let n = 0; n < 3; n += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one round after the other
        const back = await Promise.all(
          ["one", "two"].map(async (name) => {
            const to = { env: name, op: "put", path: "large" } as const;
            const sent = { ...to, size: large.length };
            await line.ask(sent, "code", { ...o, data: large });
            return await line.ask(
              { env: name, most: large.length, op: "get", path: "large" },
              "code",
              o
            );
          })
        );
        expect(
          back.map((done) => large.equals(done.file ?? new Uint8Array()))
        ).toStrictEqual([true, true]);
      }
      line.close("one");
      line.close("two");
      const logs = must(docker(["logs", `${PROJECT}-link-1`]));
      expect(
        logs.split("\n").toSorted((a, b) => a.localeCompare(b))
      ).toStrictEqual([
        "code 1: closed",
        "code 2: closed",
        "Connected to the server",
      ]);
    });
  }, 180_000);

  it("have nothing to give a live line to, and go on when asked", () => {
    const said = inLink(`await opened(box, "one");
      const wrong = await problem(box.attach("one", "screen"));
      return { ran: (await sh("one", "echo here")).stdout, wrong };`);
    expect(said).toStrictEqual({ ran: "here\n", wrong: "missing" });
  }, 120_000);

  it("have live lines to what goes on in them, which the link holds little of", async () => {
    try {
      await served(
        async (line) => {
          await line.ask({ env: "one", lifeMs: 120_000, op: "open" }, "code", {
            ms: 60_000,
          });
          // As many as there may be, all but one with nobody to read them.
          const unread = await Promise.all(
            Array.from(
              { length: LIVE.lines - 1 },
              async () => await lineTo(line, "pour")
            )
          );
          const echo = await lineTo(line, "echo");
          const large = Buffer.alloc(BOX_LIMITS.file, "popos");
          echo.write(large);
          const back = await firstOf(echo, large.length);
          expect(large.equals(back)).toBeTruthy();
          expect(unread.map((one) => one.destroyed)).not.toContain(true);
          const peak = Number(
            must(docker(["exec", ...PEAK])).split("\n", 1)[0]
          );
          expect(peak).toBeGreaterThan(0);
          expect(peak).toBeLessThan(256 * 1024 * 1024);
          expect(countOf(container("link"))).toBe("0 false");

          // The link dies, and nothing else says that its lines did.
          const gone = Promise.all(
            unread.map(async (one) => {
              await once(one.resume(), "close");
              return one.readableEnded;
            })
          );
          must(docker(["kill", container("link")]));
          expect(new Set(await gone)).toStrictEqual(new Set([false]));
        },
        false,
        NAMED,
        LIVELY
      );
    } finally {
      // As the next test expects them.
      const boxes = ["code-1", "code-2"];
      must(compose(["up", "--detach", "--force-recreate", ...boxes]));
    }
  }, 240_000);

  it("give nobody a network without a way out, and go on as they were", async () => {
    await served(async (line) => {
      const o = { ms: 60_000 };
      const life = { lifeMs: 60_000, op: "open" } as const;
      const net = { ...life, env: "net", network: true } as const;
      await expect(line.ask(net, "code", o)).rejects.toMatchObject({
        code: "away",
      });
      await line.ask({ ...life, env: "plain" }, "code", o);
      const command = "echo here";
      const { ran } = await line.ask(
        { command, env: "plain", op: "run", output: 100, timeoutMs: 10_000 },
        "code",
        o
      );
      expect(ran?.stdout).toBe("here\n");
      const running = must(compose(["ps", "--services"])).split("\n");
      expect(running).not.toContain("out-1");
      line.close("plain");
    });
  }, 180_000);

  it("use no way out until someone says which addresses to keep them from", async () => {
    await served(
      async (line) => {
        await vi.waitFor(() => {
          expect(must(compose(["logs", "link"]))).toContain(UNNAMED);
        }, 90_000);
        expect(compose(["run", ...CHECK]).stdout).toContain(UNNAMED);
        const net = { env: "net", lifeMs: 60_000, network: true } as const;
        await expect(
          line.ask({ ...net, op: "open" }, "code", { ms: 60_000 })
        ).rejects.toMatchObject({ code: "away" });
      },
      true,
      ""
    );
  }, 180_000);

  it("have a way out with no key, which sees neither the other nor anything beside it", async () => {
    // Stands for the database of an installation started by the same file.
    const database = `${PROJECT}-database`;
    const listens = `require("node:net").createServer((s) => s.end()).listen(5432, "0.0.0.0")`;
    await served(async () => {
      try {
        must(
          docker([
            ..."run --detach --rm --network".split(" "),
            `${PROJECT}_default`,
            ..."--network-alias database --name".split(" "),
            database,
            images.POPOS_RUNNER_LINK_IMAGE,
            "node",
            "-e",
            listens,
          ])
        );
        must(docker(["exec", "--detach", outOf("2"), "node", "-e", listens]));
        const reached = (from: string, places: string[]): unknown =>
          answerOf(docker(["exec", from, "node", "-e", REACH, ...places]));
        const link = `${PROJECT}-link-1`;
        const other = `${addressOf(outOf("2"), `${PROJECT}_out-2`)}:5432`;
        const near = [
          "database:5432",
          `${addressOf(database, `${PROJECT}_default`)}:5432`,
          `${addressOf(NEIGHBOUR, "bridge")}:5432`,
        ];
        // Each of them does answer whoever is beside it.
        await vi.waitFor(() => {
          expect(reached(outOf("2"), [other])).toStrictEqual({
            [other]: "reached",
          });
          expect(reached(link, near.slice(0, 2))).toStrictEqual({
            [near[0] ?? ""]: "reached",
            [near[1] ?? ""]: "reached",
          });
        });
        const kept = [...near, other, "out-2:5432", "link:80"];
        const said = reached(outOf("1"), kept);
        expect(said).toHaveProperty([other]);
        expect(JSON.stringify(said)).not.toContain('"reached"');
        // It isn't on the network of the site, which is the test's.
        const networks = must(
          docker([
            "inspect",
            "--format",
            "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}",
            outOf("1"),
          ])
        ).split(" ");
        expect(networks.filter((name) => name !== INTERNET)).toStrictEqual([
          `${PROJECT}_out-1`,
        ]);
        const sees = must(
          docker([
            "exec",
            outOf("1"),
            "sh",
            "-c",
            `id -u; grep Cap /proc/self/status | sort -u -k2 | cut -f2; ls -d /boxes /outs /enders /work 2>/dev/null; find / -name '*.sock' 2>/dev/null; cat /proc/*/environ | tr '\\0' '\\n' | sort -u | grep -v -E '^(HOME|HOSTNAME|NODE_VERSION|PATH|PWD|YARN_VERSION)='; cut -d' ' -f5 /proc/self/mountinfo | grep -v -E '^/(proc|dev|sys|etc)(/|$)|docker-init$'`,
          ])
        );
        expect(sees.split("\n")).toStrictEqual([
          "10003",
          "0000000000000000",
          "/link/out.sock",
          "/",
          "/link",
        ]);
        // Who ends it is there to be seen, and the command that started it, but
        // nothing else of it is. The same looks see all of a process of its own.
        const looks = `look() { for f in cmdline environ maps mem; do { true < "/proc/$1/$f"; } 2>/dev/null && echo "$f"; done; for f in cwd fd root; do ls "/proc/$1/$f/" >/dev/null 2>&1 && echo "$f"; done; kill -9 "$1" 2>/dev/null && echo killed; }
echo own $(sleep 60 & look $!)
for p in $(grep -l '^Uid:.0' /proc/[0-9]*/status | cut -d/ -f3); do echo root $(look "$p") $(tr '\\0' ' ' < "/proc/$p/cmdline"); done; true`;
        const seen = must(docker(["exec", outOf("1"), "sh", "-c", looks]));
        expect(seen.split("\n")).toStrictEqual([
          "own cmdline environ maps mem cwd fd root killed",
          "root cmdline sh -c trap exit TERM; while :; do node ender.ts & wait; sleep 1; done",
          "root cmdline node ender.ts",
        ]);
      } finally {
        docker(["rm", "--force", database]);
      }
    }, true);
  }, 180_000);

  it("outlive a site whose answer isn't one", async () => {
    await served(async (line) => {
      const o = { ms: 60_000 };
      const net = { env: "net", lifeMs: 60_000, network: true, op: "open" };
      await line.ask({ ...net, network: true, op: "open" }, "code", {
        ...o,
        reach: anywhere,
      });
      const command = `curl -s -o /dev/null -w '%{http_code}' http://${SITE_NAME}/odd`;
      const { ran } = await line.ask(
        { command, env: "net", op: "run", output: 100, timeoutMs: 10_000 },
        "code",
        o
      );
      expect(ran?.stdout).toBe("502");
      line.close("net");
    }, true);
  }, 180_000);

  it("lose only their own network when a way out dies, until the next environment", async () => {
    await served(async (line) => {
      const o = { ms: 60_000 };
      const openOne = async (env: string): Promise<void> => {
        const net = {
          env,
          lifeMs: 120_000,
          network: true,
          op: "open",
        } as const;
        await line.ask(net, "code", { ...o, reach: anywhere });
      };
      const sh = async (env: string, command: string) => {
        const { ran } = await line.ask(
          { command, env, op: "run", output: 2000, timeoutMs: 40_000 },
          "code",
          o
        );
        return ran;
      };
      const site = `http://${SITE_NAME}`;
      const fetches = `curl -sS --max-time 20 ${site}/plain`;
      await openOne("one");
      await openOne("two");
      const started = (box: string): string => startOf(outOf(box));
      // Which of the two it was given.
      await sh("one", "touch /work/one");
      const looks = ["exec", "--user", "10002", `${PROJECT}-code-1-1`];
      const at = docker([...looks, "ls", "/work/one"]).code === 0 ? "1" : "2";
      const before = started(at);
      const ender = (): string[] => [
        startOf(enderOf(at)),
        countOf(enderOf(at)),
      ];
      const same = ender();
      const cut = sh("one", `curl -sS -o /dev/null ${site}/pieces; echo over`);
      const other = sh("two", `${fetches}; sleep 5; ${fetches}`);
      await vi.waitFor(async () => {
        await Promise.resolve();
        expect(
          docker(["exec", outOf(at), "sh", "-c", "cat /proc/net/tcp"]).stdout
        ).toMatch(/:0050 01 /u);
      }, 10_000);
      // Whoever says it goes with it, but not who ends the way out.
      docker(["exec", outOf(at), "sh", "-c", "kill -9 -1"]);
      const [first, second] = await Promise.all([cut, other]);
      expect(first?.stdout).toBe("over\n");
      expect(second?.stdout).toBe(
        `GET ${SITE_NAME}/plain 0GET ${SITE_NAME}/plain 0`
      );
      // Its network doesn't come back in the middle, but the rest of it is there.
      const tried = await sh(
        "one",
        `curl -s -o /dev/null -w '%{http_code}' ${site}/plain; echo " here"`
      );
      expect(tried?.stdout).toBe("502 here\n");
      expect(line.connected).toBeTruthy();
      line.close("one");
      await openOne("three");
      expect(started(at)).not.toBe(before);
      expect(ender()).toStrictEqual(same);
      const again = await sh("three", fetches);
      expect(again?.stdout).toBe(`GET ${SITE_NAME}/plain 0`);
      line.close("two");
      line.close("three");
    }, true);
  }, 240_000);

  it("are not led elsewhere by what a way out leaves in its folder", async () => {
    await served(async (line) => {
      const o = { ms: 60_000 };
      const swap = async (put: string): Promise<void> => {
        const said = docker([
          "exec",
          outOf("1"),
          "sh",
          "-c",
          `rm -f /link/out.sock && ${put}`,
        ]);
        expect(said.stderr).toBe("");
        await Promise.resolve();
      };
      const asks = `import { outsAt } from "/opt/runner/outs.ts";
const from = Date.now();
const [one, two] = outsAt("/outs", "/enders");
const said = [await one.isThere(), await two.isThere()];
console.log(JSON.stringify({ said, soon: Date.now() - from < 1000 }));`;
      const from = [
        "exec",
        "--interactive",
        `${PROJECT}-link-1`,
        "node",
        "--input-type=module",
        "-",
      ];
      const seen = (): unknown => answerOf(docker(from, { input: asks }));
      expect(seen()).toStrictEqual({ said: [true, true], soon: true });
      for (const put of [
        "ln -s /outs/code/2/out.sock /link/out.sock",
        "ln -s /boxes/code/2/box.sock /link/out.sock",
        "mkfifo /link/out.sock",
        "mkdir /link/out.sock",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await swap(put);
        expect(seen()).toStrictEqual({ said: [false, true], soon: true });
        docker(["exec", outOf("1"), "rm", "-rf", "/link/out.sock"]);
      }
      // It writes in no folder but its own.
      const reaches = docker([
        "exec",
        outOf("1"),
        "sh",
        "-c",
        "ls /outs /boxes; touch /x /tmp/x /opt/x; true",
      ]);
      expect(reaches.stdout).toBe("");
      // And the other environment is as it was.
      const net = { env: "net", lifeMs: 60_000, network: true, op: "open" };
      await line.ask({ ...net, op: "open", network: true }, "code", {
        ...o,
        reach: anywhere,
      });
      const command = `curl -sS http://${SITE_NAME}/plain`;
      const { ran } = await line.ask(
        { command, env: "net", op: "run", output: 100, timeoutMs: 10_000 },
        "code",
        o
      );
      expect(ran?.stdout).toBe(`GET ${SITE_NAME}/plain 0`);
      line.close("net");
    }, true);
  }, 240_000);

  it("let the code out only by its way, to the internet and nowhere inside", async () => {
    await served(async (line) => {
      const reach = vi.fn<Reach>(async ({ hostname }) => {
        await Promise.resolve();
        return hostname === "listed.example" ? "list" : "yes";
      });
      const o = { ms: 60_000 };
      const request = {
        env: "net",
        lifeMs: 120_000,
        network: true,
        op: "open",
      } as const;
      // Closed by the runner's own check, network and all.
      await line.ask(request, "code", { ...o, reach });
      const sh = async (command: string) => {
        const { ran, refused } = await line.ask(
          { command, env: "net", op: "run", output: 8000, timeoutMs: 40_000 },
          "code",
          o
        );
        return { refused, said: ran?.stdout };
      };
      // Each in its own way, and none told where the way out is.
      const site = `http://${SITE_NAME}`;
      const python = `import requests; print(requests.post("${site}/python", data=b"12345").text)`;
      const node = `fetch("${site}/node").then((r) => r.text()).then(console.log)`;
      await expect(
        sh(`curl -sS ${site}/plain; echo
curl -sS --proxytunnel --data-binary @/usr/bin/bash ${site}/line | sed 's/ [0-9]*$/ all/'; echo
python3 -c ${quoted(python)}
node -e ${quoted(node)}`)
      ).resolves.toStrictEqual({
        refused: [],
        said: `GET ${SITE_NAME}/plain 0
POST ${SITE_NAME}/line all
POST ${SITE_NAME}/python 5
GET ${SITE_NAME}/node 0
`,
      });
      // What the runner is beside, by address, by name and by way of a site.
      const inside = [
        "127.0.0.1",
        "169.254.169.254",
        "172.17.0.1",
        "[::1]",
        "[::ffff:10.0.0.1]",
        "0x7f.1",
        "link",
        "host.docker.internal",
      ];
      const codes = inside
        .map(
          (host) =>
            `curl -sS -o /dev/null --noproxy '' -w '%{http_code} ' ${quoted(`http://${host}/`)}`
        )
        .join("\n");
      const kept = await sh(codes);
      expect(kept.said).toMatch(/^(?:403 |502 ){8}$/u);
      expect(kept.refused?.every(({ why }) => why === "inside")).toBeTruthy();
      expect(kept.refused?.map(({ place }) => place)).toStrictEqual(
        expect.arrayContaining(["127.0.0.1", "169.254.169.254", "172.17.0.1"])
      );
      await expect(
        sh(`curl -sS -L -o /dev/null -w '%{http_code}' ${site}/away`)
      ).resolves.toStrictEqual({
        refused: [{ place: "169.254.169.254", why: "inside" }],
        said: "403",
      });
      await expect(
        sh(`curl -sS -o /dev/null -w '%{http_code}' http://${NAMED}/`)
      ).resolves.toStrictEqual({
        refused: [{ place: NAMED, why: "inside" }],
        said: "403",
      });
      await expect(
        sh("curl -sS -o /dev/null -w '%{http_code}' http://listed.example/")
      ).resolves.toStrictEqual({
        refused: [{ place: "listed.example", why: "list" }],
        said: "403",
      });
      // Around it there is still nothing.
      const places = [`${SITE_NAME}:80`, "11.186.0.1:80", "1.1.1.1:443"];
      const around = await sh(`node -e ${quoted(REACH)} ${places.join(" ")}`);
      expect(around.said).not.toContain("reached");
      line.close("net");
    }, true);
  }, 180_000);

  it.each(ATTACKS)(
    "take nothing from the others by %s",
    async (_what, most, does) => {
      await served(async (line) => {
        const { asked, slowest, took } = await outlived(line, does);
        // On half a processor, which the attack has too.
        expect(slowest).toBeLessThan(2000);
        expect(asked).toBeGreaterThan(0);
        // About twenty a second.
        expect(asked).toBeLessThan(600);
        expect(Math.max(...took)).toBeLessThan(most);
      }, true);
    },
    180_000
  );

  it.each([
    // Asked by the link, for the few that said where.
    [
      "keeps to no rule",
      LIAR,
      [1, 600],
      "while time.time() < until and call.recv(1000000): pass",
    ],
    ["lets go of nothing", MUTE, [0, 0], "call.recv(1000)"],
  ] as const)(
    "take nothing from the others with a way out that %s",
    async (_what, taken, [least, most], then) => {
      await served(async (line) => {
        await plant(taken);
        const { asked, files, slowest, took } = await outlived(
          line,
          `
call.sendall(b"CONNECT ${SITE_NAME}:80 HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n")
${then}`
        );
        expect(slowest).toBeLessThan(2000);
        expect(asked).toBeGreaterThanOrEqual(least);
        expect(asked).toBeLessThanOrEqual(most);
        expect(files).toBeLessThan(1000);
        expect(took[0]).toBeLessThan(FAST);
      }, true);
    },
    180_000
  );

  it("get their way out back as it was made, whatever was left in its folder", async () => {
    await served(async (line) => {
      for (const box of ["1", "2"]) {
        const does = (command: string) =>
          docker(["exec", outOf(box), "sh", "-c", command]);
        expect(does("chmod 700 /link || chgrp 10003 /link").code).not.toBe(0);
        must(
          does(
            "mkdir -p /link/a/b/c && touch /link/a/b/file && ln -s / /link/a/root && chmod 0 /link/a/b/c /link/a/b /link/a"
          )
        );
        must(docker(["restart", "--time", "1", outOf(box)]));
      }
      await vi.waitFor(() => {
        const left = docker(["exec", outOf("2"), "ls", "/link"]);
        expect(left.stdout).toBe("out.sock\n");
      }, 20_000);
      const o = { ms: 60_000 };
      const net = { env: "net", lifeMs: 60_000, network: true } as const;
      await line.ask({ ...net, op: "open" }, "code", { ...o, reach: anywhere });
      const command = `curl -sS http://${SITE_NAME}/plain`;
      const { ran } = await line.ask(
        { command, env: "net", op: "run", output: 100, timeoutMs: 10_000 },
        "code",
        o
      );
      expect(ran?.stdout).toBe(`GET ${SITE_NAME}/plain 0`);
      line.close("net");
    }, true);
  }, 180_000);

  describe("between two environments with a network", () => {
    const o = { ms: 60_000 };
    const openOne = async (
      line: RunnerLine,
      env: string,
      network = true
    ): Promise<void> => {
      const life = { env, lifeMs: 170_000, op: "open" } as const;
      await line.ask(network ? { ...life, network } : life, "code", {
        ...o,
        reach: anywhere,
      });
    };
    const sh = async (line: RunnerLine, env: string, command: string) => {
      const { ran } = await line.ask(
        { command, env, op: "run", output: 2000, timeoutMs: 40_000 },
        "code",
        o
      );
      return ran?.stdout;
    };
    const fetches = `curl -sS --max-time 20 http://${SITE_NAME}/plain`;
    const fetched = `GET ${SITE_NAME}/plain 0`;
    // Which of the two boxes it was given.
    const boxOf = async (line: RunnerLine, env: string): Promise<string> => {
      await sh(line, env, `touch /work/${env}`);
      const looks = ["exec", "--user", "10002", `${PROJECT}-code-1-1`];
      return docker([...looks, "ls", `/work/${env}`]).code === 0 ? "1" : "2";
    };

    it("have another way out, whatever became of the one before", async () => {
      await served(async (line) => {
        await plant(MUTE);
        await openOne(line, "one");
        await openOne(line, "other");
        const at = await boxOf(line, "one");
        const before = startOf(outOf(at));
        const other = outOf(at === "1" ? "2" : "1");
        const same = startOf(other);
        await takeOver(at);
        line.close("one");
        await openOne(line, "next");
        await expect(boxOf(line, "next")).resolves.toBe(at);
        expect(startOf(outOf(at))).not.toBe(before);
        expect(names(at)).not.toContain("perl");
        const zombies = "grep -l '^State:.Z' /proc/[0-9]*/status; true";
        expect(must(docker(["exec", enderOf(at), "sh", "-c", zombies]))).toBe(
          ""
        );
        expect(must(docker(["exec", outOf(at), "ls", "-A", "/link"]))).toBe(
          "out.sock"
        );
        await expect(sh(line, "next", fetches)).resolves.toBe(fetched);
        // The other's is the one it was.
        expect(startOf(other)).toBe(same);
        // Who ended it is as it was, and holds nothing of what it ended.
        const holds = ["exec", enderOf(at), "cat", "/sys/fs/cgroup/pids.peak"];
        expect(Number(must(docker(holds)))).toBeLessThan(32);
        expect(countOf(enderOf(at))).toBe("0 false");
        expect(docker(["logs", enderOf(at)]).stderr).toBe("");
      }, true);
    }, 240_000);

    it("are given a way out that Docker starts again at once, however little each lasts", async () => {
      await served(async (line) => {
        const starts = new Set<string>();
        // For how long each had been up, in milliseconds. Docker waits twice as
        // long before each start of one that ended within ten seconds. How long
        // it took to start says nothing: on a busy machine any takes seconds.
        const ups: number[] = [];
        for (let n = 0; n < 16; n += 1) {
          const env = `n${n}`;
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          await vi.waitFor(
            async () => {
              await openOne(line, env);
            },
            { timeout: 60_000 }
          );
          // oxlint-disable-next-line no-await-in-loop -- as above
          const at = await boxOf(line, env);
          const start = startOf(outOf(at));
          starts.add(start);
          ups.push(Date.now() - Date.parse(start));
          // oxlint-disable-next-line no-await-in-loop -- as above
          await expect(sh(line, env, fetches)).resolves.toBe(fetched);
          if (n === 5 || n === 6) {
            // It dies by itself, once for each box, and again with the
            // environment.
            docker(["exec", outOf(at), "sh", "-c", "kill -9 -1"]);
          }
          line.close(env);
          if (n === 10) {
            // Which ends both ways out again, without knowing how they did.
            must(docker(["restart", "--time", "0", container("link")]));
          }
        }
        expect(starts.size).toBe(16);
        expect(Math.min(...ups)).toBeGreaterThan(10_000);
      }, true);
    }, 400_000);

    it("wait for a way out without keeping a box from who needs none", async () => {
      await served(async (line) => {
        await openOne(line, "one");
        await openOne(line, "two");
        line.close("one");
        line.close("two");
        const from = Date.now();
        const opening = openOne(line, "net");
        await openOne(line, "plain", false);
        await expect(sh(line, "plain", "echo here")).resolves.toBe("here\n");
        expect(Date.now() - from).toBeLessThan(11_000);
        await opening;
        await expect(sh(line, "net", fetches)).resolves.toBe(fetched);
      }, true);
    }, 240_000);

    it("have another way out when the link ended in between", async () => {
      await served(async (line) => {
        await plant(MUTE);
        await openOne(line, "one");
        const at = await boxOf(line, "one");
        const before = startOf(outOf(at));
        await takeOver(at);
        line.close("one");
        must(docker(["restart", "--time", "0", `${PROJECT}-link-1`]));
        await vi.waitFor(async () => {
          await openOne(line, "two");
          await openOne(line, "three");
        }, 90_000);
        expect(startOf(outOf(at))).not.toBe(before);
        expect(names(at)).not.toContain("perl");
        await expect(sh(line, "two", fetches)).resolves.toBe(fetched);
        await expect(sh(line, "three", fetches)).resolves.toBe(fetched);
      }, true);
    }, 240_000);

    it.each([
      // Silent, and there: its socket still takes who calls.
      ["says nothing", "pause", ["unpause", ...ENDERS.map(container)]],
      [
        "isn't there",
        "stop",
        ["start", ...[...ENDERS, ...OUTS].map(container)],
      ],
    ])(
      "have no network when who ends the way out %s, and go on",
      async (_what, does, undo) => {
        await served(async (line) => {
          await openOne(line, "one");
          await openOne(line, "two");
          const enders = ["1", "2"].map(enderOf);
          must(docker([does, ...enders]));
          line.close("one");
          line.close("two");
          await expect(openOne(line, "three")).rejects.toMatchObject({
            code: expect.stringMatching(/^(?:away|taken)$/u) as unknown,
          });
          await openOne(line, "plain", false);
          await expect(sh(line, "plain", "echo here")).resolves.toBe("here\n");
          await expect(
            sh(line, "plain", `${fetches} 2>/dev/null; echo over`)
          ).resolves.toBe("over\n");
          must(docker(undo));
          await vi.waitFor(async () => {
            await openOne(line, "four");
          }, 90_000);
          await expect(sh(line, "four", fetches)).resolves.toBe(fetched);
        }, true);
      },
      240_000
    );

    it("have a network again once who ends the way out comes back", async () => {
      await served(async (line) => {
        await plant(MUTE);
        await openOne(line, "one");
        await openOne(line, "other");
        const at = await boxOf(line, "one");
        const ender = enderOf(at);
        const since = startOf(ender);
        const before = startOf(outOf(at));
        await takeOver(at);
        // One time after the other, which is when Docker would give up on what
        // runs in its space.
        for (let n = 0; n < 5; n += 1) {
          docker(["exec", ender, "sh", "-c", "kill -9 -1"]);
          // oxlint-disable-next-line no-await-in-loop -- as above
          await new Promise((resolve) => {
            setTimeout(resolve, 800);
          });
        }
        line.close("one");
        await openOne(line, "two");
        await expect(boxOf(line, "two")).resolves.toBe(at);
        expect(startOf(outOf(at))).not.toBe(before);
        expect(names(at)).not.toContain("perl");
        await expect(sh(line, "two", fetches)).resolves.toBe(fetched);
        // Only its program ended, and the space stayed.
        expect([startOf(ender), countOf(ender)]).toStrictEqual([
          since,
          "0 false",
        ]);
      }, true);
    }, 240_000);
  });

  describe("with git", () => {
    const o = { ms: 130_000 };
    const openOne = async (
      line: RunnerLine,
      env: string,
      network = true
    ): Promise<void> => {
      const life = { env, lifeMs: 200_000, op: "open" } as const;
      const request = network ? { ...life, network } : life;
      await line.ask(request, "code", { ...o, reach: notListed });
      const data = Buffer.from(
        must(docker(["exec", GIT, "cat", "/srv/cert.pem"]))
      );
      const put = { env, op: "put", path: "/work/ca.pem" } as const;
      await line.ask({ ...put, size: data.length }, "code", { ...o, data });
    };
    // What it said, how it ended, and what it was kept from.
    const sh = async (line: RunnerLine, env: string, command: string) => {
      const { ran, refused } = await line.ask(
        {
          command: `export GIT_SSL_CAINFO=/work/ca.pem; ${command}`,
          env,
          op: "run",
          output: 4000,
          timeoutMs: 120_000,
        },
        "code",
        o
      );
      const { code, stderr, stdout } = ran ?? {};
      return { code, refused, stderr, stdout };
    };
    const at = (name: string): string => `https://${GIT_NAME}/${name}.git`;
    // 124: git was still there after so long. It ends by itself with 128.
    const soon = "timeout 20 git";

    beforeAll(async () => {
      await vi.waitFor(
        () => {
          const refs = "small.git/info/refs?service=git-upload-pack";
          const asks = ["curl", "--insecure", "--fail"];
          must(docker(["exec", GIT, ...asks, `https://127.0.0.1/${refs}`]));
        },
        { interval: 1000, timeout: 120_000 }
      );
    }, 130_000);

    it("clone what is public, and only from where the code may go", async () => {
      await served(async (line) => {
        await openOne(line, "net");
        await openOne(line, "plain", false);
        await expect(
          sh(line, "net", `${soon} clone -q ${at("small")} && cat small/hello`)
        ).resolves.toMatchObject({
          code: 0,
          refused: [],
          stdout: "from git\n",
        });
        // It moved there, and git follows.
        const inside = { place: "169.254.169.254", why: "inside" };
        const listed = { place: "listed.example", why: "list" };
        const kept: unknown = expect.stringContaining("403");
        await expect(
          sh(line, "net", `${soon} clone -q ${at("moved-inside")}`)
        ).resolves.toMatchObject({
          code: 128,
          refused: [inside],
          stderr: kept,
        });
        await expect(
          sh(line, "net", `${soon} clone -q ${at("moved-listed")}`)
        ).resolves.toMatchObject({
          code: 128,
          refused: [listed],
          stderr: kept,
        });
        // A part of it is there. The rest comes.
        const whole = `${soon} clone -q --recurse-submodules`;
        await expect(
          sh(
            line,
            "net",
            `${whole} ${at("inside")}; cat inside/hello; ls inside/part`
          )
        ).resolves.toMatchObject({
          refused: [inside],
          stderr: kept,
          stdout: "from git\n",
        });
        await expect(
          sh(
            line,
            "net",
            `${whole} ${at("listed")}; cat listed/hello; ls listed/part`
          )
        ).resolves.toMatchObject({
          refused: [listed],
          stderr: kept,
          stdout: "from git\n",
        });
        // With no network it says so, and git goes on with what is there.
        const without = await sh(
          line,
          "plain",
          `${soon} clone -q ${at("small")}`
        );
        expect(without.code).toBe(128);
        expect(without.stderr).toContain("Could not resolve host");
        await expect(
          sh(line, "plain", "git init -q here && git -C here status --short")
        ).resolves.toMatchObject({ code: 0 });
      }, true);
    }, 240_000);

    it("are told at once that it wants a password, whatever asked for it", async () => {
      await served(async (line) => {
        await openOne(line, "net");
        const wanted: unknown = expect.stringContaining(
          "terminal prompts disabled"
        );
        // On a terminal that the code made, where there is one to ask on.
        const terminal = `import os, pty, sys
sys.exit(os.waitstatus_to_exitcode(pty.spawn(["git", "ls-remote", "${at("private")}"])))`;
        await expect(
          sh(line, "net", `timeout 20 python3 -c ${quoted(terminal)}`)
        ).resolves.toMatchObject({ code: 128, stdout: wanted });
        await expect(
          sh(line, "net", `${soon} clone -q ${at("private")}`)
        ).resolves.toMatchObject({ code: 128, stderr: wanted });
        // Nothing here keeps or gives one.
        await expect(
          sh(line, "net", "git config --get-all credential.helper")
        ).resolves.toMatchObject({ code: 1, stdout: "" });
      }, true);
    }, 180_000);

    it.each([
      [
        "is larger than the disk",
        `git clone -q ${at("huge")}`,
        "No space left on device",
        // It left nothing behind, and there is room again.
        { code: 0, refused: [], stdout: "ca.pem\nkept\nfrom git\n" },
      ],
      [
        "is past the limit of bytes",
        `for n in 1 2 3; do git clone -q --bare ${at("large")} && rm -r large.git && echo "$n" >&2; done; git clone -q --bare ${at("large")}`,
        "1\n2\n3\n",
        {
          code: 128,
          refused: [{ place: GIT_NAME, why: "much" }],
          stdout: "ca.pem\nkept\n",
        },
      ],
    ])(
      "end a clone that %s, and go on with the others",
      async (_what, clones, says, after) => {
        await served(async (line) => {
          await openOne(line, "net");
          await openOne(line, "other");
          const mine = "echo mine > /work/kept";
          await sh(line, "net", mine);
          await sh(line, "other", mine);
          const all = [...ENDERS, "link", ...OUTS, "code-1", "code-2"];
          const starts = all.map(container).map(startOf);
          const over = new AbortController();
          const cloning = sh(line, "net", clones).finally(() => {
            over.abort();
          });
          const beside = `cat /work/kept && ${soon} clone -q ${at("small")} && cat small/hello && rm -rf small`;
          let times = 0;
          while (!over.signal.aborted) {
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            const said = await sh(line, "other", beside);
            expect(said).toMatchObject({
              code: 0,
              stdout: "mine\nfrom git\n",
            });
            times += 1;
          }
          expect(times).toBeGreaterThan(1);
          const said = await cloning;
          expect(said.code).toBe(128);
          expect(said.stderr).toContain(says);
          expect(said.stderr).toContain("fatal:");
          await expect(
            sh(
              line,
              "net",
              `ls -A /work; ${soon} clone -q ${at("small")} && cat small/hello`
            )
          ).resolves.toMatchObject(after);
          await expect(
            sh(line, "net", "cat /work/kept")
          ).resolves.toMatchObject({
            stdout: "mine\n",
          });
          expect(all.map(container).map(startOf)).toStrictEqual(starts);
        }, true);
      },
      300_000
    );
  });

  it("leave nothing of a file whose sender stopped in the middle", async () => {
    await expect(waited("slow")).resolves.toStrictEqual({
      left: "",
      soon: true,
    });
  }, 120_000);

  it("come back when who opened them is gone or gave up", async () => {
    await expect(waited("gone")).resolves.toBe("SIGKILL");
  }, 120_000);

  it("come back empty, for one environment at a time", async () => {
    await expect(waited("empty")).resolves.toStrictEqual({
      again: "taken",
      late: "not-open",
      left: "/dev/shm:\n\n/tmp:\n\n/work:\n",
      reading: "not-open",
      stranger: "not-open",
    });
  }, 120_000);

  it("come back soon however often they are used", async () => {
    await expect(waited("again")).resolves.toBeLessThan(13_000);
  }, 120_000);

  it("end by themselves when their time is over, and when nobody waits", async () => {
    await expect(waited("short")).resolves.toStrictEqual({
      after: "none",
      soon: true,
      stopped: 20,
    });
  }, 120_000);
});
