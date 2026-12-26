// Pictures of a conversation that the network lost, asked for again
// (components/Picture.tsx). The browser asks for each one once. One question at
// a time for all of them: when the server doesn't answer about one, the others
// wait too, so a page full of pictures asks no more than a page with one.

// How long before each new request. After the last one, only the network coming
// back or the person asks.
const WAITS_MS = [1000, 2000, 4000, 8000, 16_000];
// How many of them go by before the page says that the picture didn't come. It
// goes on asking meanwhile.
const PATIENCE = 3;
const ANSWER_MS = 15_000;
const NEVER = Number.POSITIVE_INFINITY;
// A proxy in front of the server that takes no HEAD: asking for the picture
// itself will tell.
const NO_HEAD = new Set([405, 501]);
// Refusals that end by themselves, as the server's own mistakes do.
const PASSING = new Set([408, 425, 429]);

export interface PictureNews {
  // The server has it: time to ask for it again.
  onHere: () => void;
  // It didn't come, and the person should know. Said each time.
  onMissing: () => void;
}

export interface WatchedPicture {
  // The person wants it now.
  ask: () => void;
  // It came, or it isn't on the page anymore.
  forget: () => void;
  // The browser says that it has none.
  lose: () => void;
}

interface LostPicture extends PictureNews {
  due: number;
  tries: number;
  url: string;
}

const lost = new Set<LostPicture>();
let asking = false;
let listening = false;
let timer: ReturnType<typeof setTimeout> | undefined;

// The browser never says why a picture didn't come: a refusal and a network
// that dropped look the same to the page. The server does.
const answerOn = async (url: string): Promise<"here" | "none" | "refused"> => {
  try {
    const { ok, status } = await fetch(url, {
      cache: "no-store",
      method: "HEAD",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (ok || NO_HEAD.has(status)) {
      return "here";
    }
    return status >= 500 || PASSING.has(status) ? "none" : "refused";
  } catch {
    return "none";
  }
};

const wait = (picture: LostPicture): void => {
  picture.due = performance.now() + (WAITS_MS[picture.tries] ?? NEVER);
  picture.tries += 1;
  if (picture.tries > PATIENCE) {
    picture.onMissing();
  }
};

// The next question, when the first of them is due.
const plan = (askDue: () => Promise<void>): void => {
  clearTimeout(timer);
  const due = Math.min(...[...lost].map((picture) => picture.due));
  if (asking || due === NEVER) {
    return;
  }
  timer = setTimeout(
    () => {
      void askDue();
    },
    Math.max(0, due - performance.now())
  );
};

const askOn = async (picture: LostPicture): Promise<void> => {
  const answer = await answerOn(picture.url);
  if (answer === "none") {
    // The same network for all: the ones about to be asked about wait too.
    const soon = performance.now() + WAITS_MS[0];
    for (const other of lost) {
      if (other.due < soon) {
        wait(other);
      }
    }
  } else if (!lost.has(picture)) {
    // It left the page meanwhile.
  } else if (answer === "here") {
    // It stays among the lost until it comes, with the tries it had.
    picture.due = NEVER;
    picture.onHere();
  } else {
    lost.delete(picture);
    picture.onMissing();
  }
};

const askDue = async (): Promise<void> => {
  asking = true;
  // The last one lost first: it is the nearest to what the person is reading.
  for (const picture of [...lost].toReversed()) {
    // Another one's answer may have put it off, or it left the page meanwhile.
    if (lost.has(picture) && picture.due <= performance.now()) {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      await askOn(picture);
    }
  }
  asking = false;
  plan(askDue);
};

const listen = (): void => {
  if (listening) {
    return;
  }
  listening = true;
  window.addEventListener("online", () => {
    // From the first wait again, for the ones the page gave up on too.
    for (const picture of lost) {
      picture.due = 0;
      picture.tries = 0;
    }
    plan(askDue);
  });
};

export const watchPicture = (
  url: string,
  news: PictureNews
): WatchedPicture => {
  const picture: LostPicture = { ...news, due: NEVER, tries: 0, url };
  return {
    ask: () => {
      picture.due = 0;
      picture.tries = Math.max(picture.tries, PATIENCE);
      lost.add(picture);
      plan(askDue);
    },
    forget: () => {
      picture.tries = 0;
      lost.delete(picture);
    },
    lose: () => {
      listen();
      lost.add(picture);
      wait(picture);
      plan(askDue);
    },
  };
};
