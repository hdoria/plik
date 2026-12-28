// The desktops of an installation's agents (docs/adr/0021): who may see one and
// take it, and what each did in the team's history. Whose turn it is, is in
// ../desk-control.ts, and the box in ../../runner/desk.
//
// A desktop is open in memory only, as the rest of a runner is
// (../runners/line.ts). After a restart there is none, and what was asked of one
// before it is refused: each opening has an id of its own.
//
// Nothing that is typed is kept, logged or put in an error, and no picture is
// kept past the newest one.
import { randomUUID } from "node:crypto";

import { and, eq, isNull } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { askingOf } from "../../runner/desk/acts.ts";
import type { Act } from "../../runner/desk/acts.ts";
import type { Picture } from "../../runner/desk/picture.ts";
import { BOX_LIMITS } from "../../runner/protocol.ts";
import { JobError } from "../../runner/wire.ts";
import { AdministrationRefusal } from "../../shared/administration";
import type { AuditKind } from "../../shared/administration";
import { DESK_LIMITS } from "../../shared/desks";
import type { DeskState, DeskStep, DeskView } from "../../shared/desks";
import { L } from "../../shared/lang";
import {
  acts,
  begin,
  FIRST,
  isHolder,
  sees,
  settle,
  whyOpen,
} from "../desk-control";
import type { Ask, Control } from "../desk-control";
import { isAdmin } from "../policy-people";
import { DeskHands } from "../runners/desk-hands";
import { DeskScreen } from "../runners/desk-screen";
import type { RunnerLine } from "../runners/line.ts";
import type { Runners } from "../runners/runners.ts";
import { audit, refuse, shareAdministration } from "./administration";
import { activeAgent, presentPerson } from "./agents";
import { allowedFor, PROBLEMS } from "./computers";
import { DeskChangedError } from "./desk-changed-error";
import { drizzleOn } from "./drizzle";
import { Computer } from "./open-computer";
import { SaidRefusal } from "./said-refusal";
import { agents, computerAccess } from "./schema";
import { transaction } from "./transaction";

const DESK = "desk";

export type DeskTimes = Partial<
  Record<"checkMs" | "idleMs" | "pictureMs" | "signalMs" | "watchMs", number>
>;

// What a page knows of the desktop it asks about.
export interface DeskAsk {
  agentId: string;
  id: string;
}
export type TurnAsk = DeskAsk & { turn: number };

// Somebody who sees it.
interface Here {
  // Requests of theirs under way.
  asking: number;
  // The end of the last one.
  at: number;
  // Nobody was told of them yet.
  isNew: boolean;
  // Whether the history has it. No picture goes to them before.
  told: Promise<boolean>;
}

interface Desk {
  readonly agentId: string;
  readonly computer: Computer;
  control: Control;
  hands: DeskHands;
  readonly here: Map<string, Here>;
  readonly id: string;
  screen: DeskScreen;
  timer: NodeJS.Timeout;
  // Somebody last used it or watched.
  usedAt: number;
}

// Who may see an agent's desktop and take it, all in this one place: the server
// asks here at each picture and each gesture, and the page shows a desktop to
// whoever `view` says one to. The owner and administrators, for an agent that may
// use a computer. The desktop has accounts that others opened, so it takes more
// than asking the agent for work. Whether whoever made the agent may too, without
// being an administrator, isn't decided yet (docs/adr/0021): for now, no.
export async function mayUseDesk(
  c: PoolClient,
  who: { agentId: string; personId: string }
): Promise<boolean> {
  const person = await presentPerson(c, who.personId);
  if (person === undefined || !isAdmin(person)) {
    return false;
  }
  const allowed = await allowedFor(c, who.personId);
  return allowed.includes(who.agentId);
}

// Whether the agent may still have one at all, whoever opened it. A pause of the
// agents doesn't end it: what is on it is people's.
async function mayHaveDesk(c: PoolClient, agentId: string): Promise<boolean> {
  const found = await drizzleOn(c)
    .select({ id: agents.id })
    .from(computerAccess)
    .innerJoin(agents, eq(agents.id, computerAccess.agentId))
    .where(and(eq(agents.id, agentId), isNull(agents.archivedAt)));
  return found.length > 0;
}

// In words, when it is the box that didn't do it.
const said = (error: unknown): unknown =>
  error instanceof JobError
    ? new SaidRefusal(PROBLEMS[error.code] ?? (() => L("core.desks.failed")))
    : error;

// What broke because the desktop is somebody else's now says that instead.
const because = (error: unknown, still: () => void): unknown => {
  if (!(error instanceof AdministrationRefusal)) {
    still();
  }
  return said(error);
};

const refusalOf = (why: "busy" | "changed"): SaidRefusal =>
  why === "busy"
    ? new SaidRefusal(() => L("core.desks.busy"))
    : new DeskChangedError();

function stateOf({ control, here, id }: Desk): DeskState {
  const { standing, to, turn } = control;
  const by = to ?? standing;
  return {
    id,
    ...(by.is === "held" ? { personId: by.personId } : {}),
    state: to === undefined ? standing.is : "changing",
    turn,
    watching: [...here]
      .filter(([one, { isNew }]) => !isNew && !isHolder(control, one))
      .map(([one]) => one),
  };
}

export class PostgresDesks {
  // Told of every change of what `view` says.
  changed?: () => void;
  // By the agent each is of.
  private readonly desks = new Map<string, Desk | "opening">();
  private readonly pool: Pool;
  private readonly runners: Runners;
  private readonly times: Required<DeskTimes>;

  constructor(pool: Pool, o: { runners: Runners; times?: DeskTimes }) {
    this.pool = pool;
    this.runners = o.runners;
    this.times = { ...DESK_LIMITS, ...o.times };
  }

  async view(personId: string, agentId: string): Promise<DeskView> {
    if (!(await this.may(personId, agentId))) {
      return { state: "none" };
    }
    const desk = this.desks.get(agentId);
    if (desk === "opening") {
      return { state: "opening" };
    }
    if (desk?.computer.isOpen === true) {
      return stateOf(desk);
    }
    return { state: this.runners.has(DESK) ? "closed" : "none" };
  }

  // One that is open stays as it is.
  async open(personId: string, agentId: string): Promise<void> {
    if (!(await this.may(personId, agentId))) {
      refuse("not-allowed");
    }
    const there = this.desks.get(agentId);
    if (there === "opening" || there?.computer.isOpen === true) {
      return;
    }
    if (there !== undefined) {
      this.drop(there);
    }
    this.desks.set(agentId, "opening");
    this.tell();
    try {
      this.desks.set(agentId, await this.openAnywhere(personId, agentId));
    } catch (error) {
      this.desks.delete(agentId);
      throw said(error);
    } finally {
      this.tell();
    }
  }

  async change(
    personId: string,
    { step, turn, ...asked }: TurnAsk & { step: DeskStep }
  ): Promise<void> {
    if (!(await this.may(personId, asked.agentId))) {
      refuse("not-allowed");
    }
    const desk = this.at(asked);
    if (step === "close") {
      this.close(desk, personId, turn);
    } else if (step === "take") {
      await this.take(desk, personId);
    } else if (step === "clear") {
      await this.pass(desk, { do: "clear", turn });
    } else {
      const clean = step === "return-clean";
      await this.pass(desk, { clean, do: "return", personId, turn });
    }
  }

  // The picture after the last this person saw, once there is one. Undefined:
  // nothing changed for a while.
  async picture(
    personId: string,
    { after, turn, ...asked }: TurnAsk & { after: number }
  ): Promise<Picture | undefined> {
    const desk = this.at(asked);
    const see = (): void => {
      if (!sees(this.at(asked).control, personId, turn)) {
        throw new DeskChangedError();
      }
    };
    see();
    const { screen } = desk;
    const here = desk.here.get(personId) ?? this.comes(desk, personId);
    here.asking += 1;
    try {
      await this.enters(desk, personId, here);
      await this.stays(desk, personId);
      see();
      const picture = await screen.after(after);
      // Again, for whoever lost it while the picture was on its way.
      await this.stays(desk, personId);
      see();
      return picture;
    } catch (error) {
      throw because(error, see);
    } finally {
      here.asking -= 1;
      here.at = Date.now();
    }
  }

  // In their order, all of them or none when one is not what a hand may do.
  async act(
    personId: string,
    { all, turn, ...asked }: TurnAsk & { all: readonly unknown[] }
  ): Promise<void> {
    const known = all.map((one) => actOf(one, turn));
    const wanted = known.filter((one) => one !== undefined);
    if (wanted.length !== all.length || all.length > DESK_LIMITS.acts) {
      refuse("invalid");
    }
    const desk = this.at(asked);
    const hold = (): void => {
      if (!acts(this.at(asked).control, personId, turn)) {
        throw new DeskChangedError();
      }
    };
    hold();
    const here = desk.here.get(personId);
    // Under way, it is a sign of them too, however long it takes.
    if (here !== undefined) {
      here.asking += 1;
    }
    try {
      await desk.hands.do(wanted, async () => {
        await this.stays(desk, personId);
        hold();
      });
      desk.screen.hurry();
    } catch (error) {
      throw because(error, hold);
    } finally {
      if (here !== undefined) {
        here.asking -= 1;
        here.at = Date.now();
      }
    }
  }

  // Who may do what may have changed.
  recheck(): void {
    for (const desk of this.desks.values()) {
      if (desk !== "opening") {
        void this.look(desk);
      }
    }
  }

  stop(): void {
    for (const desk of this.desks.values()) {
      if (desk !== "opening") {
        this.drop(desk);
      }
    }
  }

  // ---------- one that is open ----------

  // Refused for one that is no longer open, whatever is open in its place.
  private at({ agentId, id }: DeskAsk): Desk {
    const desk = this.desks.get(agentId);
    if (desk === undefined || desk === "opening" || desk.id !== id) {
      throw new DeskChangedError();
    }
    if (!desk.computer.isOpen) {
      this.drop(desk);
      throw new DeskChangedError();
    }
    return desk;
  }

  private async take(desk: Desk, personId: string): Promise<void> {
    if (isHolder(desk.control, personId) && desk.control.to === undefined) {
      return;
    }
    // In the history before any of it is theirs.
    const isGranted = await this.pass(
      desk,
      { do: "take", personId },
      async () => await this.may(personId, desk.agentId, "desk.taken")
    );
    if (!isGranted) {
      refuse("not-allowed");
    }
  }

  // Whoever had it stops here, before anything is waited for. If the box doesn't
  // say that it was passed on, it closes.
  private async pass(
    desk: Desk,
    ask: Ask,
    grant: () => Promise<boolean> = async () => await Promise.resolve(true)
  ): Promise<boolean> {
    const began = begin(desk.control, ask);
    if (typeof began === "string") {
      throw refusalOf(began);
    }
    const { turn } = began.control;
    desk.control = began.control;
    desk.hands.end();
    desk.screen.end();
    desk.here.clear();
    this.tell();
    try {
      await desk.computer.pass(turn, began.fresh);
    } catch (error) {
      this.drop(desk);
      throw said(error);
    }
    let isGranted = false;
    try {
      isGranted = await grant();
    } finally {
      Object.assign(desk, this.linesFor(desk.computer, turn));
      desk.control = settle(desk.control, isGranted);
      desk.usedAt = Date.now();
      if (isGranted && ask.do === "take") {
        const told = Promise.resolve(true);
        desk.here.set(ask.personId, {
          asking: 0,
          at: Date.now(),
          isNew: false,
          told,
        });
      }
      this.tell();
    }
    return isGranted;
  }

  private close(desk: Desk, personId: string, turn: number): void {
    const why = whyOpen(desk.control, personId, turn);
    if (why !== undefined) {
      throw refusalOf(why);
    }
    this.drop(desk);
  }

  private drop(desk: Desk): void {
    clearInterval(desk.timer);
    desk.hands.end();
    desk.screen.end();
    desk.computer.close();
    if (this.desks.get(desk.agentId) === desk) {
      this.desks.delete(desk.agentId);
      this.tell();
    }
  }

  // ---------- who sees it ----------

  // From the first picture they ask for until they stop asking.
  private comes(desk: Desk, personId: string): Here {
    const told = this.may(personId, desk.agentId, "desk.watched");
    const here = { asking: 0, at: Date.now(), isNew: true, told };
    desk.here.set(personId, here);
    return here;
  }

  private async enters(
    desk: Desk,
    personId: string,
    here: Here
  ): Promise<void> {
    let isTold = false;
    try {
      isTold = await here.told;
    } finally {
      // The next request asks again.
      if (!isTold && desk.here.get(personId) === here) {
        this.leaves(desk, personId);
      }
    }
    if (!isTold) {
      refuse("not-allowed");
    }
    if (here.isNew) {
      here.isNew = false;
      this.tell();
    }
  }

  // Throws for whoever may no longer, and they leave.
  private async stays(desk: Desk, personId: string): Promise<void> {
    if (!(await this.may(personId, desk.agentId))) {
      this.leaves(desk, personId);
      refuse("not-allowed");
    }
  }

  // Without having given it back, whoever was in control leaves it hidden.
  private leaves(desk: Desk, personId: string): void {
    desk.here.delete(personId);
    if (isHolder(desk.control, personId) && desk.control.to === undefined) {
      void this.hide(desk);
    }
    this.tell();
  }

  private async hide(desk: Desk): Promise<void> {
    try {
      await this.pass(desk, { do: "hide" });
    } catch {
      // It closed instead.
    }
  }

  private async look(desk: Desk): Promise<void> {
    if (!desk.computer.isOpen) {
      this.drop(desk);
      return;
    }
    const people = [...desk.here.keys()];
    const allowed = await this.allowed(desk.agentId, people);
    if (this.desks.get(desk.agentId) !== desk) {
      return;
    }
    const now = Date.now();
    for (const [personId, { asking, at }] of desk.here) {
      const most = isHolder(desk.control, personId)
        ? this.times.signalMs
        : this.times.watchMs;
      const isGone = asking === 0 && now - at > most;
      if (isGone || (people.includes(personId) && !allowed.has(personId))) {
        this.leaves(desk, personId);
      }
    }
    if (desk.here.size > 0 || desk.control.to !== undefined) {
      desk.usedAt = now;
    } else if (now - desk.usedAt > this.times.idleMs) {
      this.drop(desk);
    }
  }

  // Those of them who may. Nobody, when the database doesn't say.
  private async allowed(
    agentId: string,
    people: readonly string[]
  ): Promise<ReadonlySet<string>> {
    const may = new Set<string>();
    try {
      for (const personId of people) {
        // oxlint-disable-next-line no-await-in-loop -- few, and one connection at a time
        if (await this.may(personId, agentId)) {
          may.add(personId);
        }
      }
    } catch {
      return new Set();
    }
    return may;
  }

  // Under the lock that a change of who may do what waits for. kind: they may,
  // and the history says so before anything comes of it.
  private async may(
    personId: string,
    agentId: string,
    kind?: AuditKind
  ): Promise<boolean> {
    return await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      if (!(await mayUseDesk(c, { agentId, personId }))) {
        return false;
      }
      if (kind !== undefined) {
        const agent = await activeAgent(c, agentId);
        await audit(c, {
          actor: personId,
          at: Date.now(),
          detail: { agent: agent?.name ?? "" },
          kind,
          target: agentId,
        });
      }
      return true;
    });
  }

  // ---------- opening ----------

  // On whichever runner has room.
  private async openAnywhere(personId: string, agentId: string): Promise<Desk> {
    let last = new JobError(this.runners.without(DESK));
    for (const [runner, line] of this.runners.withRoom(DESK)) {
      const computer = this.on(runner, line, agentId);
      try {
        // oxlint-disable-next-line no-await-in-loop -- the next one only if this one had no room
        await computer.start(BOX_LIMITS.deskMs);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await computer.pass(FIRST.turn, true);
        // oxlint-disable-next-line no-await-in-loop -- as above
        if (!(await this.may(personId, agentId, "desk.opened"))) {
          refuse("not-allowed");
        }
        return this.opened(agentId, computer);
      } catch (error) {
        computer.close();
        if (!(error instanceof JobError)) {
          throw error;
        }
        last = error;
      }
    }
    throw last;
  }

  private on(runner: string, line: RunnerLine, agentId: string): Computer {
    return new Computer({
      env: randomUUID(),
      kind: DESK,
      line,
      permit: async (c) => await mayHaveDesk(c, agentId),
      pool: this.pool,
      runner,
    });
  }

  private opened(agentId: string, computer: Computer): Desk {
    const desk: Desk = {
      agentId,
      computer,
      control: FIRST,
      here: new Map(),
      id: randomUUID(),
      timer: setInterval(() => {
        void this.look(desk);
      }, this.times.checkMs),
      usedAt: Date.now(),
      ...this.linesFor(computer, FIRST.turn),
    };
    desk.timer.unref();
    return desk;
  }

  private linesFor(
    computer: Computer,
    turn: number
  ): Pick<Desk, "hands" | "screen"> {
    return {
      hands: new DeskHands(async () => await computer.attach("hands"), {
        most: DESK_LIMITS.waiting,
        turn,
      }),
      screen: new DeskScreen(async () => await computer.attach("screen"), {
        pictureMs: this.times.pictureMs,
        turn,
      }),
    };
  }

  private tell(): void {
    this.changed?.();
  }
}

// Only what the box knows of it, never what else came with it.
const actOf = (v: unknown, turn: number): Act | undefined =>
  typeof v === "object" && v !== null
    ? askingOf({ ...v, turn })?.act
    : undefined;
