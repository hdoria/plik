// A box of the runner's that is only an object: what its probe finds when it is
// closed, and files and commands that go nowhere.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import type { Writable } from "node:stream";
import { buffer, text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";

import { BoxError } from "../../src/runner/box-error.ts";
import type { BoxProblem } from "../../src/runner/box-error.ts";
import type { AnyBox } from "../../src/runner/boxes.ts";
import { BOX_LIMITS } from "../../src/runner/protocol.ts";
import type { BoxKind, Ran } from "../../src/runner/protocol.ts";

export const mount = (at: string): Record<string, unknown> => ({
  at,
  bounded: true,
  source: "tmpfs",
  type: "tmpfs",
  writable: true,
});

export const CLOSED = {
  apparmor: "Y",
  capabilities: "0000000000000000",
  ceiling: "00000000000000e0",
  crashes: "core",
  filtered: true,
  interfaces: ["lo"],
  leaves: false,
  limits: { cpu: "100000", memory: "1073741824", processes: "256", swap: "0" },
  mounts: [
    { at: "/", bounded: false, type: "overlay", writable: false },
    mount("/work"),
    mount("/tmp"),
    mount("/link"),
    { ...mount("/dev/shm"), source: "shm" },
    { at: "/etc/hosts", bounded: false, type: "ext4", writable: false },
    { at: "/proc/kcore", bounded: true, type: "tmpfs", writable: true },
  ],
  namespaces: false,
  privileges: false,
  profile: "docker-default (enforce)",
  reads: [],
  signals: false,
  sockets: [],
  user: 10_002,
  writes: [],
};

// The same of a desktop, and what only its check looks for.
export const CLOSED_DESK = {
  ...CLOSED,
  hidden: [],
  keeps: [],
  macros: false,
  mounts: [...CLOSED.mounts, mount("/screen")],
  programs: ["/usr/bin/icewm", "/usr/lib/libreoffice/program/soffice.bin"],
  room: 512 * 1024 * 1024,
  runs: [],
  user: 10_005,
};

const said = (stdout: string): Ran => ({
  code: 0,
  cut: false,
  stderr: "",
  stdout,
  timedOut: false,
});

// The two ends of a connection, the first one not read yet.
const pair = async (): Promise<[Socket, Socket]> => {
  let line: Socket | undefined;
  const server = createServer(
    { allowHalfOpen: true, pauseOnConnect: true },
    (one) => {
      line = one;
    }
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const at = server.address();
  if (at === null || typeof at === "string") {
    throw new Error("No port");
  }
  const other = connect({
    allowHalfOpen: true,
    host: "127.0.0.1",
    port: at.port,
  });
  await once(server, "connection");
  server.close();
  if (line === undefined) {
    throw new Error("Nobody called");
  }
  return [line, other];
};

// As a desktop's files are kept: what they are, and then its digest.
export const packageOf = (desktop: string): Buffer => {
  const inside = Buffer.from(desktop);
  return Buffer.concat([inside, createHash("sha256").update(inside).digest()]);
};

export class FakeBox implements AnyBox {
  readonly kind: BoxKind;
  readonly name: string;
  // Every environment it was opened for, in order.
  readonly opened: string[] = [];
  // Set, the probe finds this too.
  leak: Record<string, unknown> = {};
  // Set, the probe gives no answer in time.
  slow = false;
  // Set, it gives a file whole, however little was asked for.
  careless = false;
  // What it was asked to run, in order, its probe apart.
  readonly ran: string[] = [];
  // What every command writes. Its own words, unless a test says otherwise.
  writes: string | undefined;
  // What its commands leave there, by where each is.
  readonly makes = new Map<string, Uint8Array>();
  env: string | undefined;
  private readonly files = new Map<string, Uint8Array>();
  private readonly ended = new Set<() => void>();

  // Whether a desktop was ever started where it would be.
  there = true;
  // Each turn it was passed to, and whether nothing was to be left.
  readonly passes: { fresh: boolean; turn: number }[] = [];
  // Set, it can't be passed on, and why.
  stuck: BoxProblem | undefined;

  constructor(name: string, kind: BoxKind = "code") {
    this.kind = kind;
    this.name = name;
  }

  isThere(): boolean {
    return this.there;
  }

  async probe(env: string): Promise<unknown> {
    this.mine(env);
    return await Promise.resolve({ ...CLOSED_DESK, ...this.leak });
  }

  async pass(env: string, turn: number, fresh: boolean): Promise<void> {
    this.mine(env);
    await setTimeout(0);
    if (this.stuck !== undefined) {
      throw new BoxError(this.stuck);
    }
    this.passes.push({ fresh, turn });
  }

  // What a person's files on it are, all in one.
  desktop = "";
  // Each time they were kept, and whether it was for the last time.
  readonly keeps: { desktop: string; ends: boolean }[] = [];
  // Set, they can't be kept, or can't be brought, and why.
  unkept: BoxProblem | undefined;
  unbrought: BoxProblem | undefined;
  // What keeping them waits for.
  keepsAfter: Promise<unknown> = Promise.resolve();

  async keep(
    env: string,
    to: Writable,
    { ends, most = Number.POSITIVE_INFINITY }: { ends: boolean; most?: number }
  ): Promise<number> {
    this.mine(env);
    const { desktop } = this;
    await this.keepsAfter;
    this.mine(env);
    if (this.unkept !== undefined) {
      throw new BoxError(this.unkept);
    }
    const all = packageOf(desktop);
    if (all.length > most) {
      throw new BoxError("too-big");
    }
    await pipeline(Readable.from([all]), to);
    this.keeps.push({ desktop, ends });
    return all.length;
  }

  async bring(env: string, from: Readable, size: number): Promise<void> {
    this.mine(env);
    const all = await buffer(from);
    this.mine(env);
    if (this.unbrought !== undefined) {
      throw new BoxError(this.unbrought);
    }
    const desktop = all.toString("utf-8", 0, size - 32);
    if (!all.equals(packageOf(desktop))) {
      throw new BoxError("invalid");
    }
    this.desktop = desktop;
  }

  // Whether the environment it was last opened for has a network.
  network = false;
  // How many times the link asked for a call of the code's.
  outs = 0;
  // The link's calls that wait for the code to say something.
  private lines: ((call: Socket) => void)[] = [];

  // For how long it was last opened.
  lifeMs = 0;

  async open(env: string, lifeMs = 0, network = false): Promise<void> {
    if (this.env !== undefined) {
      throw new BoxError("taken");
    }
    if (lifeMs > BOX_LIMITS.deskMs + BOX_LIMITS.leaveMs) {
      throw new BoxError("invalid");
    }
    this.env = env;
    this.lifeMs = lifeMs;
    this.network = network;
    this.opened.push(env);
    await setTimeout(0);
  }

  // A command that goes on until the box ends is under way.
  get busy(): boolean {
    return this.ended.size > 0;
  }

  // "wait" goes on until the box ends, and "cat" writes one of its files.
  async run(env: string, { command }: { command: string }): Promise<Ran> {
    this.mine(env);
    if (command.includes("probe")) {
      if (this.slow) {
        return { ...said(""), timedOut: true };
      }
      return said(JSON.stringify({ ...CLOSED, ...this.leak }));
    }
    this.ran.push(command);
    if (command.startsWith("cat ")) {
      const file = this.files.get(command.slice(4));
      return file === undefined
        ? { ...said(""), code: 1, stderr: "No such file" }
        : said(Buffer.from(file).toString());
    }
    if (command === "wait") {
      // oxlint-disable-next-line promise/avoid-new -- ended by close
      await new Promise<void>((resolve) => {
        this.ended.add(resolve);
      });
      throw new BoxError("broken");
    }
    return said(this.writes ?? command);
  }

  async put(env: string, to: string, data: Uint8Array): Promise<void> {
    this.mine(env);
    this.files.set(to, data);
    await setTimeout(0);
  }

  async get(
    env: string,
    from: string,
    most = Number.POSITIVE_INFINITY
  ): Promise<Buffer<ArrayBuffer>> {
    this.mine(env);
    await setTimeout(0);
    const file = this.files.get(from) ?? this.makes.get(from);
    if (file === undefined) {
      throw new BoxError("missing");
    }
    if (file.length > most && !this.careless) {
      throw new BoxError("too-big");
    }
    return Buffer.from(file);
  }

  async out(env: string, signal: AbortSignal): Promise<Socket> {
    this.outs += 1;
    this.mine(env);
    // oxlint-disable-next-line promise/avoid-new -- taken by calls
    return await new Promise((resolve, reject) => {
      this.lines.push(resolve);
      signal.addEventListener("abort", () => {
        this.lines = this.lines.filter((one) => one !== resolve);
        reject(new BoxError("away"));
      });
    });
  }

  // The other end of each line to it, by what it goes to.
  readonly attached = new Map<string, Socket>();

  async attach(env: string, to: string): Promise<Socket> {
    this.mine(env);
    if (to === "nothing") {
      throw new BoxError("missing");
    }
    const [link, here] = await pair();
    this.mine(env);
    here.on("error", () => {
      // It closes, and a test sees that.
    });
    this.attached.set(to, here);
    return link;
  }

  // A call of the code's: what it says reaches the link as from a real box.
  async calls(): Promise<Socket> {
    const [line, code] = await pair();
    let taken = this.lines.shift();
    while (taken === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- until the link asks again
      await setTimeout(20);
      taken = this.lines.shift();
    }
    taken(line);
    return code;
  }

  // What its code gets for wanting a line to a place: 200, 403 or 502.
  async wants(place: string): Promise<string> {
    const code = await this.calls();
    code.write(`CONNECT ${place} HTTP/1.1\r\nHost: ${place}\r\n\r\n`);
    const answer = await text(code);
    return answer.split(" ", 2)[1] ?? "";
  }

  async close(env: string): Promise<void> {
    this.mine(env);
    this.env = undefined;
    this.files.clear();
    this.desktop = "";
    for (const end of this.ended) {
      end();
    }
    this.ended.clear();
    await setTimeout(0);
  }

  private mine(env: string): void {
    if (this.env !== env) {
      throw new BoxError("not-open");
    }
  }
}
