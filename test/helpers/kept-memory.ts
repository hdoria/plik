// A memory an agent keeps of a channel, put straight in the database: what a
// proposal and its approval do is in test/postgres-agent-memories.test.ts.
import { PostgresPeople } from "../../src/core/postgres/people";
import type { BuiltServer } from "./built-server";
import { withoutFirstSetup } from "./first-setup";

export interface MemoryPlace {
  agentId: string;
  conversationId: string;
  // Wrote the message that asked for it, the last one there.
  keptBy: string;
}

export const keepMemory = async (
  server: BuiltServer,
  at: MemoryPlace,
  id: string,
  text: string
): Promise<void> => {
  await server.admin.query(
    `INSERT INTO agent_memories (id, agent_id, conversation_id, message_id, body, read_at, read_seq, kept_by, kept_at)
     SELECT $1, $2, q.conversation_id, q.id, $4, q.at, q.seq, $5, q.at FROM messages q
      WHERE q.conversation_id = $3 AND q.author_kind = 'person' AND q.author_id = $5 ORDER BY q.seq DESC LIMIT 1`,
    [id, at.agentId, at.conversationId, text, at.keptBy]
  );
};

// The server started with its owner, Ana, and these members, each with a key.
export const signedIn = async (
  server: BuiltServer,
  members: readonly string[]
): Promise<{ id: string; key: string }[]> => {
  server.command("owner", "Ana");
  await withoutFirstSetup(server.admin);
  const { rows } = await server.admin.query<{ id: string }>(
    "SELECT id FROM people WHERE role = 'owner'"
  );
  const id = rows[0]?.id ?? "";
  await server.start({});
  const people = new PostgresPeople(server.admin);
  const device = await people.deviceKey(id, "phone");
  const all = [{ id, key: device?.key ?? "" }];
  for (const name of members) {
    // oxlint-disable-next-line no-await-in-loop -- each invite is for one person
    const invite = await people.createInvite({ id }, { role: "member" });
    // oxlint-disable-next-line no-await-in-loop -- the same
    const joined = await people.join(invite.code, name);
    if ("error" in joined) {
      throw new Error(joined.error);
    }
    all.push({ id: joined.person.id, key: joined.key });
  }
  return all;
};
