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
  problem: Problem | null = null;
  busy = false;
  #view: View | null = null;
  #issued: { hook: string; secret: string } | null = null;
  private epoch = 0;
  private version = 0;
  private refreshNeeded = false;
  private checkingCredentials = false;
  private changing = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly server: RoutineWebhookServer,
    private routine: Routine
  ) {}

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
    return this.busy || this.checkingCredentials
      ? null
      : (this.#issued?.secret ?? null);
  }

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** On dismiss, sign-out or lost access, the old view and late replies are no longer this sheet's. */
  forget(): void {
    this.clear(null);
  }

  /** The line closed without finishing a mutation. Check its outcome when the link opens again. */
  disconnected(): void {
    this.clear(
      this.changing || this.problem === "unconfirmed" ? "unconfirmed" : null
    );
  }

  private clear(problem: Problem | null): void {
    this.epoch++;
    this.#view = null;
    this.problem = problem;
    this.#issued = null;
    this.busy = false;
    this.refreshNeeded = false;
    this.checkingCredentials = false;
    this.changing = false;
    this.changed();
  }

  async load(): Promise<void> {
    if (!this.server.isLive || !this.server.servesRoutineWebhook) {
      return;
    }
    if (this.busy) {
      this.refreshNeeded = true;
      return;
    }
    const epoch = this.begin();
    const found = await this.read(epoch);
    if (epoch === this.epoch) {
      const problem =
        this.problem === "unconfirmed"
          ? this.problem
          : found === null
            ? "read"
            : null;
      this.finish(found, problem);
    }
  }

  async configure(
    input: string,
    expected = this.view?.hook?.id ?? null
  ): Promise<void> {
    const repository = githubRepository(input);
    if (repository !== null) {
      await this.change(repository, expected);
    }
  }

  disable(expected = this.view?.hook?.id ?? null): Promise<void> {
    return this.change(null, expected);
  }

  heard(event: Event, before: Conversation | null): void {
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
          this.forget();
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
          this.routine = event.routine;
          this.withdraw();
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
    expected: string | null
  ): Promise<void> {
    if (
      this.busy ||
      !this.view?.manageable ||
      expected !== (this.view.hook?.id ?? null) ||
      !this.server.isLive ||
      !this.server.servesRoutineWebhook ||
      (repository === null && !expected)
    ) {
      return;
    }

    const epoch = this.begin(true);
    const id = this.routine.id;
    let found: View | null = null;
    let secret: string | null = null;
    let problem: Problem | null = null;

    try {
      if (repository === null && expected) {
        found = snapshot(
          await this.server.request("removeRoutineWebhook", { expected, id })
        );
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
        secret = fields.need("secret", Decodable.string);
        if (!found.hook || !secret) {
          throw new DecodingError("missing webhook credentials");
        }
      }
    } catch (error) {
      problem = refused(error) ? "refused" : "unconfirmed";
    }

    if (epoch !== this.epoch) {
      return;
    }

    const created = found?.hook?.id;
    if (problem || this.refreshNeeded) {
      found = await this.read(epoch);
    }
    if (epoch === this.epoch) {
      this.finish(
        found,
        problem ?? (found === null ? "read" : null),
        problem || found?.hook?.id !== created ? null : secret
      );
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
    if (mutation) {
      this.problem = null;
      this.#issued = null;
    }
    this.changed();
    return epoch;
  }

  private async read(epoch: number): Promise<View | null> {
    let found: View | null;
    do {
      this.refreshNeeded = false;
      found = null;
      try {
        found = snapshot(
          await this.server.request("routineWebhook", { id: this.routine.id })
        );
      } catch {
        // A read must confirm access before the view or secret can be used again.
      }
    } while (epoch === this.epoch && this.refreshNeeded);
    return found;
  }

  private finish(
    view: View | null,
    problem: Problem | null,
    secret: string | null = null
  ): void {
    const hook = view?.hook?.id;
    if (hook && secret) {
      this.#issued = { hook, secret };
    } else if (hook !== this.#issued?.hook) {
      this.#issued = null;
    }
    this.#view = view;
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
