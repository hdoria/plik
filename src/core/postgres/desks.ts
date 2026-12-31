// The desktops of an installation's agents (docs/adr/0021): who may see one and
// take it, and what each did in the team's history. Whose turn it is, is in
// ../desk-control.ts, and the box in ../../runner/desk.
//
// A desktop is open in memory only, as the rest of a runner is
// (../runners/line.ts). After a restart there is none, and what was asked of one
// before it is refused: each opening has an id of its own. Its files outlive it,
// on the runner (desk-keeping.ts).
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
import type { JobProblem } from "../../runner/wire.ts";
import { AdministrationRefusal } from "../../shared/administration";
import type { AuditKind } from "../../shared/administration";
import { BEGIN_EMPTY, DESK_LIMITS } from "../../shared/desks";
import type {
  DeskAway,
  DeskState,
  DeskStep,
  DeskView,
} from "../../shared/desks";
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
import { chosen, NONE } from "../desk-files.ts";
import { DeskReplies } from "../desk-replies.ts";
import type {
  DeskReplyLimits,
  DeskReplyTurn,
  ReplyPlace,
} from "../desk-replies.ts";
import { isAdmin } from "../policy-people";
import { DeskHands } from "../runners/desk-hands";
import { DeskScreen } from "../runners/desk-screen";
import type { Runners } from "../runners/runners.ts";
import { audit, refuse, shareAdministration } from "./administration";
import { activeAgent, presentPerson } from "./agents";
import { allowedFor, PROBLEMS } from "./computers";
import { DeskChangedError } from "./desk-changed-error";
import {
  deskFiles,
  deskHome,
  desksOnRunners,
  desksTakenBy,
  eraseDesk,
  settleDesk,
} from "./desk-homes";
import { DeskKeeping } from "./desk-keeping";
import type { Asking, Place } from "./desk-keeping";
import { drizzleOn } from "./drizzle";
import { Computer } from "./open-computer";
import { SaidRefusal } from "./said-refusal";
import { agents, computerAccess } from "./schema";
import { still as stillAllowed, transaction } from "./transaction";

const DESK = "desk";

export type DeskTimes = Partial<
  Record<
    | "checkMs"
    | "idleMs"
    | "keepMs"
    | "pictureMs"
    | "signalMs"
    | "sweepMs"
    | "watchMs",
    number
  >
>;

// What a page knows of the desktop it asks about.
export interface DeskAsk {
  agentId: string;
  id: string;
}
export type TurnAsk = DeskAsk & { turn: number };

interface DeskReplyRequest {
  agentId: string;
  conversationId: string;
  personId: string;
  replyId: string;
  permit: (c: PoolClient) => Promise<boolean>;
  place: ReplyPlace;
  signal: AbortSignal;
}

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
  // Something was last done on it.
  actedAt: number;
  readonly agentId: string;
  readonly computer: Computer;
  control: Control;
  hands: DeskHands;
  readonly here: Map<string, Here>;
  readonly id: string;
  lastReply?: Pick<DeskReplyRequest, "conversationId" | "personId">;
  // It is being closed, and doesn't yet if its files can't be kept.
  isLeaving: boolean;
  // The last copy of its files, whatever came of it. One at a time.
  keeping: Promise<boolean>;
  // What was on it when it was last kept, or was tried.
  keptAt: number;
  readonly runnerId: string;
  screen: DeskScreen;
  timer: NodeJS.Timeout;
  // The last try to keep its files failed.
  unkept: boolean;
  // Somebody last used it or watched.
  usedAt: number;
}

// Who may see an agent's desktop and take it, all in this one place: the server
// asks here at each picture and each gesture, and the page shows a desktop to
// whoever `view` says one to. The owner and administrators, for an agent that may
// use a computer. The desktop has accounts that others opened, so it takes more
// than asking the agent for work, or than having made it (docs/adr/0021).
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

// The owner and administrators, also once the agent may have no desktop: its
// files are still there.
async function isAdministrator(
  c: PoolClient,
  personId: string
): Promise<boolean> {
  const person = await presentPerson(c, personId);
  return person !== undefined && isAdmin(person);
}

// In the history first.
async function erase(
  c: PoolClient,
  o: { agentId: string; found?: Asking["found"]; personId: string }
): Promise<void> {
  const { agentId, found, personId } = o;
  // Put away or not.
  const [agent] = await drizzleOn(c)
    .select({ name: agents.name })
    .from(agents)
    .where(and(eq(agents.id, agentId), isNull(agents.deletedAt)));
  if (agent === undefined) {
    refuse("not-found");
  }
  const at = Date.now();
  await audit(c, {
    actor: personId,
    at,
    detail: { agent: agent.name },
    kind: "desk.erased",
    target: agentId,
  });
  await eraseDesk(c, agentId, { at, found });
}

const WORDS: typeof PROBLEMS = {
  ...PROBLEMS,
  "no-room": () => L("core.desks.noRoom"),
  spoiled: () => L("core.desks.spoiled"),
  unkept: () => L("core.desks.nowhere"),
} satisfies Partial<Record<JobProblem, () => string>>;

// In words, when it is the box that didn't do it.
const said = (error: unknown): unknown =>
  error instanceof JobError
    ? new SaidRefusal(WORDS[error.code] ?? (() => L("core.desks.failed")))
    : error;

// What broke because the desktop is somebody else's now says that instead.
const because = (error: unknown, still: () => void): unknown => {
  if (!(error instanceof AdministrationRefusal)) {
    still();
  }
  return said(error);
};

// Why none of these has room: only what is in use may be free soon.
const whyFull = (places: readonly Place[]): JobProblem => {
  const all = new Set(
    places
      .flatMap(({ line }) => line.boxes)
      .filter(({ kind }) => kind === DESK)
      .map(({ standing }) => standing)
  );
  if (all.has("closed")) {
    return "taken";
  }
  return all.has("open") ? "unsafe" : "away";
};

const refusalOf = (why: "busy" | "changed"): SaidRefusal =>
  why === "busy"
    ? new SaidRefusal(() => L("core.desks.busy"))
    : new DeskChangedError();

// Nobody is in control of it, or about to be. Whoever only watches doesn't keep
// it from another agent.
const isParked = ({ control, isLeaving }: Desk): boolean =>
  !isLeaving && control.to === undefined && control.standing.is !== "held";

const isDesk = (one: One | undefined): one is Desk =>
  typeof one === "object" && "computer" in one;

const isAsking = (one: One | undefined): one is Asking =>
  typeof one === "object" && "asks" in one;

// Whoever is in control of it. Nobody, when it is on its way to somebody else.
const holderOf = (one: One | undefined): string | undefined => {
  if (!isDesk(one) || one.control.standing.is !== "held") {
    return undefined;
  }
  const { standing, to } = one.control;
  return to === undefined || to.is === "hidden" ? standing.personId : undefined;
};

// Somebody else is in control of it, or it is on its way somewhere.
const isBusy = (one: One | undefined, personId: string): boolean =>
  one === "closing" ||
  one === "opening" ||
  (isDesk(one) &&
    one.computer.isOpen &&
    (one.control.to !== undefined ||
      (one.control.standing.is === "held" &&
        !isHolder(one.control, personId))));

const availableForReply = (
  { control, isLeaving }: Desk,
  resumed: boolean
): boolean => {
  const { standing, to } = control;
  return (
    !isLeaving &&
    to === undefined &&
    (standing.is === "shown" ||
      standing.is === "resting" ||
      (!resumed && standing.is === "hidden"))
  );
};

function stateOf({ control, here, id, unkept }: Desk): DeskState {
  const { standing, to, turn } = control;
  const by = to ?? standing;
  const rests = standing.is === "reply" || standing.is === "resting";
  const state = rests ? "hidden" : standing.is;
  return {
    id,
    ...(by.is === "held" ? { personId: by.personId } : {}),
    state: to === undefined ? state : "changing",
    turn,
    ...(unkept ? { unkept: true } : {}),
    watching: [...here]
      .filter(([one, { isNew }]) => !isNew && !isHolder(control, one))
      .map(([one]) => one),
  };
}

// Nobody sees it or acts on it any more.
const hush = (desk: Desk): void => {
  clearInterval(desk.timer);
  desk.hands.end();
  desk.screen.end();
};

type One = Asking | Desk | "closing" | "opening";

export class PostgresDesks {
  // Told of every change of what `view` says.
  changed?: () => void;
  // By the agent each is of.
  private readonly desks = new Map<string, One>();
  // The agents whose desktop closed for another's, until it opens again.
  private readonly gaveWay = new Set<string>();
  private readonly keeping: DeskKeeping;
  private readonly replies: DeskReplies;
  private readonly pool: Pool;
  private readonly runners: Runners;
  private readonly sweeps: NodeJS.Timeout;
  private readonly times: Required<DeskTimes>;
  private stopped = false;

  // installation: this server's, which a desktop's files are kept for.
  constructor(
    pool: Pool,
    o: {
      installation: string;
      runners: Runners;
      times?: DeskTimes;
      replies?: Partial<DeskReplyLimits>;
    }
  ) {
    this.pool = pool;
    this.runners = o.runners;
    this.keeping = new DeskKeeping(pool, o);
    this.replies = new DeskReplies(o.replies);
    this.times = { ...DESK_LIMITS, ...o.times };
    this.sweeps = setInterval(() => {
      this.sweep();
    }, this.times.sweepMs);
    this.sweeps.unref();
  }

  async view(personId: string, agentId: string): Promise<DeskView> {
    const { files, may } = await this.standing(personId, agentId);
    const there = this.desks.get(agentId);
    if (!may) {
      return { ...files, state: "none" };
    }
    if (isDesk(there) && there.computer.isOpen) {
      return stateOf(there);
    }
    if (there === "closing" || there === "opening") {
      return { state: there };
    }
    if (!this.runners.has(DESK)) {
      return { ...files, state: "none" };
    }
    if (isAsking(there)) {
      const copy = there.found?.copy;
      return {
        state: "asks",
        why: there.asks,
        ...(copy && { kept: { at: copy.at, id: copy.id } }),
      };
    }
    return {
      ...files,
      ...(this.gaveWay.has(agentId) ? { gaveWay: true } : {}),
      state: "closed",
    };
  }

  // One that is open stays as it is. files: what whoever `view` said it asks
  // chose, one copy's id or BEGIN_EMPTY.
  async open(personId: string, agentId: string, files?: string): Promise<void> {
    if (!(await this.may(personId, agentId))) {
      refuse("not-allowed");
    }
    try {
      await this.openFor({
        agentId,
        personId,
        confirm: async () => await this.may(personId, agentId, "desk.opened"),
        files,
      });
    } catch (error) {
      throw said(error);
    }
  }

  private async openFor({
    agentId,
    confirm,
    files,
    personId,
    signal,
  }: {
    agentId: string;
    confirm: () => Promise<boolean>;
    files?: string | undefined;
    personId: string;
    signal?: AbortSignal;
  }): Promise<void> {
    signal?.throwIfAborted();
    if (this.stopped) {
      throw new DeskChangedError();
    }
    const there = this.desks.get(agentId);
    if (there === "closing") {
      throw refusalOf("busy");
    }
    if (there === "opening" || (isDesk(there) && there.computer.isOpen)) {
      return;
    }
    if (isDesk(there)) {
      this.drop(there);
    }
    this.desks.set(agentId, "opening");
    this.tell();
    try {
      if (files !== undefined) {
        await this.choose({ agentId, personId }, there, files);
      }
      const desk = await this.openAnywhere(agentId, confirm, signal);
      if (this.stopped || signal?.aborted === true) {
        if (isDesk(desk)) {
          this.drop(desk);
        }
        throw new DeskChangedError();
      }
      this.desks.set(agentId, desk);
      this.gaveWay.delete(agentId);
    } catch (error) {
      this.desks.delete(agentId);
      throw error;
    } finally {
      this.tell();
    }
  }

  // Internal to the reply worker. The caller supplies its live reply check and
  // a place from that worker, the same places ordinary replies use.
  async reply(
    request: DeskReplyRequest,
    work: (turn: DeskReplyTurn) => Promise<void>
  ): ReturnType<DeskReplies["run"]> {
    const { agentId, conversationId, permit, personId, replyId } = request;
    // The requester needs permission for the computer and the reply. Viewing
    // or taking the desktop goes through mayUseDesk instead.
    const mayReply = async (c: PoolClient): Promise<boolean> => {
      const allowed = await allowedFor(c, personId);
      return allowed.includes(agentId) && (await permit(c));
    };
    const allowed = stillAllowed(this.pool, async (c) => {
      await shareAdministration(c);
      return await mayReply(c);
    });
    if (request.signal.aborted) {
      return "ended";
    }
    if (!(await allowed())) {
      refuse("not-allowed");
    }
    const known = (): Desk | undefined => {
      const desk = this.desks.get(agentId);
      return isDesk(desk) && desk.computer.isOpen ? desk : undefined;
    };
    const ready = async (
      resumed: boolean,
      signal: AbortSignal
    ): Promise<boolean> => {
      const may = await allowed();
      if (signal.aborted) {
        return false;
      }
      if (!may) {
        refuse("not-allowed");
      }
      const before = this.desks.get(agentId);
      if (!resumed && before === undefined) {
        try {
          await this.openFor({
            agentId,
            personId,
            confirm: async () =>
              await this.may(personId, agentId, "desk.opened", mayReply),
            signal,
          });
        } catch (error) {
          if (signal.aborted) {
            return false;
          }
          if (
            error instanceof JobError &&
            (error.code === "taken" || error.code === "no-room")
          ) {
            return false;
          }
          throw said(error);
        }
      }
      const desk = known();
      if (desk === undefined && isAsking(this.desks.get(agentId))) {
        throw new SaidRefusal(() => L("core.desks.nowhere"));
      }
      return desk !== undefined && availableForReply(desk, resumed);
    };
    return await this.replies.run(
      request,
      {
        allowed,
        enter: async (resumed, signal) => {
          const desk = known();
          if (
            desk === undefined ||
            signal.aborted ||
            !availableForReply(desk, resumed)
          ) {
            return null;
          }
          const fresh =
            !resumed &&
            (desk.control.standing.is === "hidden" ||
              desk.lastReply?.personId !== personId ||
              desk.lastReply.conversationId !== conversationId);
          const granted = await this.pass(
            desk,
            { do: "reply", fresh, replyId },
            async () => !signal.aborted && (await allowed()) && !signal.aborted
          );
          if (!granted) {
            if (!signal.aborted) {
              refuse("not-allowed");
            }
            return null;
          }
          desk.lastReply = { conversationId, personId };
          return { id: desk.id, turn: desk.control.turn };
        },
        leave: async () => {
          const desk = known();
          const standing = desk?.control.standing;
          if (
            desk !== undefined &&
            standing?.is === "reply" &&
            standing.replyId === replyId
          ) {
            await this.pass(desk, { do: "finish", replyId });
            await this.keep(desk);
          }
        },
        ready,
      },
      work
    );
  }

  async change(
    personId: string,
    { step, turn, ...asked }: TurnAsk & { step: DeskStep }
  ): Promise<void> {
    if (!(await this.may(personId, asked.agentId))) {
      refuse("not-allowed");
    }
    const desk = this.at(asked);
    if (step === "close" || step === "close-anyway") {
      await this.close(desk, { personId, step, turn });
    } else if (step === "take") {
      await this.take(desk, personId);
    } else if (step === "clear") {
      if (this.replies.has(desk.agentId)) {
        throw refusalOf("busy");
      }
      await this.pass(desk, { do: "clear", turn });
    } else {
      const clean = step === "return-clean";
      await this.pass(desk, {
        clean,
        do: "return",
        personId,
        reserved: this.replies.has(desk.agentId),
        turn,
      });
      void this.keep(desk);
    }
  }

  // Its files, and the desktop with them, open or not. Their runner erases them
  // as soon as it is there.
  async erase(personId: string, agentId: string): Promise<void> {
    const { mayErase } = await this.standing(personId, agentId);
    if (!mayErase) {
      refuse("not-allowed");
    }
    const lost = await this.lostBy(agentId);
    const there = this.desks.get(agentId);
    const isLost = lost !== undefined && holderOf(there) === lost;
    if (!isLost && isBusy(there, personId)) {
      throw refusalOf("busy");
    }
    // First, so that no copy gets a mark after this. The one its runner makes on
    // its way out has a mark it was given before, and goes with the others.
    if (isDesk(there)) {
      this.drop(there);
    }
    const found = isAsking(there) ? there.found : undefined;
    this.desks.set(agentId, "closing");
    this.tell();
    try {
      await (isDesk(there) ? there.keeping : undefined);
      await transaction(this.pool, async (c) => {
        await shareAdministration(c);
        if (!(await isAdministrator(c, personId))) {
          refuse("not-allowed");
        }
        await erase(c, { agentId, found, personId });
      });
    } finally {
      this.desks.delete(agentId);
      this.tell();
    }
    this.sweep(agentId);
  }

  // Whoever is in control of it, once they may not be. It may still be on its way
  // to being hidden from them.
  private async lostBy(agentId: string): Promise<string | undefined> {
    const holder = holderOf(this.desks.get(agentId));
    const isAllowed = holder === undefined || (await this.may(holder, agentId));
    return isAllowed ? undefined : holder;
  }

  // The files of the desktops on a runner, before it is removed: all of them, or
  // it says so. None is erased while another agent than those the person agreed
  // to has files there, or somebody is in control of one of them. One that gets
  // there after that isn't touched.
  async eraseOn(
    personId: string,
    runnerId: string,
    agreed: readonly string[]
  ): Promise<void> {
    const there = await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      if (!(await isAdministrator(c, personId))) {
        refuse("not-allowed");
      }
      const all = await desksOnRunners(c);
      return all.filter((one) => one.runnerId === runnerId);
    });
    const kept = there.filter(({ isLeaving }) => !isLeaving);
    if (kept.some(({ agentId }) => !agreed.includes(agentId))) {
      throw new SaidRefusal(() => L("core.desks.others"));
    }
    if (kept.some(({ agentId }) => isBusy(this.desks.get(agentId), personId))) {
      throw refusalOf("busy");
    }
    for (const { agentId } of kept) {
      // oxlint-disable-next-line no-await-in-loop -- each in its own transaction
      await this.erase(personId, agentId);
    }
    if (!(await this.keeping.clears(runnerId))) {
      throw new SaidRefusal(() => L("core.desks.notErased"));
    }
    this.tell();
  }

  // The agents on whose desktops somebody may have left an account open, for
  // whoever is about to remove them.
  async takenBy(
    personId: string,
    whose: string
  ): Promise<{ id: string; name: string }[]> {
    return await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      if (!(await isAdministrator(c, personId))) {
        refuse("not-allowed");
      }
      return await desksTakenBy(c, whose);
    });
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
      desk.actedAt = Date.now();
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
    void this.replies.recheck();
    for (const desk of this.desks.values()) {
      if (isDesk(desk)) {
        void this.lookAgain(desk);
      }
    }
  }

  // Erases what is to be, on the runners that are here: of one agent, or of all.
  // To be called when one comes too.
  sweep(agentId?: string): void {
    const all = async (): Promise<void> => {
      try {
        if (await this.keeping.sweep(agentId)) {
          this.tell();
        }
      } catch {
        // It is still written down, and is asked for again.
      }
    };
    if (this.keeping.isThere) {
      void all();
    }
  }

  stop(): void {
    this.stopped = true;
    this.replies.stop();
    clearInterval(this.sweeps);
    for (const desk of this.desks.values()) {
      if (isDesk(desk)) {
        this.drop(desk);
      }
    }
  }

  // ---------- one that is open ----------

  // Refused for one that is no longer open, whatever is open in its place.
  private at({ agentId, id }: DeskAsk): Desk {
    const desk = this.desks.get(agentId);
    if (!isDesk(desk) || desk.id !== id) {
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
    if (ask.do === "take") {
      this.replies.pause(desk.agentId);
    }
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
      if (this.desks.get(desk.agentId) === desk) {
        Object.assign(desk, this.linesFor(desk.computer, turn));
        desk.control = settle(desk.control, isGranted);
        desk.usedAt = Date.now();
        desk.actedAt = desk.usedAt;
        if (isGranted && ask.do === "take") {
          delete desk.lastReply;
          desk.here.set(ask.personId, {
            asking: 0,
            at: Date.now(),
            isNew: false,
            told: Promise.resolve(true),
          });
        }
        if (ask.do === "clear" || (ask.do === "reply" && !isGranted)) {
          delete desk.lastReply;
        }
        this.tell();
      }
    }
    return isGranted && this.desks.get(desk.agentId) === desk;
  }

  private async close(
    desk: Desk,
    o: { personId: string; step: "close" | "close-anyway"; turn: number }
  ): Promise<void> {
    const why = (): "busy" | "changed" | undefined =>
      whyOpen(desk.control, o.personId, o.turn);
    const is = why();
    if (is !== undefined) {
      throw refusalOf(is);
    }
    const left = await this.leave(desk, () => why() === undefined);
    if (left === "unkept" && o.step === "close-anyway") {
      // That may have taken long.
      if (!(await this.may(o.personId, desk.agentId))) {
        refuse("not-allowed");
      }
      if (why() !== undefined) {
        throw refusalOf("changed");
      }
      this.drop(desk);
    } else if (left === "unkept") {
      throw new SaidRefusal(() => L("core.desks.unkept"));
    } else if (left === "changed") {
      throw refusalOf("changed");
    }
  }

  // Closes it once its files are kept, and not before: until then it goes on for
  // whoever uses it. still: nobody took it meanwhile.
  private async leave(
    desk: Desk,
    still: () => boolean
  ): Promise<"changed" | "closed" | "unkept"> {
    if (desk.isLeaving) {
      return "changed";
    }
    desk.isLeaving = true;
    try {
      const isKept = await this.keep(desk);
      if (this.desks.get(desk.agentId) !== desk || !still()) {
        return "changed";
      }
      if (!isKept) {
        return "unkept";
      }
    } finally {
      desk.isLeaving = false;
    }
    hush(desk);
    this.replies.end(desk.agentId);
    this.desks.set(desk.agentId, "closing");
    this.tell();
    // With what its programs were still saving. If this fails, the runner tries
    // once more by itself, and the copy just made is there.
    await this.keep(desk, true);
    desk.computer.close();
    if (this.desks.get(desk.agentId) === "closing") {
      this.desks.delete(desk.agentId);
    }
    this.tell();
    return "closed";
  }

  // Whether its files were kept. ends: for the last time.
  private async keep(desk: Desk, ends = false): Promise<boolean> {
    const before = desk.keeping;
    desk.keptAt = Date.now();
    const kept = async (): Promise<boolean> => {
      await before;
      // It takes no mark that nothing can come of.
      if (!desk.computer.isOpen) {
        return false;
      }
      try {
        const marks = await this.keeping.marks(desk.agentId);
        const copy = await desk.computer.save({ ...marks, ends });
        await this.keeping.note(desk.agentId, copy);
        return true;
      } catch {
        return false;
      }
    };
    desk.keeping = kept();
    const isKept = await desk.keeping;
    if (desk.unkept === isKept) {
      desk.unkept = !isKept;
      this.tell();
    }
    return isKept;
  }

  // Its runner keeps its files once more on its way out, if it can.
  private drop(desk: Desk): void {
    hush(desk);
    desk.computer.close();
    if (this.desks.get(desk.agentId) === desk) {
      this.replies.end(desk.agentId);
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
      return;
    }
    await this.keep(desk);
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
    if (
      desk.here.size > 0 ||
      desk.control.to !== undefined ||
      this.replies.has(desk.agentId)
    ) {
      desk.usedAt = now;
    } else if (now - desk.usedAt > this.times.idleMs) {
      // The next try, if it can't yet, is as long after.
      desk.usedAt = now;
      const { turn } = desk.control;
      await this.leave(
        desk,
        () =>
          desk.here.size === 0 &&
          desk.control.turn === turn &&
          !this.replies.has(desk.agentId)
      );
      return;
    }
    if (desk.actedAt > desk.keptAt && now - desk.keptAt > this.times.keepMs) {
      await this.keep(desk);
    }
  }

  // At once, and not at the next time its computer asks (open-computer.ts), which
  // is what ends it if the database doesn't say now.
  private async lookAgain(desk: Desk): Promise<void> {
    try {
      const { may } = await transaction(this.pool, async (c) => ({
        may: await mayHaveDesk(c, desk.agentId),
      }));
      if (!may) {
        desk.computer.close();
      }
    } catch {
      // Nobody knows yet.
    }
    await this.look(desk);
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
    kind?: AuditKind,
    check?: (c: PoolClient) => Promise<boolean>
  ): Promise<boolean> {
    return await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      const allowed =
        check === undefined
          ? await mayUseDesk(c, { agentId, personId })
          : await check(c);
      if (!allowed) {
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

  // Whether they may use it, and for whoever may erase them, what there is of its
  // files.
  private async standing(
    personId: string,
    agentId: string
  ): Promise<{
    files?: Pick<DeskAway, "files">;
    may: boolean;
    mayErase: boolean;
  }> {
    return await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      const may = await mayUseDesk(c, { agentId, personId });
      const mayErase = await isAdministrator(c, personId);
      const files = mayErase ? await deskFiles(c, agentId) : undefined;
      return { may, mayErase, ...(files && { files: { files } }) };
    });
  }

  // ---------- opening ----------

  // What a person said of a desktop that asks. Only of the copy they were shown.
  private async choose(
    { agentId, personId }: { agentId: string; personId: string },
    asking: One | undefined,
    files: string
  ): Promise<void> {
    const found = isAsking(asking) ? asking.found : undefined;
    const isOffered = files === BEGIN_EMPTY || files === found?.copy?.id;
    if (!isAsking(asking) || !isOffered) {
      throw new DeskChangedError();
    }
    await transaction(this.pool, async (c) => {
      await shareAdministration(c);
      if (!(await mayUseDesk(c, { agentId, personId }))) {
        refuse("not-allowed");
      }
      if (files === BEGIN_EMPTY || found === undefined) {
        await erase(c, { agentId, found, personId });
        return;
      }
      const { copy: kept, runnerId } = found;
      const home = await deskHome(c, agentId);
      const known = chosen(home?.known ?? NONE, { kept, takes: true });
      await settleDesk(c, agentId, { known, runnerId });
    });
  }

  // Where its files are, or on whichever runner has room.
  private async openAnywhere(
    agentId: string,
    confirm: () => Promise<boolean>,
    signal?: AbortSignal
  ): Promise<Asking | Desk> {
    const where = await this.keeping.where(agentId);
    if ("asks" in where) {
      return where;
    }
    const { isFirst, places } = where;
    let last = new JobError(whyFull(places));
    for (const place of await this.withRoom(places, signal)) {
      if (signal?.aborted === true) {
        throw new DeskChangedError();
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- the next one only if this one had no room
        return await this.openAt({ agentId, confirm, isFirst }, place);
      } catch (error) {
        if (!(error instanceof JobError)) {
          throw error;
        }
        last = error;
      }
    }
    throw last;
  }

  // The ones with the most room first. With none, the desktop there that nobody
  // has done anything on for the longest closes, unless its files can't be kept.
  private async withRoom(
    places: Place[],
    signal?: AbortSignal
  ): Promise<Place[]> {
    const free = places
      .filter(({ line }) => line.free(DESK) > 0)
      .toSorted((a, b) => b.line.free(DESK) - a.line.free(DESK));
    if (free.length > 0) {
      return free;
    }
    const parked = [...this.desks.values()]
      .filter(isDesk)
      .filter((desk) => isParked(desk) && !this.replies.has(desk.agentId))
      .toSorted((a, b) => a.actedAt - b.actedAt);
    for (const desk of parked) {
      if (signal?.aborted === true) {
        break;
      }
      const place = places.find(({ runnerId }) => runnerId === desk.runnerId);
      const { turn } = desk.control;
      const left =
        place &&
        // oxlint-disable-next-line no-await-in-loop -- the next one only if this one stays
        (await this.leave(
          desk,
          () =>
            desk.control.turn === turn &&
            !this.replies.has(desk.agentId) &&
            signal?.aborted !== true
        ));
      if (place !== undefined && left === "closed") {
        this.gaveWay.add(desk.agentId);
        return [place];
      }
    }
    return [];
  }

  // Throws a JobError only when nobody had it there, so that another may do.
  private async openAt(
    o: { agentId: string; confirm: () => Promise<boolean>; isFirst: boolean },
    { line, runnerId }: Place
  ): Promise<Asking | Desk> {
    const { agentId, confirm, isFirst } = o;
    let files = await this.keeping.ready(agentId, runnerId);
    for (let isAgain = false; !("asks" in files); isAgain = true) {
      const computer = new Computer({
        env: randomUUID(),
        kind: DESK,
        line,
        permit: async (c) => await mayHaveDesk(c, agentId),
        pool: this.pool,
        runner: runnerId,
      });
      try {
        // oxlint-disable-next-line no-await-in-loop -- again only for a newer copy
        await computer.start(BOX_LIMITS.deskMs, files);
      } catch (error) {
        computer.close();
        const isOther = error instanceof JobError && error.code === "another";
        if (!isOther || isAgain) {
          if (isFirst) {
            // oxlint-disable-next-line no-await-in-loop -- as above
            await this.keeping.withdraw(agentId, files);
          }
          throw error;
        }
        // Its runner may have kept it once more after this last heard of it.
        // oxlint-disable-next-line no-await-in-loop -- as above
        files = await this.keeping.ready(agentId, runnerId, {
          kept: error.kept,
        });
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await computer.pass(FIRST.turn, true);
        // oxlint-disable-next-line no-await-in-loop -- as above
        if (!(await confirm())) {
          refuse("not-allowed");
        }
        return this.opened(agentId, runnerId, computer);
      } catch (error) {
        computer.close();
        throw said(error);
      }
    }
    return files;
  }

  private opened(agentId: string, runnerId: string, computer: Computer): Desk {
    const now = Date.now();
    const desk: Desk = {
      actedAt: now,
      agentId,
      computer,
      control: FIRST,
      here: new Map(),
      id: randomUUID(),
      isLeaving: false,
      keeping: Promise.resolve(true),
      keptAt: now,
      runnerId,
      timer: setInterval(() => {
        void this.replies.recheck(agentId);
        void this.look(desk);
      }, this.times.checkMs),
      unkept: false,
      usedAt: now,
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
    this.replies.wake();
    this.changed?.();
  }
}

// Only what the box knows of it, never what else came with it.
const actOf = (v: unknown, turn: number): Act | undefined =>
  typeof v === "object" && v !== null
    ? askingOf({ ...v, turn })?.act
    : undefined;
