// What a page hears ahead of its state (src/shared/first-answer.ts): only the
// fields it lists, only so much of them, and nothing by an id where a name goes.
import { describe, expect, it } from "vitest";

import { FIRST_ANSWER_MOST, firstAnswer } from "../src/shared/first-answer";
import type { FirstParts } from "../src/shared/first-answer";
import type { Conversation, Message } from "../src/shared/types";

const channel = (id: string, more: Partial<Conversation> = {}) => ({
  id,
  kind: "channel" as const,
  members: [],
  name: id,
  ...more,
});
const message = (id: string, more: Partial<Message> = {}): Message => ({
  at: 1,
  author: { id: "ana", kind: "person" },
  conversationId: "geral",
  id,
  text: id,
  ...more,
});
const ana = { id: "ana", name: "Ana" };
const parts = (more: Partial<FirstParts> = {}): FirstParts => ({
  agents: [
    { archived: false, id: "agent-lia", name: "Lia" },
    { archived: true, id: "agent-leo", name: "Leo" },
  ],
  conversations: [channel("geral")],
  former: [{ id: "gil", name: "Gil" }],
  people: [ana, { id: "bia", name: "Bia" }],
  you: ana.id,
  ...more,
});
const shown = (messages: Message[], more: Partial<FirstParts> = {}) =>
  firstAnswer(parts({ ...more, open: { id: "geral", messages } })).open
    ?.messages ?? [];

describe("the first answer", () => {
  it("has the fields it lists and no other, whatever a conversation or a message gains", () => {
    const secret = "only with the state";
    const later = { ...ana, email: secret };
    const answer = firstAnswer(
      parts({
        conversations: [
          Object.assign(
            channel("geral", { summary: secret, topic: secret, unread: 3 }),
            { later: secret }
          ),
        ],
        open: {
          id: "geral",
          messages: [
            Object.assign(
              message("m1", {
                answerModel: secret,
                attachments: [],
                editedAt: 2,
                pickedWhy: secret,
                webPages: [secret],
              }),
              { approval: secret }
            ),
          ],
        },
        people: [later],
      })
    );
    expect(answer).toStrictEqual({
      conversations: [{ id: "geral", kind: "channel", name: "geral" }],
      open: {
        id: "geral",
        messages: [
          {
            at: 1,
            author: { id: "ana", kind: "person", name: "Ana" },
            id: "m1",
            text: "m1",
          },
        ],
      },
      you: ana,
    });
  });

  it("lists channels as they come and then those with agents, in the agents' order, by name and never by id", () => {
    const { conversations } = firstAnswer(
      parts({
        conversations: [
          channel("dm-leo", { kind: "dm", name: "agent-leo" }),
          channel("dm-lia", { kind: "dm", name: "agent-lia" }),
          channel("dm-gone", { kind: "dm", name: "agent-unseen" }),
          channel("geral"),
          channel("sala", { people: [{ id: "ana", since: 1 }] }),
          channel("antigo", { archived: true }),
          channel("par", { label: "Bia", name: "Bia", pair: true, people: [] }),
          channel("par-sem-nome", {
            name: "pair-ana-gil",
            pair: true,
            people: [],
          }),
        ],
      })
    );
    expect(conversations).toStrictEqual([
      { id: "geral", kind: "channel", name: "geral" },
      { closed: true, id: "sala", kind: "channel", name: "sala" },
      { archived: true, id: "antigo", kind: "channel", name: "antigo" },
      { id: "par", kind: "channel", name: "Bia", pair: true },
      { id: "dm-lia", kind: "dm", name: "Lia" },
      { archived: true, id: "dm-leo", kind: "dm", name: "Leo" },
    ]);
  });

  it("names who wrote each message, and no one that this person doesn't see", () => {
    const authors = shown([
      message("m1", { author: { id: "gil", kind: "person" } }),
      message("m2", { author: { id: "agent-lia", kind: "agent" } }),
      message("m3", { author: { id: "agent-unseen", kind: "agent" } }),
      message("m4", { author: { kind: "system" } }),
    ]).map((m) => m.author);
    expect(authors).toStrictEqual([
      { id: "gil", kind: "person", name: "Gil" },
      { id: "agent-lia", kind: "agent", name: "Lia" },
      { id: "agent-unseen", kind: "agent" },
      { kind: "system" },
    ]);
  });

  it("leaves replies in threads out, and says of a deleted message only that it was", () => {
    expect(
      shown([
        message("m1", { deletedAt: 5, text: "what it said" }),
        message("m2", { threadId: "m1" }),
      ])
    ).toStrictEqual([
      {
        at: 1,
        author: { id: "ana", kind: "person", name: "Ana" },
        deleted: true,
        id: "m1",
        text: "",
      },
    ]);
  });

  it("brings the newest messages, up to how many there may be", () => {
    const many = Array.from(
      { length: FIRST_ANSWER_MOST.messages + 5 },
      (_, n) => message(`m${n}`)
    );
    expect(shown(many).map((m) => m.id)).toStrictEqual(
      many.slice(5).map((m) => m.id)
    );
  });

  it("cuts a long text, never in the middle of a character, and says so", () => {
    const most = FIRST_ANSWER_MOST.messageLetters;
    const [long, whole] = shown([
      message("m1", { text: `a${"🦜".repeat(most)}` }),
      message("m2", { text: "a".repeat(most) }),
    ]);
    expect(long).toMatchObject({
      cut: true,
      text: `a${"🦜".repeat(most / 2 - 1)}`,
    });
    expect(whole?.text).toHaveLength(most);
    expect(whole).not.toHaveProperty("cut");
  });

  it("keeps to the letters it may have in all, from the newest message back", () => {
    const long = "a".repeat(FIRST_ANSWER_MOST.messageLetters);
    const fits = FIRST_ANSWER_MOST.letters / FIRST_ANSWER_MOST.messageLetters;
    const many = Array.from({ length: fits + 3 }, (_, n) =>
      message(`m${n}`, { text: long })
    );
    expect(shown(many).map((m) => m.id)).toStrictEqual(
      many.slice(3).map((m) => m.id)
    );
  });

  it("lists so many conversations, and the one on screen always", () => {
    const most = FIRST_ANSWER_MOST.conversations;
    const many = Array.from({ length: most + 3 }, (_, n) => channel(`c${n}`));
    const last = `c${most + 2}`;
    const ids = (open?: string) =>
      firstAnswer(
        parts({
          conversations: many,
          ...(open === undefined ? {} : { open: { id: open, messages: [] } }),
        })
      ).conversations.map((c) => c.id);
    expect(ids()).toStrictEqual(many.slice(0, most).map((c) => c.id));
    expect(ids(last)).toStrictEqual([...ids(), last]);
  });
});
