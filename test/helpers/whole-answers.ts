// Whoever waits for an answer that is cut short doesn't wait for the rest of it
// (src/core/ai/call-time.ts, src/core/postgres/agent-replies.ts): the call is
// counted by itself, the person's month first and then the agent's
// (src/core/postgres/ai-limit.ts). A test waits for that here before it deletes
// the months: in another order, each would hold what the other waits for, and
// PostgreSQL ends one of them (deadlock detected).
import type { AgentService } from "../../src/core/ai/service";

export class WholeAnswers {
  private readonly all: Promise<unknown>[] = [];

  // The same service, with each of its answers known here until its end.
  of(service: AgentService): AgentService {
    return {
      ...service,
      reply: async (request, signal) => {
        const answer = service.reply(request, signal);
        this.all.push(answer);
        return await answer;
      },
    };
  }

  // Only once nobody asks for another.
  async over(): Promise<void> {
    await Promise.allSettled(this.all);
  }
}
