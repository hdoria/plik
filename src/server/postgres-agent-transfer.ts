// exportAgents, previewAgentFile and importAgentFile: agents, their skills and,
// when asked, their routines and channels, in a file that goes from one
// installation to another
// (src/core/postgres/agent-transfer.ts).
import type { Pool } from "pg";

import { AgentTransfer } from "../core/postgres/agent-transfer";
import type { PostgresAgents } from "../core/postgres/agents";
import { Refusal } from "../core/postgres/refusal";
import type { Method, Params } from "../shared/rpc";
import { limitError, paramsError } from "../shared/rpc-shapes";
import type { PostgresChatPages } from "./postgres-chat";

const checked = <M extends Method>(method: M, params: unknown): Params<M> => {
  const wrong = paramsError(method, params) ?? limitError(method, params);
  if (wrong !== undefined) {
    throw new Refusal(wrong);
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- its shape was just checked
  return params as Params<M>;
};

export function serveAgentTransfer(
  pages: Pick<PostgresChatPages, "register" | "tell"> & {
    chat: Pick<PostgresChatPages["chat"], "announce">;
  },
  pool: Pool,
  agents: PostgresAgents
): AgentTransfer {
  const files = new AgentTransfer(pool, agents, {
    announce: (out, conversationId) => {
      pages.chat.announce(out, conversationId);
    },
    routinesChanged: (personId) => {
      pages.tell({ type: "routines_changed" }, personId);
    },
    skillsChanged: () => {
      pages.tell({ type: "skills_changed" });
    },
  });
  pages.register("exportAgents", async ({ params, person }) => {
    const asked = checked("exportAgents", params);
    return await files.export(person.id, asked.agentIds, {
      channels: asked.channels === true,
      routines: asked.routines === true,
    });
  });
  pages.register("previewAgentFile", async ({ params, person }) => {
    const { text, whole } = checked("previewAgentFile", params);
    return await files.preview(person.id, text, whole === true);
  });
  pages.register("importAgentFile", async ({ params, person }) => {
    const { clientId, first, plan, text, whole } = checked(
      "importAgentFile",
      params
    );
    return await files.import(person.id, text, {
      ...(typeof clientId === "string" ? { clientId } : {}),
      first: first === true,
      ...(typeof plan === "string" ? { plan } : {}),
      whole: whole === true,
    });
  });
  return files;
}
