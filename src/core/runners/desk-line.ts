// The server's end of one of the lines to a desktop
// (../../runner/desk/lines.ts), of one turn. What comes from there is from a box
// that nobody trusts, and what goes there may be a password being typed: no
// error says anything of either.
import type { Duplex } from "node:stream";

import { firstLine, isRecord, lineOf } from "../../runner/protocol.ts";
import { JobError } from "../../runner/wire.ts";

const ANSWER = 1000;

export type Attach = () => Promise<Duplex>;

// Opened when it is first needed, and again after it broke. What was under way
// then is never asked again.
export class DeskLine {
  private readonly attach: Attach;
  private link: Duplex | undefined;
  private over = false;

  constructor(attach: Attach) {
    this.attach = attach;
  }

  // One at a time: whoever calls sees to it.
  async ask<T>(
    words: object,
    ms: number,
    read: (said: Record<string, unknown>, link: Duplex) => Promise<T>
  ): Promise<T> {
    const link = await this.open();
    const late = setTimeout(() => {
      link.destroy();
    }, ms);
    try {
      link.write(lineOf(words));
      const said: unknown = JSON.parse(await firstLine(link, ANSWER));
      return await read(isRecord(said) ? said : {}, link);
    } catch {
      // Whatever is left on it is of an answer nobody waits for.
      link.destroy();
      throw new JobError("broken");
    } finally {
      clearTimeout(late);
    }
  }

  // At once, and for good.
  end(): void {
    this.over = true;
    this.link?.destroy();
  }

  private async open(): Promise<Duplex> {
    if (this.link?.destroyed === false && !this.over) {
      return this.link;
    }
    const link = this.over ? undefined : await this.attach();
    if (link === undefined || this.over) {
      link?.destroy();
      throw new JobError("not-open");
    }
    this.link = link;
    return link;
  }
}
