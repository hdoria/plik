// The model of a routine that has its own (docs/postgres-routines.md, "A model
// of its own"). Only the model is the routine's: the provider, and whose
// account or key pays, are always the agent's as they are at each run. One that
// doesn't go with them, or that whoever saved the routine may no longer choose,
// calls nothing. Never another model, account or provider in its place.
import type { PoolClient } from "pg";

import { modelOf } from "../../shared/ai-providers";
import type { AiChoice } from "../../shared/ai-providers";
import { L } from "../../shared/lang";
import type { RoutineInput } from "../../shared/types";
import { permissionsIn } from "./administration";
import { defaultIn } from "./ai-default";
import { refusalOf } from "./ai-services";
import type { AiServices, AskedBy, Unanswered } from "./ai-services";
import { drizzleOn } from "./drizzle";
import { Refusal } from "./refusal";

interface RunBy {
  agent: { ai?: AiChoice | null | undefined; id: string };
  askedBy: AskedBy;
  // Whoever saved the routine last: what it costs is their choice.
  chosenBy: string;
  model: string;
}

// Who sees an agent's model, and may choose one.
export const mayChooseModel = async (
  c: PoolClient,
  personId: string
): Promise<boolean> => {
  const permissions = await permissionsIn(c, personId);
  return permissions.includes("manage_agents");
};

// What the agent answers through now, with this model instead of its own. Read
// in the transaction that holds the administration lock, like any other choice.
export async function routineChoice(
  c: PoolClient,
  services: AiServices,
  { agent, askedBy, chosenBy, model }: RunBy
): Promise<AiChoice | Unanswered> {
  const db = drizzleOn(c);
  // With neither, the server's own key answers, and no choice says so.
  const route =
    agent.ai ??
    (await defaultIn(db)) ??
    (await services.resolve(db, null, askedBy, agent.id));
  if (typeof route === "string") {
    return route;
  }
  const { account, provider } = route;
  if (provider === undefined) {
    return "model-unavailable";
  }
  const choice: AiChoice = {
    model,
    provider,
    ...(account === undefined ? {} : { account }),
  };
  return modelOf(choice) && (await mayChooseModel(c, chosenBy))
    ? choice
    : "model-unavailable";
}

// The model to keep for a routine being saved. Left out: an app from before this
// one, or a page where nobody touched it, and it stays as it was. The same one
// for the same agent isn't checked again, so that a routine whose model went
// away can still be renamed or turned off.
export async function modelToSave(
  c: PoolClient,
  services: AiServices | undefined,
  asked: RoutineInput["model"],
  {
    agent,
    personId,
    was,
  }: {
    agent: RunBy["agent"];
    personId: string;
    was: { agentId: string; aiModel: string | null } | undefined;
  }
): Promise<string | null> {
  const kept = was?.aiModel ?? null;
  const model = asked === undefined ? kept : asked;
  if (model === null || (model === kept && was?.agentId === agent.id)) {
    return model;
  }
  if (services === undefined || !(await mayChooseModel(c, personId))) {
    throw new Refusal(L("core.routines.modelNotYours"));
  }
  const askedBy: AskedBy = [personId];
  const choice = await routineChoice(c, services, {
    agent,
    askedBy,
    chosenBy: personId,
    model,
  });
  const service =
    typeof choice === "string"
      ? choice
      : await services.resolve(drizzleOn(c), choice, askedBy, agent.id);
  if (typeof service === "string") {
    throw new Refusal(refusalOf(service));
  }
  return model;
}
