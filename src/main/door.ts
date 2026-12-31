// The app's first screen (docs/adr/0013): where the server is, the person's
// email, the code sent to it, and their name when an invite waits. This keeps
// where they are and talks to the server; the page (connect-page.ts) only draws
// what `view` says, and never sees a key or the secret its request goes by.
import { L } from "../shared/lang";
import type { Lang } from "../shared/lang";
import { typedServer } from "../shared/server-address";
import { serverName } from "../shared/servers";
import { signInEmail } from "../shared/sign-in-email";
import { CLOUD_ORIGIN } from "./cloud-spaces";
import type { CloudSpace, Selection } from "./cloud-spaces";
import { stepView } from "./door-view";
import type { DoorView, JoinProof, OpenedLink, Step } from "./door-view";
import type { InviteWords, ServerDoor } from "./server-door";

export interface DoorDeps {
  // Tells the page to draw again: something changed that it didn't ask for.
  changed: () => void;
  // Unset when this computer has nowhere safe to keep a key.
  canKeep: () => boolean;
  door: (origin: string) => ServerDoor;
  // Seals the key and opens the server.
  keep: (origin: string, key: string) => Promise<unknown>;
  lang: () => Lang;
  // The address this app was made for, when there is one.
  server: () => string | undefined;
  // The same sealed accounts the desktop menu opens, without access to their keys.
  spaces?: {
    addSpace: (space: CloudSpace, key: string) => string | undefined;
    show: (id: string) => Promise<void>;
    summary: () => { id: string; origin: string }[];
  };
}

export type DoorAction = Partial<
  Record<
    "about" | "address" | "code" | "do" | "email" | "id" | "person",
    string
  >
>;

type SpacesStep = Extract<Step, { at: "spaces" }>;
const CHOICE_MS = 10 * 60 * 1000;
const noAnswer = (): string => L("main.door.noAnswer");
const deadInvite = (): string =>
  `${L("shared.invite.deadTitle")}. ${L("shared.invite.deadText")}`;
const deadLink = (): string =>
  `${L("shared.invite.deadTitle")}. ${L("shared.invite.sharedDeadText")}`;
// Where the code goes: to the address one person's invite was made for, which here
// is only read, or to the one they typed.
const sentTo = (
  link: OpenedLink | undefined,
  typed: string
): string | undefined => link?.codeTo ?? signInEmail(typed);
const minutes = (seconds: number): number => Math.ceil(seconds / 60);

export class Door {
  readonly #deps: DoorDeps;
  #error: string | undefined;
  // The link they came by that asks for a code first, while they are at its
  // server.
  #link: OpenedLink | undefined;
  #server: { door: ServerDoor; name?: string } | undefined;
  #step: Step;
  #expiry: NodeJS.Timeout | undefined;
  #entering: number | undefined;
  // Counts what the person set out to do: an answer to something they left
  // behind changes nothing.
  #turn = 0;

  constructor(deps: DoorDeps) {
    this.#deps = deps;
    this.#step = { address: "", at: "address" };
    this.restart();
  }

  // A company setting always wins. Nothing leaves this computer until asked.
  restart(): void {
    const origin = this.#deps.server() ?? CLOUD_ORIGIN;
    this.#link = undefined;
    this.#server = { door: this.#deps.door(origin) };
    this.#go({ at: "email", email: "" });
  }

  #go(step: Step, error?: string): void {
    clearTimeout(this.#expiry);
    this.#expiry = undefined;
    this.#turn += 1;
    this.#step = step;
    this.#error = error;
    if (step.at === "spaces") {
      this.#expiry = setTimeout(
        () => {
          if (this.#step === step) {
            this.#expired();
            this.#deps.changed();
          }
        },
        Math.max(0, step.until - Date.now())
      ).unref();
    }
  }

  // ---------- what the person did ----------

  async act(action: DoorAction): Promise<DoorView> {
    const step = this.#step;
    const { do: what } = action;
    if (what === undefined) {
      return this.view();
    }
    this.#error = undefined;
    if (what === "restart") {
      this.restart();
    } else if (what === "elsewhere") {
      this.#elsewhere();
    } else if (what === "change") {
      this.#go({ at: "email", email: step.at === "code" ? step.email : "" });
    } else if (what === "address") {
      await this.#address(action.address ?? "");
    } else if (what === "email") {
      await this.#ask(action.email ?? "");
    } else if (what === "resend" && step.at === "code") {
      await this.#ask(step.email, step);
    } else if (what === "code" && step.at === "code") {
      await this.#code(step, action.code ?? "");
    } else if (what === "join" && step.at === "join") {
      await this.#join(step, action);
    } else if ((what === "space" || what === "add") && step.at === "spaces") {
      await this.#space(step, action.id, what === "space");
    }
    return this.view();
  }

  #elsewhere(): void {
    const typed = this.#server?.door.origin;
    this.#link = undefined;
    this.#go({
      address:
        typed === undefined || typed === CLOUD_ORIGIN ? "" : serverName(typed),
      at: "address",
    });
  }

  // An invite's link, after the person agreed to its server: their name is all
  // that's missing, unless the server asks for a code by email first. Reading the
  // invite spends nothing.
  async openInvite(origin: string, code: string): Promise<void> {
    const door = this.#deps.door(origin);
    this.restart();
    const turn = this.#turn;
    const invite = await door.invite(code, this.#deps.lang());
    if (turn !== this.#turn) {
      return;
    }
    this.#link = undefined;
    if (
      typeof invite === "object" &&
      (invite.shared || invite.codeTo !== undefined)
    ) {
      const { by, codeTo, joinsAs } = invite;
      this.#server = { door };
      this.#link = {
        code,
        ...(by === undefined ? {} : { by }),
        ...(codeTo === undefined ? {} : { codeTo }),
        ...(joinsAs === undefined ? {} : { joinsAs }),
      };
      if (invite.noCode) {
        this.#withoutEmail();
      } else {
        this.#go({ at: "email", email: "" });
      }
    } else if (typeof invite === "object") {
      this.#server = { door };
      this.#toJoin(invite, { code });
    } else {
      this.restart();
      const dead = invite === "closed" ? deadLink() : deadInvite();
      this.#error = invite === undefined ? noAnswer() : dead;
    }
    this.#deps.changed();
  }

  #toJoin(
    { about = "", name = "", ...invite }: InviteWords,
    proof: JoinProof,
    changed = false
  ): void {
    const typed = { about, person: name };
    this.#go({ ...invite, at: "join", changed, proof, typed });
  }

  async #address(typed: string): Promise<void> {
    this.#link = undefined;
    const origin = typedServer(typed);
    if (origin === undefined) {
      this.#go({ address: typed, at: "address" }, L("main.door.badAddress"));
      return;
    }
    this.#go({ address: typed, at: "address" });
    const door = this.#deps.door(origin);
    if (await this.#knows(door)) {
      this.#go({ at: "email", email: "" });
    }
  }

  // Whether a server of ours answers there and takes emails. Says why not.
  async #knows(door: ServerDoor): Promise<boolean> {
    const turn = this.#turn;
    const hello = await door.hello();
    if (turn !== this.#turn) {
      return false;
    }
    if (typeof hello !== "object") {
      this.#error =
        hello === undefined
          ? noAnswer()
          : L("main.door.notOurs", { host: serverName(door.origin) });
      return false;
    }
    this.#server = {
      door,
      ...(hello.name === undefined ? {} : { name: hello.name }),
    };
    if (!hello.email) {
      this.#withoutEmail();
    }
    return hello.email;
  }

  async #ask(typed: string, from?: Extract<Step, { at: "code" }>) {
    const email = sentTo(this.#link, typed);
    if (email === undefined) {
      this.#go({ at: "email", email: typed }, L("shared.signIn.badEmail"));
      return;
    }
    if (!this.#deps.canKeep()) {
      this.#go(
        { at: "email", email },
        `${L("main.servers.thisAccessCantBeKeptSafely")}. ${L("main.servers.systemsPasswordStoreIsnt")}`
      );
      return;
    }
    const server = this.#server;
    if (!server) {
      return;
    }
    // Kept on screen as typed while the server answers.
    this.#go(from ?? { at: "email", email });
    if (server.name === undefined && !(await this.#knows(server.door))) {
      return;
    }
    const turn = this.#turn;
    const asked = await server.door.ask(
      this.#link?.codeTo === undefined ? email : undefined,
      this.#deps.lang(),
      { flow: from?.flow, link: this.#link?.code }
    );
    if (turn !== this.#turn) {
      return;
    }
    if (asked.status === "sent") {
      const flow = asked.flow ?? from?.flow;
      this.#go({
        at: "code",
        email,
        ...(flow === undefined ? {} : { flow }),
        resendAt: Date.now() + asked.resendIn * 1000,
      });
    } else if (asked.status === "no-email") {
      this.#withoutEmail();
    } else if (asked.status === "closed") {
      this.#stopped(email);
    } else if (asked.status === "limited") {
      this.#error = L("shared.signIn.limited", {
        minutes: minutes(asked.retryIn),
      });
    } else {
      this.#error =
        asked.status === "bad-email" ? L("shared.signIn.badEmail") : noAnswer();
    }
  }

  // The server sends no email: nobody signs in by it, and a link that asks for a
  // code waits.
  #withoutEmail(): void {
    this.#go({ at: this.#link === undefined ? "no-email" : "no-code" });
  }

  // The link they came by lets nobody in anymore. Someone who has an account
  // still signs in from here.
  #stopped(email: string): void {
    const own = this.#link?.codeTo !== undefined;
    this.#link = undefined;
    this.#go(
      { at: "email", email: own ? "" : email },
      own ? deadInvite() : deadLink()
    );
  }

  async #code(step: Extract<Step, { at: "code" }>, code: string) {
    const door = this.#server?.door;
    if (!door || step.flow === undefined) {
      this.#go({ at: "email", email: step.email }, L("shared.signIn.late"));
      return;
    }
    const turn = this.#turn;
    const until = Date.now() + CHOICE_MS;
    const used = await door.use(step.flow, code, this.#deps.lang());
    if (turn !== this.#turn) {
      if (used.status === "in") {
        await door.discard(used.key);
      }
      return;
    }
    if (used.status === "in") {
      await this.#in(door, used.key);
      return;
    }
    if (used.status === "spaces") {
      await this.#choose(used, until);
    } else if (used.status === "join") {
      this.#toJoin(used.invite, { flow: used.flow });
    } else if (used.status === "closed") {
      this.#stopped(step.email);
    } else if (used.status === "no-email") {
      this.#withoutEmail();
    } else if (used.status === "unreachable") {
      this.#error = noAnswer();
    } else if (used.status === "unavailable") {
      this.#go(
        { at: "email", email: step.email },
        L("main.door.spaceUnavailable")
      );
    } else if (used.status === "wrong" && used.left > 0) {
      this.#error = L("shared.signIn.wrongCode", { left: used.left });
    } else {
      const why =
        used.status === "wrong"
          ? L("shared.signIn.noTriesLeft")
          : L("shared.signIn.late");
      this.#go({ at: "email", email: step.email }, why);
    }
  }

  #known(): Map<string, string> {
    return new Map(
      this.#deps.spaces?.summary().map(({ id, origin }) => [origin, id])
    );
  }

  async #choose(
    { selection, spaces }: Selection,
    until: number
  ): Promise<void> {
    if (spaces.length === 0) {
      this.#go({ at: "email", email: "" }, L("main.door.noSpaces"));
      return;
    }
    const step: SpacesStep = {
      at: "spaces",
      selection,
      spaces,
      until,
    };
    this.#go(step);
    const [only] = spaces;
    if (spaces.length === 1 && only && !this.#known().has(only.origin)) {
      await this.#space(step, only.id, true);
    }
  }

  #expired(): void {
    this.#go({ at: "email", email: "" }, L("main.door.expiredSpace"));
  }

  #current(step: SpacesStep): boolean {
    if (this.#step !== step) {
      return false;
    }
    if (Date.now() >= step.until) {
      this.#expired();
      return false;
    }
    return true;
  }

  async #space(
    step: SpacesStep,
    id: string | undefined,
    open: boolean
  ): Promise<void> {
    const space = step.spaces.find((item) => item.id === id);
    const directory = this.#server?.door;
    if (
      !space ||
      !directory ||
      !this.#current(step) ||
      this.#entering === this.#turn ||
      this.#known().has(space.origin)
    ) {
      return;
    }
    const turn = this.#turn;
    this.#entering = turn;
    try {
      const issued = await directory.ticket(step.selection, space.id);
      if (!this.#current(step)) {
        return;
      }
      if (typeof issued === "string") {
        this.#failed(step, space, issued);
        return;
      }
      await this.#enter(step, space, issued.ticket, open);
    } finally {
      if (this.#entering === turn) {
        this.#entering = undefined;
      }
    }
  }

  // Once a ticket is requested that seat may have been spent, even when its
  // answer is lost. The other seats still have their original deadline.
  #failed(
    step: SpacesStep,
    space: CloudSpace,
    status: "gone" | "unreachable" | "storage"
  ): void {
    if (status === "gone") {
      this.#expired();
      return;
    }
    const spaces = step.spaces.filter((item) => item !== space);
    this.#go(
      spaces.length > 0 ? { ...step, spaces } : { at: "email", email: "" },
      L(
        status === "storage"
          ? "main.servers.thisAccessCantBeKeptSafely"
          : "main.door.spaceUnavailable"
      )
    );
  }

  async #enter(
    step: SpacesStep,
    space: CloudSpace,
    ticket: string,
    open: boolean
  ): Promise<void> {
    const destination = this.#deps.door(space.origin);
    const entered = await destination.enter(space.id, ticket);
    if (!this.#current(step)) {
      if (typeof entered === "object") {
        await destination.discard(entered.key);
      }
      return;
    }
    if (typeof entered === "string") {
      this.#failed(step, space, entered);
      return;
    }
    const saved = this.#deps.spaces?.addSpace(space, entered.key);
    if (saved === undefined) {
      this.#failed(step, space, "storage");
      await destination.discard(entered.key);
      return;
    }
    if (open) {
      this.restart();
      // Starting a view leaves this door. Another navigation while the view
      // loads wins even if the load fails.
      const opening = this.#deps.spaces?.show(saved);
      const turn = this.#turn;
      try {
        await opening;
      } catch {
        if (turn === this.#turn) {
          this.#error = L("main.servers.couldntOpenTheSavedAccess");
        }
      }
    }
  }

  async #join(
    step: Extract<Step, { at: "join" }>,
    { about = "", person = "" }: DoorAction
  ): Promise<void> {
    const door = this.#server?.door;
    if (!door) {
      return;
    }
    const { proof } = step;
    // Kept on screen as typed while the server answers.
    this.#go({ ...step, typed: { about, person } });
    const turn = this.#turn;
    const lang = this.#deps.lang();
    const joined =
      "code" in proof
        ? await door.joinInvite(proof.code, person, about, lang)
        : await door.join(proof.flow, person, about, lang);
    if (turn !== this.#turn) {
      if (joined.status === "in") {
        await door.discard(joined.key);
      }
      return;
    }
    if (joined.status === "in") {
      await this.#in(door, joined.key);
      return;
    }
    if (joined.status === "changed") {
      this.#toJoin(
        { ...joined.invite, about, name: person },
        { flow: joined.flow },
        true
      );
    } else if (joined.status === "closed") {
      this.#stopped("");
    } else if (joined.status === "no-email") {
      this.#withoutEmail();
    } else {
      this.#error =
        joined.status === "refused"
          ? (joined.message ?? deadInvite())
          : noAnswer();
    }
  }

  async #in(door: ServerDoor, key: string): Promise<void> {
    this.restart();
    await this.#deps.keep(door.origin, key);
  }

  // ---------- what the page draws ----------

  view(): DoorView {
    // A laptop can wake after the deadline before its timers catch up.
    if (this.#step.at === "spaces" && Date.now() >= this.#step.until) {
      this.#expired();
    }
    const origin = this.#server?.door.origin;
    const shown = stepView(
      this.#step,
      this.#server?.name,
      this.#link,
      origin === CLOUD_ORIGIN,
      this.#step.at === "spaces" ? this.#known() : undefined
    );
    return {
      ...shown,
      ...(this.#error === undefined ? {} : { error: this.#error }),
      ...(origin === undefined || this.#step.at === "address"
        ? {}
        : { host: serverName(origin) }),
    };
  }
}
