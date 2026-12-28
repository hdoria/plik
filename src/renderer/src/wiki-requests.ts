// What a person gives the wiki from one screen. On PostgreSQL each note, file or
// link goes with an id of its own, and the same one sent again before it was
// confirmed goes with the same id: the server saves it once
// (src/core/postgres/made-once.ts). With other content it is another one, and so
// is the same content once the first is known to be saved.
import type { Params } from "../../shared/rpc";
import { call } from "./rpc";
import { Refused } from "./rpc-errors";
import { onPostgres } from "./served";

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
  private readonly unconfirmed = new Map<string, string>();

  // Rejects as the call does.
  async add(...[method, params]: Adding): Promise<void> {
    if (!onPostgres()) {
      await call(method, params);
      return;
    }
    const content = JSON.stringify([method, params]);
    const sent = method === "wikiAddFile" ? await digestOf(content) : content;
    const clientId = this.unconfirmed.get(sent) ?? crypto.randomUUID();
    this.unconfirmed.set(sent, clientId);
    try {
      await call(method, { ...params, clientId });
    } catch (error) {
      // Saved then, and removed since: the person reads it now, and the next one they send is another. After any other
      // no, an earlier try whose answer was lost may still be there.
      if (error instanceof Refused && error.code === "not-found") {
        this.unconfirmed.delete(sent);
      }
      throw error;
    }
    this.unconfirmed.delete(sent);
  }
}
