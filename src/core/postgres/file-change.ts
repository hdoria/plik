import type { PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import { AGENT_FILES } from "../../shared/agent-files";
import { filesRefusal } from "../../shared/ai-providers";
import { sourceFile } from "../../shared/file-change";
import type {
  ChangeOffer,
  ChangeQuery,
  PictureVersion,
} from "../../shared/file-change";
import { canInvoke } from "./agent-access";
import { agentsPaused } from "./agent-pause";
import { activeAgent } from "./agents";
import type { AiServices } from "./ai-services";
import { attachmentAt, attachmentData } from "./attachment-store";
import { conversationAt } from "./chat";
import type { PostgresComputers } from "./computers";
import { drizzleOn } from "./drizzle";
import { readableAttachments, reader } from "./history";
import { everyReaderSees } from "./message-readers";
import { isClientId } from "./message-receipts";
import { messageById, messageReceipt } from "./message-store";

interface Version {
  id: string;
  name: string;
  parent: string | null;
  thread: string | null;
}

// A marked request identifies the original even if the answer has a new
// name. Never infer a link to an unrelated agent, channel or hidden file.
export function relatedPictures(id: string, pictures: Version[]): string[] {
  const groups = new Map<string, string[]>();
  const previous = new Map<string, string>();
  for (const picture of pictures) {
    const key = JSON.stringify([picture.thread, picture.name]);
    const parent = picture.parent ?? previous.get(key);
    const group = groups.get(parent ?? "") ?? [];
    group.push(picture.id);
    groups.set(picture.id, group);
    previous.set(key, picture.id);
  }
  return groups.get(id) ?? [id];
}

async function versions(
  c: PoolClient,
  personId: string,
  conversationId: string,
  agentId: string,
  id: string
): Promise<PictureVersion[]> {
  const { rows } = await c.query<Version & { at: string }>(
    `SELECT f.id, f.name, m.at, m.thread_id AS thread,
            CASE WHEN r.shares_files AND cardinality(r.chosen_files) = 1
                   AND count(*) OVER (PARTITION BY m.id) = 1 THEN r.chosen_files[1] END AS parent
       FROM messages m JOIN message_attachments f ON f.message_id = m.id
       LEFT JOIN agent_replies r ON r.answer_id = m.id AND r.agent_id = m.author_id
      WHERE m.conversation_id = $1 AND m.author_kind = 'agent' AND m.author_id = $2
        AND m.deleted_at IS NULL AND f.kind = 'image'
      ORDER BY m.seq, f.ordinal`,
    [conversationId, agentId]
  );
  const visible = await readableAttachments(
    c,
    personId,
    rows.map((r) => ({ ...r, at: Number(r.at), conversationId }))
  );
  const ids = new Set(relatedPictures(id, visible));
  return visible
    .filter((p) => ids.has(p.id))
    .map(({ id: key, name }) => ({ id: key, name }));
}

export function sourceText(data: Buffer | undefined): string | undefined {
  if (!data || data.includes(0)) {
    return undefined;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (text.trim() && text.length <= AGENT_FILES.text) {
      return text.replaceAll(/\r\n?/gu, "\n");
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function accessible(c: PoolClient, personId: string, id: string) {
  const file = await attachmentAt(c, id);
  if (!file || file.size > AGENT_FILES.bytes) {
    return null;
  }
  const visible = await readableAttachments(c, personId, [file]);
  if (!visible.length) {
    return null;
  }
  const message = await messageById(c, file.messageId);
  if (message?.author.kind !== "agent" || message.deletedAt !== undefined) {
    return null;
  }
  const { conversationId } = file;
  const agentId = message.author.id;
  const { person } = await reader(c, personId);
  const conversation = await conversationAt(c, conversationId);
  if (
    !conversation ||
    conversation.archived === true ||
    conversation.pair === true ||
    !seesAgent(person, [], agentId) ||
    !(await canInvoke(c, conversation, personId)) ||
    !(await everyReaderSees(c, conversation, message.id))
  ) {
    return null;
  }
  const agent = await activeAgent(c, agentId);
  if (!agent || (agent.testing === true && conversation.kind !== "dm")) {
    return null;
  }
  return { agent, file };
}

// An offer only. The write and each dispatch still check the selected file
// and the recipients in their own transaction.
export async function fileChange(
  c: PoolClient,
  personId: string,
  query: ChangeQuery,
  services: AiServices,
  extracts: boolean,
  computers?: PostgresComputers
): Promise<ChangeOffer | null> {
  const { id, clientId, open } = query;
  if (clientId !== undefined && !isClientId(clientId)) {
    return null;
  }
  const target = await accessible(c, personId, id);
  if (!target) {
    return null;
  }
  const { agent, file } = target;
  const { conversationId } = file;
  const agentId = agent.id;
  const picture = file.kind === "image";
  const code =
    !picture &&
    extracts &&
    sourceFile(file) &&
    file.size <= AGENT_FILES.text * 4
      ? sourceText(await attachmentData(c, id))
      : undefined;
  if (!picture && code === undefined) {
    return null;
  }
  const service = await services.resolve(
    drizzleOn(c),
    agent.ai ?? null,
    [personId],
    agentId
  );
  const supported =
    typeof service !== "string" &&
    !(await agentsPaused(c)) &&
    (!picture ||
      filesRefusal(service.takes, [
        { kind: "image", mime: file.mime, size: file.size },
      ]) === undefined);
  return {
    agentId,
    computer: (await computers?.available(c, { agentId, personId })) === true,
    ...(open === true && code !== undefined ? { code } : {}),
    sent:
      clientId !== undefined &&
      (await messageReceipt(c, { clientId, conversationId, personId })) !==
        undefined,
    supported,
    versions:
      open === true && picture
        ? await versions(c, personId, conversationId, agentId, id)
        : [],
  };
}
