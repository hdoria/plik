// readyTeam, bringReadyTeam and refuseReadyTeam: the team that came with the
// installation, for its owner alone (src/core/postgres/ready-team.ts).
import type { Pool } from "pg";

import type { AgentTransfer } from "../core/postgres/agent-transfer";
import { ReadyTeams } from "../core/postgres/ready-team";
import type { TeamFile } from "../core/postgres/ready-team";
import { Refusal } from "../core/postgres/refusal";
import { AgentRefusal } from "../shared/agents";
import type { Method, Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import { agentRefusalText } from "./postgres-agents";
import type { PostgresChatPages } from "./postgres-chat";

const checked = <M extends Method>(method: M, params: unknown): Params<M> => {
  const wrong = paramsError(method, params) ?? limitError(method, params);
  if (wrong !== undefined) {
    throw new Refusal(wrong);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its shape was just checked
  return params as Params<M>;
};

// A server that keeps no such file: the ones that tests start.
const NOWHERE: TeamFile = {
  forget: () => {
    // Nothing is kept.
  },
  keep: () => {
    throw new Error("This server keeps no agents file");
  },
  read: () => {
    // Nothing waits.
  },
};

// Why it can't come in, in words for the page. Anything else is a failure.
const refusedWith = (error: unknown): string => {
  if (error instanceof AgentRefusal) {
    return agentRefusalText(error);
  }
  if (error instanceof Refusal) {
    return error.message;
  }
  throw error;
};

export function serveReadyTeam(
  pages: Pick<PostgresChatPages, "register" | "tell">,
  pool: Pool,
  transfer: AgentTransfer,
  file: TeamFile = NOWHERE
): ReadyTeams {
  const teams = new ReadyTeams(pool, file, transfer, (ownerId) => {
    pages.tell({ type: "ready_team" }, ownerId);
  });
  pages.register("readyTeam", async ({ person }) => {
    const kept = await teams.waiting(person.id);
    if (kept === null) {
      return null;
    }
    try {
      return {
        id: kept.id,
        preview: await transfer.preview(person.id, kept.text, true),
      };
    } catch (error) {
      return { id: kept.id, refused: refusedWith(error) };
    }
  });
  pages.register(
    "bringReadyTeam",
    async ({ params, person }) =>
      await teams.bring(person.id, checked("bringReadyTeam", params).id)
  );
  pages.register("refuseReadyTeam", async ({ params, person }) => {
    await teams.turnDown(person.id, checked("refuseReadyTeam", params).id);
  });
  return teams;
}
