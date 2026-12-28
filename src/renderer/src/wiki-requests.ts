// What a person gives the wiki from one screen: on PostgreSQL, each note, file
// or link once (unconfirmed-requests.ts).
import type { Params } from "../../shared/rpc";
import { call } from "./rpc";
import { onPostgres } from "./served";
import { UnconfirmedRequests } from "./unconfirmed-requests";

type Adding = {
  [M in "wikiAddFile" | "wikiAddLink" | "wikiAddNote"]: [M, Params<M>];
}["wikiAddFile" | "wikiAddLink" | "wikiAddNote"];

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

  // Rejects as the call does.
  async add(...[method, params]: Adding): Promise<void> {
    if (!onPostgres()) {
      await call(method, params);
      return;
    }
    const content = JSON.stringify([method, params]);
    await this.unconfirmed.send(
      method === "wikiAddFile" ? await digestOf(content) : content,
      async (clientId) => await call(method, { ...params, clientId })
    );
  }
}
