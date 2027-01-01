// Which AI service answers a request (docs/postgres-agents.md): the agent's own
// choice, or the installation's default. Read again for every call, in the
// transaction that checks who may have it, and once more by a call that had to
// wait: a key replaced or a provider removed counts for every call not yet sent.
import type { AgentServiceState } from "../../shared/agents";
import type { LimitOf } from "../../shared/ai-limit";
import type { AiChoice, AiFallback } from "../../shared/ai-providers";
import { L } from "../../shared/lang";
import type { AgentService, ReplyOutcome } from "../ai/service";
import { measured } from "./ai-usage";
import type { AiUse } from "./ai-usage";
import { refuseIfStopped } from "./documents-rules";
import type { Tx } from "./drizzle";
import { Refusal } from "./refusal";

// not-configured: nothing answers by default. provider-unavailable: what was
// chosen is not connected, waits for a check, or has a key this server can't
// read. signed-out: the subscription chosen has to be signed in to again.
// account-private: that subscription doesn't answer whoever asked.
// model-unavailable: a routine's own model doesn't go with what its agent
// answers through (routine-model.ts).
// Never another provider in its place.
export type Unanswered =
  | "not-configured"
  | "provider-unavailable"
  | "signed-out"
  | "account-private"
  | "model-unavailable";

// Everyone a request comes from: whoever asked for the answer and, for a
// routine, also whoever wrote what it asks. A subscription that answers one
// person answers only when they are all that person.
export type AskedBy = readonly [string, ...(string | null)[]];

// The agent whose AI answers: its own choice, and its own limit. Without an
// `id`, one that isn't there yet.
export interface Answering {
  ai?: AiChoice | null | undefined;
  id?: string;
}

const REFUSALS: Record<Unanswered, string> = {
  "account-private": "core.ai.accountPrivate",
  "model-unavailable": "core.routines.modelUnavailable",
  "not-configured": "core.postgresTasks.offline",
  "provider-unavailable": "core.ai.providerUnavailable",
  "signed-out": "core.ai.accountSignedOut",
};

export const refusalOf = (why: Unanswered): string => L(REFUSALS[why]);

// The month's limit that had no room, as whoever asked reads it.
const LIMITS: Record<LimitOf, string> = {
  agent: "core.ai.agentLimit",
  person: "core.ai.personLimit",
};

export interface AiServices {
  // Whether any AI service is set up here, without asking the database.
  state: () => AgentServiceState;
  // An authoritative check while the caller holds the administration lock.
  hasConnectedService?: (db: Tx) => Promise<boolean>;
  // Its calls count for the first of `askedBy`, who set it going, and for the
  // agent that answers. Undefined: no agent does.
  resolve: (
    db: Tx,
    choice: AiChoice | null,
    askedBy: AskedBy,
    agentId: string | undefined
  ) => Promise<AgentService | Unanswered>;
  // Ordered, usable alternatives for agent replies only.
  fallbacks?: (db: Tx) => Promise<AiFallback[]>;
  // Whether an agent may be given this choice: its provider is connected.
  offers: (db: Tx, choice: AiChoice) => Promise<boolean>;
  // Keeps what a call outside an agent's answer spent. Never rejects: a missing
  // measurement must not discard an answer.
  spent: (use: AiUse) => Promise<void>;
}

// One service for everyone (the server's own, or a test's), or a resolver.
export type AiSource = AgentService | AiServices | undefined;

export function aiServices(source: AiSource): AiServices {
  if (source !== undefined && "resolve" in source) {
    return source;
  }
  const service = Promise.resolve<AgentService | Unanswered>(
    source ?? "not-configured"
  );
  return {
    offers: async () => await Promise.resolve(false),
    resolve: async () => await service,
    spent: async () => {
      await Promise.resolve();
    },
    state: () => (source === undefined ? "unavailable" : "available"),
  };
}

// For what a person asks of the AI outside a conversation's reply: the
// service, whose calls count for them and that purpose, or why none answers.
// `agent`: the one whose AI does it, whose limit then counts too.
export async function measuredService(
  services: AiServices,
  db: Tx,
  what: Pick<AiUse, "personId" | "purpose">,
  agent?: Answering
): Promise<AgentService | Unanswered> {
  const service = await services.resolve(
    db,
    agent?.ai ?? null,
    [what.personId],
    agent?.id
  );
  return typeof service === "string"
    ? service
    : measured(service, what, async (use) => {
        await services.spent(use);
      });
}

// The same, or a refusal their page shows.
export async function serviceOrRefuse(
  services: AiServices,
  db: Tx,
  what: Pick<AiUse, "personId" | "purpose">,
  agent?: Answering
): Promise<AgentService> {
  const service = await measuredService(services, db, what, agent);
  if (typeof service !== "string") {
    return service;
  }
  throw new Refusal(refusalOf(service));
}

// The same refusal when the subscription changed while the request waited, or
// when a limit of the month had no room for it. `stopped`: aborted when the server
// stops (PostgresMethod), and then whoever had no answer yet hears that.
export function refuseUnanswered(
  outcome: ReplyOutcome | undefined,
  stopped: AbortSignal | undefined
): void {
  if (outcome?.ok === true) {
    return;
  }
  const reason = outcome?.reason;
  if (reason === "account-private" || reason === "signed-out") {
    throw new Refusal(refusalOf(reason));
  }
  if (reason === "spending-limit") {
    const { limitOf } = outcome ?? {};
    throw new Refusal(
      L(limitOf === undefined ? "core.ai.spendingLimit" : LIMITS[limitOf])
    );
  }
  refuseIfStopped(stopped, L("core.ai.answerCutShort"));
}
