// What a person gives the wiki from one screen: on PostgreSQL, each note, file
// or link once (unconfirmed-requests.ts).
import { L } from "../../shared/lang";
import type { Params } from "../../shared/rpc";
import { digestOf } from "./digest";
import { call } from "./rpc";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";
import { wikiOpening } from "./wiki-unsaved";

type Adding = {
  [M in "wikiAddLink" | "wikiAddNote"]: [M, Params<M>];
}["wikiAddLink" | "wikiAddNote"];

// `reading`: what is in it, in base64, handed over as it is read. The same file may be answered for meanwhile.
interface FileRead {
  name: string;
  reading: Promise<string>;
}
// The desktop app reads files of any size, and one more copy of a whole one is
// too much there: each piece is worked out over the ones before it.
const PIECE = 1024 * 1024;
export const fileDigest = async ({
  name,
  reading,
}: FileRead): Promise<string> => {
  const data = await reading;
  let digest = await digestOf(JSON.stringify([name, data.length]));
  for (let at = 0; at < data.length; at += PIECE) {
    // oxlint-disable-next-line no-await-in-loop -- it goes over the one before
    digest = await digestOf(digest + data.slice(at, at + PIECE));
  }
  return digest;
};

// What is asked for may wait for a file to be read. Right before it leaves:
const mustBeHere = (isHere: boolean): void => {
  if (!isHere) {
    throw new Error(L("ui.store.tryAgain"));
  }
};

export class WikiRequests {
  private opening = wikiOpening();
  private readonly unconfirmed = new UnconfirmedRequests();

  // These reject as the call does.
  async add(...[method, params]: Adding): Promise<void> {
    if (!onPostgres()) {
      await call(method, params);
      return;
    }
    const opening = this.openedNow();
    await this.unconfirmed.send(
      JSON.stringify([method, params]),
      async (clientId) => {
        mustBeHere(
          opening === wikiOpening() && window.tucano.isSignedOut?.() !== true
        );
        await call(method, { ...params, clientId });
      }
    );
  }

  // On PostgreSQL each file, by its digest, goes once. `isCurrent`: whether
  // whoever chose it is still here.
  async addFile(
    { digest, name, reading }: FileRead & { digest: Promise<string> },
    isCurrent: () => boolean
  ): Promise<void> {
    this.openedNow();
    const add = async (by?: { clientId: string }): Promise<void> => {
      const data = await reading;
      mustBeHere(isCurrent());
      await call("wikiAddFile", { ...by, data, name });
    };
    if (!onPostgres()) {
      await add();
      return;
    }
    await this.unconfirmed.send(digest, async (clientId) => {
      await add({ clientId });
    });
  }

  // Nobody waits for what was asked for before they came.
  private openedNow(): string {
    const opening = wikiOpening();
    if (opening !== this.opening) {
      this.opening = opening;
      this.unconfirmed.clear();
    }
    return opening;
  }
}
