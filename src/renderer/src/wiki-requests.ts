// What a person gives the wiki from one screen: on PostgreSQL, each note, file
// or link once (unconfirmed-requests.ts).
import type { Params } from "../../shared/rpc";
import { call } from "./rpc";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

type Adding = {
  [M in "wikiAddLink" | "wikiAddNote"]: [M, Params<M>];
}["wikiAddLink" | "wikiAddNote"];

// A file has megabytes: only its digest is held.
const digestOf = async (text: string): Promise<string> => {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("");
};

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

  // `reading`: what is in it, in base64, handed over as it is read. The same file may be answered for meanwhile.
  async addFile(name: string, reading: Promise<string>): Promise<void> {
    if (!onPostgres()) {
      await call("wikiAddFile", { data: await reading, name });
      return;
    }
    const digest = async (): Promise<string> =>
      await digestOf(JSON.stringify([name, await reading]));
    await this.unconfirmed.send(digest(), async (clientId) => {
      await call("wikiAddFile", { clientId, data: await reading, name });
    });
  }
}
