// An email code proves an address, not access to any particular installation.
// A restart forgets pending codes and choices. Devices belong to the spaces.
import { randomBytes, randomInt } from "node:crypto";

import type { Mail } from "../core/mail/mailer";
import { hashSecret } from "../core/people-rules";
import { networkOf } from "../core/postgres/email-limits";
import { emailSecrets, sameText } from "../core/postgres/email-secrets";
import type { Lang } from "../shared/lang";
import { typedCode } from "../shared/sign-in-email";
import type { Role } from "../shared/types";
import type { DirectoryConfig, Space } from "./cloud-config";
import type { CloudDirectory, Membership } from "./cloud-directory";
import { emailText } from "./sign-in-email";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LIFETIME = 10 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const newToken = (): string => randomBytes(32).toString("base64url");

interface RequestCode {
  device: string;
  email: string;
  flow?: string;
  ip: string;
  lang: Lang;
}

type Asked =
  | { email: string; expiresIn: number; resendIn: number; flow: string }
  | { retryIn: number };

interface Seat extends Membership {
  space: Space;
  spent?: boolean;
  issued?: boolean;
}
interface Challenge {
  email: string;
  expires: number;
  attempts: number;
  checking?: boolean;
  digest: string;
  seats: Seat[];
}

interface Choice {
  request: string;
  email: string;
  expires: number;
  seats: Seat[];
}

export interface Listed {
  id: string;
  name: string;
  origin: string;
  role: Role;
}

export type Proof =
  | { selection: string; spaces: Listed[] }
  | { error: "gone" | "unavailable" }
  | { error: "code"; left: number };
interface Options {
  directory: CloudDirectory;
  now?: () => number;
  send: (mail: Mail) => Promise<void>;
  warn?: (event: "lookup" | "mail") => void;
}

const listed = ({ space: { id, name, origin }, role }: Seat): Listed => ({
  id,
  name,
  origin,
  role,
});
const inSeconds = (ms: number): number => Math.max(0, Math.ceil(ms / SECOND));

function expire(slots: Map<string, { expires: number }>, now: number): void {
  for (const [id, value] of slots) {
    if (value.expires <= now) {
      slots.delete(id);
    }
  }
}

function limiter() {
  const counts = new Map<string, { expires: number; count: number }>();

  return (email: string, ip: string, now: number): number => {
    const network = networkOf(ip);
    const limits: [string, number, number][] = [
      [`pair:${network}:${email}`, 5, HOUR],
      [`daily-pair:${network}:${email}`, 10, DAY],
      [`daily-email:${email}`, 60, DAY],
      [`network:${network}`, 40, 15 * MINUTE],
      [`email:${email}`, 30, HOUR],
      ["all", 3000, HOUR],
    ];
    expire(counts, now);
    for (const [id, max] of limits) {
      const value = counts.get(id);
      if (value && value.count >= max) {
        return inSeconds(value.expires - now);
      }
    }
    for (const [id, , period] of limits) {
      const value = counts.get(id) ?? { expires: now + period, count: 0 };
      value.count += 1;
      counts.set(id, value);
    }
    return 0;
  };
}

export class CloudEntry {
  readonly #pending = new Map<string, Challenge>();
  readonly #choices = new Map<string, Choice>();
  readonly #limits = limiter();
  readonly #work = new Set<Promise<void>>();
  readonly #secret = emailSecrets(randomBytes(32), "cloud");
  readonly #options: Options;
  readonly #now: () => number;
  readonly #config: DirectoryConfig;

  constructor(config: DirectoryConfig, options: Options) {
    this.#options = options;
    this.#config = config;
    this.#now = options.now ?? Date.now;
  }

  sweep(): void {
    const now = this.#now();
    expire(this.#pending, now);
    expire(this.#choices, now);
  }

  async settle(): Promise<void> {
    await Promise.all(this.#work);
  }

  pending(flow: string) {
    this.sweep();
    const step = this.#pending.get(hashSecret(flow));
    return (
      step && {
        email: step.email,
        resendIn: inSeconds(step.expires - LIFETIME + MINUTE - this.#now()),
      }
    );
  }

  // The only users of an address are opted-in installations operated by
  // this portal. An unavailable one cannot open or grant access to another.
  async #seats(
    email: string,
    spaces: Space[],
    previous?: Seat[]
  ): Promise<Seat[]> {
    const results = await Promise.allSettled(
      spaces.map(async (space): Promise<Seat | undefined> => {
        const member = await this.#options.directory.lookup(space, email);
        if (!member) {
          return undefined;
        }
        if (
          previous !== undefined &&
          !previous.some((s) => s.space === space && s.stamp === member.stamp)
        ) {
          return undefined;
        }
        return { ...member, space };
      })
    );
    if (results.some((r) => r.status === "rejected")) {
      this.#options.warn?.("lookup");
    }
    if (results.length > 0 && results.every((r) => r.status === "rejected")) {
      throw new Error("Directory unavailable");
    }
    return results.flatMap((r) =>
      r.status === "fulfilled" && r.value ? [r.value] : []
    );
  }

  // The reply to "send" never waits for discovery or SMTP. In particular, an
  // address with no membership takes exactly the same route to the code page.
  async #deliver(
    request: RequestCode,
    id: string,
    code: string
  ): Promise<void> {
    const { email, lang, device } = request;
    const seats = await this.#seats(email, this.#config.spaces);
    const step = this.#pending.get(id);
    if (!step || seats.length === 0 || step.expires <= this.#now()) {
      return;
    }
    step.seats = seats;
    await this.#options.send({
      to: email,
      ...emailText({ code, device, kind: "sign-in", lang }),
    });
  }

  ask(request: RequestCode): Asked {
    const { flow: previous, email, ip } = request;
    const now = this.#now();
    this.sweep();
    const before =
      previous === undefined
        ? undefined
        : this.#pending.get(hashSecret(previous));
    if (
      before?.email === email &&
      before.checking !== true &&
      previous !== undefined &&
      now < before.expires - LIFETIME + MINUTE
    ) {
      return {
        email,
        flow: previous,
        expiresIn: inSeconds(before.expires - now),
        resendIn: inSeconds(before.expires - LIFETIME + MINUTE - now),
      };
    }
    if (this.#work.size >= 32) {
      return { retryIn: 60 };
    }
    const retryIn = this.#limits(this.#secret.mark("address", email), ip, now);
    if (retryIn) {
      return { retryIn };
    }
    if (previous !== undefined) {
      this.cancel(previous);
    }
    const flow = newToken();
    const id = hashSecret(flow);
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    this.#pending.set(id, {
      email,
      expires: now + LIFETIME,
      attempts: 0,
      digest: this.#secret.codeHash(id, code),
      seats: [],
    });
    const work = this.#deliver(request, id, code).catch(() =>
      this.#options.warn?.("mail")
    );
    this.#work.add(work);
    void work.finally(() => {
      this.#work.delete(work);
    });
    return {
      email,
      flow,
      expiresIn: LIFETIME / SECOND,
      resendIn: MINUTE / SECOND,
    };
  }

  async prove(flow: string, typed: string): Promise<Proof> {
    this.sweep();
    const id = hashSecret(flow);
    const step = this.#pending.get(id);
    if (!step || step.checking === true) {
      return { error: "gone" };
    }
    const digest = this.#secret.codeHash(id, typedCode(typed) ?? "");
    if (!sameText(digest, step.digest) || step.seats.length === 0) {
      step.attempts += 1;
      const left = 5 - step.attempts;
      if (left <= 0) {
        this.#pending.delete(id);
      }
      return { error: "code", left };
    }
    // Reserve the proof before the first await, including against a double click.
    step.checking = true;
    const { email } = step;
    const seats = await this.#seats(
      email,
      step.seats.map((s) => s.space),
      step.seats
    ).catch(() => null);
    if (!this.#pending.delete(id) || step.expires <= this.#now()) {
      return { error: "gone" };
    }
    if (!seats) {
      return { error: "unavailable" };
    }
    if (!seats.length) {
      return { error: "gone" };
    }
    const selection = newToken();
    this.#choices.set(hashSecret(selection), {
      request: id,
      email,
      expires: this.#now() + LIFETIME,
      seats,
    });
    return { selection, spaces: seats.map(listed) };
  }

  list(selection: string) {
    this.sweep();
    const choice = this.#choices.get(hashSecret(selection));
    return choice?.seats
      .filter((s) => s.spent !== true || s.issued === true)
      .map(listed);
  }

  // The ticket was spent. On a return visit the installation may only
  // recognize the device cookie that is already there, never issue a new key.
  resume(
    selection: string,
    id: string
  ): { resume: string; origin: string; name: string } | undefined {
    this.sweep();
    const seat = this.#choices
      .get(hashSecret(selection))
      ?.seats.find((s) => s.space.id === id);
    if (seat?.issued !== true) {
      return undefined;
    }
    return {
      name: seat.space.name,
      origin: seat.space.origin,
      resume: hashSecret(`resume:${seat.stamp}`),
    };
  }

  // The same browser can change addresses in another tab during discovery
  // or while we wait for a single space's admission ticket.
  cancel(flow: string): void {
    const request = hashSecret(flow);
    this.#pending.delete(request);
    for (const [id, value] of this.#choices) {
      if (value.request === request) {
        this.#choices.delete(id);
      }
    }
  }

  forget(selection: string): void {
    this.#choices.delete(hashSecret(selection));
  }

  async open(
    selection: string,
    id: string
  ): Promise<{ name: string; origin: string; ticket: string } | undefined> {
    this.sweep();
    const key = hashSecret(selection);
    const choice = this.#choices.get(key);
    const seat = choice?.seats.find((s) => s.space.id === id);
    if (!choice || !seat || seat.spent === true) {
      return undefined;
    }
    // A selection can't sign a device back in after that device signed out.
    // If an answer is lost, a new code is needed for this space only.
    seat.spent = true;
    const ticket = await this.#options.directory.issue(
      seat.space,
      choice.email,
      seat.stamp
    );
    if (
      ticket === undefined ||
      choice.expires <= this.#now() ||
      this.#choices.get(key) !== choice
    ) {
      return undefined;
    }
    seat.issued = true;
    return { ticket, origin: seat.space.origin, name: seat.space.name };
  }
}
