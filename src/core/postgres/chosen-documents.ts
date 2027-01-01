// The versions of files of Documents that a person lets the agents a message of
// theirs calls open (docs/postgres-agents.md, "A file of Documents"). One rule,
// asked when the page lists them, when that message is written and then all
// along the answer, until it is published: the agent reads the folder, and so do
// whoever asks and everyone who reads the conversation, and the version is one
// that all who see the file may have, never somebody's own from before it was
// the team's nor one that waits for approval. When one of those fails nothing
// says which, nor that the file exists.
//
// The version is fixed: its bytes are the ones the person chose, whatever the
// file says by now. A new version saved or approved before they went is another
// matter: then the person is asked again.
import type { PoolClient } from "pg";

import { FILES_CHOSEN } from "../../shared/agent-files";
import type {
  DocumentChoice,
  ReplyDocument,
} from "../../shared/chosen-documents";
import type { AgentOf } from "../../shared/doc-access";
import { shownName } from "../../shared/docs";
import type { DocKind, DocStatus } from "../../shared/docs";
import { L } from "../../shared/lang";
import { MESSAGE_ATTACHMENTS } from "../../shared/message-attachments";
import type { Conversation, Person } from "../../shared/types";
import { readableFolders } from "./agent-knowledge";
import { readableVersion } from "./agent-knowledge-access";
import type { AttachmentKind } from "./attachments";
import { loadWorld, may } from "./document-access";
import { validVersion } from "./document-versions";
import { shareDocsLock } from "./documents";
import { NAME_LOCK } from "./person-names";
import { Refusal } from "./refusal";
import { WIKI_LOCK } from "./wiki";

// Who would read it: besides the person, the agent and, in a channel, all there.
export interface DocumentReaders {
  agent: AgentOf;
  conversation: Conversation;
  person: Person;
  // The person let the agent of their DM read their own files for this request.
  personal: boolean;
}

export interface ChosenDocument {
  id: string;
  kind: AttachmentKind;
  mime: string;
  name: string;
  // The version the file is at by now.
  now: number;
  size: number;
  // Another one was approved since: this one stays with an answer that has it,
  // and goes to no other.
  superseded: boolean;
  version: number;
}

const FILE_ID = /^[\da-f-]{36}$/u;
const isChoice = (one: unknown): one is DocumentChoice =>
  typeof one === "object" &&
  one !== null &&
  "id" in one &&
  typeof one.id === "string" &&
  FILE_ID.test(one.id) &&
  "version" in one &&
  validVersion(one.version) &&
  "current" in one &&
  validVersion(one.current) &&
  one.version <= one.current;

// What a client asked for, each once and with nothing else it sent. Undefined:
// one of them can't be a version of a file.
export const askedDocuments = (
  asked: readonly unknown[]
): DocumentChoice[] | undefined => {
  if (!asked.every(isChoice)) {
    return undefined;
  }
  const once = new Map(
    asked.map(({ current, id, version }) => [
      `${id} ${version}`,
      { current, id, version },
    ])
  );
  return [...once.values()];
};

// Nobody changes who reads Documents, nor what is there, until this commits. In
// the order every other reader takes them (agent-knowledge.ts), and always
// before the row of the reply: an open computer asks at the same time as the
// answer goes on. Nothing for a reply that was given none.
export const holdDocuments = async (
  c: PoolClient,
  given?: readonly DocumentChoice[] | null
): Promise<void> => {
  if (given === null) {
    return;
  }
  await c.query("SELECT pg_advisory_xact_lock_shared($1)", [NAME_LOCK]);
  await c.query("SELECT pg_advisory_xact_lock_shared($1)", [WIKI_LOCK]);
  await shareDocsLock(c);
};

// Whether a version may be given to an agent, of a file whose folder it reads.
// Where a folder asks for approval only the approved one may, as when the agent
// looks it up. Elsewhere, any that whoever sees the file can open.
export const isOpen = (
  doc: { now: number; official: number | null; status: DocStatus | null },
  version: number
): boolean =>
  doc.status === null
    ? version <= doc.now
    : version ===
      readableVersion({
        officialVersion: doc.official,
        status: doc.status,
        trashedAt: null,
        version: doc.now,
      });

// Or might once, before a later one was approved.
const wasOpen = (official: number | null, version: number): boolean =>
  official !== null && version < official;

const KINDS: Record<DocKind, AttachmentKind> = {
  csv: "csv",
  docx: "file",
  html: "text",
  image: "image",
  markdown: "text",
  pdf: "pdf",
  text: "text",
  xlsx: "file",
};

// These versions, in this order. Undefined when one of them isn't there for all
// who would read it, which never says for whom.
export async function chosenDocuments(
  c: PoolClient,
  readers: DocumentReaders,
  choices: readonly DocumentChoice[]
): Promise<ChosenDocument[] | undefined> {
  await holdDocuments(c);
  const readable = await readableFolders(c, readers, readers.personal);
  const folders = new Set(readable?.folders.map((folder) => folder.id));
  const { rows } = await c.query<
    Omit<ChosenDocument, "kind" | "superseded"> & {
      folder: string;
      kind: DocKind;
      official: number | null;
      status: DocStatus | null;
    }
  >(
    // A version from before the file was the team's is its person's alone.
    `SELECT d.id, d.name, d.kind, d.mime, d.folder_id AS folder, d.version AS now, d.status, d.official_version AS official,
            q.version, coalesce(v.size, d.size) AS size
       FROM unnest($1::text[], $2::integer[]) WITH ORDINALITY q(id, version, ordinal)
       JOIN documents d ON d.id = q.id AND d.trashed_at IS NULL
       LEFT JOIN document_versions v ON v.document_id = d.id AND v.n = q.version AND v.n < d.version
         AND v.private_to IS NOT DISTINCT FROM d.owner
      WHERE q.version = d.version OR v.n IS NOT NULL
      ORDER BY q.ordinal`,
    [choices.map((one) => one.id), choices.map((one) => one.version)]
  );
  const open = rows.filter(
    (doc) =>
      folders.has(doc.folder) &&
      (isOpen(doc, doc.version) || wasOpen(doc.official, doc.version))
  );
  return open.length === choices.length
    ? open.map((doc) => ({
        id: doc.id,
        kind: KINDS[doc.kind],
        mime: doc.mime,
        name: doc.name,
        now: doc.now,
        size: doc.size,
        superseded: !isOpen(doc, doc.version),
        version: doc.version,
      }))
    : undefined;
}

// Whether one of them got a new version since the person chose, or another was
// approved. Then it doesn't go.
export const changedSince = (
  found: readonly ChosenDocument[],
  choices: readonly DocumentChoice[]
): ChosenDocument | undefined =>
  found.find(
    (doc) =>
      doc.superseded ||
      choices.some((one) => one.id === doc.id && one.current !== doc.now)
  );

// The same with their bytes, read while nobody can change them.
export async function documentsToSend(
  c: PoolClient,
  readers: DocumentReaders,
  choices: readonly DocumentChoice[]
): Promise<(ChosenDocument & { data: Buffer })[] | undefined> {
  const found = await chosenDocuments(c, readers, choices);
  if (found === undefined) {
    return undefined;
  }
  const { rows } = await c.query<{ data: Buffer }>(
    `SELECT CASE WHEN d.version = q.version THEN d.data ELSE v.data END AS data
       FROM unnest($1::text[], $2::integer[]) WITH ORDINALITY q(id, version, ordinal)
       JOIN documents d ON d.id = q.id
       LEFT JOIN document_versions v ON v.document_id = d.id AND v.n = q.version
      ORDER BY q.ordinal`,
    [found.map((doc) => doc.id), found.map((doc) => doc.version)]
  );
  const sent = found.flatMap((doc, i) => {
    const data = rows[i]?.data;
    return data === undefined ? [] : [{ ...doc, data }];
  });
  return sent.length === found.length ? sent : undefined;
}

// Whether an earlier attempt of that request had files of Documents: a new one
// goes without them.
export const gaveDocuments = async (
  c: PoolClient,
  row: { agent_id: string; request_id: string }
): Promise<boolean> => {
  const { rows } = await c.query(
    "SELECT 1 FROM agent_replies WHERE request_id = $1 AND agent_id = $2 AND chosen_documents IS NOT NULL LIMIT 1",
    [row.request_id, row.agent_id]
  );
  return rows.length > 0;
};

interface Given {
  chosen_documents: DocumentChoice[] | null;
}

// What was given to each of these replies of this person: the name of each file
// and the version it is at, while they see it.
export async function documentsShown(
  c: PoolClient,
  person: Person,
  replies: readonly Given[]
): Promise<(reply: Given) => { documents?: ReplyDocument[] }> {
  const choices = replies.flatMap((reply) => reply.chosen_documents ?? []);
  if (choices.length === 0) {
    return () => ({});
  }
  const world = await loadWorld(c, person);
  const { rows } = await c.query<{
    folder: string;
    id: string;
    name: string;
    now: number;
  }>(
    "SELECT id, name, folder_id AS folder, version AS now FROM documents WHERE id = ANY($1) AND trashed_at IS NULL",
    [[...new Set(choices.map((one) => one.id))]]
  );
  const seen = new Map(
    rows
      .filter(
        ({ folder }) => world.rows.has(folder) && may(world, folder, "view")
      )
      .map((row) => [row.id, row])
  );
  return (reply) => {
    const documents = (reply.chosen_documents ?? []).flatMap(
      ({ id, version }) => {
        const doc = seen.get(id);
        return doc === undefined
          ? []
          : [{ current: doc.now, id, name: shownName(doc.name), version }];
      }
    );
    return documents.length > 0 ? { documents } : {};
  };
}

// Refuses a message with words the page shows by the choice, and keeps it.
export type DocumentsRefusal =
  | "changed"
  | "computer"
  | "gone"
  | "too-big"
  | "too-many"
  | "too-much";
const WORDS: Record<DocumentsRefusal, string> = {
  changed: "core.chosenDocuments.changed",
  computer: "core.chosenDocuments.computer",
  gone: "core.chosenDocuments.gone",
  "too-big": "core.chosenDocuments.tooBig",
  "too-many": "core.chosenDocuments.tooMany",
  "too-much": "core.chosenDocuments.tooMuch",
};
export const refuseDocuments = (
  reason: DocumentsRefusal,
  params: Record<string, number | string> = {}
): never => {
  throw new Refusal(L(WORDS[reason], { ...params }), FILES_CHOSEN);
};

// The choice as it came with a message, for the agents it names and nobody else.
export const documentsWith = (
  asked: readonly unknown[] | null | undefined,
  to: readonly string[] | null | undefined
): {
  chosenDocuments?: readonly DocumentChoice[];
  shareFilesWith?: readonly string[];
} => {
  if ((asked?.length ?? 0) === 0) {
    return {};
  }
  if ((asked?.length ?? 0) > MESSAGE_ATTACHMENTS.count) {
    return refuseDocuments("too-many", { max: MESSAGE_ATTACHMENTS.count });
  }
  const chosen = askedDocuments(asked ?? []) ?? refuseDocuments("gone");
  return { chosenDocuments: chosen, shareFilesWith: to ?? [] };
};

// The versions a message brings along for every agent it calls, or why it is
// refused.
export async function documentsFor(
  c: PoolClient,
  agents: readonly AgentOf[],
  readers: Omit<DocumentReaders, "agent">,
  choices: readonly DocumentChoice[] = []
): Promise<ChosenDocument[]> {
  let found: ChosenDocument[] = [];
  if (choices.length === 0) {
    return found;
  }
  for (const agent of agents) {
    found =
      // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
      (await chosenDocuments(c, { ...readers, agent }, choices)) ??
      refuseDocuments("gone");
  }
  const changed = changedSince(found, choices);
  return changed === undefined
    ? found
    : refuseDocuments("changed", { name: shownName(changed.name) });
}
