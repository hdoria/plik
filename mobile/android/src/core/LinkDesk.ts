import { Pairing } from "./Pairing";
import { saidName } from "./SaidName";
import { SETTLING } from "./Standing";

/** The question about a link by its address. Each one is another, also about the same address. */
export interface AskedLink {
  readonly id: number;
  readonly link: Pairing;
}

/** A link, and the name that its server gives itself. */
export interface NamedLink {
  readonly link: Pairing;
  readonly name: string;
}

/**
 * A connection link from outside. Any page can have the phone open one, so it is asked about first, by its address, and
 * nothing goes there before the yes. After it, a server with a name of its own is asked about once more, with the name, and
 * only then is anything of the link used. `redraw` tells the screen to draw what this says. (LinkDesk.swift, where the
 * question is the system's, and a tap too soon is refused there. Here its Confirm does that.)
 */
export class LinkDesk {
  /** The question on the screen. It never comes to be about another link: the one that comes meanwhile waits. */
  question: AskedLink | null = null;
  /** The name is on its way. */
  reading = false;
  /** The question with the name, waiting for its answer. */
  asking: NamedLink | null = null;

  #asked = 0;
  /** The link that came with a question open, as it came: only the last. */
  #next: string | null = null;
  readonly #redraw: () => void;
  readonly #says: (origin: string) => Promise<string | null>;

  constructor(
    redraw: () => void = () => {},
    says: (origin: string) => Promise<string | null> = saidName
  ) {
    this.#redraw = redraw;
    this.#says = says;
  }

  /** Asks about this link, by its address. */
  asks(link: Pairing): void {
    this.#asked += 1;
    this.question = { id: this.#asked, link };
    this.#redraw();
  }

  /** The question is off the screen, by either answer. */
  closed(): void {
    this.question = null;
    this.#redraw();
  }

  /** One that came with the question open is read after it. The same link once more is no news: its question is there. */
  waits(link: string): void {
    if (Pairing.parse(link)?.equals(this.question?.link) !== true) {
      this.#next = link;
    }
  }

  /** The link that waits, once nothing is over the screen. */
  turn(): string | null {
    const next = this.#next;
    this.#next = null;
    return next;
  }

  /** This phone is in the server at that address now: the link that waits has nothing to add if it goes there too. */
  connected(origin: string): void {
    if (this.#next !== null && Pairing.parse(this.#next)?.origin === origin) {
      this.#next = null;
    }
  }

  /** The person agreed to its address, and it is neither used nor let go yet: no other one from outside takes its place. */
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
