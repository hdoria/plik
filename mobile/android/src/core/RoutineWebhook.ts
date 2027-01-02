import { refused } from "./InviteDesk";
import {
  type Conversation,
  Decodable,
  DecodingError,
  type JSON,
  keyed,
  listOf,
  type Routine,
} from "./Models";
import type { Event } from "./Wire";

const deliveryStatuses = ["accepted", "ignored"] as const;
const executionStatuses = [
  "pending",
  "running",
  "done",
  "failed",
  "refused",
  "cancelled",
] as const;
export type DeliveryStatus = (typeof deliveryStatuses)[number];
export type ExecutionStatus = (typeof executionStatuses)[number];

interface Webhook {
  id: string;
  repository: string;
  url: string;
}

interface Delivery {
  at: number;
  execution: ExecutionStatus | null;
  id: string;
  status: DeliveryStatus;
}

interface View {
  deliveries: Delivery[];
  hook: Webhook | null;
  manageable: boolean;
}

interface Issued {
  copied: boolean;
  hook: string;
  secret: string;
}

export interface WebhookEditTarget {
  readonly epoch: number;
  readonly hook: string;
}

interface ConfirmedEdit {
  complete: (work?: Promise<void>) => void;
  expected: string;
  repository: string | null;
}

// A definite server refusal is null. A read without a usable answer is undefined.
type Reading = View | null | undefined;

type Problem = "read" | "refused" | "unconfirmed";

export interface RoutineWebhookServer {
  readonly isLive: boolean;
  readonly servesRoutineWebhook: boolean;
  request(method: string, params: Record<string, JSON>): Promise<JSON | null>;
}

export function githubRepository(input: string): string | null {
  const repo = input.trim();
  const parts = /^[a-z0-9][a-z0-9-]{0,38}\/([a-z0-9_.-]{1,100})$/iu.exec(repo);
  return parts && parts[1] !== "." && parts[1] !== ".."
    ? repo.toLowerCase()
    : null;
}

function oneOf<T extends string>(options: readonly T[]): (value: JSON) => T {
  return (value) => {
    const match = options.find((option) => option === value);
    if (!match) {
      throw new DecodingError("unknown delivery state");
    }
    return match;
  };
}

function webhook(json: JSON): Webhook {
  const fields = keyed(json, true);
  return {
    id: fields.need("id", Decodable.string),
    repository: fields.need("repository", Decodable.string),
    url: fields.need("url", Decodable.string),
  };
}

function delivery(json: JSON): Delivery {
  const fields = keyed(json, true);
  return {
    at: fields.need("at", Decodable.double),
    execution: fields.maybe("execution", oneOf(executionStatuses)),
    id: fields.need("id", Decodable.string),
    status: fields.need("status", oneOf(deliveryStatuses)),
  };
}

function snapshot(json: JSON): View {
  const fields = keyed(json, true);
  const manageable = fields.need("manageable", Decodable.bool);
  return {
    deliveries: fields.need("deliveries", listOf(delivery)),
    hook: manageable ? fields.maybe("hook", webhook) : null,
    manageable,
  };
}

/** A routine's webhook held only while its detail is open. Access changes also invalidate requests in flight. */
export class RoutineWebhookDesk {
  readonly routineId: string;
  problem: Problem | null = null;
  busy = false;
  #view: View | null = null;
  #issued: Issued | null = null;
  #confirmedEdit: ConfirmedEdit | null = null;
  private epoch = 0;
  private version = 0;
  private refreshNeeded = false;
  private checkingCredentials = false;
  private changing = false;
  /** The server took the change. What is left of it is a read, which brings no secret. */
  private answered = false;
  private routine: Routine | null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly server: RoutineWebhookServer,
    routine: Routine
  ) {
    this.routineId = routine.id;
    this.routine = routine;
  }

  get view(): View | null {
    if (this.checkingCredentials && this.#view) {
      return {
        deliveries: this.#view.deliveries,
        hook: null,
        manageable: false,
      };
    }
    return this.#view;
  }

  get secret(): string | null {
    if (this.busy || this.checkingCredentials || !this.#issued) {
      return null;
    }
    return this.#view?.hook?.id === this.#issued.hook
      ? this.#issued.secret
      : null;
  }

  /** A change is on its way, or goes as soon as a read ends. Its answer may bring a secret that is shown only once. */
  get waiting(): boolean {
    return (
      (this.changing && !this.answered) || this.#confirmedEdit !== null
    );
  }

  /** Closing now loses a secret that nobody copied. It counts also while a read hides it. */
  get uncopied(): boolean {
    return this.#issued?.copied === false;
  }

  /** The clipboard took this secret. A newer one still has to be copied. */
  copied(secret: string): void {
    if (this.#issued?.secret === secret) {
      this.#issued.copied = true;
      this.changed();
    }
  }

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A new destination, agent or audience invalidates what this sheet read before. */
  follow(routine: Routine | null): boolean {
    const before = this.routine;
    this.routine = routine;
    if (
      before?.conversationId === routine?.conversationId &&
      before?.agentId === routine?.agentId &&
      before?.scope === routine?.scope &&
      before?.owner === routine?.owner
    ) {
      return false;
    }
    this.clear(routine ? null : "read");
    return true;
  }

  /** On dismiss, sign-out or lost access, the old view and late replies are no longer this sheet's. */
  forget(): void {
    this.clear(null);
  }

  /**
   * The line closed. A change that got no answer is checked when it opens again. An issued secret can't be asked for twice:
   * it stays, out of sight, until a read says whether this is still its hook and this person may still manage it.
   */
  disconnected(): void {
    const unanswered = this.changing && !this.answered;
    this.clear(
      unanswered || this.problem === "unconfirmed" ? "unconfirmed" : null,
      this.#issued
    );
  }

  private clear(problem: Problem | null, issued: Issued | null = null): void {
    this.epoch++;
    this.#view = null;
    this.problem = problem;
    this.#issued = issued;
    this.#confirmedEdit?.complete();
    this.#confirmedEdit = null;
    this.busy = false;
    this.refreshNeeded = false;
    this.checkingCredentials = false;
    this.changing = false;
    this.changed();
  }

  async load(): Promise<void> {
    if (
      !this.routine ||
      !this.server.isLive ||
      !this.server.servesRoutineWebhook
    ) {
      return;
    }
    if (this.busy) {
      this.refreshNeeded = true;
      return;
    }
    const epoch = this.begin();
    let found = await this.read(epoch);
    // A hint can arrive after read finishes but before load resumes.
    while (epoch === this.epoch && this.refreshNeeded) {
      found = await this.read(epoch);
    }
    if (epoch !== this.epoch) {
      return;
    }

    const edit = this.#confirmedEdit;
    this.#confirmedEdit = null;
    let problem: Problem | null = found ? null : "read";
    if (edit && found?.manageable) {
      if (found.hook?.id !== edit.expected) {
        problem = "refused";
      } else if (this.server.isLive && this.server.servesRoutineWebhook) {
        this.#view = found;
        edit.complete(this.applyChange(edit.repository, edit.expected));
        return;
      }
    } else if (!edit && this.problem === "unconfirmed") {
      problem = this.problem;
    }
    this.finish(found, problem);
    edit?.complete();
  }

  /** Capture the access and hook the dialog is confirming. */
  editTarget(hook: string): WebhookEditTarget | null {
    const view = this.view;
    return !this.busy &&
      this.server.isLive &&
      this.server.servesRoutineWebhook &&
      view?.manageable &&
      view.hook?.id === hook
      ? { epoch: this.epoch, hook }
      : null;
  }

  async configure(
    input: string,
    target: WebhookEditTarget | null = null
  ): Promise<void> {
    const repository = githubRepository(input);
    if (repository !== null) {
      await this.change(repository, target);
    }
  }

  disable(target: WebhookEditTarget): Promise<void> {
    return this.change(null, target);
  }

  heard(event: Event, before: Conversation | null): void {
    if (!this.routine) {
      return;
    }
    const { agentId, conversationId, id } = this.routine;
    switch (event.kind) {
      case "people":
      case "agentAccess":
        this.withdraw();
        break;
      case "conversation":
        if (
          event.conversation.id === conversationId &&
          before?.audienceLike(event.conversation) !== true
        ) {
          this.withdraw();
        }
        break;
      case "conversationRemoved":
        if (event.id === conversationId) {
          this.withdraw();
        }
        break;
      case "routineRemoved":
        if (event.id === id) {
          this.follow(null);
        }
        break;
      case "agent":
        if (
          event.agent.id === agentId &&
          (event.agent.archived || event.agent.deleted)
        ) {
          this.withdraw();
        }
        break;
      case "routine":
        if (event.routine.id === id) {
          if (!this.follow(event.routine)) {
            this.forget();
          }
          void this.load();
        }
        break;
      case "message":
      case "messageChanged":
        if (event.message.conversationId === conversationId) {
          void this.load();
        }
        break;
      case "agentReplies":
        if (event.conversationId === conversationId) {
          void this.load();
        }
        break;
      case "routinesChanged":
        if (this.server.isLive) {
          this.checkingCredentials = true;
          this.changed();
          void this.load();
        }
        break;
    }
  }

  private async change(
    repository: string | null,
    target: WebhookEditTarget | null
  ): Promise<void> {
    const expected = target?.hook ?? null;
    if (
      (target && target.epoch !== this.epoch) ||
      this.changing ||
      this.#confirmedEdit ||
      !this.#view?.manageable ||
      expected !== (this.#view.hook?.id ?? null) ||
      !this.server.isLive ||
      !this.server.servesRoutineWebhook ||
      (repository === null && !expected)
    ) {
      return;
    }
    if (this.busy || this.checkingCredentials) {
      if (expected) {
        await new Promise<void>((complete) => {
          this.#confirmedEdit = { complete, expected, repository };
        });
      }
      return;
    }
    await this.applyChange(repository, expected);
  }

  private async applyChange(
    repository: string | null,
    expected: string | null
  ): Promise<void> {
    const epoch = this.begin(true);
    const id = this.routineId;
    let found: Reading = null;
    let issued: Issued | null = null;
    let problem: Problem | null = null;

    try {
      if (repository === null && expected) {
        found = snapshot(
          await this.server.request("removeRoutineWebhook", { expected, id })
        );
        if (!found.manageable || found.hook) {
          throw new DecodingError("unexpected webhook removal response");
        }
      } else if (repository !== null) {
        const fields = keyed(
          await this.server.request("configureRoutineWebhook", {
            ...(expected ? { expected } : {}),
            id,
            repository,
          }),
          true
        );
        found = fields.need("view", snapshot);
        const secret = fields.need("secret", Decodable.string);
        if (!found.hook || !secret) {
          throw new DecodingError("missing webhook credentials");
        }
        issued = { copied: false, hook: found.hook.id, secret };
      }
    } catch (error) {
      problem = refused(error) ? "refused" : "unconfirmed";
    }

    if (epoch !== this.epoch) {
      return;
    }

    this.#issued = issued;
    if (!problem) {
      this.answered = true;
      this.changed();
    }
    if (problem || this.refreshNeeded) {
      do {
        found = await this.read(epoch);
      } while (epoch === this.epoch && this.refreshNeeded);
    }
    if (epoch === this.epoch) {
      this.finish(found, problem ?? (found ? null : "read"));
    }
  }

  private withdraw(): void {
    this.forget();
    void this.load();
  }

  private begin(mutation = false): number {
    const epoch = this.epoch;
    this.busy = true;
    this.changing = mutation;
    this.answered = false;
    if (mutation) {
      this.problem = null;
      this.#issued = null;
    }
    this.changed();
    return epoch;
  }

  private async read(epoch: number): Promise<Reading> {
    let found: Reading;
    do {
      this.refreshNeeded = false;
      try {
        found = snapshot(
          await this.server.request("routineWebhook", { id: this.routineId })
        );
      } catch (error) {
        found = refused(error) ? null : undefined;
      }
      if (
        epoch === this.epoch &&
        found !== undefined &&
        found?.hook?.id !== this.#issued?.hook
      ) {
        this.#issued = null;
      }
    } while (epoch === this.epoch && this.refreshNeeded);
    return found;
  }

  private finish(found: Reading, problem: Problem | null): void {
    this.#view = found ?? null;
    this.problem = problem;
    this.busy = false;
    this.checkingCredentials = false;
    this.changing = false;
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
