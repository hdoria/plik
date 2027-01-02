// The first answer of an opening (src/shared/first-answer.ts) as PostgreSQL has
// it: read from the same place as the whole opening (openingPlace), in one
// read-only snapshot, for a small part of its cost. Who the person is and what
// they may read come from there, never from the caller, whose id alone is taken.
// What it leaves out of the opening's reads: pictures, threads, attachments,
// reactions, unread counts, routines and work in progress.
import type { Pool } from "pg";

import { FIRST_ANSWER_MOST, firstAnswer } from "../../shared/first-answer";
import type { FirstAnswer } from "../../shared/first-answer";
import type { Person } from "../../shared/types";
import { visibleAgentNames } from "./agent-rows";
import { formerNames } from "./former-names";
import { newestIn, openingPlace, SNAPSHOT } from "./opening";
import { transaction } from "./transaction";

// A page opens all the same without it, so the database gives each statement little
// time.
const BEGIN = `${SNAPSHOT}; SET LOCAL statement_timeout = '3s'`;

// `open`: the conversation on the person's screen, as their page says. Someone
// removed, or never here, gets an error and nothing else.
export const firstAnswerFor = async (
  pool: Pool,
  who: Pick<Person, "id">,
  open: string
): Promise<FirstAnswer> =>
  await transaction(
    pool,
    async (c) => {
      const place = await openingPlace(c, who.id, false);
      const { conversations, ownerId, person, rosterFor } = place;
      const people = rosterFor(person);
      const agents = await visibleAgentNames(c, person);
      // One more than it shows, to know that a text goes on.
      const messages = await newestIn(
        c,
        place,
        open,
        FIRST_ANSWER_MOST.messages,
        FIRST_ANSWER_MOST.messageLetters + 1
      );
      const here = new Set(people.map((p) => p.id));
      const gone = (messages ?? []).some(
        ({ author }) => author.kind === "person" && !here.has(author.id)
      );
      const former = gone
        ? (await formerNames(c, [person], ownerId))(person)
        : [];
      return firstAnswer({
        agents,
        conversations,
        former,
        people,
        you: person.id,
        ...(messages === undefined ? {} : { open: { id: open, messages } }),
      });
    },
    BEGIN
  );
