// The ends of the lines of one text. LibreOffice sets each aside and goes on with
// the letters that already wait, so none may wait then: the next line is typed
// once the program did all it had to. Asleep is not enough: it also sleeps while it
// waits for an answer of the screen, with the end of the line still to do. So two
// looks in a row have to find both asleep, with nothing run in between.
import { PASSING } from "./passing.ts";

const LOOK_MS = 10;

export interface Front {
  // Which program is typed in. Nothing: it didn't say.
  inFront: (withinMs: number) => Promise<string>;
  now: () => number;
  // How much it and the screen have run, all in all, when both are asleep.
  // Nothing: one of them isn't.
  ranBy: (pid: string) => string | undefined;
  wait: (ms: number) => Promise<void>;
}

export class LineEnds {
  private readonly front: Front;
  // Of all the time there is for them, asking included.
  private left: number = PASSING.linesMs;
  private pid = "";

  constructor(front: Front) {
    this.front = front;
  }

  async rest(): Promise<void> {
    const { inFront, now, ranBy, wait } = this.front;
    const from = now();
    const most = (): number =>
      Math.min(PASSING.lineMs, this.left - (now() - from));
    if (this.pid === "" && most() > 0) {
      // One that failed says nothing of the next: the box may only be late.
      this.pid = await inFront(most());
    }
    const end = now() + most();
    let before: string | undefined;
    let ran: string | undefined;
    do {
      before = ran;
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await wait(LOOK_MS);
      ran = ranBy(this.pid);
    } while (
      now() < end &&
      this.pid !== "" &&
      (ran === undefined || ran !== before)
    );
    this.left -= now() - from;
  }
}
