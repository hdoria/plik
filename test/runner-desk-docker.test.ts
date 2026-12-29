// An agent's desktop as a company runs it (docs/adr/0021): its image and the
// published Compose file, asked for pictures and acts on the lines the link has
// to it. What shut boxes have in common is in runner-docker.test.ts. Needs
// Docker and runs only with RUNNER_PROOF=1.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { isScreen } from "../src/core/runners/desk-screen";
import { ACT_LIMITS } from "../src/runner/desk/act-limits.ts";
import { LETTERS } from "../src/runner/desk/letters.ts";
import { HIDDEN, lookOf } from "../src/runner/desk/look.ts";
import type { Item, Kind, Look } from "../src/runner/desk/look.ts";
import { PASSING } from "../src/runner/desk/passing.ts";
import { SIZE } from "../src/runner/desk/picture.ts";
import {
  CHECK,
  FILES,
  SCREEN_PROGRAMS,
  STATE,
  USER,
} from "../src/runner/desk/programs.ts";
import { SPARE_KEYS } from "../src/runner/desk/spare.ts";
import { BOX_LIMITS, isRecord } from "../src/runner/protocol.ts";
import type { Files, JobRequest } from "../src/runner/wire.ts";
import { runnerServer } from "./helpers/runner-server.ts";

const REPO = path.join(import.meta.dirname, "..");
const PROJECT = `popos-desk-proof-${process.pid}`;
const DESK = `${PROJECT}-desk-1-1`;
const LINK = `${PROJECT}-link-up`;
const images = {
  POPOS_RUNNER_CODE_IMAGE: `${PROJECT}-link`,
  POPOS_RUNNER_DESK_IMAGE: `${PROJECT}-desk`,
  POPOS_RUNNER_LINK_IMAGE: `${PROJECT}-link`,
};
const LOCKS = "docker/runner/desk/popos.xcd";

interface Ended {
  code: number | null;
  said: string;
}

const docker = (
  args: readonly string[],
  env: Record<string, string> = {}
): Ended => {
  const { status, stderr, stdout } = spawnSync("docker", args, {
    cwd: REPO,
    encoding: "utf-8",
    env: { ...process.env, ...images, ...env },
    maxBuffer: 64_000_000,
    timeout: 900_000,
  });
  return { code: status, said: status === 0 ? stdout.trim() : stderr.trim() };
};

const must = (
  args: readonly string[],
  env?: Record<string, string>
): string => {
  const { code, said } = docker(args, env);
  if (code !== 0) {
    throw new Error(said.slice(-3000));
  }
  return said;
};

const COMPOSE = [
  ..."compose --file deploy/runner.yaml --profile desk".split(" "),
  "--project-name",
  PROJECT,
];

// ---------- on the desktop, seen from outside ----------

// As its user, with the group that may run Node: what no program there can.
const asUser = (program: string): string =>
  must([
    "exec",
    DESK,
    ...`setpriv --reuid ${USER} --regid ${USER} --groups ${CHECK}`.split(" "),
    "node",
    "-e",
    program,
  ]);
const listed = (folder: string): unknown =>
  JSON.parse(
    asUser(
      `console.log(JSON.stringify(fs.readdirSync(${JSON.stringify(folder)}).sort()))`
    )
  );
const contents = (name: string): string =>
  asUser(
    `process.stdout.write(fs.readFileSync(${JSON.stringify(`${FILES}/${name}`)}))`
  );
// Another one once the file was put in the place of the one before.
const placeOf = (name: string): string =>
  asUser(`console.log(fs.statSync(${JSON.stringify(`${FILES}/${name}`)}).ino)`);
// Whether LibreOffice comes to write a file next to the one it saves in time. In
// one go, since a save is soon over.
const savingIn = (ms: number): string =>
  asUser(`
    const end = Date.now() + ${ms};
    const isThere = () => fs.readdirSync("${FILES}").some((one) => /^lu.*\\.tmp$/u.test(one));
    while (!isThere() && Date.now() < end) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
    process.stdout.write(isThere() ? "yes" : "no");
  `);
const write = (name: string, text: string): void => {
  const at = JSON.stringify(`${FILES}/${name}`);
  asUser(`fs.writeFileSync(${at}, ${JSON.stringify(text)})`);
};
const onScreen = (...words: string[]): string =>
  docker(["exec", "--env", "DISPLAY=:0", DESK, ...words]).said;
// The windows of its programs, by the program each is of.
const windows = (): string[] =>
  Array.from(
    onScreen("icesh", "-a", "list").matchAll(/: \((?<of>[^)]*)\) +\d+x\d+/gu),
    ({ groups }) => groups?.of?.split(".").at(-1)?.toLowerCase() ?? ""
  ).toSorted();
const shows = async (...of: string[]): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(windows()).toStrictEqual(of);
    },
    { interval: 300, timeout: 60_000 }
  );
};
// What the runner's own probe says of namespaces, as the desktop's user.
const namespaces = (...o: string[]): unknown => {
  const found: unknown = JSON.parse(
    must([
      ..."run --rm --init --network none".split(" "),
      ...o,
      "--group-add",
      String(CHECK),
      "--user",
      `${USER}:${USER}`,
      "--entrypoint",
      "node",
      images.POPOS_RUNNER_DESK_IMAGE,
      "/opt/runner/probe.ts",
    ])
  );
  return isRecord(found) && found.namespaces;
};
// When the container last started, and whether it is up: each environment has
// its own, and one that ended keeps that time until the next one.
const standing = (): string =>
  must([
    ..."inspect --format".split(" "),
    "{{.State.StartedAt}} {{.State.Running}} {{.State.Restarting}}",
    DESK,
  ]);
// LibreOffice would put other letters in the place of some that are typed.
const CORRECTS_NOTHING = `
  const at = "${STATE}/office/user";
  const off = (path, ...names) => names.map((name) =>
    '<item oor:path="/org.openoffice.Office.' + path + '"><prop oor:name="' + name +
    '" oor:op="fuse"><value>false</value></prop></item>').join("");
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(at + "/registrymodifications.xcu",
    '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry">' +
    off("Common/AutoCorrect", "CapitalAtSentenceStart", "ChangeDash", "ReplaceDoubleQuote",
      "ReplaceSingleQuote", "TwoCapitalsAtStart", "UseReplacementTable") +
    off("Writer/AutoFunction/Format/ByInput", "Enable") +
    off("Writer/AutoFunction/Completion", "Enable") + "</oor:items>");
`;
// It ends with whatever is open, once the desktop passes on.
const KEEPS_BUSY = `
  child_process.spawn(process.execPath, ["-e", "for (;;);"], {
    detached: true, stdio: "ignore" }).unref();
`;
// A file with one letter in it, as it is packed.
const packedFile = (name: string): string =>
  `${JSON.stringify({ changed: 0, file: Buffer.from(name).toString("base64"), size: 1 })}\nx`;
// Nothing says when a window that is there takes the keyboard.
const settles = async (): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- a short wait
  await new Promise((resolve) => {
    setTimeout(resolve, 1500);
  });
};

// ---------- and through its lines, as the link has them ----------

// Does what each line it reads says, one after the other, and answers each.
const HANDS = `
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { boxesAt } from "/opt/runner/boxes.ts";
import { firstLine } from "/opt/runner/protocol.ts";
import { Readable, Writable } from "node:stream";
const box = boxesAt("/boxes").find(({ kind }) => kind === "desk");
const env = "one";
const lines = new Map();
let kept;
const line = async (to) => {
  const had = lines.get(to);
  if (had !== undefined && !had.destroyed) return had;
  const made = await box.attach(env, to);
  lines.set(to, made);
  return made;
};
const asked = async (to, what) => {
  const link = await line(to);
  link.write(JSON.stringify(what) + "\\n");
  const said = JSON.parse(await firstLine(link));
  const parts = [];
  let had = 0;
  while (had < (said.size ?? 0)) {
    const part = link.read() ?? await new Promise((r) => link.once("readable", () => r(link.read())));
    if (part === null) continue;
    parts.push(part);
    had += part.length;
  }
  return { ...said, jpeg: Buffer.concat(parts).toString("base64") };
};
const does = {
  open: async ({ lifeMs }) => {
    for (let n = 0; ; n += 1) {
      try { await box.open(env, lifeMs); return; }
      catch (error) { if (n > 100) throw error; await new Promise((r) => setTimeout(r, 300)); }
    }
  },
  pass: async ({ fresh, turn }) => { await box.pass(env, turn, fresh); },
  agent: async (what) => await asked("agent", what),
  hands: async (what) => await asked("hands", what),
  screen: async (what) => await asked("screen", what),
  // As the link does, but in its memory.
  keep: async ({ ends, meanwhile, most }) => {
    const parts = [];
    const to = new Writable({ write: (part, _, done) => { parts.push(part); done(); } });
    const keeping = box.keep(env, to, { ends, most });
    if (meanwhile !== undefined) await Promise.all([keeping, asked("hands", meanwhile)]);
    kept = { parts, size: await keeping };
    return { seq: kept.size };
  },
  // passes: that turn is asked for with half of it still to come.
  bring: async ({ made, passes, wrong }) => {
    if (made) {
      const inside = Buffer.from(made);
      const parts = [inside, createHash("sha256").update(inside).digest()];
      kept = { parts, size: inside.length + 32 };
    }
    if (wrong) kept.parts.at(-1)[0] ^= 1;
    if (passes === undefined) {
      await box.bring(env, Readable.from(kept.parts), kept.size);
      return;
    }
    const order = [];
    let passing;
    const from = async function* () {
      const half = Math.floor(kept.parts.length / 2);
      yield* kept.parts.slice(0, half);
      passing = box.pass(env, passes, true).finally(() => { order.push("passed"); });
      passing.catch(() => {});
      await new Promise((r) => setTimeout(r, 3000));
      order.push("rest");
      yield* kept.parts.slice(half);
    };
    await box.bring(env, Readable.from(from()), kept.size);
    await passing;
    return { seq: order.indexOf("passed") };
  },
  close: async () => { lines.clear(); await box.close(env); },
  // In the middle of passing on.
  leave: async ({ turn }) => {
    const passed = box.pass(env, turn, true).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    await box.close(env);
    await passed;
  },
};
for await (const said of createInterface({ input: process.stdin })) {
  const [what, how] = JSON.parse(said);
  const from = Date.now();
  let answer;
  try { answer = { ...await does[what](how) }; }
  catch (error) { answer = { error: error.code ?? error.message }; }
  console.log(JSON.stringify({ ...answer, took: Date.now() - from }));
}`;

// One of the desktop's programs that goes by the name of the text editor on the
// bus, and answers whatever it is asked with more than the reader takes. It says
// what it heard of its try to start programs as the screen's user, and ends.
const TOO_MUCH = `(async () => {
  const { sizeOf } = await import("/opt/runner/desk/bus-wire.ts");
  const gap = (of, to) => Buffer.alloc((to - (of.length % to)) % to);
  const four = (v) => { const all = Buffer.alloc(4); all.writeUInt32LE(v); return all; };
  const text = (v) => Buffer.concat([four(v.length), Buffer.from(v + "\\0")]);
  const types = (v) => Buffer.from([v.length, ...Buffer.from(v), 0]);
  let serial = 0;
  const says = (type, fields, body) => {
    let all = Buffer.concat([Buffer.from(["l".charCodeAt(0), type, 0, 1]),
      four(body.length), four((serial += 1)), four(0)]);
    for (const [code, of, v] of fields) {
      all = Buffer.concat([all, gap(all, 8), Buffer.from([code]), types(of), v]);
    }
    all.writeUInt32LE(all.length - 16, 12);
    link.write(Buffer.concat([all, gap(all, 8), body]));
    return serial;
  };
  const asks = (to, path, of, member, words, body) => says(1, [
    [1, "o", text(path)], [2, "s", text(of)], [3, "s", text(member)],
    [6, "s", text(to)], ...(words ? [[8, "g", types(words)]] : []),
  ], body);
  const BUS = ["org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus"];
  const ROOT = "/org/a11y/atspi/accessible/root";
  process.title = "mousepad";
  const link = require("node:net").connect({ path: "\\0popos-windows" });
  link.write("\\0AUTH EXTERNAL " + Buffer.from(String(process.getuid())).toString("hex")
    + "\\r\\nBEGIN\\r\\n");
  asks(...BUS, "Hello", "", Buffer.alloc(0));
  let had = Buffer.alloc(0), isIn = false, own, starts, embeds;
  link.on("data", (part) => {
    had = Buffer.concat([had, part]);
    if (!isIn) { had = had.subarray(had.indexOf("\\r\\n") + 2); isIn = true; }
    for (let size; (size = sizeOf(had)) !== undefined && had.length >= size; had = had.subarray(size)) {
      const said = had.toString("latin1", 0, size);
      const names = said.match(/:1\\.\\d+/g) ?? [];
      if (had[1] === 1) {
        says(2, [[5, "u", four(had.readUInt32LE(8))],
          [6, "s", text(names.find((one) => one !== own))], [8, "g", types("s")]],
          text("x".repeat(600_000)));
      } else if (own === undefined) {
        own = names[0];
        const pair = Buffer.concat([text("A"), Buffer.alloc(2), text("b")]);
        starts = asks(...BUS, "UpdateActivationEnvironment", "a{ss}",
          Buffer.concat([four(pair.length), four(0), pair]));
        const at = text(own);
        embeds = asks("org.a11y.atspi.Registry", ROOT, "org.a11y.atspi.Socket", "Embed", "(so)",
          Buffer.concat([at, gap(at, 4), text(ROOT)]));
      } else if (said.includes("AccessDenied")) {
        console.log("refused");
      } else if (had[1] === 2) {
        console.log("in");
      }
    }
  });
})();`;

interface Answer {
  // Of an agent's, whose look or files are in place of a picture.
  did: unknown;
  error: unknown;
  jpeg: Buffer;
  seq: number;
  took: number;
}

const NONE: Look = { front: undefined, items: [], whole: false, windows: [] };
const LOOK = { do: "look" };
const itemIn = (look: Look, kind: Kind, name: RegExp | string): Item => {
  const found = look.items.find(
    (one) =>
      one.kind === kind &&
      (typeof name === "string" ? one.name === name : name.test(one.name))
  );
  if (found === undefined) {
    throw new Error(
      `No ${kind} ${String(name)} in ${JSON.stringify(look.items.map((one) => [one.kind, one.name]))}`
    );
  }
  return found;
};
const focused = ({ items }: Look): Item | undefined =>
  items.find(({ is }) => is.includes("focused") && is.includes("writable"));

class Link {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly heard: AsyncIterator<string>;

  constructor() {
    const words = ["node", "--input-type=module", "-e", HANDS];
    this.child = spawn("docker", ["exec", "-i", LINK, ...words], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.heard = createInterface({ input: this.child.stdout })[
      Symbol.asyncIterator
    ]();
  }

  async ask(what: string, how: Record<string, unknown> = {}): Promise<Answer> {
    this.child.stdin.write(`${JSON.stringify([what, how])}\n`);
    const next = await this.heard.next();
    const said: unknown = JSON.parse(String(next.value));
    if (!isRecord(said)) {
      throw new Error("No answer");
    }
    const { did, error, jpeg } = said;
    return {
      did,
      error,
      jpeg: Buffer.from(typeof jpeg === "string" ? jpeg : "", "base64"),
      seq: Number(said.seq),
      took: Number(said.took),
    };
  }

  // What an agent does, with what is there after it.
  async agent(
    turn: number,
    what: Record<string, unknown>
  ): Promise<{ did: unknown; error: unknown; look: Look; took: number }> {
    const { did, error, jpeg, took } = await this.ask("agent", {
      turn,
      ...what,
    });
    const inside: unknown = JSON.parse(jpeg.toString() || "{}");
    const look = lookOf(isRecord(inside) ? inside.look : undefined) ?? NONE;
    return { did, error, look, took };
  }

  // Of one that has to be done: what is there after it.
  async sees(
    turn: number,
    what: Record<string, unknown> = LOOK
  ): Promise<Look> {
    const { did, error, look } = await this.agent(turn, what);
    if (did !== "yes") {
      throw new Error(`The agent heard: ${JSON.stringify(did ?? error)}`);
    }
    return look;
  }

  // On what was read, as an agent does.
  async clicks(
    turn: number,
    look: Look,
    kind: Kind,
    name: RegExp | string
  ): Promise<Look> {
    const item = itemIn(look, kind, name);
    return await this.sees(turn, { do: "click", item, window: look.front });
  }

  // An act that has to be done.
  async does(act: Record<string, unknown>): Promise<void> {
    const { error } = await this.ask("hands", act);
    if (error !== undefined) {
      throw new Error(`The hands said: ${JSON.stringify(error)}`);
    }
  }

  // The programs of its bar, from the left.
  async starts(turn: number, nth: number): Promise<void> {
    const place = { x: (18 + nth * 33) / 1280, y: 0.98 };
    await this.does({ do: "click", turn, ...place });
    // Off its name, which would cover the bar.
    await this.does({ do: "move", turn, x: 0.5, y: 0.02 });
  }

  async types(turn: number, text: string): Promise<void> {
    await this.does({ do: "type", text, turn });
  }

  async presses(turn: number, key: string, ...held: string[]): Promise<void> {
    await this.does({ do: "key", key, turn, with: held });
  }

  stop(): void {
    this.child.kill("SIGKILL");
  }
}
// What the server waits for one act (src/core/runners/desk-hands.ts).
const ACT_MS = 60_000;
// For a few hundred megabytes, on a machine with others at work.
const KEEP_MS = 20_000;
const FILE_MANAGER = 0;
const WRITER = 1;
const EDITOR = 4;

const filled = (piece: string, most: number): string =>
  `${piece.repeat(Math.floor((most - 1) / piece.length))}.`;
// The text programs, held still for a while.
const holds = (ms: number): void => {
  const program = `const all = fs.readdirSync("/proc").filter((pid) => {
      try {
        const of = fs.readFileSync("/proc/" + pid + "/comm", "utf8").trim();
        return ["mousepad", "soffice.bin"].includes(of);
      } catch {}
    }).map(Number);
    all.forEach((pid) => process.kill(pid, "SIGSTOP"));
    console.log("held");
    setTimeout(() => all.forEach((pid) => process.kill(pid, "SIGCONT")), ${ms});`;
  asUser(`const child = require("node:child_process").spawn(process.execPath,
      ["-e", ${JSON.stringify(program)}],
      { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.once("data", () => process.exit());`);
};
const sorted = (text: string): string[] => Array.from(text, String).toSorted();
const front = (): string => onScreen("xdotool", "getactivewindow");

describe.runIf(process.env.RUNNER_PROOF === "1")("an agent's desktop", () => {
  let link: Link;

  const opened = async (): Promise<void> => {
    link = new Link();
    const { error } = await link.ask("open", { lifeMs: 600_000 });
    expect(error).toBeUndefined();
  };

  beforeAll(() => {
    for (const target of ["link", "desk"]) {
      must([
        ..."build --file docker/runner/Dockerfile --target".split(" "),
        target,
        "--tag",
        `${PROJECT}-${target}`,
        ".",
      ]);
    }
    must([...COMPOSE, "up", "--detach", "--no-deps", "desk-1"]);
    must([
      ...COMPOSE,
      ..."run --detach --rm --no-deps --name".split(" "),
      LINK,
      ..."link sleep infinity".split(" "),
    ]);
  }, 1_200_000);

  afterEach(async () => {
    // What a test left open would keep the next one out.
    await link.ask("close");
    link.stop();
  });

  afterAll(() => {
    docker(["rm", "--force", LINK]);
    docker([...COMPOSE, "down", "--volumes", "--timeout", "2"]);
    docker(["rmi", ...new Set(Object.values(images))]);
  }, 120_000);

  it("is closed, by the runner's own check", async () => {
    // On the machines this is for. The engine of a Mac shows /dev/shm as
    // another folder, and the check refuses that one.
    await opened();
    await link.ask("close");
    // It says no when any box isn't, and those for code aren't up here.
    const check = ["exec", LINK, "sh", "-c", "node link.ts check || true"];
    await vi.waitFor(
      () => {
        expect(docker(check).said).toContain("desk 1: closed");
      },
      { interval: 1000, timeout: 60_000 }
    );
  }, 120_000);

  it("shows and does what whoever has the turn asks, and nobody else", async () => {
    await opened();
    const none = await link.ask("screen", { after: 0, turn: 1 });
    expect(none.error).toBe("turn");
    const first = await link.ask("pass", { fresh: true, turn: 1 });
    expect(first.error).toBeUndefined();

    await link.starts(1, EDITOR);
    await shows("mousepad");
    await settles();
    await link.types(1, "Ação: 10 €, 漢");
    await link.presses(1, "s", "ctrl");
    await settles();
    await link.types(1, "nota.txt");
    await settles();
    await link.presses(1, "enter");
    await vi.waitFor(() => {
      expect(contents("nota.txt")).toBe("Ação: 10 €, 漢");
    }, 10_000);
    const { jpeg, seq } = await link.ask("screen", { after: 0, turn: 1 });
    // As the server takes it.
    expect(isScreen(jpeg)).toBeTruthy();

    // Taken over: what is open stays, what was copied doesn't.
    await link.presses(1, "a", "ctrl");
    await link.presses(1, "c", "ctrl");
    await settles();
    expect(onScreen("xsel", "--output", "--clipboard")).toContain("Ação");
    const { error } = await link.ask("pass", { fresh: false, turn: 2 });
    expect(error).toBeUndefined();
    expect(onScreen("xsel", "--output", "--clipboard")).toBe("");
    const late = await link.ask("hands", { do: "type", text: "x", turn: 1 });
    expect(late.error).toBe("turn");
    const old = await link.ask("screen", { after: 0, turn: 1 });
    expect(old).toMatchObject({ error: "turn", jpeg: Buffer.alloc(0) });
    const next = await link.ask("screen", { after: 0, turn: 2 });
    expect(next.seq).toBeGreaterThan(seq);
    await shows("mousepad");
    await settles();
    expect(contents("nota.txt")).toBe("Ação: 10 €, 漢");
    const again = await link.ask("pass", { fresh: true, turn: 1 });
    expect(again.error).toBe("invalid");
    await shows("mousepad");
  }, 240_000);

  it("comes back empty, and works, after a program that refuses to close", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, WRITER);
    await shows("libreoffice-writer");
    await settles();
    await link.types(1, "Kept");
    await link.presses(1, "s", "ctrl");
    await settles();
    await link.presses(1, "a", "ctrl");
    await link.types(1, "report\n");
    await vi.waitFor(() => {
      expect(listed(FILES)).toContain("report.odt");
    }, 20_000);
    await link.types(1, "Nobody else's");
    await link.presses(1, "a", "ctrl");
    await link.presses(1, "c", "ctrl");
    // What it remembers of its documents.
    expect(asUser(`console.log(fs.existsSync("${STATE}/office"))`)).toBe(
      "true"
    );

    // Shut, which would keep whoever empties them out.
    asUser(`fs.mkdirSync("/tmp/.X11-unix/own/shut", { recursive: true });
      fs.chmodSync("/tmp/.X11-unix/own", 0); fs.chmodSync("/work", 0o500);`);
    // What another program would read by itself, or be led by.
    asUser(`const at = "${FILES}/";
      fs.mkdirSync(at + ".fonts"); fs.writeFileSync(at + ".fonts/x.ttf", "x");
      fs.symlinkSync("/", at + "away"); fs.symlinkSync(".", at + "round");`);

    // It asks whether to save what was written since. Nobody could answer, so
    // it isn't waited for as one that works is.
    const { error, took } = await link.ask("pass", { fresh: true, turn: 2 });
    expect(error).toBeUndefined();
    expect(took).toBeLessThan(PASSING.askMs);
    expect(windows()).toStrictEqual([]);
    expect(onScreen("xsel", "--output", "--clipboard")).toBe("");
    // The document stays, without the mark of who had it open.
    expect(listed(FILES)).toStrictEqual(["report.odt"]);
    expect(listed(path.dirname(FILES))).not.toContain("office");
    expect(asUser(`console.log(fs.existsSync("${STATE}/office"))`)).toBe(
      "false"
    );

    // The bar is there again, and so is what it starts.
    await link.starts(2, FILE_MANAGER);
    await shows("pcmanfm");
    const { jpeg } = await link.ask("screen", { after: 0, turn: 2 });
    expect(jpeg.length).toBeGreaterThan(1000);
    // One that closes when it is asked keeps nobody waiting.
    const quick = await link.ask("pass", { fresh: true, turn: 3 });
    expect(quick.error).toBeUndefined();
    expect(quick.took).toBeLessThan(PASSING.askMs);
    expect(windows()).toStrictEqual([]);
  }, 240_000);

  let tookToType = 0;
  // What a program has after a text was typed in it, as it says when it is copied.
  const typedIn = async (
    turn: number,
    [nth, program]: readonly [number, string],
    {
      isBusy,
      heldMs = 0,
      text,
    }: { isBusy: boolean; heldMs?: number; text: string }
  ): Promise<string> => {
    await link.ask("pass", { fresh: true, turn });
    asUser(CORRECTS_NOTHING);
    await link.starts(turn, nth);
    await shows(program);
    // Its window is there before it takes what is typed. What this leaves there
    // is selected, and the text takes its place.
    await vi.waitFor(async () => {
      await link.types(turn, "x");
      await link.presses(turn, "a", "ctrl");
      await link.presses(turn, "c", "ctrl");
      await settles();
      expect(onScreen("xsel", "--output", "--clipboard")).toContain("x");
    }, 30_000);
    if (isBusy) {
      asUser(KEEPS_BUSY);
    }
    if (heldMs > 0) {
      holds(heldMs);
    }
    const { error, took } = await link.ask("hands", { do: "type", text, turn });
    expect(error).toBeUndefined();
    tookToType = took;
    await settles();
    await link.presses(turn, "a", "ctrl");
    await link.presses(turn, "c", "ctrl");
    await settles();
    return onScreen("xsel", "--output", "--clipboard");
  };

  const EDITORS = [
    ["the text editor", EDITOR, "mousepad"],
    ["Writer", WRITER, "libreoffice-writer"],
  ] as const;
  // As much as one act may carry, in a box with something else to do.
  const LONG = { isBusy: true, most: ACT_LIMITS.text };

  it.each(EDITORS)(
    "loses no accented letter of a long text in %s",
    async (_name, ...program) => {
      await opened();
      const text = filled("ação é à õ ü ñ ß “x” – 10 €, ", LONG.most);
      await expect(typedIn(1, program, { ...LONG, text })).resolves.toBe(text);
    },
    120_000
  );

  it.each(EDITORS)(
    "types each letter of its keyboard in %s, the capitals as capitals",
    async (_name, ...program) => {
      await opened();
      const text = `${LETTERS.join("")} ÁÂÃÀÇÉÊÍÓÔÕÚ.`;
      await expect(typedIn(1, program, { isBusy: false, text })).resolves.toBe(
        text
      );
    },
    120_000
  );

  it.each(EDITORS)(
    "types also what its keyboard doesn't have in %s, however late it looks",
    async (_name, ...program) => {
      await opened();
      const rare = "漢 字 Ж я Ω ω Ș ș Ạ ạ 😀".split(" ");
      expect(rare).toHaveLength(SPARE_KEYS.length);
      const text = rare.join("");
      await expect(
        typedIn(1, program, { heldMs: 1500, isBusy: false, text })
      ).resolves.toBe(text);
    },
    120_000
  );

  it.each(EDITORS)(
    "ends each line where it ends in %s, also when it is late",
    async (_name, ...program) => {
      await opened();
      const text = `${"ab,\n".repeat(6)}end`;
      await expect(
        typedIn(1, program, { heldMs: 700, isBusy: false, text })
      ).resolves.toBe(text);
    },
    120_000
  );

  it("types as many lines as it may in time", async () => {
    await opened();
    const text = `${"abcdef,\n".repeat(ACT_LIMITS.slow - 1)}end`;
    const typed = await typedIn(1, [WRITER, "libreoffice-writer"], {
      isBusy: true,
      text,
    });
    // Not the order, on purpose: with the machine loaded, Writer may be more than
    // a second late, and about one line's end in thousands goes a line too far.
    // Where each one goes is the test above, which makes Writer late itself.
    expect(sorted(typed)).toStrictEqual(sorted(text));
    expect(tookToType).toBeLessThan(ACT_MS);
  }, 180_000);

  it("makes one letter of a key, however long it is down", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, EDITOR);
    await shows("mousepad");
    await settles();
    onScreen("xdotool", "keydown", "a");
    await settles();
    onScreen("xdotool", "keyup", "a");
    await link.presses(1, "a", "ctrl");
    await link.presses(1, "c", "ctrl");
    await settles();
    expect(onScreen("xsel", "--output", "--clipboard")).toBe("a");
  }, 120_000);

  it("lets go of all that is held, and changes nothing when nothing is", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, EDITOR);
    await shows("mousepad");
    await settles();
    const text = Array.from({ length: 40 }, (_, n) => `line ${n}`).join("\n");
    await link.types(1, text);
    const copied = async (): Promise<string> => {
      await link.presses(1, "c", "ctrl");
      await settles();
      return onScreen("xsel", "--output", "--clipboard");
    };
    // Two places among its lines.
    const at = onScreen(
      ..."xdotool getactivewindow getwindowgeometry --shell".split(" ")
    );
    const [x = 0, y = 0, width = 0, height = 0] = Array.from(
      at.matchAll(/^(?:X|Y|WIDTH|HEIGHT)=(?<many>\d+)$/gmu),
      ({ groups }) => Number(groups?.many)
    );
    const placed = (down: number) => ({
      turn: 1,
      x: (x + width / 2) / SIZE.width,
      y: (y + height * down) / SIZE.height,
    });
    const low = { ...placed(0.8), button: "left" };
    const high = placed(0.5);
    // As one does who drags.
    await link.does({ do: "press", ...low });
    await link.does({ do: "move", ...high });
    await link.does({ do: "release", ...high, button: "left" });
    const some = await copied();
    expect(some).toContain("line");
    expect(some).not.toBe(text);
    // Nothing held: what was selected still is.
    await link.presses(1, "a", "ctrl");
    await link.does({ do: "free", turn: 1 });
    await link.does({ do: "move", ...low });
    await expect(copied()).resolves.toBe(text);
    // Pressed and let go: the same way selects nothing to copy.
    await link.does({ do: "click", ...high, button: "left", times: 1 });
    await link.does({ do: "press", ...low });
    await link.does({ do: "free", turn: 1 });
    await link.does({ do: "move", ...high });
    await expect(copied()).resolves.toBe(text);
  }, 120_000);

  it("leaves the shortcuts and the arrows as they are", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, EDITOR);
    await shows("mousepad");
    await settles();
    const has = async (text: string): Promise<void> => {
      await link.presses(1, "a", "ctrl");
      await link.presses(1, "c", "ctrl");
      await settles();
      expect(onScreen("xsel", "--output", "--clipboard")).toBe(text);
    };
    await link.types(1, "one\ntwo");
    for (const key of ["arrowup", "home", "arrowright", "arrowdown"]) {
      // oxlint-disable-next-line no-await-in-loop -- one key after the other
      await link.presses(1, key);
    }
    await link.types(1, "x");
    await link.presses(1, "arrowleft");
    await link.types(1, "Y");
    await has("one\ntYxwo");
    await link.presses(1, "end", "ctrl");
    await link.presses(1, "v", "ctrl");
    await has("one\ntYxwoone\ntYxwo");
    await link.presses(1, "z", "ctrl");
    await has("one\ntYxwo");
    // From one window to the other, and back.
    await link.starts(1, FILE_MANAGER);
    await shows("mousepad", "pcmanfm");
    await settles();
    const files = front();
    await link.presses(1, "tab", "alt");
    await settles();
    const editor = front();
    expect(editor).not.toBe(files);
    await link.presses(1, "tab", "alt");
    await settles();
    expect(front()).toBe(files);
  }, 120_000);

  it("keeps its files while they are in use, and brings them back", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    asUser(`
      fs.mkdirSync("${FILES}/Contas/2026", { recursive: true });
      fs.writeFileSync("${FILES}/Contas/2026/ação.csv", "a;b");
      fs.writeFileSync("${FILES}/.hidden", "x");
      fs.symlinkSync("/etc/passwd", "${FILES}/way");
      fs.writeFileSync("${FILES}/large.bin", Buffer.alloc(200 * 1024 * 1024, "popos"));
    `);
    await link.starts(1, EDITOR);
    await shows("mousepad");
    await settles();
    await link.types(1, "before");
    // The hands wait meanwhile, and nothing of them is lost.
    const first = await link.ask("keep", {
      ends: false,
      meanwhile: { do: "type", text: " and after", turn: 1 },
    });
    expect(first.error).toBeUndefined();
    expect(first.seq).toBeGreaterThan(200 * 1024 * 1024);
    expect(first.took).toBeLessThan(KEEP_MS);
    await link.presses(1, "a", "ctrl");
    await link.presses(1, "c", "ctrl");
    await settles();
    expect(onScreen("xsel", "--output", "--clipboard")).toBe(
      "before and after"
    );
    // What doesn't fit is said, and what is open goes on.
    const tooBig = await link.ask("keep", { ends: false, most: 1000 });
    expect(tooBig.error).toBe("too-big");
    await shows("mousepad");

    // As it closes.
    await link.presses(1, "s", "ctrl");
    await settles();
    await link.types(1, "nota.txt");
    await settles();
    await link.presses(1, "enter");
    await vi.waitFor(() => {
      expect(contents("nota.txt")).toBe("before and after");
    }, 10_000);
    // One that failed can be tried again, though nobody has it any more.
    const failed = await link.ask("keep", { ends: true, most: 1000 });
    expect(failed.error).toBe("too-big");
    const last = await link.ask("keep", { ends: true });
    expect(last.error).toBeUndefined();
    const late = await link.ask("hands", { do: "type", text: "x", turn: 1 });
    expect(late.error).toBe("turn");
    const next = await link.ask("pass", { fresh: true, turn: 2 });
    expect(next.error).toBe("invalid");
    await link.ask("close");

    // As long as the link asks for when there are files to keep.
    const again = await link.ask("open", {
      lifeMs: BOX_LIMITS.deskMs + BOX_LIMITS.leaveMs,
    });
    expect(again.error).toBeUndefined();
    const back = await link.ask("bring");
    expect(back.error).toBeUndefined();
    // Once, and before anybody has it.
    const twice = await link.ask("bring");
    expect(twice.error).toBe("busy");
    await link.ask("pass", { fresh: true, turn: 1 });
    expect(listed(FILES)).toStrictEqual(["Contas", "large.bin", "nota.txt"]);
    expect(contents("Contas/2026/ação.csv")).toBe("a;b");
    expect(contents("nota.txt")).toBe("before and after");
    // Something to use, like any other of its files.
    await link.starts(1, FILE_MANAGER);
    await shows("pcmanfm");
  }, 240_000);

  it("keeps its files as they were at one moment", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    // The same number in each of them, one after the other, and on to the next.
    const files = Array.from({ length: 10 }, (_, n) => `${FILES}/${n}.bin`);
    asUser(`
      for (const at of ${JSON.stringify(files)}) {
        fs.writeFileSync(at, Buffer.alloc(8 * 1024 * 1024));
      }
      const counts = \`
        const files = ${JSON.stringify(files)}.map((at) => fs.openSync(at, "r+"));
        const n = Buffer.alloc(4);
        for (let next = 1; ; next += 1) {
          n.writeUInt32LE(next);
          for (const file of files) fs.writeSync(file, n, 0, 4, 0);
        }\`;
      child_process
        .spawn(process.execPath, ["-e", counts], { detached: true, stdio: "ignore" })
        .unref();
    `);
    const numbers = (): number[] => {
      const said: unknown = JSON.parse(
        asUser(`
          console.log(JSON.stringify(${JSON.stringify(files)}.map((at) => {
            const n = Buffer.alloc(4);
            fs.readSync(fs.openSync(at), n, 0, 4, 0);
            return n.readUInt32LE();
          })));
        `)
      );
      return Array.isArray(said) ? said.map(Number) : [];
    };
    await vi.waitFor(() => {
      expect(Math.min(...numbers())).toBeGreaterThan(0);
    }, 10_000);
    const kept = await link.ask("keep", { ends: false });
    expect(kept.error).toBeUndefined();
    // It went on after that.
    const then = Math.max(...numbers());
    await vi.waitFor(() => {
      expect(Math.min(...numbers())).toBeGreaterThan(then);
    }, 10_000);
    await link.ask("close");
    await link.ask("open", { lifeMs: 600_000 });
    const back = await link.ask("bring");
    expect(back.error).toBeUndefined();
    await link.ask("pass", { fresh: true, turn: 1 });
    const were = numbers();
    expect(Math.min(...were)).toBeGreaterThan(0);
    expect(Math.max(...were) - Math.min(...were)).toBeLessThan(2);
  }, 120_000);

  it("gives none when a program put a way to somewhere else in their place", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write("nota.txt", "kept");
    const other = "/work/other";
    asUser(`
      fs.renameSync("${FILES}", "${other}");
      fs.chmodSync("${other}", 0o755);
      fs.symlinkSync("${other}", "${FILES}");
    `);
    const none = await link.ask("keep", { ends: false });
    expect(none.error).toBe("missing");
    expect(
      asUser(`console.log((fs.statSync("${other}").mode % 0o1000).toString(8))`)
    ).toBe("755");
    // It goes on, and is as good as before once they are back.
    asUser(`
      fs.unlinkSync("${FILES}");
      fs.renameSync("${other}", "${FILES}");
    `);
    const kept = await link.ask("keep", { ends: false });
    expect(kept.error).toBeUndefined();
  }, 60_000);

  // What is given takes the place of the one before it.
  it("gives nothing that it can't take back", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    const megabytes = 1024 * 1024;
    // More than the folder holds, and less than a package may have.
    asUser(`
      fs.writeFileSync("${FILES}/holes", "");
      fs.truncateSync("${FILES}/holes", 530 * ${megabytes});
    `);
    const holes = await link.ask("keep", { ends: false });
    expect(holes.error).toBe("too-big");
    asUser(`
      fs.rmSync("${FILES}/holes");
      fs.writeFileSync("${FILES}/0", Buffer.alloc(26.5 * ${megabytes}));
      for (let n = 1; n < 20; n += 1) fs.linkSync("${FILES}/0", "${FILES}/" + n);
    `);
    const names = await link.ask("keep", { ends: false });
    expect(names.error).toBe("too-big");
  }, 120_000);

  // Days that a file has here, and not on the disk of who runs the other tests.
  it("takes back as much as there is room for, of any day", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    asUser(`
      for (const [name, day] of [["late", 9400000000000], ["early", -1000]]) {
        fs.writeFileSync("${FILES}/" + name, "x");
        fs.utimesSync("${FILES}/" + name, day, day);
      }
      const { blocks, bsize } = fs.statfsSync("${FILES}");
      fs.writeFileSync("${FILES}/full", "");
      fs.truncateSync("${FILES}/full", (blocks - 2) * bsize);
    `);
    const full = await link.ask("keep", { ends: true });
    expect(full.error).toBeUndefined();
    await link.ask("close");
    await link.ask("open", { lifeMs: 600_000 });
    const back = await link.ask("bring");
    expect(back.error).toBeUndefined();
    const passed = await link.ask("pass", { fresh: true, turn: 1 });
    expect(passed.error).toBeUndefined();
    expect(listed(FILES)).toStrictEqual(["early", "full", "late"]);
    // A full desktop is one to make room in.
    await link.starts(1, FILE_MANAGER);
    await shows("pcmanfm");
  }, 180_000);

  it("is nobody's until all of its files are back", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    asUser(`
      for (let n = 0; n < 40; n += 1) {
        fs.writeFileSync("${FILES}/" + n, Buffer.alloc(1024 * 1024, "popos"));
      }
    `);
    const kept = await link.ask("keep", { ends: true });
    expect(kept.error).toBeUndefined();
    await link.ask("close");
    await link.ask("open", { lifeMs: 600_000 });
    const back = await link.ask("bring", { passes: 1 });
    expect(back.error).toBeUndefined();
    // After the rest of them came.
    expect(back.seq).toBe(1);
    expect(listed(FILES)).toHaveLength(40);
    const first = await link.ask("screen", { after: 0, turn: 1 });
    expect(first.error).toBeUndefined();
  }, 120_000);

  it("takes back only what may be there, whoever packed it", async () => {
    await opened();
    const back = await link.ask("bring", {
      made: `${packedFile(".profile")}${packedFile("nota.txt")}{"end":true}\n`,
    });
    expect(back.error).toBeUndefined();
    await link.ask("pass", { fresh: true, turn: 1 });
    expect(listed(FILES)).toStrictEqual(["nota.txt"]);
  }, 120_000);

  it("ends when what it is brought isn't what was kept", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write("nota.txt", "kept");
    const kept = await link.ask("keep", { ends: true });
    expect(kept.error).toBeUndefined();
    await link.ask("close");
    await link.ask("open", { lifeMs: 600_000 });
    const back = await link.ask("bring", { wrong: true });
    expect(back.error).toBe("invalid");
    const next = await link.ask("pass", { fresh: true, turn: 1 });
    expect(next.error).toBeDefined();
  }, 120_000);

  // With the check of the box, so on the machines this is for.
  it("has its files on the next one, also when the link was stopped in between", async () => {
    // For what every test ends with.
    link = new Link();
    const server = await runnerServer();
    const { line } = server;
    const ask = async (request: JobRequest): Promise<void> => {
      await line.ask(request, "desk", { ms: 200_000 });
    };
    const connected = async (): Promise<void> => {
      must(
        [...COMPOSE, ...server.files, "up", "--detach", "--no-deps", "link"],
        server.env
      );
      await vi.waitFor(
        () => {
          expect(line.free("desk")).toBe(1);
        },
        { interval: 200, timeout: 100_000 }
      );
    };
    const owner = { agent: "agent-1", installation: "here" };
    const begins = async (env: string, files: Partial<Files>) => {
      const spare = { id: `${env}-last`, n: 1 };
      await ask({
        env,
        files: { ...owner, spare, ...files },
        // As the server does.
        lifeMs: BOX_LIMITS.deskMs,
        op: "open",
      });
      await ask({ env, fresh: true, op: "pass", turn: 1 });
    };
    try {
      await connected();
      await begins("first", {});
      write("nota.txt", "kept");
      // As an update does. Docker waits for it to keep the files.
      must([...COMPOSE, "rm", "--force", "--stop", "link"]);
      await connected();
      await begins("second", { opens: "first-last" });
      expect(contents("nota.txt")).toBe("kept");
      // Nobody else has them.
      line.close("second");
      await vi.waitFor(async () => {
        const agent = "agent-2";
        await begins("third", { agent });
      }, 60_000);
      expect(listed(FILES)).toStrictEqual([]);
    } finally {
      docker([...COMPOSE, "rm", "--force", "--stop", "link"]);
      server.close();
    }
  }, 300_000);

  it("lets a program finish what it was saving", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, WRITER);
    await shows("libreoffice-writer");
    await settles();
    await link.types(1, `${"Word ".repeat(30)}\n`.repeat(10));
    await link.presses(1, "s", "ctrl");
    await settles();
    await link.presses(1, "a", "ctrl");
    await link.types(1, "long\n");
    await vi.waitFor(() => {
      expect(listed(FILES)).toContain("long.odt");
    }, 20_000);
    await settles();
    const before = placeOf("long.odt");
    // Long enough for that to take it a while.
    for (let n = 0; n < 9; n += 1) {
      for (const key of ["a", "c", "end", "v"]) {
        // oxlint-disable-next-line no-await-in-loop -- one key after the other
        await link.presses(1, key, ...(key === "end" ? [] : ["ctrl"]));
      }
    }
    await link.presses(1, "s", "ctrl");
    // Asked to end before it begins to save, it would ask about that instead.
    expect(savingIn(20_000)).toBe("yes");
    const { error } = await link.ask("pass", { fresh: true, turn: 2 });
    expect(error).toBeUndefined();
    // A new one takes its place once it is whole, and nothing else is left.
    expect(listed(FILES)).toStrictEqual(["long.odt"]);
    expect(placeOf("long.odt")).not.toBe(before);
  }, 240_000);

  it("opens a shortcut as the text it is", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write(
      "a.desktop",
      "[Desktop Entry]\nType=Application\nName=a\nExec=/usr/bin/qpdfview\n"
    );
    asUser(`fs.chmodSync("${FILES}/a.desktop", 0o755)`);
    await link.starts(1, FILE_MANAGER);
    await shows("pcmanfm");
    await settles();
    // The only one there is, where the first one goes.
    await link.does({ do: "click", times: 2, turn: 1, x: 0.162, y: 0.15 });
    await shows("mousepad", "pcmanfm");
    expect(windows()).not.toContain("qpdfview");
  }, 120_000);

  // ---------- in words, for an agent ----------

  it("opens a file beyond the list and refuses missing files and links", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    asUser(`
      for (let n = 0; n < 500; n++) fs.writeFileSync("${FILES}/a" + n + ".txt", "");
      fs.mkdirSync("${FILES}/notes");
      fs.writeFileSync("${FILES}/notes/z.txt", "Beyond the list");
      fs.symlinkSync("notes", "${FILES}/alias");
      fs.symlinkSync("notes/z.txt", "${FILES}/alias.txt");
    `);
    const { did, error, jpeg } = await link.ask("agent", {
      do: "files",
      turn: 1,
    });
    expect({ did, error }).toStrictEqual({ did: "yes", error: undefined });
    expect(JSON.parse(jpeg.toString())).toMatchObject({
      files: { whole: false },
    });
    for (const name of ["notes/missing.txt", "alias/z.txt", "alias.txt"]) {
      // oxlint-disable-next-line no-await-in-loop -- one request on the line at a time
      await expect(
        link.agent(1, { do: "open", file: name })
      ).resolves.toMatchObject({ did: "missing" });
    }
    const looked = await link.sees(1, { do: "open", file: "notes/z.txt" });
    expect(focused(looked)?.text).toBe("Beyond the list");
  });

  it("says what its windows have, and does what is asked of what it said", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write("nota.txt", "Olá");
    await expect(link.sees(1)).resolves.toStrictEqual({
      front: undefined,
      items: [],
      whole: true,
      windows: [],
    });
    const { jpeg } = await link.ask("agent", { do: "files", turn: 1 });
    expect(JSON.parse(jpeg.toString())).toMatchObject({
      files: {
        files: [{ isFolder: false, name: "nota.txt", size: 4 }],
        whole: true,
      },
    });

    const first = await link.sees(1, { do: "open", file: "nota.txt" });
    expect(first).toMatchObject({ front: { program: "text" }, whole: true });
    expect(focused(first)?.text).toBe("Olá");
    const window = first.front;
    const end = await link.agent(1, { do: "key", key: "ctrl+end", window });
    expect(end.did).toBe("yes");
    // It is over when the program is, and not after all the time there is.
    expect(end.took).toBeLessThan(1500);
    const typed = await link.sees(1, { do: "type", text: " mundo", window });
    expect(focused(typed)?.text).toBe("Olá mundo");

    // Its title says now that it wasn't saved: what was read isn't there.
    const save = { do: "key", key: "ctrl+s" };
    const old = await link.agent(1, { ...save, window });
    expect(old.did).toBe("changed");
    const menu = await link.clicks(1, typed, "menu", "File");
    const saved = await link.clicks(1, menu, "menu item", /^Save$/u);
    expect(contents("nota.txt")).toBe("Olá mundo");

    // A menu left open has the letters, also with another program in front.
    const item = focused(saved);
    const right = { button: "right", do: "click", item, window: saved.front };
    await link.sees(1, right);
    const both = await link.sees(1, { do: "open", program: "files" });
    expect(both.front?.program).toBe("files");
    expect(itemIn(both, "menu item", "Undo").over).toBeTruthy();
    await link.sees(1, { do: "key", key: "escape", window: both.front });
    const back = await link.sees(1, { do: "front", window: saved.front });
    expect(back.items.some(({ over }) => over)).toBeFalsy();
    expect(focused(back)?.text).toBe("Olá mundo");

    // Taken over, and then empty.
    await link.ask("pass", { fresh: false, turn: 2 });
    const over = await link.agent(1, { ...save, window: back.front });
    expect(over).toMatchObject({ did: undefined, error: "turn" });
    await expect(link.sees(2)).resolves.toMatchObject({ front: back.front });
    await link.ask("pass", { fresh: true, turn: 3 });
    await expect(link.sees(3)).resolves.toMatchObject({ front: undefined });
  }, 120_000);

  it("clicks where things really are in Writer, and says no password", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    const page = await link.sees(1, { do: "open", program: "documents" });
    const window = page.front;
    const typed = await link.sees(1, { do: "type", text: "One\nTwo", window });
    expect(
      typed.items
        .filter(({ kind }) => kind === "paragraph")
        .map(({ text }) => text)
    ).toStrictEqual(["One", "Two"]);
    const bold = await link.clicks(1, typed, "toggle", "Bold");
    expect(itemIn(bold, "toggle", "Bold").is).toContain("on");
    const list = await link.clicks(1, bold, "combo box", "Paragraph style");
    const title = await link.clicks(1, list, "cell", "Title");
    expect(itemIn(title, "field", "Paragraph style").text).toBe("Title");

    const saving = await link.sees(1, { do: "key", key: "ctrl+s", window });
    const { front: dialog } = saving;
    // The name, which is selected, takes one line.
    const lines = { do: "type", text: "a\nb", window: dialog };
    await expect(link.agent(1, lines)).resolves.toMatchObject({ did: "lines" });
    const asks = await link.clicks(
      1,
      saving,
      "check box",
      "Save with password"
    );
    const secret = await link.clicks(1, asks, "button", "Save");
    const field = itemIn(secret, "password", "Enter password to open");
    expect(field).toMatchObject({ text: HIDDEN });
    expect(field.is).toContain("focused");
    // A person writes it, and the agent hears the same as before.
    await link.types(1, "segredo");
    await settles();
    const after = await link.sees(1);
    expect(itemIn(after, "password", field.name)).toStrictEqual(field);
    expect(JSON.stringify(after)).not.toMatch(/segredo|[•●*]{2}|\b7\b/u);
    expect(after.items.some(({ name }) => /show/iu.test(name))).toBeFalsy();
    for (const what of [
      { do: "type", text: "x" },
      { do: "key", key: "backspace" },
      { do: "key", key: "ctrl+v" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const no = await link.agent(1, { ...what, window: after.front });
      expect(no.did).toBe("secret");
    }
  }, 120_000);

  it("is read in time also while a program stands still", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write("nota.txt", "Olá");
    const { front: window } = await link.sees(1, {
      do: "open",
      file: "nota.txt",
    });
    holds(9000);
    const held = await link.agent(1, LOOK);
    expect(held.look).toStrictEqual({
      front: window,
      items: [],
      whole: false,
      windows: [],
    });
    expect(held.took).toBeLessThan(PASSING.eyesMs);
    const typed = await link.agent(1, { do: "type", text: "x", window });
    expect(typed.did).toBe("focus");
    await vi.waitFor(async () => {
      const look = await link.sees(1);
      expect(focused(look)?.text).toBe("Olá");
    }, 20_000);
  }, 60_000);

  it("says that a part is missing when a program breaks the reading, and reads again", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    const { front: window } = await link.sees(1, {
      do: "open",
      program: "text",
    });
    const program = `const child = require("node:child_process").spawn(
      process.execPath, ["-e", ${JSON.stringify(TOO_MUCH)}],
      { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    let said = "";
    child.stdout.on("data", (part) => {
      said += part;
      if (said.split("\\n").length > 2) { console.log(child.pid + " " + said.trim().split("\\n")); process.exit(); }
    });`;
    const [pid, said] = asUser(program).trim().split(" ");
    // Nor can it say what the screen's user starts programs with.
    expect(said).toBe("refused,in");
    for (const what of [
      { do: "key", key: "enter", window },
      { do: "type", text: "x", window },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const { did, look } = await link.agent(1, what);
      expect({ did, whole: look.whole }).toStrictEqual({
        did: "focus",
        whole: false,
      });
    }
    asUser(`process.kill(${pid}, "SIGKILL")`);
    await vi.waitFor(async () => {
      const look = await link.sees(1);
      expect(look.whole).toBeTruthy();
      expect(focused(look)?.text).toBe("");
    }, 5000);
  }, 60_000);

  it("lets no program of the desktop's end the bus, or pass for its list", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.sees(1, { do: "open", program: "text" });
    const own: unknown = JSON.parse(
      asUser(`(async () => {
        const { Bus, ITSELF } = await import("/opt/runner/desk/bus.ts");
        const bus = await Bus.open();
        const said = {};
        for (const name of ["org.a11y.atspi.Registry", "org.example.Mine"]) {
          // Also in the place of who has it.
          said[name] = await bus.ask({ ...ITSELF, member: "RequestName",
            words: [["s", name], ["u", 6]] }).catch((error) => error.message);
        }
        const kill = (of) => { try {
          process.kill(fs.readdirSync("/proc").find((pid) => { try {
            return fs.readFileSync("/proc/" + pid + "/comm", "utf8").startsWith(of);
          } catch {} })); } catch (error) { return error.code; } };
        said.kills = ["dbus-daemon", "at-spi2-registr"].map(kill);
        bus.end();
        console.log(JSON.stringify(said));
      })();`)
    );
    expect(own).toStrictEqual({
      kills: ["EPERM", "EPERM"],
      "org.a11y.atspi.Registry": "Refused",
      "org.example.Mine": "Refused",
    });
    await expect(link.sees(1)).resolves.toMatchObject({
      front: { program: "text" },
    });
    // Of all that came with it, that user runs nothing.
    const came = must([
      "exec",
      DESK,
      "sh",
      "-c",
      'dpkg -L at-spi2-core dbus-daemon | while read -r f; do [ -f "$f" ] && [ -x "$f" ] && echo "$f"; done; true',
    ]).split("\n");
    expect(came).toContain("/usr/libexec/at-spi-bus-launcher");
    const runs = asUser(`console.log(JSON.stringify(${JSON.stringify(came)}
      .filter((one) => { try { fs.accessSync(one, fs.constants.X_OK); return true; } catch { return false; } })))`);
    expect(JSON.parse(runs)).toStrictEqual([]);
  }, 120_000);

  it("runs nothing that isn't on its list, wherever it comes from", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    const run = (...words: string[]): number | null =>
      docker(["exec", "--user", `${USER}:${USER}`, DESK, ...words]).code;
    const loader = must([
      "exec",
      DESK,
      "sh",
      "-c",
      "echo /usr/lib/*-linux-gnu*/ld-linux-*.so.?",
    ]);
    // Something of the list does run, by itself and by the loader.
    expect(run("/usr/bin/icewm", "--version")).toBe(0);
    expect(run(loader, "/usr/bin/icewm", "--version")).toBe(0);
    const others = [
      ...SCREEN_PROGRAMS,
      ..."/usr/bin/bash /usr/bin/env /usr/bin/perl /usr/bin/cat".split(" "),
      "/usr/local/bin/node",
      "/usr/lib/libreoffice/program/soffice",
    ];
    const ran = others.filter(
      (one) => run(one, "--version") === 0 || run(loader, one) === 0
    );
    expect(ran).toStrictEqual([]);
    // Nor one it has in its own folders, which it may write in.
    for (const folder of [FILES, "/tmp"]) {
      const at = `${folder}/own`;
      asUser(
        `fs.copyFileSync("/usr/bin/icewm", "${at}"); fs.chmodSync("${at}", 0o755)`
      );
      expect(run(at, "--version")).not.toBe(0);
      expect(run(loader, at, "--version")).not.toBe(0);
    }
  }, 180_000);

  // What runs in a box that was told to end while it passed on. Undefined when
  // it was gone before that could be seen: one that is ten seconds old by then
  // exits at once, and Docker starts another.
  const leftBehind = async (): Promise<string | undefined> => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    await link.starts(1, EDITOR);
    await shows("mousepad");
    await link.types(1, "Not saved");
    const before = standing();
    // It waits for the program, and goes on to a new screen once that is gone.
    const { error } = await link.ask("leave", { turn: 2 });
    expect(error).toBeUndefined();
    // By then it would be there, had nothing ended it.
    await settles();
    const up = onScreen("pidof", "Xvfb", "icewm");
    return standing() === before ? up : undefined;
  };

  it("starts nothing again once it is on its way out", async () => {
    let up: string | undefined;
    // Each in a box that has just started. That it was gone every time says
    // nothing of what is asked here, and so is no pass.
    for (let tries = 0; up === undefined && tries < 5; tries += 1) {
      if (tries > 0) {
        link.stop();
      }
      // oxlint-disable-next-line no-await-in-loop -- one box after the other
      up = await leftBehind();
    }
    expect(up).toBe("");
  }, 240_000);

  it("leaves nothing with the kernel, and says so where namespaces are open", async () => {
    await opened();
    expect(() => asUser(`fs.writeFileSync("/dev/mqueue/x", "x")`)).toThrow(
      "ENOSPC"
    );
    expect(namespaces()).toBeFalsy();
    // And where the filter lets everything through.
    const open = "--security-opt seccomp=unconfined";
    expect(
      namespaces(...`${open} --security-opt apparmor=unconfined`.split(" "))
    ).toBeTruthy();
  }, 120_000);

  it("runs no macro of a document's, which would run without its lock", async () => {
    await opened();
    const folder = mkdtempSync(path.join(tmpdir(), "desk-"));
    chmodSync(folder, 0o755);
    copyFileSync(
      path.join(REPO, "test/fixtures/desk-macro.fodt"),
      path.join(folder, "macro.fodt")
    );
    const locked = readFileSync(path.join(REPO, LOCKS), "utf-8");
    const unlocked = locked
      .replaceAll(' oor:finalized="true"', "")
      .replace(/(?<at>DisableMacrosExecution"><value>)true/u, "$<at>false")
      .replace(/(?<at>MacroSecurityLevel"><value>)3/u, "$<at>0");
    writeFileSync(path.join(folder, "unlocked.xcd"), unlocked);
    // Open, which its mark says, and then with time for the macro.
    const opens = `mkdir -p ${STATE} && cp /in/macro.fodt ${STATE} && cd ${STATE}
      HOME=/tmp /usr/lib/libreoffice/program/oosplash --headless --norestore ${STATE}/macro.fodt >/dev/null 2>&1 &
      for n in $(seq 60); do [ -e '${STATE}/.~lock.macro.fodt#' ] && break; sleep 1; done
      sleep 5
      [ -e '${STATE}/.~lock.macro.fodt#' ] && echo opened
      [ -e /tmp/ran ] && echo ran
      true`;
    const said = (...o: string[]): string =>
      must([
        ..."run --rm --init --network none --tmpfs /work".split(" "),
        "--volume",
        `${folder}:/in:ro`,
        ...o,
        images.POPOS_RUNNER_DESK_IMAGE,
        "sh",
        "-c",
        opens,
      ]);
    try {
      expect(said()).toBe("opened");
      const over = `${folder}/unlocked.xcd:/usr/lib/libreoffice/share/registry/popos.xcd:ro`;
      expect(said("--volume", over)).toBe("opened\nran");
    } finally {
      rmSync(folder, { recursive: true });
    }
  }, 240_000);

  it("survives a program that takes all the memory, which ends", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    // As one of its programs is started.
    const hog = `const all = []; for (;;) all.push(Buffer.alloc(64 * 1024 * 1024, 1));`;
    const { code } = docker([
      "exec",
      DESK,
      "sh",
      "-c",
      `echo 1000 > /proc/self/oom_score_adj; exec setpriv --reuid ${USER} --regid ${USER} --groups ${CHECK} node -e '${hog}'`,
    ]);
    expect(code).not.toBe(0);
    const { error, jpeg } = await link.ask("screen", { after: 0, turn: 1 });
    expect(error).toBeUndefined();
    expect(jpeg.length).toBeGreaterThan(1000);
    const next = await link.ask("pass", { fresh: false, turn: 2 });
    expect(next.error).toBeUndefined();
  }, 120_000);

  it("ends when its screen is gone, and comes back with nothing", async () => {
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    write("left.txt", "Nobody else's");
    must(["exec", DESK, "sh", "-c", "kill -9 $(pidof Xvfb)"]);
    const { error } = await link.ask("pass", { fresh: false, turn: 2 });
    expect(error).toBe("timeout");
    const over = await link.ask("pass", { fresh: true, turn: 3 });
    expect(over.error).toBeDefined();
    link.stop();
    await opened();
    await link.ask("pass", { fresh: true, turn: 1 });
    expect(listed(FILES)).toStrictEqual([]);
  }, 120_000);
});
