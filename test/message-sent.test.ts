// What a page may ask about a send whose answer it lost (src/server/postgres-message-sent.ts), before the database is
// asked. What it answers, and to whom: test/postgres-message-receipts.test.ts, on a real one.
import { Pool } from "pg";
import { expect, test, vi } from "vitest";

import { Refusal } from "../src/core/postgres/refusal";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveMessageSent } from "../src/server/postgres-message-sent";

test.each(["", "with a space", "nul\0", "x".repeat(101), 7])(
  "refuses an id that no send can have: %j",
  async (clientId) => {
    const register = vi.fn<(method: string, answer: PostgresMethod) => void>();
    const pool = new Pool();
    const connect = vi.spyOn(pool, "connect");
    serveMessageSent({ register }, pool);
    const [method, answer] = register.mock.lastCall ?? [];
    expect(method).toBe("messageSent");
    await expect(
      answer?.({
        now: 0,
        params: { clientId, conversationId: "general" },
        person: { about: "", id: "ana", name: "Ana", role: "member" },
      })
    ).rejects.toBeInstanceOf(Refusal);
    expect(connect).not.toHaveBeenCalled();
  }
);
