// The tools an agent may propose with, for whoever asked, where they did (tool-approvals.ts): read as a call to the AI
// service leaves, as its proposal is written and again as it is approved.
import type { PoolClient } from "pg";

import type { Permission } from "../../shared/administration";
import { NO_PLACES } from "../../shared/tool-approvals";
import type { Places, ToolName } from "../../shared/tool-approvals";
import { permissionsIn } from "./administration";
import type { Asked } from "./agent-access";
import { placesFor } from "./document-proposals";
import { mayPropose } from "./routine-requests";

type Where = Pick<Asked, "agent" | "conversation" | "person" | "routine">;

// What a routine's run may ask whoever saved it last to approve, besides a change in a connected service.
const IN_ROUTINE: ReadonlySet<ToolName> = new Set([
  "create_document",
  "create_task",
  "create_wiki_page",
  "edit_wiki_page",
]);
export const askable = (asked: Where, tool: ToolName): boolean =>
  asked.routine === undefined || (IN_ROUTINE.has(tool) && mayPropose(asked));

const everyTool = (
  permissions: readonly Permission[],
  { agent, conversation }: Where,
  { others, paths }: Places
): ToolName[] => [
  ...(permissions.includes("create_channels")
    ? (["create_channel"] as const)
    : []),
  "create_task",
  ...(conversation.kind === "dm" ? (["create_routine"] as const) : []),
  ...(agent.wiki === "read"
    ? (["create_wiki_page", "edit_wiki_page"] as const)
    : []),
  ...(others || paths.length > 0 ? (["create_document"] as const) : []),
  "remember",
];

// None they couldn't run. A routine is theirs in their own conversation with the agent. Everyone writes in the wiki, and
// an agent only proposes to if it reads it. `places`: the folders a document may go in (placesFor).
export const toolsWith = (
  permissions: readonly Permission[],
  asked: Where,
  places: Places
): ToolName[] =>
  everyTool(permissions, asked, places).filter((tool) => askable(asked, tool));

export const offeredTools = async (
  c: PoolClient,
  asked: Where,
  places: Places
): Promise<ToolName[]> =>
  toolsWith(await permissionsIn(c, asked.person.id), asked, places);

// Whether what it proposes may still be offered to whoever asked, where they did. The folders are only read for a
// document.
export const stillOffered = async (
  c: PoolClient,
  a: Asked,
  tool: ToolName,
  personal: boolean
): Promise<boolean> => {
  const places =
    tool === "create_document" ? await placesFor(c, a, personal) : NO_PLACES;
  const offered = await offeredTools(c, a, places);
  return offered.includes(tool);
};
