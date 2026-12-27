// What a screen asked for and got no answer to, asked for again: a little later each time, and a few times only. After
// the last one, the network coming back or the person asks. A server that went away needs none of this: the page starts
// over once it answers (src/server's bridge). The browser tells of the network on this computer, and nothing tells of a
// single request that was lost.
const WAITS_MS = [1000, 2000, 4000, 8000, 16_000];
// One movement of a hand on a list says so many times a second.
const APART_MS = 1000;

export interface AskAgain {
  // The answer came, or none did. A refusal is an answer: it is asked for again only when the person wants it.
  answered: (came: boolean | "refused") => void;
  // It was asked for, by whatever led to it: nothing is left to ask until it is answered.
  asked: () => void;
  // The network came back.
  back: () => void;
  // The person's hand begins another movement: it may ask at once, however little ago the last one did.
  moves: () => void;
  // Whether what the person's hand says now may ask: the rest of a movement that already did may not, for a while.
  ready: () => boolean;
  // The person wants it now.
  want: () => void;
  // How to ask, until what this returns is called: nothing is asked for a screen that is gone. What is asked for from here
  // on starts from the first wait.
  watch: (ask: () => void) => () => void;
}

export const askAgain = (): AskAgain => {
  let ask: (() => void) | undefined;
  let answeredAt = Number.NEGATIVE_INFINITY;
  let lost = false;
  let moved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refused = false;
  let tries = 0;
  const asked = (): void => {
    clearTimeout(timer);
    lost = false;
  };
  const ready = (): boolean =>
    moved || performance.now() - answeredAt >= APART_MS;
  const again = (): void => {
    if (lost) {
      asked();
      ask?.();
    }
  };
  return {
    answered: (came) => {
      asked();
      answeredAt = performance.now();
      moved = false;
      refused = came === "refused";
      if (came !== false) {
        tries = 0;
      }
      if (came === true || !ask) {
        return;
      }
      lost = true;
      if (refused) {
        return;
      }
      const wait = WAITS_MS[tries];
      tries += 1;
      if (wait !== undefined) {
        timer = setTimeout(again, wait);
      }
    },
    asked,
    back: () => {
      // From the first wait again, also for one still on its way: it may be lost to the drop that just ended.
      tries = 0;
      if (!refused) {
        again();
      }
    },
    moves: () => {
      moved = true;
    },
    ready,
    want: () => {
      if (ready()) {
        again();
      }
    },
    watch: (how) => {
      ask = how;
      tries = 0;
      return () => {
        ask = undefined;
        asked();
      };
    },
  };
};
