// The ends of the lines of one text. LibreOffice sets each aside and goes on with
// the letters that already wait, so none may wait then: the next line is typed
// once the program did all it had to.
import { PASSING } from "./passing.ts";

const LOOK_MS = 10;

export interface Front {
  // Which program is typed in. Nothing: it didn't say.
  inFront: (withinMs: number) => Promise<string>;
  isAwake: (pid: string) => boolean;
  now: () => number;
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
    const { inFront, isAwake, now, wait } = this.front;
    const from = now();
    const most = (): number =>
      Math.min(PASSING.lineMs, this.left - (now() - from));
    if (this.pid === "" && most() > 0) {
      // One that failed says nothing of the next: the box may only be late.
      this.pid = await inFront(most());
    }
    const end = now() + most();
    do {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await wait(LOOK_MS);
    } while (now() < end && this.pid !== "" && isAwake(this.pid));
    this.left -= now() - from;
  }
}
