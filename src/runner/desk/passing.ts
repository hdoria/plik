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
  // the desktop itself.
  left: () => { all: number; opened: number };
  // Lets go of what the last turn held down, once its last act is over.
  release: () => Promise<void>;
  // The screen and what is always on it. Rejects when it isn't there in time.
  start: () => Promise<void>;
  // Whether the screen is there.
  stands: () => boolean;
  tidy: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}

export const PASSING = {
  // For the programs to end by themselves.
  askMs: 15_000,
  // For what was forced to be gone.
  forceMs: 5000,
  lookMs: 100,
} as const;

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
      await this.until(() => steps.left().opened === 0, PASSING.askMs);
    }
    steps.force();
    if (!(await this.until(() => steps.left().all === 0, PASSING.forceMs))) {
      throw new Error("Something is still running");
    }
    await steps.tidy();
  }

  private async until(done: () => boolean, ms: number): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += PASSING.lookMs) {
      if (done()) {
        return true;
      }
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await this.steps.wait(PASSING.lookMs);
    }
    return done();
  }
}
