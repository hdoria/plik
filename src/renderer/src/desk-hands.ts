// What a person does on an agent's desktop, on its way to the server
// (docs/agent-computers.md): in its order, one request at a time and none of
// them twice. When one isn't confirmed, what waited behind it is thrown away and
// nothing else goes until the person looked: a password would be typed wherever
// the keyboard was before the click that never got there. Only a mouse button is
// always let go: held down there, it would drag whatever the pointer goes over.
import type { Act } from "../../runner/desk/acts.ts";
import { added, lettersIn, manyOf } from "./desk-acts";

// The least between two requests that only move the pointer.
const MOVE_MS = 80;

const pause = async (ms: number): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise here
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

type Letting = Extract<Act, { do: "press" | "release" }>;

const isMove = ({ do: does }: Act): boolean => does === "move";

export interface HandsState {
  // Something wasn't confirmed, and nobody has looked since.
  isStopped: boolean;
  // Letters of the text still to be typed.
  letters: number;
}

export const AT_REST: HandsState = { isStopped: false, letters: 0 };

export class DeskHands {
  // The buttons that may be down there: pressed, and not surely let go.
  private readonly down = new Set<Letting["button"]>();
  private isBusy = false;
  private last = 0;
  private now = AT_REST;
  // Where each of them was let go, for when that didn't get there.
  private readonly owed = new Map<Letting["button"], Letting>();
  private readonly send: (acts: readonly Act[]) => Promise<void>;
  private readonly tell: (now: HandsState) => void;
  private waiting: Act[] = [];

  constructor(
    send: (acts: readonly Act[]) => Promise<void>,
    tell: (now: HandsState) => void
  ) {
    this.send = send;
    this.tell = tell;
  }

  do(...acts: readonly Act[]): void {
    if (this.now.isStopped) {
      this.owes(acts);
      return;
    }
    for (const act of acts) {
      this.waiting = added(this.waiting, act);
    }
    if (!this.isBusy) {
      void this.go();
    }
  }

  // Nothing more of what waits. What is on its way may still be done.
  drop(): void {
    this.throwAway();
    this.is({ isStopped: this.now.isStopped, letters: 0 });
    if (!this.now.isStopped) {
      this.letGo();
    }
  }

  // The person looked.
  resume(): void {
    this.is(AT_REST);
    this.letGo();
  }

  private owes(acts: readonly Act[]): void {
    for (const act of acts) {
      if (
        act.do === "release" &&
        this.down.has(act.button) &&
        !this.owed.has(act.button)
      ) {
        this.owed.set(act.button, act);
      }
    }
  }

  private throwAway(): void {
    this.owes(this.waiting);
    this.waiting = [];
  }

  private letGo(): void {
    const owed = [...this.owed.values()];
    this.owed.clear();
    this.do(...owed);
  }

  private is(now: HandsState): void {
    if (
      now.isStopped !== this.now.isStopped ||
      now.letters !== this.now.letters
    ) {
      this.now = now;
      this.tell(now);
    }
  }

  private async go(): Promise<void> {
    this.isBusy = true;
    while (this.waiting.length > 0) {
      const rest = this.last + MOVE_MS - Date.now();
      if (rest > 0 && this.waiting.every(isMove)) {
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await pause(rest);
        continue;
      }
      const many = manyOf(this.waiting);
      const acts = this.waiting.slice(0, many);
      this.waiting = this.waiting.slice(many);
      this.last = Date.now();
      this.is({ isStopped: false, letters: lettersIn(this.waiting) });
      for (const act of acts) {
        if (act.do === "press") {
          this.down.add(act.button);
        }
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await this.send(acts);
        this.sure(acts);
      } catch {
        this.failed(acts);
      }
    }
    this.isBusy = false;
    this.is({ isStopped: this.now.isStopped, letters: 0 });
  }

  private sure(acts: readonly Act[]): void {
    for (const act of acts) {
      if (act.do === "press") {
        this.down.add(act.button);
      } else if (act.do === "release") {
        this.down.delete(act.button);
      }
    }
  }

  // A pointer that didn't move changes nothing of what comes next: a click says
  // its own place.
  private failed(acts: readonly Act[]): void {
    if (!acts.every(isMove)) {
      this.owes(acts);
      this.throwAway();
      this.is({ isStopped: true, letters: 0 });
    }
  }
}
