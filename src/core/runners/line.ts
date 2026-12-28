// The server's side of one runner (docs/adr/0016): what it was asked and has
// not answered yet, and the environments open on it. It is all in
// memory, because one server answers an installation: after a restart nothing is
// open, and the links end what they still had. It knows nothing of who may use
// a computer (../postgres/computers.ts) or of HTTP (../../server/runner-door.ts).
import { randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";

import { LIVE } from "../../runner/live.ts";
import { ranOf } from "../../runner/protocol.ts";
import type { BoxKind, Ran } from "../../runner/protocol.ts";
import {
  copyOf,
  JobError,
  jobRequest,
  refusedOf,
  WIRE,
} from "../../runner/wire.ts";
import type {
  BoxState,
  Copy,
  Job,
  JobProblem,
  JobRequest,
  Next,
  Question,
  Refused,
  RefusedFor,
  StoreRequest,
} from "../../runner/wire.ts";

// How a job went, as its link said and checked against what was asked.
export interface Done {
  // Whether one of the copies to erase was there.
  erased?: boolean;
  file?: Uint8Array;
  // The copy of a desktop's files that was made, or that there is now.
  kept?: Copy | undefined;
  // A line to something in the box. Whoever asked ends it, and it is cut with
  // the environment. It closes without an error.
  live?: Duplex;
  ran?: Ran;
  // What the code was kept from, when it has a network.
  refused?: Refused[];
}

// Whether what runs in an environment may go to a place.
export type Reach = (url: URL) => Promise<RefusedFor | "yes">;

interface Asked {
  answering: boolean;
  data: Uint8Array | undefined;
  job: Job;
  reject: (error: JobError) => void;
  resolve: (done: Done) => void;
  timer: NodeJS.Timeout;
}

interface Held {
  kind: BoxKind;
  // The lines open to it.
  lives: Set<Duplex>;
  // Unset: it has no network.
  reach: Reach | undefined;
  timer: NodeJS.Timeout;
}

// After these, nobody knows what is left of an environment.
const ENDED: ReadonlySet<JobProblem> = new Set<JobProblem>([
  "away",
  "broken",
  "not-open",
  "timeout",
]);

// A line that couldn't be had, or files that couldn't be kept, change nothing in
// the environment, unless it is because there is none.
const NONE_LEFT: ReadonlySet<JobProblem> = new Set<JobProblem>([
  "away",
  "not-open",
]);

// What a link said of a job, before anything of it is believed.
type Answer =
  | { file: Uint8Array }
  | { erased?: unknown; kept?: unknown; ran?: unknown; refused?: unknown };

// A number so great leaves none for the copies after it (../desk-files.ts).
const seen = (copy: Copy): Copy => ({ ...copy, n: Math.min(copy.n, 2 ** 52) });

// Undefined: not an answer to that.
const doneOf = (job: Job, answer: Answer): Done | undefined => {
  if (job.op === "get") {
    return "file" in answer && answer.file.length <= job.most
      ? { file: answer.file }
      : undefined;
  }
  // The line itself is the only yes to one.
  if (job.op === "attach" || "file" in answer) {
    return undefined;
  }
  if (job.op === "run") {
    const ran = ranOf(answer.ran, job.output);
    return ran && { ran, refused: refusedOf(answer.refused) };
  }
  const kept = copyOf(answer.kept);
  if (job.op === "save") {
    const { id, n } = job.mark;
    return kept?.id === id && kept.n === n ? { kept } : undefined;
  }
  if (job.op === "find" || job.op === "erase") {
    return kept === undefined && answer.kept !== undefined
      ? undefined
      : {
          ...(job.op === "erase" ? { erased: answer.erased === true } : {}),
          kept: kept && seen(kept),
        };
  }
  return {};
};

// Lost its line for less than this, a link is still the one a key opens for.
const GAP_MS = 10_000;
// The same, for a link that has just come: it may be the one before, started
// again. One that is still there asks as soon as it is answered, or a second
// later if its line broke (FIRST_WAIT_MS in ../../runner/serve.ts). Silent for
// longer than this, it loses its place.
const BACK_MS = 2000;
const LOOK_MS = 50;

// The link one key opens for, and what is asked of it.
export class RunnerLine {
  boxes: BoxState[] = [];
  private readonly asked = new Map<string, Asked>();
  private readonly held = new Map<string, Held>();
  private readonly changed: () => void;
  // The ids of what the last answer gave it, until it says what came.
  private given: readonly string[] = [];
  private link: string | undefined;
  private lost: NodeJS.Timeout | undefined;
  // Something to say before the wait is over.
  private news = false;
  // The last of its questions that was read, as the link counts them.
  private nth = 0;
  // Under way at the door (runner-door.ts).
  requests = 0;
  private queue: Job[] = [];
  // The last link turned away.
  private refused: string | undefined;
  private seen = 0;
  private turn = 0;
  private wake: (() => void) | undefined;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  get connected(): boolean {
    return this.link !== undefined;
  }

  // Whether the files of the desktops there can be kept.
  get keeps(): boolean {
    return this.boxes.some((box) => box.keeps === true);
  }

  is(link: string): boolean {
    return this.link === link;
  }

  holds(env: string): boolean {
    return this.held.has(env);
  }

  // Boxes that could take one more environment, as far as is known here. With a
  // network, only one that has a way out may.
  free(kind: BoxKind, network = false): number {
    const open = [...this.held.values()].filter((h) => h.kind === kind);
    const usable = this.boxes.filter(
      (b) => b.kind === kind && b.standing === "closed"
    );
    const all = usable.length - open.length;
    return network
      ? Math.min(
          all,
          usable.filter((b) => b.network === true).length -
            open.filter((h) => h.reach !== undefined).length
        )
      : all;
  }

  // Whether any box of this kind has a way out. Undefined: nobody can say now.
  hasOut(kind: BoxKind): boolean | undefined {
    const boxes = this.boxes.filter((b) => b.kind === kind);
    return boxes.length === 0
      ? undefined
      : boxes.some((b) => b.network === true);
  }

  // ---------- the link ----------

  // Undefined: another link is using this key. A link let in, or one whose key
  // was taken away meanwhile, hears at once what to hold: nothing. So does one
  // that heard something else, whichever way the answer before was lost.
  async next(
    link: string,
    { boxes, got, hold: told }: Question,
    signal: AbortSignal
  ): Promise<Next | undefined> {
    if (!this.is(link)) {
      await this.letIn(link, signal);
    }
    // Ended, or left to the one there.
    if (!this.is(link)) {
      return this.connected ? undefined : { hold: [], jobs: [] };
    }
    // Read after one it asked later: what it says is old, and nobody waits for
    // its answer.
    if (got !== undefined && got.nth <= this.nth) {
      return { hold: [...this.held.keys()], jobs: [] };
    }
    if (got !== undefined) {
      this.nth = got.nth;
      this.came(got.jobs);
    }
    clearTimeout(this.lost);
    const differ = JSON.stringify(this.boxes) !== JSON.stringify(boxes);
    this.boxes = boxes;
    if (differ) {
      this.changed();
    }
    // One it asked before and gave up on. Nobody reads that answer.
    this.turn += 1;
    const { turn } = this;
    this.wake?.();
    if (!this.news && this.holdsOnly(told)) {
      await this.waited(signal);
    }
    // Ended, or taken by another, while it waited.
    if (!this.is(link)) {
      return this.connected ? undefined : { hold: [], jobs: [] };
    }
    const hold = [...this.held.keys()];
    if (turn !== this.turn) {
      return { hold, jobs: [] };
    }
    this.seen = signal.aborted ? 0 : Date.now();
    clearTimeout(this.lost);
    this.lost = setTimeout(() => {
      this.end();
      this.changed();
    }, WIRE.lostMs);
    if (signal.aborted) {
      return { hold, jobs: [] };
    }
    const jobs = this.queue.splice(0, WIRE.jobs);
    this.news = this.queue.length > 0;
    this.given = jobs.map(({ id }) => id);
    return { hold, jobs };
  }

  // These went out and did not arrive. Nobody knows whether they were done, so
  // they are never sent again and their environments end. One that asked for a
  // line did nothing there, whether it came or not, and one of no environment may
  // be asked again.
  undelivered(jobs: readonly Job[]): void {
    for (const { env, id, op } of jobs) {
      if (op === "attach" || env === undefined) {
        this.failed(id, "broken");
      } else {
        this.close(env);
      }
    }
  }

  // The job whose answer is coming in, for one request at a time: a file is held
  // in memory while it does. busy: another one is at it.
  answering(link: string, id: string): Job | "busy" | undefined {
    const asked = this.is(link) ? this.asked.get(id) : undefined;
    if (asked === undefined || asked.answering) {
      return asked && "busy";
    }
    asked.answering = true;
    return asked.job;
  }

  // Whether the link that calls was asked for a line, and nobody took it yet.
  expects(link: string, id: string): boolean {
    return this.is(link) && this.asked.get(id)?.job.op === "attach";
  }

  // That line, once. False: nobody waits for it any more.
  joined(link: string, id: string, live: Duplex): boolean {
    const asked = this.expects(link, id) ? this.asked.get(id) : undefined;
    const held = this.held.get(asked?.job.env ?? "");
    if (asked === undefined || held === undefined) {
      return false;
    }
    this.forget(id);
    held.lives.add(live);
    live.once("close", () => {
      held.lives.delete(live);
    });
    asked.resolve({ live });
    return true;
  }

  // The answer did not arrive whole. It may come again.
  cutShort(id: string): void {
    const asked = this.asked.get(id);
    if (asked !== undefined) {
      asked.answering = false;
    }
  }

  // The bytes a job puts in a box, once.
  data(link: string, id: string): Uint8Array | undefined {
    const asked = this.is(link) ? this.asked.get(id) : undefined;
    const data = asked?.data;
    if (asked !== undefined) {
      asked.data = undefined;
    }
    return data;
  }

  // Who says where the code of an environment may go, for the link that has it.
  reachOf(link: string, env: string): Reach | undefined {
    return this.is(link) ? this.held.get(env)?.reach : undefined;
  }

  answered(id: string, answer: Answer): void {
    const asked = this.asked.get(id);
    if (asked === undefined) {
      return;
    }
    const done = doneOf(asked.job, answer);
    if (done === undefined) {
      this.failed(id, "broken");
      return;
    }
    asked.resolve(done);
    this.forget(id);
  }

  // What only this job got wrong leaves its environment open.
  failed(id: string, code: JobProblem, kept?: Copy): void {
    const asked = this.asked.get(id);
    if (asked === undefined) {
      return;
    }
    this.forget(id);
    asked.reject(new JobError(code, kept && seen(kept)));
    const { env, op } = asked.job;
    const ended = op === "attach" || op === "save" ? NONE_LEFT : ENDED;
    // A desktop that couldn't be passed on may show what the one before left.
    const isLost = op === "pass" && code !== "invalid";
    if (env !== undefined && (op === "open" || isLost || ended.has(code))) {
      this.close(env);
    }
  }

  // ---------- the server ----------

  // Handed over when this returns. What it returns ends with the answer. The
  // environment ends with a step that isn't answered in `ms`, so that has to be
  // more than the link itself gives the step: for `pass`, more than
  // BOX_LIMITS.passMs.
  async ask(
    request: JobRequest,
    kind: BoxKind,
    o: { data?: Uint8Array; ms: number; reach?: Reach }
  ): Promise<Done> {
    const { env } = request;
    // The link would refuse it.
    if (jobRequest(request, kind) === undefined) {
      throw new JobError("invalid");
    }
    if (!this.connected) {
      throw new JobError("away");
    }
    if (request.op === "open") {
      const timer = setTimeout(() => {
        this.close(env);
      }, request.lifeMs);
      this.held.set(env, { kind, lives: new Set(), reach: o.reach, timer });
    } else if (!this.held.has(env)) {
      throw new JobError("not-open");
    } else if (request.op === "attach" && this.linesOf(env) >= LIVE.lines) {
      throw new JobError("crowded");
    }
    return await this.answerTo({ ...request, id: randomUUID(), kind }, o);
  }

  // Of the desktops' files that are kept there, whatever is open.
  async askStore(request: StoreRequest, ms: number): Promise<Done> {
    if (!this.connected) {
      throw new JobError("away");
    }
    const id = randomUUID();
    return await this.answerTo({ ...request, id, kind: "desk" }, { ms });
  }

  private async answerTo(
    job: Job,
    { data, ms }: { data?: Uint8Array; ms: number }
  ): Promise<Done> {
    // oxlint-disable-next-line promise/avoid-new -- answered by another request
    return await new Promise<Done>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failed(job.id, "timeout");
      }, ms);
      this.asked.set(job.id, {
        answering: false,
        data,
        job,
        reject,
        resolve,
        timer,
      });
      this.queue.push(job);
      this.tell();
    });
  }

  // The link hears of it with its next answer. What was asked of it fails now.
  close(env: string): void {
    const held = this.held.get(env);
    if (held === undefined) {
      return;
    }
    clearTimeout(held.timer);
    this.held.delete(env);
    for (const live of held.lives) {
      live.destroy();
    }
    this.queue = this.queue.filter((job) => job.env !== env);
    for (const [id, { job }] of this.asked) {
      if (job.env === env) {
        this.failed(id, "not-open");
      }
    }
    this.tell();
  }

  // The link is gone, or its key is.
  end(): void {
    clearTimeout(this.lost);
    this.link = undefined;
    this.boxes = [];
    this.given = [];
    this.nth = 0;
    this.queue = [];
    for (const { lives, timer } of this.held.values()) {
      clearTimeout(timer);
      for (const live of lives) {
        live.destroy();
      }
    }
    this.held.clear();
    for (const id of this.asked.keys()) {
      this.failed(id, "away");
    }
    this.tell();
    this.news = false;
  }

  // The key opens for this link, unless another one is still there. One that has
  // just stopped can look as if it were: its line takes a moment to close, or it
  // had none open. So a link that comes waits for that. The last one turned away
  // doesn't: it is a second runner, and would always be at hand to take the
  // place of the first when that one's line breaks.
  private async letIn(link: string, signal: AbortSignal): Promise<void> {
    let last = link === this.refused;
    const gap = last ? GAP_MS : BACK_MS;
    const until = Date.now() + BACK_MS;
    while (this.there(gap)) {
      if (last) {
        this.refused = link;
        return;
      }
      // After a server that stood still, what came meanwhile is only read now.
      last = Date.now() >= until;
      // oxlint-disable-next-line no-await-in-loop, promise/avoid-new -- one look after the other
      await new Promise<void>((resolve) => {
        setTimeout(resolve, LOOK_MS);
      });
      // It hung up, its key was taken away or the server is closing, or another
      // question of its own got there first.
      if (signal.aborted || !this.connected || this.is(link)) {
        return;
      }
    }
    this.end();
    this.link = link;
    this.news = true;
    this.seen = Date.now();
  }

  private there(gap: number): boolean {
    const asking = this.wake !== undefined;
    return this.connected && (asking || Date.now() - this.seen < gap);
  }

  // The door only sees an answer break off while it is being sent. Whatever the
  // system took counts as sent, read or not, so the link says which ones came.
  // Of what it says, only the ids of what it was given last are looked for.
  private came(ids: readonly string[]): void {
    const there = new Set(ids);
    const lost = this.given.flatMap((id) =>
      there.has(id) ? [] : (this.asked.get(id)?.job ?? [])
    );
    this.given = [];
    this.undelivered(lost);
  }

  // Open and asked for.
  private linesOf(env: string): number {
    const asked = [...this.asked.values()].filter(
      ({ job }) => job.env === env && job.op === "attach"
    );
    return asked.length + (this.held.get(env)?.lives.size ?? 0);
  }

  private forget(id: string): void {
    clearTimeout(this.asked.get(id)?.timer);
    this.asked.delete(id);
  }

  private holdsOnly(envs: readonly string[]): boolean {
    const said = new Set(envs);
    return said.size === this.held.size && envs.every((e) => this.held.has(e));
  }

  private tell(): void {
    this.news = true;
    this.wake?.();
  }

  private async waited(signal: AbortSignal): Promise<void> {
    // oxlint-disable-next-line promise/avoid-new -- woken by another request
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        if (this.wake === done) {
          this.wake = undefined;
        }
        resolve();
      };
      const timer = setTimeout(done, WIRE.waitMs);
      this.wake = done;
      if (signal.aborted) {
        done();
      } else {
        signal.addEventListener("abort", done, { once: true });
      }
    });
  }
}
