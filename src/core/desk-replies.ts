// A reply waits outside the installation's reply slots. After it has the
// desktop, it keeps its place there while a person uses it or it waits to resume.
import { setTimeout as wait } from "node:timers/promises";

export const DESK_REPLY_LIMITS = {
  pauseMs: 10 * 60_000,
  pausesMs: 20 * 60_000,
  queue: 3,
  waitMs: 10 * 60_000,
} as const;

export type DeskReplyLimits = Record<keyof typeof DESK_REPLY_LIMITS, number>;

export interface ReplyPlace {
  give: (wake?: boolean) => void;
  take: (signal: AbortSignal) => Promise<boolean>;
}

export interface DeskReplyTurn {
  id: string;
  resumed: boolean;
  signal: AbortSignal;
  turn: number;
}

type Outcome = "busy" | "done" | "ended" | "needs-person";
type Granted = Pick<DeskReplyTurn, "id" | "turn">;

interface Request {
  agentId: string;
  personId: string;
  place: ReplyPlace;
  signal: AbortSignal;
}

interface Desktop {
  allowed: () => Promise<boolean>;
  enter: (resumed: boolean, signal: AbortSignal) => Promise<Granted | null>;
  leave: () => Promise<void>;
  ready: (resumed: boolean, signal: AbortSignal) => Promise<boolean>;
}

interface Pending {
  desktop: Desktop;
  end: AbortController;
  personId: string;
  place: ReplyPlace;
  pausedAt?: number;
  turn?: AbortController;
}

interface Line {
  active?: Pending;
  waiting: Pending[];
}

// A new round can start even if a reply to the old one comes back late.
const untilStopped = async (
  work: (signal: AbortSignal) => Promise<void>,
  signal: AbortSignal
): Promise<void> => {
  if (signal.aborted) {
    return;
  }
  // oxlint-disable-next-line promise/avoid-new -- the signal ends the round
  const over = new Promise<void>((resolve) => {
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true }
    );
  });
  await Promise.race([work(signal), over]);
};

export class DeskReplies {
  private readonly lines = new Map<string, Line>();
  private readonly limits: DeskReplyLimits;
  private changed = new AbortController();
  private stopped = false;

  constructor(limits: Partial<DeskReplyLimits> = {}) {
    this.limits = { ...DESK_REPLY_LIMITS, ...limits };
  }

  has(agentId: string): boolean {
    return this.lines.get(agentId)?.active !== undefined;
  }

  wake(): void {
    const was = this.changed;
    this.changed = new AbortController();
    was.abort();
  }

  pause(agentId: string): void {
    const active = this.lines.get(agentId)?.active;
    if (active !== undefined) {
      active.pausedAt ??= Date.now();
      active.turn?.abort();
      active.place.give();
    }
  }

  end(agentId: string): void {
    this.lines.get(agentId)?.active?.end.abort();
    this.wake();
  }

  async recheck(agentId?: string): Promise<void> {
    const lines =
      agentId === undefined
        ? [...this.lines.values()]
        : [this.lines.get(agentId)];
    const pending = lines.flatMap((line) =>
      line === undefined ? [] : [line.active, ...line.waiting]
    );
    await Promise.all(
      pending.map(async (reply) => {
        if (
          reply !== undefined &&
          !reply.end.signal.aborted &&
          !(await reply.desktop.allowed())
        ) {
          reply.end.abort();
        }
      })
    );
  }

  stop(): void {
    this.stopped = true;
    for (const { active, waiting } of this.lines.values()) {
      active?.end.abort();
      for (const pending of waiting) {
        pending.end.abort();
      }
    }
  }

  async run(
    request: Request,
    desktop: Desktop,
    work: (turn: DeskReplyTurn) => Promise<void>
  ): Promise<Outcome> {
    if (this.stopped || request.signal.aborted) {
      return "ended";
    }
    const line = this.lines.get(request.agentId) ?? { waiting: [] };
    if (
      line.waiting.filter(({ end }) => !end.signal.aborted).length >=
        this.limits.queue ||
      [...this.lines.values()].some(
        ({ active, waiting }) =>
          active?.personId === request.personId ||
          waiting.some(
            ({ end, personId }) =>
              !end.signal.aborted && personId === request.personId
          )
      )
    ) {
      return "busy";
    }
    const pending: Pending = {
      desktop,
      end: new AbortController(),
      personId: request.personId,
      place: request.place,
    };
    const signal = AbortSignal.any([request.signal, pending.end.signal]);
    this.lines.set(request.agentId, line);
    line.waiting.push(pending);
    pending.place.give();
    try {
      return await this.reply(line, pending, signal, work);
    } finally {
      pending.place.give();
      pending.turn?.abort();
      try {
        if (line.active === pending) {
          await pending.desktop.leave();
        }
      } finally {
        if (line.active === pending) {
          delete line.active;
        } else {
          line.waiting.splice(line.waiting.indexOf(pending), 1);
        }
        if (line.active === undefined && line.waiting.length === 0) {
          this.lines.delete(request.agentId);
        }
        this.wake();
      }
    }
  }

  private async reply(
    line: Line,
    pending: Pending,
    signal: AbortSignal,
    work: (turn: DeskReplyTurn) => Promise<void>
  ): Promise<Outcome> {
    const startBy = Date.now() + this.limits.waitMs;
    let paused = 0;
    let resumed = false;
    while (!signal.aborted) {
      const since = pending.pausedAt;
      const until =
        since === undefined
          ? startBy
          : since +
            Math.min(this.limits.pauseMs, this.limits.pausesMs - paused);
      // oxlint-disable-next-line no-await-in-loop -- one turn after the other
      const granted = await this.grant(line, pending, resumed, until, signal);
      if (granted === null) {
        if (signal.aborted) {
          return "ended";
        }
        return resumed ? "needs-person" : "busy";
      }
      if (since !== undefined) {
        paused += Date.now() - since;
      }
      delete pending.pausedAt;
      const { turn } = pending;
      if (turn === undefined) {
        return "ended";
      }
      const round = AbortSignal.any([signal, turn.signal]);
      const wasResumed = resumed;
      // oxlint-disable-next-line no-await-in-loop -- one turn after the other
      await untilStopped(async () => {
        await work({ ...granted, resumed: wasResumed, signal: round });
      }, round);
      if (!round.aborted) {
        return "done";
      }
      resumed = true;
    }
    return "ended";
  }

  private async grant(
    line: Line,
    pending: Pending,
    resumed: boolean,
    until: number,
    signal: AbortSignal
  ): Promise<Granted | null> {
    const stops = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(0, until - Date.now())),
    ]);
    while (!stops.aborted && Date.now() < until) {
      const changed = this.changed.signal;
      const first =
        line.active === pending ||
        (line.active === undefined && line.waiting[0] === pending);
      // oxlint-disable-next-line no-await-in-loop -- recheck only while it may still get the desktop
      const ready = first && (await pending.desktop.ready(resumed, stops));
      if (ready && !stops.aborted) {
        if (line.active !== pending) {
          line.waiting.shift();
          line.active = pending;
        }
        // oxlint-disable-next-line no-await-in-loop -- the desktop is reserved while it waits for a slot
        if (!(await pending.place.take(stops))) {
          return null;
        }
        pending.turn = new AbortController();
        const entering = AbortSignal.any([stops, pending.turn.signal]);
        // oxlint-disable-next-line no-await-in-loop -- only the first in line enters
        const granted = await pending.desktop.enter(resumed, entering);
        if (granted !== null && !entering.aborted) {
          return granted;
        }
        pending.place.give();
      }
      // Runner availability may change without a local desktop changing.
      // oxlint-disable-next-line no-await-in-loop -- either a change or a bounded wait
      await wait(Math.min(1000, Math.max(0, until - Date.now())), undefined, {
        signal: changed.aborted ? stops : AbortSignal.any([stops, changed]),
      }).catch(() => false);
    }
    return null;
  }
}
