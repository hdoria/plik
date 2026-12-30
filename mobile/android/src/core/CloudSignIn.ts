import { brandName } from "./Brand";
import { Http } from "./Http";
import { codeDigits } from "./JoinDesk";
import type { JoinProblem } from "./JoinDesk";
import { arr, at, obj, parseJSON, str } from "./Models";
import type { JSON as Value } from "./Models";
import { Pin, pinKey } from "./Pin";

const HOST = "https://plik.chat";
const SECRET = /^[\w-]{43}$/u;
const KEY = /^p_[\w-]{43}$/u;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const JSON_TYPE = /^application\/json\s*(?:;|$)/iu;
const TEN_MINUTES = 600;
const SECOND = 1000;

export interface CloudSpace {
  readonly id: string;
  readonly name: string;
  readonly origin: string;
}

interface Phone {
  device: string;
  lang: () => string;
  saved: (origin: string) => boolean;
  save: (
    space: CloudSpace,
    key: string,
    current: () => boolean
  ) => boolean | Promise<boolean>;
  open: (origin: string) => void;
}

export type CloudProblem =
  | JoinProblem
  | "expired"
  | "unknown"
  | "storage"
  | "empty";
class Failure extends Error {
  constructor(readonly problem: CloudProblem = "unknown") {
    super("Cloud sign-in");
  }
}

function spacesOf(raw: Value | undefined): CloudSpace[] {
  const values = arr(raw);
  if (!values) throw new Failure();
  const seen = new Set<string>();
  return values.map((value) => {
    const space = obj(value);
    const id = str(at(space, "id"));
    const name = brandName(at(space, "name"));
    const role = at(space, "role");
    if (
      !id ||
      !SLUG.test(id) ||
      seen.has(id) ||
      !name ||
      (role !== "owner" && role !== "admin" && role !== "member")
    )
      throw new Failure();
    // A ticket only goes to an exact origin we made, never a URL from the network.
    const origin = `https://${id}.plik.chat`;
    if (at(space, "origin") !== origin) throw new Failure();
    seen.add(id);
    return Object.freeze({ id, name, origin });
  });
}

const count = (value: unknown, max: number): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= max;

function refused(
  status: number,
  body: Record<string, Value> | undefined
): Failure {
  const error = at(body, "error");
  if (status === 400 && error === "email")
    return new Failure({ kind: "bad-email" });
  if (status === 400 && error === "code") {
    const left = at(body, "left");
    if (count(left, 100))
      return new Failure(left ? { kind: "wrong", left } : { kind: "no-tries" });
  }
  if (status === 429) {
    const seconds = at(body, "retryIn");
    return new Failure(
      count(seconds, 86400)
        ? { kind: "limited", minutes: Math.max(1, Math.ceil(seconds / 60)) }
        : { kind: "too-many" }
    );
  }
  return new Failure();
}

/** An email proves membership only at the cloud door. Neither a pairing nor an
 * invite can set its address or supply a flow, selection, space or ticket. */
export class CloudSignIn {
  step: "email" | "code" | "spaces" = "email";
  busy = false;
  problem: CloudProblem | null = null;
  email = "";
  resendAt = 0;
  expiresAt = 0;
  #spaces: readonly CloudSpace[] = [];
  #flow = "";
  #selection = "";
  readonly #closed = new AbortController();

  constructor(
    private readonly phone: Phone,
    private readonly redraw: () => void,
    private readonly http: Http = Http.default,
    private readonly now: () => number = Date.now
  ) {}

  get spaces(): readonly CloudSpace[] {
    return this.#spaces;
  }
  get mayResend(): boolean {
    return this.step === "code" && this.now() >= this.resendAt;
  }

  async sendCode(typed: string): Promise<void> {
    if (this.step !== "email") return;
    await this.#run(async () => {
      const text = typed.trim();
      if (
        text.length > 254 ||
        !/^[!-?A-~]{1,64}@[!-?A-~]+\.[!-?A-~]+$/u.test(text)
      )
        throw new Failure({ kind: "bad-email" });
      const info = await this.#ask();
      if (
        at(info, "server") !== "popos" ||
        at(info, "cloud") !== true ||
        at(info, "email") !== true ||
        !brandName(at(info, "name"))
      )
        throw new Failure();
      await this.#send(text.toLowerCase());
    });
  }

  async resend(): Promise<void> {
    if (this.mayResend) await this.#run(() => this.#send(this.email));
  }

  async #send(email: string): Promise<void> {
    const start = this.now();
    const answer = await this.#ask({
      do: "email",
      email,
      lang: this.phone.lang(),
      platform: "android",
      ...(this.#flow ? { flow: this.#flow } : {}),
    });
    this.#check();
    const flow = str(at(answer, "flow"));
    const resend = at(answer, "resendIn");
    const expires = at(answer, "expiresIn");
    if (
      !flow ||
      !SECRET.test(flow) ||
      at(answer, "email") !== email ||
      !count(expires, TEN_MINUTES) ||
      !count(resend, TEN_MINUTES)
    )
      throw new Failure();
    this.email = email;
    this.#flow = flow;
    this.resendAt = start + resend * SECOND;
    this.expiresAt = start + expires * SECOND;
    this.step = "code";
    this.#check();
  }

  async enter(typed: string): Promise<void> {
    const code = codeDigits(typed);
    if (this.step !== "code" || code.length !== 6) return;
    await this.#run(async () => {
      const start = this.now();
      const answer = await this.#ask({
        do: "code",
        flow: this.#flow,
        code,
        lang: this.phone.lang(),
        platform: "android",
      });
      this.#check();
      const selection = str(at(answer, "selection"));
      const spaces = spacesOf(at(answer, "spaces"));
      if (!selection || !SECRET.test(selection)) throw new Failure();
      if (spaces.length === 0) throw new Failure("empty");
      this.#flow = "";
      this.email = "";
      this.#selection = selection;
      this.#spaces = Object.freeze(spaces);
      this.expiresAt = start + TEN_MINUTES * SECOND;
      this.step = "spaces";
      // A session already on this phone might be someone else's. Opening it is always explicit.
      const only = spaces[0];
      if (spaces.length === 1 && only && !this.phone.saved(only.origin))
        await this.#add(only, true);
    });
  }

  async choose(id: string, open = true): Promise<void> {
    const space = this.#spaces.find((item) => item.id === id);
    if (!space) return;
    await this.#run(async () => {
      if (!this.phone.saved(space.origin)) await this.#add(space, open);
      else if (open) this.phone.open(space.origin);
    });
  }

  async #add(space: CloudSpace, open: boolean): Promise<void> {
    try {
      await this.#redeem(space);
    } catch (error) {
      this.#check();
      if (error instanceof Failure && error.problem === "expired") throw error;
      // Only this choice may have spent its ticket. Keep the original deadline.
      this.#spaces = this.#spaces.filter((item) => item !== space);
      if (!this.#spaces.length) this.#reset();
      throw error;
    }
    this.#check();
    if (open) this.phone.open(space.origin);
  }

  async #redeem(space: CloudSpace): Promise<void> {
    const issued = await this.#ask({
      do: "space",
      selection: this.#selection,
      id: space.id,
    });
    const ticket = str(at(issued, "ticket"));
    if (!ticket || !SECRET.test(ticket) || this.phone.saved(space.origin))
      throw new Failure();
    const answer = await this.#ask(
      { ticket, name: this.phone.device, platform: "android" },
      space.origin
    );
    const key = str(at(answer, "key"));
    if (!key || !KEY.test(key)) throw new Failure();
    let kept = false;
    try {
      this.#check();
      if (!this.phone.saved(space.origin))
        kept = await this.phone.save(space, key, () => this.#current());
    } finally {
      if (!kept) await this.#discard(space, key);
    }
    if (!kept) throw new Failure("storage");
  }

  async #discard(space: CloudSpace, key: string): Promise<void> {
    const pin = pinKey(space.origin);
    if (!pin || Pin.pins()[pin] !== undefined) return;
    try {
      await this.http.request({
        url: space.origin + "/sign-out",
        method: "POST",
        headers: { Cookie: "tucano=" + key },
        credentials: "omit",
        redirect: "manual",
        timeout: 5000,
        most: 4096,
      });
    } catch {
      // A lost network cannot confirm revocation. Never retry or store the key.
    }
  }

  change(): void {
    if (this.busy || this.#closed.signal.aborted) return;
    this.#reset();
    this.problem = null;
    this.redraw();
  }

  expire(): void {
    if (this.expiresAt && this.now() >= this.expiresAt) {
      this.#reset();
      this.problem = "expired";
      this.redraw();
    }
  }

  close(): void {
    this.#closed.abort();
    this.#reset();
    this.problem = null;
  }

  #reset(): void {
    this.email = this.#flow = this.#selection = "";
    this.resendAt = this.expiresAt = 0;
    this.#spaces = [];
    this.step = "email";
  }

  #current(): boolean {
    return (
      !this.#closed.signal.aborted &&
      this.problem !== "expired" &&
      (!this.expiresAt || this.now() < this.expiresAt)
    );
  }

  #check(): void {
    if (!this.#current()) throw new Failure("expired");
  }

  async #run(work: () => Promise<void>): Promise<void> {
    if (this.busy || this.#closed.signal.aborted) return;
    this.busy = true;
    this.problem = null;
    this.redraw();
    try {
      this.#check();
      await work();
    } catch (error) {
      if (this.#closed.signal.aborted) return;
      const problem = error instanceof Failure ? error.problem : "unknown";
      if (
        problem === "expired" ||
        (this.step !== "spaces" &&
          (typeof problem === "string" || problem.kind === "no-tries"))
      )
        this.#reset();
      this.problem = problem;
    } finally {
      this.busy = false;
      if (!this.#closed.signal.aborted) this.redraw();
    }
  }

  async #ask(
    payload?: Record<string, string>,
    origin = HOST
  ): Promise<Record<string, Value>> {
    this.#check();
    // The home-computer QR can pin a self-signed certificate. Cloud needs public TLS.
    const pin = pinKey(origin);
    if (!pin || Pin.pins()[pin] !== undefined) throw new Failure();
    const response = await this.http.request({
      url: origin === HOST ? `${HOST}/sign-in` : `${origin}/cloud/enter`,
      method: payload ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        ...(payload ? { "Content-Type": "application/json" } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: "omit",
      redirect: "manual",
      timeout: 20_000,
      most: 256 * 1024,
      // Let a submitted exchange return its key so leaving can revoke it.
      signal: origin === HOST ? this.#closed.signal : undefined,
    });
    if (origin === HOST) this.#check();
    if (response.status === 410) throw new Failure("expired");
    if (!JSON_TYPE.test(response.type ?? "")) throw new Failure();
    const answer = obj(parseJSON(response.text));
    if (response.status !== 200 || !answer)
      throw refused(response.status, answer);
    return answer;
  }
}
