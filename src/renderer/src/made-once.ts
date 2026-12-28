// A memory of mine, a message kept in the wiki and an agent: on PostgreSQL, each is
// made once however many times it is sent before the server confirms it
// (unconfirmed-requests.ts). Held for the whole page, since the screen that asked
// may be left and opened again meanwhile.
import { cleanName } from "../../shared/names";
import type { Params } from "../../shared/rpc";
import type { Agent, MemoryScope, Message } from "../../shared/types";
import { call } from "./rpc";
import { FailedError, Refused, RpcRejection } from "./rpc-errors";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

const unconfirmed = new UnconfirmedRequests();
const agents = new UnconfirmedRequests<Agent>();
// The names of the agents asked for whose answer was lost: each may have been made.
let lostNames = new Set<string>();

// This device was signed out: nothing of what was sent stays in it.
export const forgetUnconfirmed = (): void => {
  unconfirmed.clear();
  agents.clear();
  lostNames = new Set();
};

// These reject as the call does.
export const addMemoryOnce = async (
  scope: MemoryScope,
  text: string
): Promise<void> => {
  if (!onPostgres()) {
    await call("addMemory", { scope, text });
    return;
  }
  // The server doesn't keep the spaces around it: they make no other memory.
  await unconfirmed.send(
    JSON.stringify(["addMemory", scope, text.trim()]),
    async (clientId) => {
      await call("addMemory", { clientId, scope, text });
    }
  );
};

// PostgreSQL only. The text tells an edited message from the one it was: what the person sees now is what they ask to
// keep.
export const keepMessageOnce = async ({
  id,
  text,
}: Pick<Message, "id" | "text">): Promise<void> => {
  await unconfirmed.send(
    JSON.stringify(["wikiKeepMessage", id, text]),
    async (clientId) =>
      await call("wikiKeepMessage", { clientId, messageId: id })
  );
};

// Close to how the server tells names apart: case, accents, spaces and punctuation aside.
const nameKey = (name: string): string =>
  cleanName(name)
    .normalize("NFD")
    .replaceAll(/[\p{M}\s\p{P}\p{S}]/gu, "")
    .toLowerCase();

// PostgreSQL only. The first agent of all is asked for without this: the server finds it by itself (`first`).
export const createAgentOnce = async (
  asked: Omit<Params<"createAgent">, "clientId" | "first">
): Promise<Agent> => {
  // Whoever signs in after this one is sent has others.
  const names = lostNames;
  const key = nameKey(asked.name);
  try {
    const agent = await agents.send(
      JSON.stringify(asked),
      async (clientId) => await call("createAgent", { ...asked, clientId })
    );
    names.delete(key);
    return agent;
  } catch (error) {
    if (!(error instanceof RpcRejection) || error instanceof FailedError) {
      names.add(key);
    } else if (error instanceof Refused && error.code === "not-found") {
      names.delete(key);
    }
    throw error;
  }
};

// An agent with this name was asked for, and no one knows whether it was made.
export const mayBeMade = (name: string): boolean =>
  lostNames.has(nameKey(name));
