// The link at work (docs/adr/0016): it asks a PopOS server what to do, has a
// box do it, and says how it went. It decides nothing: who may use a computer
// is the server's to know. Every environment here ends when the server stops
// answering, refuses the key or no longer counts it among those to hold.
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

import { BoxError } from "./box-error.ts";
import type { AnyBox } from "./boxes.ts";
import { checked, openClosed } from "./closed.ts";
import { Keeper } from "./keeper.ts";
import { Kept } from "./kept.ts";
import { dialLive, join } from "./live-dial.ts";
import type { Address } from "./names.ts";
import type { Range } from "./out-protocol.ts";
import type { AnyOut } from "./outs.ts";
import { BOX_LIMITS } from "./protocol.ts";
import type { BoxKind } from "./protocol.ts";
import type { Erased, Store } from "./store.ts";
import { WayOut } from "./way-out.ts";
import { bareName, JobError, nextOf, verdictOf, WIRE } from "./wire.ts";
import type {
  BoxStanding,
  BoxState,
  Files,
  Job,
  JobProblem,
  Next,
  RefusedFor,
} from "./wire.ts";

export interface ServeOptions {
  boxes: readonly AnyBox[];
  key: string;
  // For tests: who looks up the server's own names.
  lookup?: (host: string) => Promise<Address[]>;
  // The ways out there may be, each of the box with its kind and name. One that
  // doesn't answer leaves its box without a network, and nothing else.
  outs?: readonly AnyOut[];
  // More addresses the code is kept from: the public ones of the server and of
  // this machine, which the link can't find by itself. Undefined: nobody said
  // whether there are any, so nothing runs with a network.
  refused?: Range[] | undefined;
  // One line for whoever runs it: never a key, a command or what one said.
  say: (line: string) => void;
  signal: AbortSignal;
  // Where the files of desktops are kept. Undefined: none are.
  store?: Store | undefined;
  // Shorter waits, for a test.
  times?: {
    firstMs?: number;
    lookMs?: number;
    lostMs?: number;
    openMs?: number;
  };
  url: URL;
}

// Who asked for an environment and has none yet.
interface Asker {
  env: string;
  // At a box right now, so it wants no other.
  isTrying: boolean;
  kind: BoxKind;
  network: boolean;
}

// A box that has just ended takes some seconds to come back.
const OPEN_MS = 25_000;
const AGAIN_MS = 500;
// How often a way out that may only be coming back is asked whether it is there.
const LOOKS = 3;
// For what starts with the link, or was ended when it did, to be there.
const BACK_MS = 5000;
const CALL_MS = 60_000;
const REACH_MS = 15_000;
// For how long an answer is said again. Longer than the server may take to see
// that the one before broke off (runner-door.ts).
const ANSWER_MS = 90_000;
const FIRST_WAIT_MS = 1000;
const LAST_WAIT_MS = 10_000;
const REFUSED_MS = 60_000;
// How often a box that isn't closed is checked again.
const LOOK_MS = 60_000;

// Of a runner with a way out.
export const UNNAMED =
  "Nothing runs with a network until POPOS_REFUSED_ADDRESSES has the public addresses of the server and of this machine, or none";

const problemOf = (error: unknown): JobProblem =>
  error instanceof BoxError || error instanceof JobError
    ? error.code
    : "broken";

const letsOut = async (out: AnyOut, env: string): Promise<boolean> => {
  try {
    await out.open(env);
    return true;
  } catch {
    return false;
  }
};

class Link {
  // In the order they came.
  private readonly askers = new Set<Asker>();
  private readonly envs = new Map<string, AnyBox>();
  private readonly found = new Map<AnyBox, string>();
  // The jobs of the last answer it heard, by id.
  private got: string[] = [];
  // Between two tries, at first.
  private readonly firstMs: number;
  private hold = new Set<string>();
  // The ways out that answered when they were last asked.
  private readonly leading = new Set<AnyOut>();
  // The kinds of box that ever had one, since the link started.
  private readonly led = new Set<BoxKind>();
  private readonly id = randomUUID();
  // Undefined: no files are kept here.
  private keeper: Keeper | undefined;
  private readonly kept: Kept;
  private lastSaid = "";
  // The environments whose files are being kept for the last time, and the kind
  // of each one's box.
  private readonly leaving = new Set<{ kind: BoxKind; over: Promise<void> }>();
  // The live lines of each environment, by the box's end of them.
  private readonly lines = new Map<string, Set<Socket>>();
  private lost: NodeJS.Timeout | undefined;
  // How many questions it asked.
  private nth = 0;
  private readonly o: ServeOptions;
  // What people call the server, once it said.
  private server: string | undefined;
  private readonly standings = new Map<AnyBox, BoxStanding>();
  private readonly using = new Set<AnyBox>();
  // Whoever runs it was told what is missing for a network.
  private warned = false;
  // Of the environments that were given a network.
  private readonly ways = new Map<string, WayOut>();

  constructor(o: ServeOptions) {
    this.o = o;
    this.kept = new Kept({
      asSite: o.lookup,
      lookup: o.lookup,
      own: bareName(o.url),
      ranges: o.refused ?? [],
    });
    this.firstMs = o.times?.firstMs ?? FIRST_WAIT_MS;
  }

  async run(): Promise<void> {
    const { signal, store } = this.o;
    if (store !== undefined && (await store.isReady())) {
      this.keeper = new Keeper(store);
    }
    await this.look();
    void this.keepLooking();
    let pause = this.firstMs;
    while (!signal.aborted) {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      const next = await this.next().catch(() => 0);
      if (signal.aborted) {
        break;
      }
      if (typeof next === "number") {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await this.rest(this.turnedAway(next) ?? pause);
        pause = Math.min(pause * 2, LAST_WAIT_MS);
      } else {
        pause = this.firstMs;
        this.say("Connected to the server");
        this.obey(next);
      }
    }
    clearTimeout(this.lost);
    this.endAll();
    await Promise.all(
      [...this.leaving].map(async ({ over }) => {
        await over;
      })
    );
  }

  // ---------- the server ----------

  private itself(): Record<string, string> {
    return { authorization: `Bearer ${this.o.key}`, [WIRE.who]: this.id };
  }

  private async call(
    path: string,
    body: string | Uint8Array<ArrayBuffer>,
    ms: number
  ): Promise<Response> {
    const { signal, url } = this.o;
    return await fetch(new URL(path, url), {
      body,
      headers: {
        ...this.itself(),
        "content-type":
          typeof body === "string"
            ? "application/json"
            : "application/octet-stream",
      },
      method: "POST",
      // The key goes nowhere else.
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
    });
  }

  // The status, when it is not an answer.
  private async next(): Promise<Next | number> {
    const boxes: BoxState[] = this.there().map((box) => ({
      kind: box.kind,
      name: box.name,
      standing: this.standings.get(box) ?? "silent",
      ...(this.keeper && box.kind === "desk" ? { keeps: true } : {}),
      ...(this.outOf(box) === undefined ? {} : { network: true }),
    }));
    this.nth += 1;
    const got = { jobs: this.got, nth: this.nth };
    const res = await this.call(
      "runner/next",
      JSON.stringify({ boxes, got, hold: [...this.hold] }),
      WIRE.waitMs + 10_000
    );
    const next = res.ok ? nextOf(await res.json()) : undefined;
    if (next === undefined) {
      return res.status;
    }
    clearTimeout(this.lost);
    this.lost = setTimeout(() => {
      this.endAll();
    }, this.o.times?.lostMs ?? WIRE.lostMs);
    return next;
  }

  // How long to wait before asking again. Undefined: as after any failure.
  private turnedAway(status: number): number | undefined {
    if (status === 401) {
      this.endAll();
      this.say("The server refused the key. Make a new one in PopOS");
      return REFUSED_MS;
    }
    if (status === 409) {
      this.endAll();
      this.say("Another runner is using this key");
      return LAST_WAIT_MS;
    }
    this.say("The server doesn't answer. Trying again");
    return undefined;
  }

  // ---------- the jobs ----------

  private obey({ hold, jobs }: Next): void {
    this.got = jobs.map(({ id }) => id);
    this.hold = new Set(hold);
    for (const env of this.envs.keys()) {
      if (!this.hold.has(env)) {
        this.end(env);
      }
    }
    for (const job of jobs) {
      void this.take(job);
    }
  }

  private async take(job: Job): Promise<void> {
    let answer: string | Uint8Array<ArrayBuffer>;
    try {
      if (job.op === "attach") {
        // The line itself says that it is there.
        await this.attach(job);
        return;
      }
      answer = await this.done(job);
    } catch (error) {
      const kept = error instanceof JobError ? error.kept : undefined;
      answer = JSON.stringify({ error: problemOf(error), kept });
    }
    await this.answer(job.id, answer);
  }

  private async done(
    job: Exclude<Job, { op: "attach" }>
  ): Promise<string | Uint8Array<ArrayBuffer>> {
    if (job.op === "open") {
      await this.open(job);
      return JSON.stringify({ ok: true });
    }
    if (job.op === "find") {
      const kept = await this.keeping().find(job);
      return JSON.stringify({ kept, ok: true });
    }
    if (job.op === "erase") {
      return JSON.stringify({ ...(await this.erase(job)), ok: true });
    }
    const box = this.envs.get(job.env);
    if (box === undefined) {
      throw new JobError("not-open");
    }
    if (job.op === "run") {
      const { command, env, output, timeoutMs } = job;
      const ran = await box.run(env, { command, output, timeoutMs });
      const refused = this.ways.get(env)?.told() ?? [];
      return JSON.stringify({ ok: true, ran, refused });
    }
    if (job.op === "save") {
      return JSON.stringify({
        kept: await this.keeping().save(job),
        ok: true,
      });
    }
    if (job.op === "pass") {
      const { env, fresh, turn } = job;
      const act = async (): Promise<void> => {
        await box.pass(env, turn, fresh);
      };
      try {
        await (this.keeper?.pass(env, act) ?? act());
      } catch (error) {
        // Whatever is on it is nobody's, unless a later turn has it already.
        if (problemOf(error) !== "invalid") {
          this.end(job.env);
        }
        throw error;
      }
      return JSON.stringify({ ok: true });
    }
    if (job.op === "get") {
      return await box.get(job.env, job.path, job.most);
    }
    const res = await this.call(`runner/file?job=${job.id}`, "", CALL_MS);
    if (!res.ok) {
      throw new JobError("not-open");
    }
    await box.put(job.env, job.path, new Uint8Array(await res.arrayBuffer()));
    return JSON.stringify({ ok: true });
  }

  // The box first, so that a server that has a line has it to the end.
  private async attach({ env, id, to }: Job & { op: "attach" }): Promise<void> {
    const box = this.envs.get(env);
    if (box === undefined) {
      throw new JobError("not-open");
    }
    const end = await box.attach(env, to);
    // It ended meanwhile.
    if (this.envs.get(env) !== box) {
      end.destroy();
      throw new JobError("not-open");
    }
    const lines = this.lines.get(env) ?? new Set();
    this.lines.set(env, lines.add(end));
    end.once("close", () => {
      lines.delete(end);
    });
    try {
      const at = new URL(`runner/live?job=${id}`, this.o.url);
      join(await dialLive(at, this.itself(), REACH_MS), end);
    } catch {
      end.destroy();
      throw new JobError("broken");
    }
  }

  // Said again when it may not have arrived: the server takes it once, and 404
  // is how it says that it did, or that it gave up on the job.
  private async answer(
    id: string,
    answer: string | Uint8Array<ArrayBuffer>
  ): Promise<void> {
    const until = Date.now() + ANSWER_MS;
    let pause = this.firstMs;
    do {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one try after the other
        const res = await this.call(`runner/answer?job=${id}`, answer, CALL_MS);
        if (res.ok || res.status === 404) {
          return;
        }
      } catch {
        // It may not have arrived.
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await this.rest(pause);
      pause = Math.min(pause * 2, LAST_WAIT_MS);
    } while (Date.now() < until && !this.o.signal.aborted);
    if (!this.o.signal.aborted) {
      this.say("The server didn't take an answer");
    }
  }

  // ---------- the boxes ----------

  private async open(job: Job & { op: "open" }): Promise<void> {
    const { env, files, kind, lifeMs, network = false } = job;
    if (network && !this.hasOut(kind)) {
      throw new JobError(this.led.has(kind) ? "offline" : "away");
    }
    const asker = { env, isTrying: false, kind, network };
    const until = Date.now() + (this.o.times?.openMs ?? OPEN_MS);
    try {
      if (files !== undefined) {
        const keeper = await this.claimed(env, files, () =>
          this.isOver(env, until)
        );
        await keeper.expect(env);
      }
      this.askers.add(asker);
      const leaveMs = files === undefined ? 0 : BOX_LIMITS.leaveMs;
      await this.opened(asker, lifeMs + leaveMs, until);
    } finally {
      this.askers.delete(asker);
      this.keeper?.drop(env);
    }
  }

  private keeping(): Keeper {
    if (this.keeper === undefined) {
      throw new JobError("unkept");
    }
    return this.keeper;
  }

  // The files are this one's. The desktop that had them may still be on its way
  // out.
  private async claimed(
    env: string,
    files: Files,
    isOver: () => boolean
  ): Promise<Keeper> {
    const keeper = this.keeping();
    while (!keeper.claim(env, files)) {
      if (isOver()) {
        throw new JobError("taken");
      }
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await this.rest(AGAIN_MS);
    }
    return keeper;
  }

  // Claimed as if for a desktop, which none will be opened for.
  private async erase({
    agent,
    id,
    ids,
    installation,
    spoiled,
  }: Job & { op: "erase" }): Promise<Erased> {
    const until = Date.now() + (this.o.times?.openMs ?? OPEN_MS);
    const files = { agent, installation, spare: { id, n: 1 } };
    const keeper = await this.claimed(
      id,
      files,
      () => Date.now() >= until || this.o.signal.aborted
    );
    try {
      return await keeper.erase(id, { ids, spoiled });
    } finally {
      keeper.drop(id);
    }
  }

  // Or the server gave up on it.
  private isOver(env: string, until: number): boolean {
    return Date.now() >= until || !this.hold.has(env) || this.o.signal.aborted;
  }

  // A box goes to who came first among those who can use it now. Who asked for a
  // network can only once its way out is ready. Meanwhile the box goes to who
  // needs none and leaves its way out as it was, so nobody is passed over for
  // good. Without an order, who lets go of a box could take it again each time,
  // before who waits looks.
  private isFirst({ env, kind }: Asker, isReady: boolean): boolean {
    const first = [...this.askers].find(
      (one) => one.kind === kind && !one.isTrying && (isReady || !one.network)
    );
    return first?.env === env;
  }

  // Whether this box is for this one, and for nobody who came before.
  private async isFor(asker: Asker, box: AnyBox): Promise<boolean> {
    // Nobody before it could use one, whatever its way out says.
    if (!asker.network && this.isFirst(asker, true)) {
      return true;
    }
    const isReady = (await this.outOf(box)?.isReady()) === true;
    return this.isFirst(asker, isReady);
  }

  private async opened(
    asker: Asker,
    lifeMs: number,
    until: number
  ): Promise<void> {
    const { env, kind, network } = asker;
    const isOver = (): boolean => this.isOver(env, until);
    let refused = 0;
    do {
      // Found gone while it waited.
      if (network && !this.hasOut(kind)) {
        throw new JobError("offline");
      }
      const free = this.free(kind, network);
      refused = 0;
      for (const box of free) {
        // It waits here, and takes no box from the others.
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        const isFor = await this.isFor(asker, box);
        if (isOver()) {
          break;
        }
        if (!isFor) {
          continue;
        }
        asker.isTrying = true;
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        const got = await this.tried(box, { env, lifeMs, network });
        asker.isTrying = false;
        if (got === "open") {
          return;
        }
        refused += got === "unsafe" ? 1 : 0;
      }
      if (refused > 0 && refused === free.length) {
        throw new JobError("unsafe");
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await this.rest(AGAIN_MS);
    } while (!isOver());
    if (network && !(await this.answersOut(kind))) {
      throw new JobError("offline");
    }
    const kinds = [
      ...[...this.envs.values()].map((box) => box.kind),
      ...[...this.leaving].map((one) => one.kind),
    ];
    throw new JobError(kinds.includes(kind) ? "taken" : "away");
  }

  // The ones that passed their last check first, and of those the ones without
  // a way out, unless it takes one.
  private free(kind: BoxKind, network: boolean): AnyBox[] {
    const cost = (box: AnyBox): number =>
      (this.standings.get(box) === "closed" ? 0 : 2) +
      (this.outOf(box) === undefined ? 0 : 1);
    return this.o.boxes
      .filter(
        (box) =>
          box.kind === kind &&
          !this.using.has(box) &&
          (!network || this.outOf(box) !== undefined)
      )
      .toSorted((a, b) => cost(a) - cost(b));
  }

  // The way out of a box, once it is there.
  private outOf(box: AnyBox): AnyOut | undefined {
    return [...this.leading].find(
      ({ kind, name }) => kind === box.kind && name === box.name
    );
  }

  private hasOut(kind: BoxKind): boolean {
    return this.o.boxes.some(
      (box) => box.kind === kind && this.outOf(box) !== undefined
    );
  }

  // Whether one that was there still is, in use or not. The last look at them may
  // be from before it stopped.
  private async answersOut(kind: BoxKind): Promise<boolean> {
    for (let n = 0; n < LOOKS && !this.o.signal.aborted; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await this.rest(n === 0 ? 0 : AGAIN_MS);
      const outs = [...this.leading].filter((out) => out.kind === kind);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const there = await Promise.all(
        outs.map(async (out) => await out.isThere())
      );
      if (there.includes(true)) {
        return true;
      }
    }
    return false;
  }

  private async tried(
    box: AnyBox,
    o: { env: string; lifeMs: number; network: boolean }
  ): Promise<"no" | "open" | "unsafe"> {
    const { env, lifeMs, network } = o;
    // Another job took it while this one was at the box before.
    if (this.using.has(box)) {
      return "no";
    }
    this.using.add(box);
    try {
      const opened = await openClosed(box, lifeMs, env, network);
      const closed = !("open" in opened);
      this.standings.set(box, closed ? "closed" : "open");
      if (!closed) {
        this.using.delete(box);
        return "unsafe";
      }
    } catch {
      this.using.delete(box);
      return "no";
    }
    this.envs.set(env, box);
    // The server gave up on it meanwhile.
    if (!this.hold.has(env)) {
      this.end(env);
      throw new JobError("not-open");
    }
    // After the check, which finds the box as closed as any other.
    if (network && !(await this.letOut(box, env))) {
      this.end(env);
      return "no";
    }
    await this.bring(box, env);
    return "open";
  }

  // The files it begins with, before the server hears that it is open.
  private async bring(box: AnyBox, env: string): Promise<void> {
    try {
      await this.keeper?.bring(env, box);
    } catch (error) {
      this.end(env);
      throw error;
    }
    // The environment ended meanwhile.
    if (this.envs.get(env) !== box) {
      throw new JobError("not-open");
    }
  }

  private async letOut(box: AnyBox, env: string): Promise<boolean> {
    const out = this.outOf(box);
    const isOut = out !== undefined && (await letsOut(out, env));
    // The environment ended meanwhile.
    if (this.envs.get(env) !== box) {
      out?.close(env);
      throw new JobError("not-open");
    }
    if (isOut) {
      this.ways.set(env, this.wayOut(box, out, env));
    }
    return isOut;
  }

  private wayOut(box: AnyBox, out: AnyOut, env: string): WayOut {
    return new WayOut({
      ask: async (host, port) => await this.reach(env, host, port),
      call: async (signal) => await box.out(env, signal),
      env,
      kept: async () => await this.kept.list(this.server),
      out,
    });
  }

  private async reach(
    env: string,
    host: string,
    port: number
  ): Promise<RefusedFor | "yes"> {
    const res = await this.call(
      `runner/reach?env=${env}`,
      JSON.stringify({ host, port }),
      REACH_MS
    );
    const said = res.ok ? verdictOf(await res.json()) : undefined;
    if (said === undefined) {
      throw new Error("The server didn't say");
    }
    this.server = said.server;
    return said.may;
  }

  private end(env: string): void {
    const box = this.envs.get(env);
    if (box === undefined) {
      return;
    }
    this.envs.delete(env);
    this.ways.get(env)?.end();
    this.ways.delete(env);
    for (const line of this.lines.get(env) ?? []) {
      line.destroy();
    }
    this.lines.delete(env);
    // Also one that stopped answering meanwhile.
    for (const out of this.o.outs ?? []) {
      out.close(env);
    }
    const close = (): void => {
      this.using.delete(box);
      // It ends by itself at its time if it doesn't answer.
      box.close(env).catch(() => null);
    };
    const kept = this.keeper?.leave(env);
    if (kept === undefined) {
      close();
      return;
    }
    const one = { kind: box.kind, over: Promise.resolve() };
    this.leaving.add(one);
    one.over = (async (): Promise<void> => {
      try {
        await kept;
      } catch (error) {
        this.o.say(
          `${box.kind} ${box.name}: its last changes weren't kept: ${problemOf(error)}`
        );
      }
      close();
      this.leaving.delete(one);
    })();
  }

  private endAll(): void {
    this.hold.clear();
    for (const env of this.envs.keys()) {
      this.end(env);
    }
  }

  // One that was there may only be on its way back.
  private there(): AnyBox[] {
    return this.o.boxes.filter(
      (box) => this.found.has(box) || this.using.has(box) || box.isThere()
    );
  }

  // Every box before the first environment, then the ones that didn't pass:
  // a busy machine, or a box that is slow to come back, is no reason to leave
  // one out for good. Says how each one is when that changes.
  private async look(): Promise<void> {
    const left = this.there().filter(
      (box) => !this.using.has(box) && this.standings.get(box) !== "closed"
    );
    await Promise.all([
      ...(this.o.outs ?? []).map(async (out) => {
        await this.lookOut(out);
      }),
      ...left.map(async (box) => {
        this.using.add(box);
        const { says, standing } = await checked(box);
        this.using.delete(box);
        if (standing !== undefined) {
          this.standings.set(box, standing);
        }
        if (this.found.get(box) !== says) {
          this.found.set(box, says);
          this.o.say(`${box.kind} ${box.name}: ${says}`);
        }
      }),
    ]);
  }

  // Each one, in use or not. One that was there may only be coming back, and one
  // that was just ended is.
  private async lookOut(out: AnyOut): Promise<void> {
    if (this.o.refused === undefined) {
      const isThere = await out.isThere();
      // It serves nobody here, but it may have before.
      await out.renewed();
      if (isThere && !this.warned) {
        this.warned = true;
        this.o.say(UNNAMED);
      }
      return;
    }
    const isRenewed = await out.renewed();
    let is = isRenewed && (await out.isThere());
    const { openMs = OPEN_MS } = this.o.times ?? {};
    let comesMs = isRenewed ? BACK_MS : 0;
    if (this.leading.has(out)) {
      comesMs = openMs;
    }
    const until = Date.now() + comesMs;
    while (!is && Date.now() < until && !this.o.signal.aborted) {
      // oxlint-disable-next-line no-await-in-loop -- one try after the other
      await this.rest(AGAIN_MS);
      // oxlint-disable-next-line no-await-in-loop -- as above
      is = (await out.renewed()) && (await out.isThere());
    }
    this.leads(out, is);
  }

  private leads(out: AnyOut, is: boolean): void {
    if (this.leading.has(out) !== is) {
      this.leading[is ? "add" : "delete"](out);
      this.led.add(out.kind);
      this.o.say(
        `${out.kind} ${out.name}: ${is ? "has a" : "lost its"} way out`
      );
    }
  }

  private async keepLooking(): Promise<void> {
    const { lookMs = LOOK_MS } = this.o.times ?? {};
    // What starts together with the link may not have been there yet.
    let pause = Math.min(lookMs, BACK_MS);
    while (!this.o.signal.aborted) {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await this.rest(pause);
      pause = lookMs;
      if (!this.o.signal.aborted) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await this.look();
      }
    }
  }

  // ---------- the rest ----------

  // Once for each change, not for each try.
  private say(line: string): void {
    if (line !== this.lastSaid) {
      this.lastSaid = line;
      this.o.say(line);
    }
  }

  private async rest(ms: number): Promise<void> {
    if (ms > 0 && !this.o.signal.aborted) {
      await wait(ms, undefined, { signal: this.o.signal }).catch(() => null);
    }
  }
}

// Until `signal` ends it.
export const serve = async (o: ServeOptions): Promise<void> => {
  await new Link(o).run();
};
