// What a page is behind on, when the server says that a message calls other agents than the page showed: the agents,
// the conversations and the people of a new opening, as the news that would have brought them. Only what differs, so
// what is read on that news isn't read again for nothing.
import type { CoreEvent, Snapshot } from "../../shared/rpc";

type Team = Pick<Snapshot, "agents" | "conversations" | "people">;

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
const newOnes = <T extends { id: string }>(
  had: readonly T[],
  has: readonly T[]
): T[] => {
  const before = new Map(had.map((one) => [one.id, one]));
  return has.filter((one) => !same(before.get(one.id), one));
};
const gone = <T extends { id: string }>(
  had: readonly T[],
  has: readonly T[]
): T[] => {
  const ids = new Set(has.map(({ id }) => id));
  return had.filter(({ id }) => !ids.has(id));
};

export const newsOf = (
  had: Team,
  has: Team & Pick<Snapshot, "former">
): CoreEvent[] => [
  ...gone(had.conversations, has.conversations).map(({ id }) => ({
    id,
    type: "conversation_removed" as const,
  })),
  // One deleted for good stays for the history of its conversations.
  ...gone(had.agents, has.agents)
    .filter(({ deleted }) => deleted !== true)
    .map(({ id }) => ({ id, type: "agent_removed" as const })),
  ...newOnes(had.agents, has.agents).map((agent) => ({
    agent,
    type: "agent" as const,
  })),
  ...(same(had.people, has.people)
    ? []
    : [
        {
          people: has.people,
          type: "people" as const,
          ...(has.former === undefined ? {} : { former: has.former }),
        },
      ]),
  ...newOnes(had.conversations, has.conversations).map((conversation) => ({
    conversation,
    type: "conversation" as const,
  })),
];
