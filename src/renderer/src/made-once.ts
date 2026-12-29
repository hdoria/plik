import type { ConnectOutcome } from "../../shared/connections";
import type { Doc, DocFolder } from "../../shared/docs";
// A memory of mine, a message kept in the wiki, an agent, a file or a new folder of
// Documentos, a service connected, a to-do of mine, a card of a team's board and a comment on one: on PostgreSQL,
// each is made once however many times it is sent before the server confirms it
// (unconfirmed-requests.ts). Held for the whole page, since the screen that asked
// may be left and opened again meanwhile.
import { cleanName } from "../../shared/names";
import type { Params } from "../../shared/rpc";
import type { TeamCard, TeamCardComment } from "../../shared/team-board";
import type {
  Agent,
  MemoryScope,
  Message,
  Task,
  TaskInput,
} from "../../shared/types";
import { digestOf } from "./digest";
import { call } from "./rpc";
import { FailedError, Refused, RpcRejection } from "./rpc-errors";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

const unconfirmed = new UnconfirmedRequests();
const agents = new UnconfirmedRequests<Agent>();
const docs = new UnconfirmedRequests<Doc>();
const folders = new UnconfirmedRequests<DocFolder>();
const services = new UnconfirmedRequests<ConnectOutcome>();
const tasks = new UnconfirmedRequests<Task>();
const teamCards = new UnconfirmedRequests<TeamCard>();
const teamComments = new UnconfirmedRequests<TeamCardComment>();
// The names of the agents asked for whose answer was lost: each may have been made.
let lostNames = new Set<string>();

// This device was signed out: nothing of what was sent stays in it.
export const forgetUnconfirmed = (): void => {
  unconfirmed.clear();
  agents.clear();
  docs.clear();
  folders.clear();
  services.clear();
  tasks.clear();
  teamCards.clear();
  teamComments.clear();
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

// `reading`: what is in the file, in base64, handed over as it is read. The same file may be answered for meanwhile.
// The answer is the file as it is now, which may be in another folder than the one it was sent to.
export const addDocOnce = async (
  folderId: string,
  name: string,
  reading: Promise<string>
): Promise<Doc> => {
  if (!onPostgres()) {
    return await call("docAdd", { data: await reading, folderId, name });
  }
  const digest = async (): Promise<string> =>
    await digestOf(JSON.stringify(["docAdd", folderId, name, await reading]));
  return await docs.send(
    digest(),
    async (clientId) =>
      await call("docAdd", { clientId, data: await reading, folderId, name })
  );
};

// The same, for Chegada. With a suggestion it is another request than without.
export const addArrivalOnce = async (
  name: string,
  consent: boolean,
  reading: Promise<string>
): Promise<Doc> => {
  const choice = consent ? { consent } : {};
  if (!onPostgres()) {
    return await call("docInboxAdd", { data: await reading, name, ...choice });
  }
  const digest = async (): Promise<string> =>
    await digestOf(
      JSON.stringify(["docInboxAdd", name, consent, await reading])
    );
  return await docs.send(
    digest(),
    async (clientId) =>
      await call("docInboxAdd", {
        clientId,
        data: await reading,
        name,
        ...choice,
      })
  );
};

// `parentId`: the one it goes in, or null at the top.
export const createFolderOnce = async (
  parentId: string | null,
  name: string
): Promise<DocFolder> => {
  const asked = { name, parentId, rule: "" };
  if (!onPostgres()) {
    return await call("docFolderSave", asked);
  }
  return await folders.send(
    JSON.stringify([parentId, name.trim()]),
    async (clientId) => await call("docFolderSave", { ...asked, clientId })
  );
};

// PostgreSQL only, for a service kept as soon as it answers: one that signs people in at its own page is only started
// again. Its key is part of what tells it from another, so what stays here is a digest and never the key. The server
// doesn't keep the spaces around what was typed.
export const connectServiceOnce = async (
  asked: Omit<Params<"connectService">, "app" | "clientId">
): Promise<ConnectOutcome> =>
  await services.send(
    digestOf(
      JSON.stringify(["connectService", asked], (_field, value: unknown) =>
        typeof value === "string" ? value.trim() : value
      )
    ),
    async (clientId) => await call("connectService", { ...asked, clientId })
  );

// A new to-do. One that has an id is there already, and its change goes as it is.
export const saveTaskOnce = async (task: TaskInput): Promise<Task> => {
  if (!onPostgres() || task.id !== undefined) {
    return await call("saveTask", { task });
  }
  return await tasks.send(
    JSON.stringify(task),
    async (clientId) => await call("saveTask", { clientId, task })
  );
};

// A new card on top of the first column of a team's board. Those boards are on PostgreSQL only.
export const addTeamCardOnce = async (
  team: string,
  title: string
): Promise<TeamCard> =>
  await teamCards.send(
    JSON.stringify([team, title]),
    async (clientId) =>
      await call("saveTeamCard", { card: { title }, clientId, team })
  );

// The same, for something new said on a card. The server doesn't keep the spaces around it.
export const addTeamCommentOnce = async (
  team: string,
  card: string,
  text: string
): Promise<TeamCardComment> =>
  await teamComments.send(
    JSON.stringify([team, card, text.trim()]),
    async (clientId) =>
      await call("saveTeamCardComment", { card, clientId, team, text })
  );
