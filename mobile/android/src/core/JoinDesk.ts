import type { JoinDoor } from "./JoinDoor";
import { Pairing } from "./Pairing";

/**
 * Where someone with an invite is. A link for several people asks for their
 * email, the code sent to it, and a name when they are new (`email`, `code`,
 * `name`). An invite made for an address says where the code goes instead of
 * asking (`confirm`), and one that needs no code asks only for a name (`one`).
 * `no-code`: it asks for a code, and its server sends no email now. `stopped`: it
 * lets no one in anymore.
 */
export type JoinStep =
  | "code"
  | "confirm"
  | "email"
  | "name"
  | "no-code"
  | "one"
  | "reading"
  | "stopped";

/** What went wrong, for the screen to say. */
export type JoinProblem =
  | {
      readonly kind:
        | "bad-email"
        /** The code is past its time, or was used. */
        | "late"
        /** Nobody knows if they came in: another code tells. */
        | "maybe-in"
        /** The link's address leads to another one, where the app doesn't go. */
        | "moved"
        | "no-answer"
        | "no-email"
        | "no-tries"
        | "too-many"
        /** An invite for one that lets no one in anymore. */
        | "used";
    }
  | { readonly kind: "limited"; readonly minutes: number }
  | { readonly kind: "said"; readonly why: string }
  | { readonly kind: "wrong"; readonly left: number };

/** They are in: the key of this phone's own. */
export interface CameIn {
  readonly key: string;
  /** They joined now, and not signed in to an account they had. */
  readonly joined: boolean;
}

const CODE_LENGTH = 6;

/** What is typed for a code, as it goes: a space or a dash pasted with it isn't part of it. */
export const codeDigits = (typed: string): string =>
  typed.replaceAll(/\D/gu, "").slice(0, CODE_LENGTH);

/**
 * Coming in by an invite's link: what is asked, in which order, and what each
 * answer means. The screen draws what it says; `redraw` tells it to. One thing
 * is asked at a time, and a lost answer is never taken for a no.
 */
export class JoinDesk {
  step: JoinStep = "reading";
  /** Something is on its way: nothing else goes. */
  busy = false;
  problem: JoinProblem | null = null;
  /**
   * The field to go to: what the person did led to its step. Null when they are
   * already there, or when there is something to read first.
   */
  next: "code" | "email" | "name" | null = null;
  /** The invite is another one by now, and waits for another yes. */
  changed = false;
  /** Whose Tucano it is; null until the server says. */
  owner: string | null = null;
  /** What the invite says, when it asks for a code. */
  invited: Pairing.Invited | null = null;
  /** The address an invite for one was made for, in part: the code goes only there. */
  codeTo: string | null = null;
  /** It is a link for several people, and not an invite for one: each ends in its own way. */
  several = false;
  /** The name already filled in (someone invited back). */
  suggested: string | null = null;
  /** The address the code went to. */
  email = "";
  /** When another code may be asked for, in this phone's time. */
  resendAt = 0;

  readonly #door: JoinDoor;
  readonly #now: () => number;
  readonly #redraw: () => void;
  /** What the link itself says: an address may have an invite of its own. */
  #link: Pairing.Invited | null = null;
  /** The secret of this request. It goes back as it came, and nowhere else. */
  #flow: string | null = null;
  /** The address a yes went for, whose answer never came: it may have an account here by now. */
  #unsure: string | null = null;
  /** The invite is spent, maybe by them: a code goes to the email they type, without it. */
  #member = false;
  #closed = false;

  constructor(
    door: JoinDoor,
    redraw: () => void = () => {},
    now: () => number = Date.now
  ) {
    this.#door = door;
    this.#redraw = redraw;
    this.#now = now;
  }

  /** Nothing is asked by this invite now: the screen says why, and is left. */
  get over(): boolean {
    return this.step === "no-code" || this.step === "stopped";
  }

  /** Reads the invite, which spends nothing. Until the server says what it is, nothing is asked, and it may be read again. */
  async open(): Promise<void> {
    if (this.step !== "reading" || this.busy) {
      return;
    }
    await this.#ask(async () => {
      const info = await this.#door.read();
      if (info === null || typeof info === "string") {
        this.#lost(info ?? "unreachable");
      } else {
        this.#told(info);
      }
    });
  }

  /** An invite for one person: their name, and in. */
  async joinOne(name: string): Promise<CameIn | null> {
    if (this.step !== "one" || name.trim() === "") {
      return null;
    }
    return await this.#ask(async () => {
      try {
        return { joined: true, key: await this.#door.joinOne(name.trim()) };
      } catch (error) {
        this.problem = JoinDesk.#problemOf(error);
        return null;
      }
    });
  }

  /** Sends the code to the address the invite was made for. */
  async confirm(): Promise<void> {
    const to = this.codeTo;
    if (this.step === "confirm" && to !== null) {
      await this.#ask(() => this.#send(to));
    }
  }

  /** Sends a code to this address. */
  async sendCode(typed: string): Promise<void> {
    if (this.step === "email" && typed.trim() !== "") {
      await this.#ask(() => this.#send(typed.trim()));
    }
  }

  get mayResend(): boolean {
    return this.step === "code" && this.#now() >= this.resendAt;
  }

  /** Another code, to the same address. */
  async resend(): Promise<void> {
    if (this.mayResend) {
      await this.#ask(() => this.#send(this.email));
    }
  }

  /** Back to where the code is asked for: to correct the email, or to confirm it again. */
  change(): void {
    const asked = this.step === "code" || this.step === "name";
    if (asked && !this.busy) {
      this.changed = false;
      this.#restart(null);
      this.next = this.step === "email" ? "email" : null;
      this.#redraw();
    }
  }

  /** The code. Someone who has an account here is in with it. */
  async enter(typed: string): Promise<CameIn | null> {
    const code = codeDigits(typed);
    // A short one would only spend a try.
    if (this.step !== "code" || code.length < CODE_LENGTH) {
      return null;
    }
    return await this.#ask(async () => {
      if (this.#flow === null) {
        this.#restart({ kind: "late" });
        return null;
      }
      const used = await this.#door.use(this.#flow, code);
      if (used.status === "in") {
        return { joined: false, key: used.key };
      }
      if (used.status === "join") {
        this.#flow = used.flow;
        this.invited = used.invited;
        this.suggested = used.invited.name;
        this.#unsure = null;
        this.step = "name";
        this.next = "name";
      } else if (used.status === "wrong" && used.left > 0) {
        this.problem = { kind: "wrong", left: used.left };
      } else if (used.status === "wrong") {
        this.#restart({ kind: "no-tries" });
      } else if (used.status === "gone") {
        this.#restart({ kind: "late" });
      } else if (used.status === "closed") {
        this.#end("stopped");
      } else if (used.status === "no-email") {
        this.#withoutEmail();
      } else {
        this.#lost(used.status);
      }
      return null;
    });
  }

  /** The yes of someone new, by the invite on screen. */
  async join(name: string): Promise<CameIn | null> {
    const flow = this.#flow;
    if (this.step !== "name" || flow === null || name.trim() === "") {
      return null;
    }
    return await this.#ask(async () => {
      const joined = await this.#door.join(flow, name.trim());
      if (joined.status === "in") {
        return { joined: true, key: joined.key };
      }
      if (joined.status === "changed") {
        this.#flow = joined.flow;
        this.invited = joined.invited;
        this.#unsure = null;
        this.changed = true;
      } else if (joined.status === "no-email") {
        this.#withoutEmail();
      } else if (joined.status !== "refused") {
        if (joined.status !== "too-many") {
          this.#unsure = this.email.toLowerCase();
        }
        this.#lost(joined.status);
      } else if (this.#unsure !== null) {
        // The server takes the same yes again for a few seconds only (docs/adr/0013).
        // After that it refuses one that went through, and a new code opens the account.
        this.#restart({ kind: "maybe-in" });
      } else {
        this.problem = { kind: "said", why: joined.why };
      }
      return null;
    });
  }

  /** The person left: an answer still on its way changes nothing here. A key in it is still theirs. */
  close(): void {
    this.#closed = true;
    this.#flow = null;
  }

  // ---------- inside ----------

  async #ask<T>(what: () => Promise<T>): Promise<T | null> {
    if (this.busy || this.#closed) {
      return null;
    }
    this.busy = true;
    this.problem = null;
    this.changed = false;
    this.next = null;
    this.#redraw();
    try {
      return await what();
    } finally {
      this.busy = false;
      if (!this.#closed) {
        this.#redraw();
      }
    }
  }

  /** What the server said of the invite. Only here is it decided whether it asks for a code: the rest goes by `step`. */
  #told({ name, own, owner, shared }: Pairing.InviteInfo): void {
    this.owner = owner;
    this.suggested = name;
    this.several = shared !== null;
    if (shared === "stopped" || own === "stopped") {
      this.#end("stopped");
      return;
    }
    if (shared === "no-code" || own === "no-code") {
      this.#end("no-code");
      return;
    }
    this.codeTo = own?.codeTo ?? null;
    this.invited = own?.invited ?? shared;
    this.#link = this.invited;
    this.step = this.invited === null ? "one" : this.#start;
  }

  /** Where the code is asked for. */
  get #start(): "confirm" | "email" {
    return this.codeTo === null ? "email" : "confirm";
  }

  async #send(email: string): Promise<void> {
    const own = this.codeTo !== null;
    let asked = this.#member
      ? await this.#door.askMember(email, this.#flow)
      : await this.#door.ask(own ? null : email, this.#flow);
    const maybeIn = email.toLowerCase() === this.#unsure;
    if (asked.status === "closed" && maybeIn && !this.#closed) {
      // The invite is over, but they may have joined by it before.
      if (own) {
        // This phone knows only part of their address.
        this.codeTo = null;
        this.#member = true;
        this.#restart({ kind: "maybe-in" });
        return;
      }
      asked = await this.#door.askMember(email, this.#flow);
    }
    if (asked.status === "sent") {
      this.#flow = asked.flow ?? this.#flow;
      this.email = email;
      this.resendAt = this.#now() + asked.resendIn * 1000;
      this.next = this.step === "code" ? null : "code";
      this.step = "code";
    } else if (asked.status === "limited") {
      const minutes = Math.max(1, Math.ceil(asked.retryIn / 60));
      this.problem = { kind: "limited", minutes };
    } else if (asked.status === "closed") {
      this.#end("stopped");
    } else if (asked.status === "no-email") {
      this.#withoutEmail();
    } else {
      this.#lost(asked.status);
    }
  }

  /** No code goes now, so the invite waits. Someone who may be in already needs the code, and not another invite. */
  #withoutEmail(): void {
    if (this.#unsure === null) {
      this.#end("no-code");
    } else {
      this.problem = { kind: "no-email" };
    }
  }

  #lost(status: "bad-email" | "moved" | "too-many" | "unreachable"): void {
    this.problem = { kind: status === "unreachable" ? "no-answer" : status };
  }

  /** From the start again: this request is over. */
  #restart(problem: JoinProblem | null): void {
    this.#flow = null;
    this.invited = this.#link;
    this.step = this.#start;
    this.problem = problem;
  }

  #end(step: "no-code" | "stopped"): void {
    this.#flow = null;
    this.invited = null;
    this.step = step;
  }

  static #problemOf(error: unknown): JoinProblem {
    if (error instanceof Pairing.RedeemError.Said) {
      return { kind: "said", why: error.why };
    }
    return {
      kind: error instanceof Pairing.RedeemError.Refused ? "used" : "no-answer",
    };
  }
}
