// What a page hears before its whole state, as it opens: who the person is, what
// their conversations are called and the newest words of the one on screen. It is
// made of parts of the state, as the same person would read it at that moment,
// and never of anything else. The fields are listed here one by one: what a
// conversation or a message gains later stays out until someone adds it here.
// Attachments, cards, approvals, threads and reactions come with the state.
import type { Agent, Conversation, Message, Person } from "./types";

// The event of the page's line that carries it. `null` in its place: what came
// before is no longer theirs to read, and leaves the screen at once.
export const FIRST_ANSWER = "first-answer";

// How much of it there may be. What is over comes with the state.
export const FIRST_ANSWER_MOST = {
  conversations: 200,
  // In all its messages together, and in one of them.
  letters: 24_000,
  messageLetters: 2000,
  messages: 50,
};

export interface FirstConversation {
  // Out of the lists of the day: set aside, or with an agent that was.
  archived?: true;
  closed?: true;
  id: string;
  kind: Conversation["kind"];
  name: string;
  pair?: true;
}

export interface FirstMessage {
  at: number;
  // No `name` for an author this person doesn't see, as in the state.
  author: { id?: string; kind: Message["author"]["kind"]; name?: string };
  // There is more of the text than this.
  cut?: true;
  // By its author: it has no text.
  deleted?: true;
  id: string;
  text: string;
}

export interface FirstAnswer {
  // In the order that the page lists them: channels and conversations between
  // people as the state has them, then those with agents, in the agents' order.
  conversations: FirstConversation[];
  // The conversation asked for, when it is theirs to read. Any other is left
  // out, and nothing says whether it exists.
  open?: { id: string; messages: FirstMessage[] };
  you: { id: string; name: string };
}

// The parts of the state it is made of.
export interface FirstParts {
  agents: Pick<Agent, "archived" | "id" | "name">[];
  conversations: Conversation[];
  former: Pick<Person, "id" | "name">[];
  // The messages of the conversation asked for, in the order they were written.
  open?: { id: string; messages: Message[] };
  people: Pick<Person, "id" | "name">[];
  you: string;
}

const nameOf = (c: Conversation): string | undefined =>
  // A pair is stored under its two ids. It has a name once the other person's is
  // known, and until then it is not listed.
  c.pair === true ? c.label : c.name;

const listed = ({ agents, conversations }: FirstParts): FirstConversation[] => {
  const channels = conversations.flatMap((c): FirstConversation[] => {
    const name = c.kind === "channel" ? nameOf(c) : undefined;
    return name === undefined
      ? []
      : [
          {
            id: c.id,
            kind: c.kind,
            name,
            ...(c.pair === true ? { pair: true } : {}),
            ...(c.people !== undefined && c.pair !== true
              ? { closed: true }
              : {}),
            ...(c.archived === true ? { archived: true } : {}),
          },
        ];
  });
  // A conversation with an agent is stored under the agent's id.
  const dms = conversations.filter((c) => c.kind === "dm");
  return [
    ...channels,
    ...agents.flatMap(({ archived, id, name }) =>
      dms
        .filter((c) => c.name === id)
        .map((c): FirstConversation => ({
          id: c.id,
          kind: c.kind,
          name,
          ...(archived ? { archived: true } : {}),
        }))
    ),
  ];
};

// At most `most` characters, and never half of one.
const start = (text: string, most: number): string =>
  text.length <= most
    ? text
    : text.slice(0, most).replace(/\p{Surrogate}$/u, "");

const said = (parts: FirstParts, messages: Message[]): FirstMessage[] => {
  const names = new Map(
    [...parts.former, ...parts.people, ...parts.agents].map((a) => [
      a.id,
      a.name,
    ])
  );
  const shown: FirstMessage[] = [];
  let left = FIRST_ANSWER_MOST.letters;
  const newest = messages
    .filter((m) => m.threadId === undefined)
    .slice(-FIRST_ANSWER_MOST.messages);
  for (const m of newest.toReversed()) {
    const whole = m.deletedAt === undefined ? m.text : "";
    const text = start(whole, FIRST_ANSWER_MOST.messageLetters);
    left -= text.length;
    if (left < 0) {
      break;
    }
    const id = m.author.kind === "system" ? undefined : m.author.id;
    const name =
      m.author.kind === "routine" ? m.routine?.name : names.get(id ?? "");
    shown.push({
      at: m.at,
      author: {
        kind: m.author.kind,
        ...(id === undefined ? {} : { id }),
        ...(name === undefined ? {} : { name }),
      },
      id: m.id,
      text,
      ...(text.length < whole.length ? { cut: true } : {}),
      ...(m.deletedAt === undefined ? {} : { deleted: true }),
    });
  }
  return shown.toReversed();
};

export const firstAnswer = (parts: FirstParts): FirstAnswer => {
  const all = listed(parts);
  const { open } = parts;
  return {
    conversations: all.filter(
      (c, at) => at < FIRST_ANSWER_MOST.conversations || c.id === open?.id
    ),
    you: {
      id: parts.you,
      name: parts.people.find((p) => p.id === parts.you)?.name ?? "",
    },
    ...(open === undefined
      ? {}
      : { open: { id: open.id, messages: said(parts, open.messages) } }),
  };
};
