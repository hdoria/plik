// A memory of mine and a message kept in the wiki: on PostgreSQL, each is made
// once however many times it is sent before the server confirms it
// (unconfirmed-requests.ts). Held for the whole page, since the screen that asked
// may be left and opened again meanwhile.
import type { MemoryScope, Message } from "../../shared/types";
import { call } from "./rpc";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

const unconfirmed = new UnconfirmedRequests();

// This device was signed out: nothing of what was sent stays in it.
export const forgetUnconfirmed = (): void => {
  unconfirmed.clear();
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
