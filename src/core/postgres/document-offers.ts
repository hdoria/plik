// The files of Documents that a page offers for the next message to some agents,
// and which versions of each (docs/postgres-agents.md, "A file of Documents"):
// what would go by the rule of chosen-documents.ts, asked again when it does.
import { and, desc, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import { DOCUMENT_OFFERS } from "../../shared/chosen-documents";
import type {
  DocumentOffer,
  DocumentVersionOffer,
} from "../../shared/chosen-documents";
import type { AgentOf } from "../../shared/doc-access";
import { folderDisplayPath, shownName } from "../../shared/docs";
import type { DocFolder } from "../../shared/docs";
import type { Params } from "../../shared/rpc";
import { shareAdministration } from "./administration";
import { readableFolders } from "./agent-knowledge";
import { activeAgentsOf } from "./agent-rows";
import { ownerIdIn, presentPerson } from "./agents";
import { conversationAt } from "./chat";
import { holdDocuments, isOpen } from "./chosen-documents";
import type { DocumentReaders } from "./chosen-documents";
import { documentContains } from "./document-search";
import { documents } from "./documents-schema";
import { drizzleOn } from "./drizzle";
import { sees } from "./opening";
import { transaction } from "./transaction";

// The folders all of these agents read there.
async function sharedFolders(
  c: PoolClient,
  agents: readonly AgentOf[],
  readers: Omit<DocumentReaders, "agent">
): Promise<DocFolder[]> {
  let shared: DocFolder[] | undefined;
  for (const agent of agents) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    const readable = await readableFolders(
      c,
      { ...readers, agent },
      readers.personal
    );
    const ids = new Set(readable?.folders.map((folder) => folder.id));
    shared = (shared ?? readable?.folders ?? []).filter(({ id }) =>
      ids.has(id)
    );
  }
  return shared ?? [];
}

async function versionsOf(
  c: PoolClient,
  ids: readonly string[],
  personId: string
): Promise<Map<string, DocumentVersionOffer[]>> {
  const { rows } = await c.query<{
    at: string | null;
    id: string;
    n: number;
    size: number;
  }>(
    `SELECT d.id, x.n, x.size,
            (SELECT min(e.at) FROM document_events e
              WHERE e.document_id = d.id AND (e.revision = x.n OR (x.n = 1 AND e.action = 'created'))
                AND (e.private_to IS NULL OR e.private_to = $2)) AS at
       FROM documents d
       CROSS JOIN LATERAL (
         SELECT d.version AS n, d.size
         UNION ALL
         (SELECT v.n, v.size FROM document_versions v
           WHERE v.document_id = d.id AND v.n < d.version AND v.private_to IS NOT DISTINCT FROM d.owner
             AND (d.status IS NULL OR v.n = d.official_version)
           ORDER BY v.n DESC LIMIT $3)
       ) x
      WHERE d.id = ANY($1) ORDER BY d.id, x.n DESC`,
    [ids, personId, DOCUMENT_OFFERS.versions - 1]
  );
  const found = new Map<string, DocumentVersionOffer[]>();
  for (const { at, id, n, size } of rows) {
    const version = { at: at === null ? null : Number(at), n, size };
    found.set(id, [...(found.get(id) ?? []), version]);
  }
  return found;
}

// The files with a version these agents may be given there, the latest changed
// first: those whose name has these words when there are any, or only these.
async function documentOffers(
  c: PoolClient,
  agents: readonly AgentOf[],
  readers: Omit<DocumentReaders, "agent">,
  { ids: only, q = "" }: { ids?: string[]; q?: string }
): Promise<DocumentOffer[]> {
  const folders = await sharedFolders(c, agents, readers);
  if (folders.length === 0) {
    return [];
  }
  const ids = new Set(folders.map((folder) => folder.id));
  const words = q.trim();
  const rows = await drizzleOn(c)
    .select({
      folder: documents.folderId,
      id: documents.id,
      kind: documents.kind,
      name: documents.name,
      now: documents.version,
      official: documents.officialVersion,
      owner: documents.owner,
      status: documents.status,
    })
    .from(documents)
    .where(
      and(
        inArray(documents.folderId, [...ids]),
        isNull(documents.trashedAt),
        or(isNull(documents.status), isNotNull(documents.officialVersion)),
        words === "" ? undefined : documentContains(documents.name, words),
        only === undefined ? undefined : inArray(documents.id, only)
      )
    )
    .orderBy(desc(documents.updatedAt), documents.id)
    .limit(DOCUMENT_OFFERS.files);
  const versions = await versionsOf(
    c,
    rows.map((row) => row.id),
    readers.person.id
  );
  return rows.flatMap((row) => {
    const open = (versions.get(row.id) ?? []).filter(({ n }) => isOpen(row, n));
    return open.length === 0
      ? []
      : [
          {
            current: row.now,
            folder: folderDisplayPath(folders, row.folder, ids),
            id: row.id,
            kind: row.kind,
            name: shownName(row.name),
            ...(row.status === null || row.official === null
              ? {}
              : { official: row.official }),
            ...(row.owner === null ? {} : { personal: true as const }),
            versions: open,
          },
        ];
  });
}

// What this person may choose for the agents their message would call, in a
// conversation they read. Nothing, and never why, for anyone else or for an
// agent they don't see.
export const documentsForAgents = async (
  pool: Pool,
  personId: string,
  { agentIds, conversationId, personal, ...which }: Params<"documentsForAgents">
): Promise<DocumentOffer[]> =>
  await transaction(pool, async (c) => {
    await shareAdministration(c);
    const person = await presentPerson(c, personId);
    const conversation = await conversationAt(c, conversationId);
    const ids = [...new Set(agentIds)];
    const agents = await activeAgentsOf(c, ids);
    const may =
      person !== undefined &&
      conversation !== undefined &&
      conversation.pair !== true &&
      ids.length > 0 &&
      agents.length === ids.length &&
      sees(person, conversation, await ownerIdIn(c)) &&
      agents.every((agent) => seesAgent(person, [], agent.id));
    if (!may) {
      return [];
    }
    await holdDocuments(c);
    // Theirs alone only in the agent's own DM, as when the message is written.
    const readers = {
      conversation,
      person,
      personal: personal === true && conversation.kind === "dm",
    };
    return await documentOffers(c, agents, readers, which);
  });
