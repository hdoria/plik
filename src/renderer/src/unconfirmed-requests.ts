// What a person asked to have made and the server didn't confirm. On PostgreSQL
// each request goes with an id of its own, and the same one sent again before it
// was confirmed goes with the same id: the server makes it once
// (src/core/postgres/made-once.ts). With other content it is another one, and so
// is the same content once the first is known to be made. Asked for while the
// same one is on its way, it doesn't go: both hear the one answer.
import { Refused } from "./rpc-errors";

type Ask<Answer> = (clientId: string) => Promise<Answer>;
// What tells it from another: a file's is still being worked out as it is asked for.
type Content = string | Promise<string>;
interface UnderWay<Answer> {
  content: Content;
  ended: Promise<Answer>;
}

const isThat = async (content: Content, asked: string): Promise<boolean> => {
  try {
    return (await content) === asked;
  } catch {
    // It was never read, and so never sent.
    return false;
  }
};

export class UnconfirmedRequests<Answer = unknown> {
  private readonly ids = new Map<string, string>();
  private readonly underWay = new Set<UnderWay<Answer>>();

  // Resolves and rejects as `ask` does.
  async send(content: Content, ask: Ask<Answer>): Promise<Answer> {
    // The ones on their way as this one is asked for, even when they are answered before its content is known.
    const before = [...this.underWay];
    const going = { content, ended: this.follow(before, content, ask) };
    this.underWay.add(going);
    try {
      return await going.ended;
    } finally {
      this.underWay.delete(going);
    }
  }

  clear(): void {
    this.ids.clear();
    this.underWay.clear();
  }

  private async follow(
    before: UnderWay<Answer>[],
    content: Content,
    ask: Ask<Answer>
  ): Promise<Answer> {
    const asked = typeof content === "string" ? content : await content;
    for (const other of before) {
      // oxlint-disable-next-line no-await-in-loop -- each was asked for before this one, and is only being read
      if (await isThat(other.content, asked)) {
        // oxlint-disable-next-line no-await-in-loop -- the loop ends here
        return await other.ended;
      }
    }
    const clientId = this.ids.get(asked) ?? crypto.randomUUID();
    this.ids.set(asked, clientId);
    let answer: Answer;
    try {
      answer = await ask(clientId);
    } catch (error) {
      // Made then, and removed since: the person reads it now, and the next one they send is another. After any other
      // no, an earlier try whose answer was lost may still be there.
      if (error instanceof Refused && error.code === "not-found") {
        this.ids.delete(asked);
      }
      throw error;
    }
    this.ids.delete(asked);
    return answer;
  }
}
