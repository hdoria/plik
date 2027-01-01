// The first answer of each page that asks for one (src/shared/first-answer.ts):
// read as its line opens and sent ahead of the state, which is read, waits its
// turn and is sent as if there were none. Three rules:
//
// - Nothing goes out that its person lost meanwhile. Their access is noted
//   before the read and looked at again in the step that sends it, as for the
//   state (sendOpening, postgres-chat.ts).
// - What went out and may no longer be theirs is taken back at once, and read
//   again unless the state went out too. The state can't say it: until it goes
//   out, all that the line holds for its person waits behind it.
// - It is only ever a help. One that fails, comes late or finds the server full
//   is not sent, and the page opens with its state.
import type { Person } from "../shared/types";
import { turns } from "./opening-turns";

// How many are read at a time, for the whole server and beside the openings:
// each holds one of the pool's connections for a few milliseconds.
const AT_ONCE = 2;
// How long one may keep its turn: longer than its statements may take in all, each
// with a limit of its own (src/core/postgres/first-answer.ts), so that no more than
// those two are ever in the database. Only other first answers wait behind it.
const TURN_MS = 30_000;
// How many times one line's is read while its person's access keeps changing.
const TRIES = 3;
// A conversation's id is far shorter. Anything longer names none.
const LONGEST_ID = 200;

export interface FirstLine {
  // How many times its person's access changed since it opened.
  access: () => number;
  // Whether nothing more may go to it: it ended, or its device was signed out.
  over: () => boolean;
  person: Pick<Person, "id">;
  // Down the line, as its `first-answer` event.
  send: (answer: unknown) => void;
}

export interface FirstOfLine {
  // Its person's access changed.
  moved: () => void;
  // The state goes out now: no other is read. What was sent can still be taken
  // back, for a page that has not drawn its state yet.
  stop: () => void;
}

export interface FirstAnswersOptions {
  failed: (error: unknown) => void;
  // Whether the server holds so much to send that only states should be read.
  full: () => boolean;
  read: (person: Pick<Person, "id">, open: string) => Promise<unknown>;
}

// The conversation a page names in its address (`/events?first=<id>`), empty for
// none. Undefined: the page asks for no first answer.
export const firstAsked = (url: URL): string | undefined => {
  const open = url.searchParams.get("first");
  return open !== null && open.length > LONGEST_ID ? "" : (open ?? undefined);
};

export const firstAnswers = ({ failed, full, read }: FirstAnswersOptions) => {
  const line = turns(AT_ONCE);
  return (page: FirstLine, open: string): FirstOfLine => {
    let reading = false;
    let sent = false;
    let stopped = false;
    let tries = 0;
    let wanted = true;
    const over = (): boolean => stopped || page.over();
    const again = (): boolean => wanted && tries < TRIES && !over();
    const readOnce = async (): Promise<void> => {
      const give = await line.take(page.person.id, TURN_MS);
      try {
        if (over()) {
          return;
        }
        if (full()) {
          wanted = false;
          return;
        }
        const access = page.access();
        const answer = await read(page.person, open);
        if (over() || access !== page.access()) {
          return;
        }
        page.send(answer);
        sent = true;
        wanted = false;
      } finally {
        give();
      }
    };
    const start = async (): Promise<void> => {
      if (reading) {
        return;
      }
      reading = true;
      try {
        while (again()) {
          tries += 1;
          // oxlint-disable-next-line no-await-in-loop -- read again only after one that access changed under
          await readOnce();
        }
      } catch (error) {
        wanted = false;
        failed(error);
      }
      reading = false;
    };
    void start();
    return {
      moved: () => {
        if (!sent || page.over()) {
          return;
        }
        sent = false;
        wanted = true;
        page.send(null);
        void start();
      },
      stop: () => {
        stopped = true;
      },
    };
  };
};
