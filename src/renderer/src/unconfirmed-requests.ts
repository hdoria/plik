// What a person asked to have made and the server didn't confirm. On PostgreSQL
// each request goes with an id of its own, and the same one sent again before it
// was confirmed goes with the same id: the server makes it once
// (src/core/postgres/made-once.ts). With other content it is another one, and so
// is the same content once the first is known to be made.
import { Refused } from "./rpc-errors";

export class UnconfirmedRequests {
  private readonly ids = new Map<string, string>();

  // `content`: what tells it from another. Rejects as `ask` does.
  async send(
    content: string,
    ask: (clientId: string) => Promise<unknown>
  ): Promise<void> {
    const clientId = this.ids.get(content) ?? crypto.randomUUID();
    this.ids.set(content, clientId);
    try {
      await ask(clientId);
    } catch (error) {
      // Made then, and removed since: the person reads it now, and the next one they send is another. After any other
      // no, an earlier try whose answer was lost may still be there.
      if (error instanceof Refused && error.code === "not-found") {
        this.ids.delete(content);
      }
      throw error;
    }
    this.ids.delete(content);
  }

  clear(): void {
    this.ids.clear();
  }
}
