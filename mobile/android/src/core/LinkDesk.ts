import type { Pairing } from "./Pairing";
import { saidName } from "./SaidName";
import { SETTLING } from "./Standing";

/** A link, and the name that its server gives itself. */
export interface NamedLink {
  readonly link: Pairing;
  readonly name: string;
}

/**
 * A connection link from outside, from the yes to its address on. Any page can have the phone open one, so nothing goes to
 * the address before that yes. After it, a server with a name of its own is asked about once more, with the name, and only
 * then is anything of the link used. `redraw` tells the screen to draw what this says. (LinkDesk.swift)
 */
export class LinkDesk {
  /** The name is on its way. */
  reading = false;
  /** The question with the name, waiting for its answer. */
  asking: NamedLink | null = null;

  readonly #redraw: () => void;
  readonly #says: (origin: string) => Promise<string | null>;

  constructor(
    redraw: () => void = () => {},
    says: (origin: string) => Promise<string | null> = saidName
  ) {
    this.#redraw = redraw;
    this.#says = says;
  }

  /** It has a link that is neither used nor let go yet: no other one from outside takes its place. */
  get busy(): boolean {
    return this.reading || this.asking !== null;
  }

  /**
   * The person's yes to the address of this link. `use` gets it when there is no name to ask about, as before there was
   * this question. The name comes no sooner than SETTLING after the yes: its question has the same buttons in the same
   * place, and the second tap of a double tap would answer it unread.
   */
  async agreed(link: Pairing, use: (link: Pairing) => void): Promise<void> {
    if (this.busy) {
      return;
    }
    const began = performance.now();
    this.reading = true;
    this.#redraw();
    // A computer at home (its link has a `pin`) has no brand, and takes a request with no key for a wrong one.
    const name = link.pin === null ? await this.#says(link.origin) : null;
    if (name !== null) {
      await new Promise((resolve) => {
        setTimeout(resolve, SETTLING - (performance.now() - began));
      });
    }
    this.reading = false;
    if (name === null) {
      use(link);
    } else {
      this.asking = { link, name };
    }
    this.#redraw();
  }

  /** The question with the name closed, by either answer. */
  answered(): void {
    this.asking = null;
    this.#redraw();
  }
}
