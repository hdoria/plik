// A month's limit on AI use that is near, on the built server
// (docs/postgres-reports.md#when-a-limit-is-near): what its start does with the
// room calls held, and that a limit reached there is told of. The limit is
// smaller than any call, so nothing leaves for the AI service. Needs
// `npm run build` and Docker: runs only with POSTGRES_PROOF=1.
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { monthOf } from "../src/core/postgres/ai-limit";
import type { Agent, Inbox } from "../src/shared/types";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { openPage, waitFor } from "./helpers/postgres-page";

describe.skipIf(!builtServerReady)("a limit that is near, on a server", () => {
  let server: BuiltServer;
  const key = `p_${randomBytes(32).toString("base64url")}`;

  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.admin.query(
      "INSERT INTO person_keys (hash, person_id, created_at) SELECT $1, id, $2 FROM people WHERE role = 'owner'",
      [hashSecret(key), Date.now()]
    );
    // What a server that stopped in the middle of a call leaves.
    await server.admin.query(
      "INSERT INTO ai_months (month, tokens, held, going) VALUES ($1, 70, 50, 50)",
      [monthOf(Date.now())]
    );
    // Told of the room for files, when a version had less of it.
    await server.admin.query(
      "INSERT INTO attachment_room_near (since, room) VALUES (1, 1)"
    );
    await server.start({ TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key" });
  }, 300_000);

  afterAll(async () => {
    await server.clean();
  }, 120_000);

  it("sees as it starts whether the room for files is still nearly full", async () => {
    const { rows } = await server.admin.query(
      "SELECT since FROM attachment_room_near"
    );
    expect(rows).toStrictEqual([]);
  });

  it("counts what a stopped server's calls held, and says For you that one didn't fit", async () => {
    const { rows } = await server.admin.query(
      "SELECT tokens::int, held::int, going::int FROM ai_months"
    );
    expect(rows).toStrictEqual([{ going: 0, held: 50, tokens: 70 }]);

    const page = await openPage(server.url, { cookie: `tucano=${key}` });
    try {
      await page.call("setAiLimit", { tokens: 100 });
      const agent = await page.call<Agent>("createAgent", { name: "Lia" });
      const dm = await page.call<string>("openDm", { agentId: agent.id });
      const before = page.events().length;
      await page.call("sendMessage", { conversationId: dm, text: "Oi" });
      const news = (): boolean =>
        page
          .events()
          .slice(before)
          .some((e) => e.type === "inbox");
      const limits = async (): Promise<Inbox["limits"]> => {
        const inbox = await page.call<Inbox>("inbox");
        return inbox.limits;
      };
      await waitFor("the warning", async () => (await limits()) !== undefined);
      await waitFor("the news", news);
      await expect(limits()).resolves.toStrictEqual([
        { limit: 100, of: "installation", short: true, used: 70 },
      ]);
    } finally {
      page.close();
    }
  }, 60_000);
});
