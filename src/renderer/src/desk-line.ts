// An agent's desktop as a page asks the server for it (src/server/postgres-desks.ts):
// its picture, one at a time and always the newest, and what a hand does there.
import type { Act } from "../../runner/desk/acts.ts";

// The server answers within 20 seconds, and what it gives may come slowly.
const PICTURE_MS = 45_000;
// More than the server takes with the longest text there may be in a request.
const HANDS_MS = 90_000;
const AGAIN_MS = 1000;
const LONGEST_MS = 5000;

export interface DeskTurn {
  agentId: string;
  id: string;
  turn: number;
}

// The server's no: the desktop is on another turn, or no longer this person's.
export class NotOursError extends Error {
  override name = "NotOursError";
}

const addressOf = (agentId: string, what: string): string =>
  `./desk/${encodeURIComponent(agentId)}/${what}`;

const checked = (answer: Response): Response => {
  if ([401, 403, 409].includes(answer.status)) {
    throw new NotOursError();
  }
  if (!answer.ok) {
    throw new Error(`The desktop answered ${answer.status}`);
  }
  return answer;
};

const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise here
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
};

export async function act(
  { agentId, id, turn }: DeskTurn,
  acts: readonly Act[]
): Promise<void> {
  checked(
    await fetch(addressOf(agentId, "hands"), {
      body: JSON.stringify({ acts, id, turn }),
      cache: "no-store",
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(HANDS_MS),
    })
  );
}

interface Next {
  picture: Blob;
  seq: number;
}

// The one after `after`, or undefined when nothing changed for a while.
async function pictureAfter(
  after: number,
  { agentId, id, turn }: DeskTurn,
  signal: AbortSignal
): Promise<Next | undefined> {
  const asked = new URLSearchParams({
    after: String(after),
    id,
    turn: String(turn),
  });
  const answer = checked(
    await fetch(`${addressOf(agentId, "picture")}?${asked}`, {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(PICTURE_MS)]),
    })
  );
  return answer.status === 200
    ? {
        picture: await answer.blob(),
        seq: Number(answer.headers.get("x-desk-picture")),
      }
    : undefined;
}

export interface Watching {
  // Pictures come, or they don't.
  comes: (yes: boolean) => void;
  // It is on another turn, or closed: how it is has to be read again.
  isOver: () => void;
  show: (picture: Blob) => Promise<void>;
}

// Until the signal says so. What fails is asked for again, less and less often.
export async function watch(
  turn: DeskTurn,
  signal: AbortSignal,
  { comes, isOver, show }: Watching
): Promise<void> {
  let after = 0;
  let lost = 0;
  while (!signal.aborted) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one picture at a time
      const found = await pictureAfter(after, turn, signal);
      if (found !== undefined && !signal.aborted) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await show(found.picture);
        after = found.seq;
      }
      lost = 0;
      comes(true);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      lost += 1;
      if (error instanceof NotOursError) {
        isOver();
      }
      // One that is lost by itself is not worth a word.
      if (lost > 1) {
        comes(false);
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await pause(Math.min(AGAIN_MS * lost, LONGEST_MS), signal);
    }
  }
}
