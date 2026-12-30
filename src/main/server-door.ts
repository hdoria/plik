// What the desktop app says to a server's door (src/server/sign-in-http.ts,
// src/server/index.ts joinPage), and what it takes from the answers. Nothing
// here knows Electron, so a test can talk to a real server.
import { displayNameProblem } from "../shared/product";
import {
  CLOUD_ORIGIN,
  selectionOf,
  spaceOrigin,
  validToken,
} from "./cloud-spaces";
import type { Selection } from "./cloud-spaces";
import { signOut } from "./sign-out";

const TIMEOUT = 15_000;
// What the door says of a link for several people that lets nobody in anymore.
const CLOSED = "invite";
// And at any step, once its server sends no email.
const NO_EMAIL = "no-email";
const KEY = /^[\w-]{16,256}$/u;
const CLOUD_KEY = /^p_[\w-]{43}$/u;
const FLOW = /^[\w-]{16,256}$/u;

export interface Hello {
  email: boolean;
  // Unset when this app wouldn't show it: an older server may have a name that
  // today's rule refuses, and it is still one of ours.
  name?: string;
}
export interface InviteWords {
  about?: string;
  by?: string;
  // What they come in as, in the words of the server.
  joinsAs?: string;
  name?: string;
  // It is one person's, and the code sent to them comes first: the address it
  // goes to, in part. The invite's own code goes with the request.
  codeTo?: string;
  // It asks for a code, and the server sends no email now.
  noCode?: true;
  // The link is for several people: their email and a code come first, and its
  // own code goes with the email.
  shared?: true;
}
interface Device {
  name: string;
  platform: string;
}

export type Asked =
  | { flow?: string; resendIn: number; status: "sent" }
  | { retryIn: number; status: "limited" }
  | { status: "bad-email" | "closed" | "no-email" | "unreachable" };
export type Used =
  | (Selection & { status: "spaces" })
  | { flow: string; invite: InviteWords; status: "join" }
  | { key: string; status: "in" }
  | { left: number; status: "wrong" }
  | { status: "closed" | "gone" | "no-email" | "unavailable" | "unreachable" };
export type Joined =
  | { key: string; status: "in" }
  | { message?: string; status: "refused" }
  | { status: "closed" | "no-email" | "unreachable" };
// Another invite waits for them now, to be read before the next yes.
export interface Changed {
  flow: string;
  invite: InviteWords;
  status: "changed";
}

type Answer = Partial<Record<string, unknown>>;

const textOf = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim() !== ""
    ? value.trim().slice(0, max)
    : undefined;
const secondsOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;

function cloudProof(
  answer: { body: Answer; status: number } | undefined
): Used {
  if (answer?.status === 200) {
    const choice = selectionOf(answer.body.selection, answer.body.spaces);
    if (choice) {
      return { ...choice, status: "spaces" };
    }
  }
  if (answer?.status === 400 && answer.body.error === "code") {
    const { left } = answer.body;
    if (typeof left === "number" && Number.isSafeInteger(left) && left >= 0) {
      return { left, status: "wrong" };
    }
  }
  return { status: answer?.status === 410 ? "gone" : "unavailable" };
}

function inviteOf(sent: unknown): InviteWords | undefined {
  if (typeof sent !== "object" || sent === null || !("role" in sent)) {
    return undefined;
  }
  const { about, by, codeTo, joinsAs, name, noCode, shared }: Answer = {
    ...sent,
  };
  const words = {
    about: textOf(about, 200),
    by: textOf(by, 60),
    codeTo: textOf(codeTo, 300),
    joinsAs: textOf(joinsAs, 300),
    name: textOf(name, 60),
  };
  return {
    ...(words.about === undefined ? {} : { about: words.about }),
    ...(words.by === undefined ? {} : { by: words.by }),
    ...(words.codeTo === undefined ? {} : { codeTo: words.codeTo }),
    ...(words.joinsAs === undefined ? {} : { joinsAs: words.joinsAs }),
    ...(words.name === undefined ? {} : { name: words.name }),
    ...(noCode === true ? { noCode: true } : {}),
    ...(shared === true ? { shared: true } : {}),
  };
}

export class ServerDoor {
  readonly origin: string;
  #cloud = false;
  readonly #device: Device;
  readonly #fetcher: typeof fetch;

  constructor(origin: string, device: Device, fetcher: typeof fetch = fetch) {
    this.origin = origin;
    this.#device = device;
    this.#fetcher = fetcher;
  }

  // Unset: no answer. The address is the person's own pick, so a server that
  // sends the app somewhere else is not followed there.
  async #call(
    path: string,
    sent?: Record<string, string | undefined>
  ): Promise<{ body: Answer; status: number } | undefined> {
    try {
      const response = await this.#fetcher(`${this.origin}${path}`, {
        ...(sent ? { body: JSON.stringify(sent), method: "POST" } : {}),
        headers: {
          accept: "application/json",
          ...(sent ? { "content-type": "application/json" } : {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const text = await response.text();
      const { status } = response;
      try {
        const body: unknown = JSON.parse(text);
        const isRecord = typeof body === "object" && body !== null;
        return { body: isRecord ? { ...body } : {}, status };
      } catch {
        return { body: {}, status };
      }
    } catch {
      return undefined;
    }
  }

  // Whose server answers there: undefined when none does, false when what
  // answers isn't one of ours.
  async hello(): Promise<Hello | false | undefined> {
    this.#cloud = false;
    const answer = await this.#call("/sign-in");
    if (!answer) {
      return undefined;
    }
    const { email, name, server } = answer.body;
    if (
      answer.status !== 200 ||
      server !== "popos" ||
      typeof name !== "string"
    ) {
      return false;
    }
    const isShown = displayNameProblem(name, "name", 40) === undefined;
    if (this.origin === CLOUD_ORIGIN) {
      if (answer.body.cloud !== true || email !== true || !isShown) {
        return false;
      }
      this.#cloud = true;
    }
    return { email: email === true, ...(isShown ? { name } : {}) };
  }

  // `by.flow`: the request another code is asked for. `by.link`: the code of the
  // link they came by. `email`: unset when that is one person's invite, whose
  // address the server has.
  async ask(
    email: string | undefined,
    lang: string,
    by: { flow?: string | undefined; link?: string | undefined } = {}
  ): Promise<Asked> {
    const { platform } = this.#device;
    const answer = await this.#call("/sign-in", {
      do: "email",
      email,
      flow: by.flow,
      invite: by.link,
      lang,
      platform,
    });
    if (answer?.status === 200) {
      const { flow: sent, resendIn } = answer.body;
      if (this.#cloud && !validToken(sent)) {
        return { status: "unreachable" };
      }
      return {
        ...(typeof sent === "string" && FLOW.test(sent) ? { flow: sent } : {}),
        resendIn: secondsOf(resendIn),
        status: "sent",
      };
    }
    if (answer?.status === 429) {
      return { retryIn: secondsOf(answer.body.retryIn), status: "limited" };
    }
    if (answer?.body.error === "email") {
      return { status: "bad-email" };
    }
    if (answer?.body.error === CLOSED) {
      return { status: "closed" };
    }
    return {
      status: answer?.body.error === NO_EMAIL ? NO_EMAIL : "unreachable",
    };
  }

  async use(flow: string, code: string, lang: string): Promise<Used> {
    const answer = await this.#call("/sign-in", {
      code,
      do: "code",
      flow,
      lang,
      ...(this.#cloud ? { platform: this.#device.platform } : this.#device),
    });
    if (this.#cloud) {
      return cloudProof(answer);
    }
    const { error, flow: next, join, key, left } = answer?.body ?? {};
    if (answer?.status === 200 && typeof key === "string" && KEY.test(key)) {
      return { key, status: "in" };
    }
    const invite = inviteOf(join);
    if (invite) {
      return {
        flow: typeof next === "string" && FLOW.test(next) ? next : flow,
        invite,
        status: "join",
      };
    }
    if (error === "code") {
      return { left: secondsOf(left), status: "wrong" };
    }
    if (error === CLOSED) {
      return { status: "closed" };
    }
    if (error === NO_EMAIL) {
      return { status: NO_EMAIL };
    }
    return { status: error === "gone" ? "gone" : "unreachable" };
  }

  // The directory gets the selection but no device key. Its one-use ticket
  // goes only to the address constructed from a verified space id.
  async ticket(
    selection: string,
    id: string
  ): Promise<{ ticket: string } | "gone" | "unreachable"> {
    if (
      !this.#cloud ||
      !validToken(selection) ||
      spaceOrigin(id) === undefined
    ) {
      return "gone";
    }
    const answer = await this.#call("/sign-in", { do: "space", id, selection });
    if (answer?.status === 410) {
      return "gone";
    }
    const ticket = answer?.body.ticket;
    return answer?.status === 200 && validToken(ticket)
      ? { ticket }
      : "unreachable";
  }

  async enter(
    id: string,
    ticket: string
  ): Promise<{ key: string } | "gone" | "unreachable"> {
    if (spaceOrigin(id) !== this.origin || !validToken(ticket)) {
      return "gone";
    }
    const answer = await this.#call("/cloud/enter", {
      ticket,
      ...this.#device,
    });
    if (answer?.status === 410) {
      return "gone";
    }
    const key = answer?.body.key;
    return answer?.status === 200 &&
      typeof key === "string" &&
      CLOUD_KEY.test(key)
      ? { key }
      : "unreachable";
  }

  // A key made just as the person left, or which this computer couldn't seal.
  async discard(key: string): Promise<void> {
    await signOut(this.origin, key, this.#fetcher);
  }

  static #joined(
    answer: { body: Answer; status: number } | undefined,
    message: unknown
  ): Joined {
    const key = answer?.body.key;
    if (typeof key === "string" && KEY.test(key)) {
      return { key, status: "in" };
    }
    if (answer?.status !== 400 && answer?.status !== 429) {
      return { status: "unreachable" };
    }
    const said = textOf(message, 300);
    return {
      ...(said === undefined ? {} : { message: said }),
      status: "refused",
    };
  }

  // The name of someone whose email had an invite waiting.
  async join(
    flow: string,
    person: string,
    about: string,
    lang: string
  ): Promise<Changed | Joined> {
    const answer = await this.#call("/sign-in", {
      about,
      do: "join",
      flow,
      lang,
      person,
      ...this.#device,
    });
    const { error, flow: next, join, message } = answer?.body ?? {};
    const invite = inviteOf(join);
    if (
      error === "changed" &&
      invite &&
      typeof next === "string" &&
      FLOW.test(next)
    ) {
      return { flow: next, invite, status: "changed" };
    }
    if (answer?.body.stopped === true) {
      return { status: "closed" };
    }
    if (error === NO_EMAIL) {
      return { status: NO_EMAIL };
    }
    return ServerDoor.#joined(answer, message);
  }

  // An invite's own code (its link). Reading it spends nothing. "closed": it is
  // the link for several people, and lets nobody in anymore.
  async invite(
    code: string,
    lang: string
  ): Promise<InviteWords | "closed" | false | undefined> {
    const answer = await this.#call(
      `/?${String(new URLSearchParams({ invite: code, lang }))}`
    );
    // Too many guesses from this network: it may work in a while.
    if (!answer || answer.status === 429) {
      return undefined;
    }
    const invite = inviteOf(answer.body);
    return invite ?? (answer.body.shared === true ? "closed" : false);
  }

  async joinInvite(
    code: string,
    name: string,
    about: string,
    lang: string
  ): Promise<Joined> {
    const answer = await this.#call("/join", { about, code, lang, name });
    return ServerDoor.#joined(answer, answer?.body.error);
  }
}
