// Places shared by newly claimed replies and desktop replies coming back
// from a wait. A returning reply that is ready goes before another claim.
import type { ReplyPlace } from "./desk-replies.ts";

export class ReplyPlaces {
  private readonly waiting = new Set<() => void>();
  private readonly capacity: number;
  private readonly changed: () => void;
  private used = 0;

  constructor(capacity: number, changed: () => void) {
    this.capacity = capacity;
    this.changed = changed;
  }

  get hasRoom(): boolean {
    return this.used < this.capacity;
  }

  enter(): ReplyPlace | undefined {
    if (!this.hasRoom) {
      return undefined;
    }
    this.used += 1;
    let holds = true;
    return {
      give: (wake = true) => {
        if (holds) {
          holds = false;
          this.used -= 1;
          const [first] = this.waiting;
          first?.();
          if (wake) {
            this.changed();
          }
        }
      },
      take: async (signal) => {
        if (signal.aborted) {
          return false;
        }
        if (holds || this.hasRoom) {
          this.used += Number(!holds);
          holds = true;
          return true;
        }
        // oxlint-disable-next-line promise/avoid-new -- taking a place waits for give or abort
        return await new Promise<boolean>((resolve) => {
          const cancel = (): void => {
            this.waiting.delete(take);
            resolve(false);
          };
          const take = (): void => {
            this.waiting.delete(take);
            signal.removeEventListener("abort", cancel);
            this.used += 1;
            holds = true;
            resolve(true);
          };
          this.waiting.add(take);
          signal.addEventListener("abort", cancel, { once: true });
        });
      },
    };
  }
}
