// How a desktop passes from one use to the next (docs/adr/0021, "A troca de quem
// usa a tela"): who had it is refused first, then what was open ends and the
// screen starts again when nothing of it may be seen, and only then is the next
// turn one. If any of it can't be confirmed, nobody has the desktop again.

export interface Steps {
  // The programs, asked as a person would. It may take no notice.
  ask: () => Promise<void>;
  // No picture from before is anyone's any more.
  blank: () => void;
  // The clipboard, with everything else as it is.
  forget: () => Promise<void>;
  // Everything there is, at once.
  force: () => void;
  // How many processes of the desktop are left, and of those how many are not
  // the desktop itself. Of these last, whether one is doing something right now,
  // and for how long they have, all in all, in milliseconds.
  left: () => { all: number; opened: number; runs: boolean; worked: number };
  // A clock that only goes on, in milliseconds.
  now: () => number;
  // Lets go of what the last turn held down, once its last act is over.
  release: () => Promise<void>;
  // The screen and what is always on it. Rejects when it isn't there in time.
  start: () => Promise<void>;
  // Whether the screen is there.
  stands: () => boolean;
  tidy: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

// Every limit of a handover is here, so that whoever waits for one can tell how
// long that may take.
export const PASSING = {
  // For the programs to end by themselves, while they do something.
  askMs: 15_000,
  // For one look at what the windows have, by an agent.
  eyesMs: 5000,
  // For what was forced to be gone.
  forceMs: 5000,
  // For one act of the hands.
  handsMs: 5000,
  // For what a program does with the end of a line, each time and in all of an
  // act. One that never rests goes on as it can.
  lineMs: 1000,
  linesMs: 30_000,
  lookMs: 100,
  // Doing this little for this long, the programs that are left wait for a
  // person. Nobody sees the screen, so nobody will answer if one asks whether to
  // save. One that is saving works all along.
  restMs: 50,
  stillMs: 300,
  // For the screen and what is always on it to be there, all in all.
  startMs: 20_000,
  // For each of the two users to throw away what is theirs.
  tidyMs: 15_000,
  // For one word to the screen, such as asking the programs to end.
  toolMs: 5000,
} as const;

// The most one takes when it goes well, from an act that was still under way to
// the new screen. One that keeps what is open takes less.
export const PASS_MS =
  // That act, which is one of the hands or an agent's look, and letting go after
  // it.
  Math.max(PASSING.eyesMs, PASSING.handsMs, PASSING.toolMs) +
  PASSING.handsMs +
  PASSING.toolMs +
  PASSING.askMs +
  PASSING.forceMs +
  2 * PASSING.tidyMs +
  PASSING.startMs;

export class Turns {
  // Undefined: nobody has it.
  private now: number | undefined;
  private last = 0;
  private passing: Promise<void> = Promise.resolve();
  private readonly steps: Steps;

  constructor(steps: Steps) {
    this.steps = steps;
  }

  is(turn: number): boolean {
    return this.now === turn;
  }

  // Whether that turn may still come: false once another did, or is coming.
  may(turn: number): boolean {
    return turn > this.last;
  }

  // Whether it is that turn's now: false when another came meanwhile. One after
  // the other, and also one that is over by then does what it was asked, since
  // whoever comes next may count on it.
  async pass(turn: number, fresh: boolean): Promise<boolean> {
    if (!this.may(turn)) {
      return false;
    }
    this.now = undefined;
    this.last = turn;
    const before = this.passing;
    const own = (async (): Promise<void> => {
      await before;
      await this.ready(fresh);
    })();
    this.passing = own;
    await own;
    if (this.last === turn) {
      this.now = turn;
    }
    return this.is(turn);
  }

  // Before the first turn, which waits for it. When it fails there is none, also
  // for whoever waits.
  async first(act: () => Promise<void>): Promise<void> {
    const own = act();
    this.passing = own;
    await own;
  }

  // Between two handovers, and never during one. The next one waits for it.
  async between(act: () => Promise<void>): Promise<void> {
    const before = this.passing;
    const own = (async (): Promise<void> => {
      await before;
      await act();
    })();
    this.passing = own.catch(() => {
      // Whoever asked for it hears so, and the screen is as it was.
    });
    await own;
  }

  // The programs close as for an empty screen, and none comes in its place.
  async end(): Promise<void> {
    this.now = undefined;
    this.last = Number.POSITIVE_INFINITY;
    await this.between(async () => {
      await this.steps.release();
      await this.clear();
      this.steps.blank();
    });
  }

  private async ready(fresh: boolean): Promise<void> {
    const { steps } = this;
    await steps.release();
    if (fresh) {
      await this.clear();
      await steps.start();
    } else if (steps.stands()) {
      await steps.forget();
    } else {
      throw new Error("The screen is gone");
    }
    steps.blank();
  }

  private async clear(): Promise<void> {
    const { steps } = this;
    if (steps.left().opened > 0) {
      await steps.ask();
      await this.until(this.idle(), PASSING.askMs);
    }
    steps.force();
    if (!(await this.until(() => steps.left().all === 0, PASSING.forceMs))) {
      throw new Error("Something is still running");
    }
    await steps.tidy();
  }

  // Whether the programs ended, or do nothing any more.
  private idle(): () => boolean {
    let looks: { at: number; worked: number }[] = [];
    return () => {
      const { opened, runs, worked } = this.steps.left();
      const at = this.steps.now();
      // One that ended takes its time with it, and nothing can be compared.
      const isLess = worked < (looks.at(-1)?.worked ?? 0);
      looks = runs || isLess ? [] : [...looks, { at, worked }];
      const before = looks.findLast((one) => at - one.at >= PASSING.stillMs);
      return (
        opened === 0 ||
        (before !== undefined && worked - before.worked <= PASSING.restMs)
      );
    };
  }

  private async until(done: () => boolean, ms: number): Promise<boolean> {
    const end = this.steps.now() + ms;
    while (this.steps.now() < end) {
      if (done()) {
        return true;
      }
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await this.steps.wait(PASSING.lookMs);
    }
    return done();
  }
}
