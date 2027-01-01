// What a person gives the wiki from one screen: on PostgreSQL, each note, file
// or link once (unconfirmed-requests.ts).
import type { Params } from "../../shared/rpc";
import { digestOf } from "./digest";
import { call } from "./rpc";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

type Adding = {
  [M in "wikiAddLink" | "wikiAddNote"]: [M, Params<M>];
}["wikiAddLink" | "wikiAddNote"];

// `reading`: what is in it, in base64, handed over as it is read. The same file may be answered for meanwhile.
interface FileRead {
  digest: Promise<string>;
  name: string;
  reading: Promise<string>;
}
export const fileDigest = async ({
  name,
  reading,
}: Omit<FileRead, "digest">): Promise<string> =>
  await digestOf(JSON.stringify([name, await reading]));

export class WikiRequests {
  private readonly unconfirmed = new UnconfirmedRequests();

  // These reject as the call does.
  async add(...[method, params]: Adding): Promise<void> {
    if (!onPostgres()) {
      await call(method, params);
      return;
    }
    await this.unconfirmed.send(
      JSON.stringify([method, params]),
      async (clientId) => await call(method, { ...params, clientId })
    );
  }

  // `isCurrent`: whether who chose it is still here once it was read.
  async addFile(
    { digest, name, reading }: FileRead,
    isCurrent: () => boolean
  ): Promise<void> {
    const add = async (by?: { clientId: string }): Promise<void> => {
      const data = await reading;
      if (!isCurrent()) {
        throw new Error("Whoever chose this file is gone");
      }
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
}
