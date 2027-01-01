// An agent in a voice call (docs/adr/0019-voz-dos-agentes.md): this server whole,
// with a signed-in page, a stand-in for the voice service on one side and for
// its worker on the other. What was said becomes the conversation, work asked
// for by voice is an ordinary reply with its approvals, and whoever loses the
// agent loses the call. Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  AgentService,
  ReplyOutcome,
  ReplyRequest,
} from "../src/core/ai/service";
import { limited } from "../src/core/postgres/ai-limit";
import { aiServices } from "../src/core/postgres/ai-services";
import { PostgresCalls } from "../src/core/postgres/calls";
import { deviceIdFromHash } from "../src/core/postgres/devices";
import { startCalls } from "../src/server/calls";
import type { Calls } from "../src/server/calls";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { answerVoice, isBridgePath } from "../src/server/voice-bridge";
import { failureNote } from "../src/shared/agents";
import { LIMITS_OF } from "../src/shared/ai-limit";
import type { LimitOf } from "../src/shared/ai-limit";
import { CALLS } from "../src/shared/calls";
import type { Call, EnteredCall } from "../src/shared/calls";
import { L, setLang } from "../src/shared/lang";
import type { Result } from "../src/shared/rpc";
import type { Agent, Message, Person } from "../src/shared/types";
import { FakeVoiceService, VOICE_TOKEN } from "./helpers/fake-voice-service";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";
import { WholeAnswers } from "./helpers/whole-answers";

const BRIDGE = "b".repeat(40);
// Long enough for a call to the database to be none of it.
const LISTENING = { firstWordMs: 1000, silenceMs: 3000 };
// How often the calls are looked at here.
const LOOKS_MS = 1000;
const SOME_TEXT: unknown = expect.any(String);
const owner: Person = {
  about: "",
  id: FIXTURE.owner,
  name: "Ana",
  role: "owner",
};

const member: Person = {
  about: "",
  id: FIXTURE.member,
  name: "Bia",
  role: "member",
};
const LAPTOP = "bia-laptop";

const listen = async (server: Server): Promise<string> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it listens on a port, never on a pipe
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
};

const toolsOf = (request?: ReplyRequest): string[] =>
  (request?.tools ?? []).map((tool) => tool.name);

// Work has tools, and a spoken answer none.
const isSpoken = (request: ReplyRequest): boolean =>
  request.tools === undefined;

const question = (which: string): ReplyOutcome => ({
  calls: [
    {
      arguments: JSON.stringify({ choices: [], question: which }),
      name: "ask_question",
    },
  ],
  cut: false,
  ok: true,
  text: "",
});

// What the person hears in place of an answer that never started.
const note = (
  reason: Parameters<typeof failureNote>[0],
  limitOf?: LimitOf
): string =>
  `${JSON.stringify({ delta: failureNote(reason, undefined, limitOf) })}\n{"done":true}\n`;

// Work that ends in a card, which waits for the person's yes.
const asksForChannel: AgentService["reply"] = async (request) =>
  await Promise.resolve(
    request.tools === undefined
      ? { cut: false, ok: true, text: "Combinado." }
      : {
          calls: [
            {
              arguments: '{"name":"Obra"}',
              id: "c1",
              name: "create_channel",
            },
          ],
          cut: false,
          ok: true,
          text: "",
        }
  );

const stalls: AgentService["reply"] = async (_request, signal) => {
  await once(signal, "abort");
  return { ok: false, reason: "unavailable" };
};

const nothing = async (): Promise<void> => {
  await Promise.resolve();
};

const refusal = async (answer: Response): Promise<unknown> => [
  answer.status,
  await answer.json(),
];

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "an agent in a call on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let voice: FakeVoiceService;
    let pages: PostgresChatPages;
    let calls: Calls;
    let http: Server;
    let base = "";
    let page: Page;
    let agent: Agent;
    let dm = "";
    let serial = 0;
    // What the model was asked, and what it says.
    let asked: ReplyRequest[];
    let model: AgentService["reply"];
    let spent: { personId: string; purpose: string }[];
    let whole: WholeAnswers;

    // Whether no AI service is set up.
    let noService = false;
    let looksMs = LOOKS_MS;

    const serve = async (bridge: string | undefined): Promise<void> => {
      const service: AgentService = {
        model: "test-model",
        reply: async (request, signal) => {
          asked.push(request);
          return await model(request, signal);
        },
      };
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        agents: { limits: { timeoutMs: 5000 }, service },
        installation: { name: "Pomar" },
        log: () => {},
      });
      calls = startCalls(pages, pool, {
        config: {
          livekit: new URL("http://127.0.0.1:9"),
          service: new URL(await listen(voice.server)),
          token: VOICE_TOKEN,
          ...(bridge === undefined ? {} : { bridge }),
        },
        installation: { id: "installation-1", name: "Pomar" },
        listening: LISTENING,
        looksMs,
        services: {
          ...aiServices(noService ? undefined : service),
          ...(noService
            ? {}
            : {
                resolve: async (_db, _choice, [person], agentId) =>
                  await Promise.resolve(
                    whole.of(
                      limited(service, pool, undefined, undefined, {
                        agent: agentId,
                        person,
                      })
                    )
                  ),
              }),
          spent: async ({ personId, purpose }) => {
            spent.push({ personId, purpose });
            await Promise.resolve();
          },
        },
        // Nobody connects to a room here.
        who: vi.fn<Parameters<typeof startCalls>[2]["who"]>(),
      });
      serveChannels(pages, pool);
      await pages.start();
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (calls.bridge !== undefined && isBridgePath(url.pathname)) {
          void answerVoice(calls.bridge, req, res, url);
        } else if (
          req.headers["x-person"] === owner.id &&
          pages.handles(url.pathname)
        ) {
          pages.handle(req, res, url, owner);
        } else if (
          req.headers["x-person"] === member.id &&
          pages.handles(url.pathname)
        ) {
          pages.handle(req, res, url, member, deviceIdFromHash(LAPTOP));
        } else {
          res.writeHead(401).end();
        }
      });
      base = await listen(http);
      page = await openPage(base, { "x-person": owner.id });
    };

    const stop = async (): Promise<void> => {
      page.close();
      await pages.stop();
      await calls.stop();
      for (const one of [http, voice.server]) {
        one.closeAllConnections();
        one.close();
      }
      await whole.over();
    };

    const ask = async (
      what: string,
      body?: Record<string, unknown>
    ): Promise<Response> =>
      await fetch(`${base}/voice-bridge${what}`, {
        headers: { authorization: `Bearer ${BRIDGE}` },
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), method: "POST" }),
      });

    const start = async (): Promise<EnteredCall> =>
      await page.call<EnteredCall>("startCall", { conversationId: dm });
    const hear = async (
      callId: string,
      ...items: { speaker: string; startMs: number; text: string }[]
    ): Promise<void> => {
      const answer = await ask("/events", {
        events: [
          {
            callId,
            items: items.map((item) => ({
              ...item,
              endMs: item.startMs + 1,
              lang: null,
            })),
            type: "utterances",
          },
        ],
      });
      expect(answer.status).toBe(200);
    };
    const handoff = async (
      callId: string,
      text: string,
      who = owner
    ): Promise<Response> =>
      await ask("/handoff", {
        agentId: agent.id,
        callId,
        speaker: `u:${who.id}`,
        task: "words of the service",
        text,
      });
    const reply = async (callId: string, agentId = agent.id, canEnd = true) =>
      await ask("/reply", {
        ...(canEnd ? { canEnd } : {}),
        agentId,
        callId,
        maxTokens: 120,
        messages: [{ content: "Bom dia", role: "user" }],
        system: "You are Clara, in a call.",
      });
    const end = async (callId: string, agentId = agent.id) =>
      await ask("/end", { agentId, callId });
    const written = async (): Promise<string[]> => {
      const { rows } = await sql.query<{ line: string }>(
        "SELECT author_kind || ': ' || text AS line FROM messages WHERE conversation_id = $1 ORDER BY seq",
        [dm]
      );
      return rows.map((r) => r.line);
    };
    const heard = (): Message[] =>
      page
        .events()
        .flatMap((e) =>
          e.type === "message" && e.message.conversationId === dm
            ? [e.message]
            : []
        );
    const callGone = async (): Promise<void> => {
      await waitFor("the call to be over", async () => {
        const { rowCount } = await sql.query("SELECT 1 FROM calls");
        return rowCount === 0 && voice.rooms.size === 0;
      });
    };

    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-voice-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      pool = await startInstallation(alpha);
    }, 300_000);

    beforeEach(async () => {
      voice = new FakeVoiceService();
      asked = [];
      spent = [];
      whole = new WholeAnswers();
      model = async () =>
        await Promise.resolve({ cut: false, ok: true, text: "Bom dia, Ana." });
      await serve(BRIDGE);
      serial += 1;
      agent = await page.call<Agent>("createAgent", {
        handle: `clara-${serial}`,
        instructions: "Answer in Portuguese.",
        name: `Clara ${serial}`,
        role: "Finance",
      });
      dm = await page.call<string>("openDm", { agentId: agent.id });
    }, 60_000);

    afterEach(async () => {
      noService = false;
      await stop();
      await sql.query(
        "DELETE FROM ai_limit; DELETE FROM ai_agent_limits; DELETE FROM ai_agent_months; DELETE FROM ai_person_limits; DELETE FROM ai_person_months"
      );
      await sql.query("DELETE FROM calls");
      await sql.query("DELETE FROM agent_pause");
    }, 60_000);

    afterAll(async () => {
      await Promise.all([pool.end(), sql.end()]);
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("brings the agent into the room before anyone hears of the call", async () => {
      const call = await start();
      expect(call.people.map((p) => p.id)).toStrictEqual([owner.id]);
      expect([...(voice.agents.get(call.id) ?? [])]).toStrictEqual([agent.id]);
      const brought = voice.asked.find((a) => a.path.endsWith("/agents"));
      expect(brought?.body).toMatchObject({
        agentId: agent.id,
        locale: "en",
        name: agent.name,
        role: "Finance",
        voiceHint: "feminine",
      });
    });

    it("has no call with an agent where agents have no voice", async () => {
      await stop();
      voice = new FakeVoiceService();
      await serve(undefined);
      await expect(start()).rejects.toThrow(L("core.calls.notHere"));
      const answer = await ask("/events", { events: [] });
      expect(answer.status).toBe(401);
      expect(voice.asked).toStrictEqual([]);
    });

    it("opens no call when the agent can't be brought", async () => {
      voice.agentless = true;
      await expect(start()).rejects.toThrow(L("core.calls.couldntStart"));
      await callGone();
    });

    it("tells the service who is there and what was written, and nothing else", async () => {
      await page.call("sendMessage", { conversationId: dm, text: "O prazo?" });
      await pages.replies.idle();
      const call = await start();
      await hear(call.id, {
        speaker: `u:${owner.id}`,
        startMs: 5,
        text: "Oi, Clara.",
      });
      const answer = await ask(`/calls/${call.id}/context?agentId=${agent.id}`);
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toStrictEqual({
        agent: {
          computer: false,
          name: agent.name,
          persona: "Answer in Portuguese.",
          role: "Finance",
        },
        call: {
          canEnd: true,
          channelId: dm,
          kind: "dm",
          orgId: "installation-1",
          recording: false,
          title: agent.name,
        },
        cameraRooms: [],
        names: [agent.name, SOME_TEXT],
        org: { context: "", name: "Pomar" },
        recentChat: [
          {
            at: SOME_TEXT,
            identity: `u:${owner.id}`,
            text: "O prazo?",
          },
          {
            at: SOME_TEXT,
            identity: `a:${agent.id}`,
            text: "Bom dia, Ana.",
          },
        ],
        roster: [
          {
            identity: `u:${owner.id}`,
            kind: "person",
            name: SOME_TEXT,
          },
          { identity: `a:${agent.id}`, kind: "agent", name: agent.name },
        ],
      });
    });

    it("keeps each line once, as a message that is nobody's news", async () => {
      const call = await start();
      const lines = [
        { speaker: `u:${owner.id}`, startMs: 100, text: " Oi, Clara. " },
        { speaker: `a:${agent.id}`, startMs: 900, text: "Oi, Ana." },
        { speaker: "u:someone-else", startMs: 950, text: "Not here" },
        { speaker: `a:another`, startMs: 960, text: "Not here" },
        { speaker: `u:${owner.id}`, startMs: 970, text: "  " },
      ];
      await hear(call.id, ...lines);
      await hear(call.id, ...lines);
      await hear("no-such-call", ...lines);
      await expect(written()).resolves.toStrictEqual([
        "person: Oi, Clara.",
        "agent: Oi, Ana.",
      ]);
      await waitFor("both lines on the page", () => heard().length === 2);
      expect(heard().map((m) => m.spoken)).toStrictEqual([true, true]);
      // Also for a page that opens later.
      const { messages } = await page.call<Result<"snapshot">>("snapshot");
      expect(
        messages
          .filter((m) => m.conversationId === dm)
          .map(({ spoken, text }) => ({ spoken, text }))
      ).toStrictEqual([
        { spoken: true, text: "Oi, Clara." },
        { spoken: true, text: "Oi, Ana." },
      ]);
      const { rows } = await sql.query(
        "SELECT 1 FROM unread u JOIN messages m ON m.id = u.message_id WHERE m.conversation_id = $1",
        [dm]
      );
      expect(rows).toStrictEqual([]);
      // Nobody was asked for work.
      expect(asked).toStrictEqual([]);
    });

    it("answers by voice with the agent's model, without tools, and counts it", async () => {
      const call = await start();
      model = async ({ wrote }) => {
        wrote?.("Bom dia");
        return await Promise.resolve({
          cut: false,
          ok: true,
          text: "Bom dia, Ana.",
          tokens: 42,
        });
      };
      const answer = await reply(call.id);
      await expect(answer.text()).resolves.toBe(
        '{"delta":"Bom dia"}\n{"delta":", Ana."}\n{"done":true}\n'
      );
      expect(asked).toHaveLength(1);
      expect(asked[0]?.tools).toBeUndefined();
      expect(asked[0]?.instructions).toBe("You are Clara, in a call.");
      expect(spent).toStrictEqual([
        { personId: owner.id, purpose: "call-reply" },
      ]);
      await expect(written()).resolves.toStrictEqual([]);
    });

    it("never says the person's name as a label, however it comes", async () => {
      const { rows } = await sql.query<{ name: string }>(
        "SELECT name FROM people WHERE id = $1",
        [owner.id]
      );
      const name = rows[0]?.name ?? "";
      const call = await start();
      model = async ({ wrote }) => {
        wrote?.(name.slice(0, 2));
        wrote?.(`${name}: Dá`);
        return await Promise.resolve({
          cut: false,
          ok: true,
          text: `${name}: Dá 42.`,
        });
      };
      const answer = await reply(call.id);
      await expect(answer.text()).resolves.toBe(
        '{"delta":"Dá"}\n{"delta":" 42."}\n{"done":true}\n'
      );
      model = async () =>
        await Promise.resolve({ cut: false, ok: true, text: name });
      const only = await reply(call.id);
      await expect(only.text()).resolves.toBe(
        `${JSON.stringify({ delta: name })}\n{"done":true}\n`
      );
    });

    it("shows the agent what they said without their name before it", async () => {
      const { rows } = await sql.query<{ name: string }>(
        "SELECT name FROM people WHERE id = $1",
        [owner.id]
      );
      const name = rows[0]?.name ?? "";
      const call = await start();
      const answer = await ask("/reply", {
        agentId: agent.id,
        callId: call.id,
        maxTokens: 120,
        messages: [
          {
            content: `${name}: Oi\n${name}: Escreve "${name}: oi"`,
            role: "user",
          },
          { content: `${name}: disse oi.`, role: "assistant" },
          { content: `${name}: Certo`, role: "user" },
        ],
        system: "You are Clara, in a call.",
      });
      await answer.text();
      expect(name).not.toBe("");
      expect(asked[0]?.input.map(({ text }) => text)).toStrictEqual([
        `Oi\nEscreve "${name}: oi"`,
        `${name}: disse oi.`,
        "Certo",
      ]);
    });

    it("asks once more a model that doesn't start", async () => {
      const call = await start();
      model = async (request, signal) =>
        asked.length === 1
          ? await stalls(request, signal)
          : { cut: false, ok: true, text: "Bom dia." };
      const slow = await reply(call.id);
      await expect(slow.text()).resolves.toBe(
        '{"delta":"Bom dia."}\n{"done":true}\n'
      );
      expect(asked).toHaveLength(2);
    });

    it.each([
      ["in the middle of", (name: string) => name.slice(0, 3)],
      ["right after", (name: string) => `${name}:`],
    ])(
      "asks once more a model that stops %s the person's name",
      async (_where, stopped) => {
        const { rows } = await sql.query<{ name: string }>(
          "SELECT name FROM people WHERE id = $1",
          [owner.id]
        );
        const call = await start();
        model = async (request, signal) => {
          if (asked.length > 1) {
            return { cut: false, ok: true, text: "Bom dia." };
          }
          request.wrote?.(stopped(rows[0]?.name ?? ""));
          return await stalls(request, signal);
        };
        const answer = await reply(call.id);
        await expect(answer.text()).resolves.toBe(
          '{"delta":"Bom dia."}\n{"done":true}\n'
        );
        expect(asked).toHaveLength(2);
      }
    );

    it("says once why no answer came", async () => {
      const call = await start();
      model = stalls;
      const none = await reply(call.id);
      await expect(none.text()).resolves.toBe(note("timeout"));
      expect(asked).toHaveLength(2);
      model = async () =>
        await Promise.resolve({ ok: false, reason: "network" });
      const failed = await reply(call.id);
      await expect(failed.text()).resolves.toBe(note("network"));
      expect(asked).toHaveLength(3);
    });

    it.each(LIMITS_OF)(
      "counts for the %s in the call, and says when that limit has no room",
      async (of) => {
        const call = await start();
        const id = of === "agent" ? agent.id : owner.id;
        await sql.query(
          `INSERT INTO ai_${of}_limits (${of}_id, tokens) VALUES ($1, 0)`,
          [id]
        );
        const stopped = await reply(call.id);
        await expect(stopped.text()).resolves.toBe(note("spending-limit", of));
        expect(asked).toStrictEqual([]);
        await sql.query(`DELETE FROM ai_${of}_limits`);
        model = async () =>
          await Promise.resolve({
            cut: false,
            ok: true,
            text: "Oi",
            tokens: 8,
          });
        const went = await reply(call.id);
        await went.text();
        const { rows } = await sql.query(
          `SELECT ${of}_id AS id, tokens::int AS tokens FROM ai_${of}_months`
        );
        expect(rows).toStrictEqual([{ id, tokens: 8 }]);
      }
    );

    it("says why the agent can't answer at all, and asks nothing", async () => {
      const call = await start();
      await sql.query("INSERT INTO ai_limit (tokens) VALUES (1)");
      const spentAll = await reply(call.id);
      await expect(spentAll.text()).resolves.toBe(note("spending-limit"));
      await sql.query("DELETE FROM ai_limit");
      // End this call before replacing the voice service, which has no room for it.
      await page.call("leaveCall", { callId: call.id, entry: call.entry });
      await callGone();
      await stop();
      voice = new FakeVoiceService();
      noService = true;
      await serve(BRIDGE);
      const again = await start();
      const nobody = await reply(again.id);
      await expect(nobody.text()).resolves.toBe(note("not-configured"));
      expect(asked).toHaveLength(0);
    });

    it("asks once a model that waits for its turn, and says its answer", async () => {
      const call = await start();
      model = async ({ waits }) => {
        waits?.(true);
        await delay(2 * LISTENING.firstWordMs);
        waits?.(false);
        return { cut: false, ok: true, text: "Bom dia." };
      };
      const late = await reply(call.id);
      await expect(late.text()).resolves.toBe(
        '{"delta":"Bom dia."}\n{"done":true}\n'
      );
      expect(asked).toHaveLength(1);
    });

    it("says nothing of an answer the person spoke over before it started", async () => {
      const call = await start();
      model = stalls;
      const over = reply(call.id);
      await waitFor("the second try", () => asked.length === 2);
      model = async () =>
        await Promise.resolve({ cut: false, ok: true, text: "Diga." });
      const next = await reply(call.id);
      await expect(next.text()).resolves.toContain("Diga.");
      const silent = await over;
      await expect(refusal(silent)).resolves.toStrictEqual([
        503,
        { error: { code: "provider_error" } },
      ]);
      expect(asked).toHaveLength(3);
    });

    it("leaves an answer that broke where it broke", async () => {
      const call = await start();
      model = async ({ wrote }) => {
        wrote?.("Bom");
        return await Promise.resolve({ ok: false, reason: "network" });
      };
      const broken = await reply(call.id);
      await expect(broken.text()).resolves.toBe(
        '{"delta":"Bom"}\n{"error":"reply_failed"}\n'
      );
      expect(asked).toHaveLength(1);
    });

    it("stops an answer once another is asked for, and once the call is over", async () => {
      const call = await start();
      const over: string[] = [];
      model = async ({ wrote }, signal) => {
        const which = `answer ${asked.length}`;
        wrote?.(which);
        await once(signal, "abort");
        over.push(which);
        return { ok: false, reason: "timeout" };
      };
      const first = await reply(call.id);
      const second = await reply(call.id);
      await waitFor("the first to stop", () => over.length === 1);
      await page.call("leaveCall", { callId: call.id, entry: call.entry });
      await waitFor("the second to stop", () => over.length === 2);
      expect(over).toStrictEqual(["answer 1", "answer 2"]);
      await expect(first.text()).resolves.toContain("reply_failed");
      await expect(second.text()).resolves.toContain("reply_failed");
      await callGone();
    });

    it("turns work into an ordinary reply, once, and says how it ended", async () => {
      const call = await start();
      const both = new AbortController();
      model = async () => {
        await once(both.signal, "abort");
        return {
          cut: false,
          ok: true,
          text: "## Pronto\n\nO **prazo** é sexta.\n\n| a | b |\n| - | - |",
        };
      };
      const text = "Qual é o prazo do contrato?";
      await hear(call.id, { speaker: `u:${owner.id}`, startMs: 10, text });
      const first = await handoff(call.id, text);
      const again = await handoff(call.id, text);
      await waitFor("the model to be asked", () => asked.length > 0);
      both.abort();
      const words = await first.text();
      expect(words).toMatch(/^\{"messageId":"[\w-]+"\}$/u);
      await expect(again.text()).resolves.toBe(words);
      await waitFor("it to be said", () => voice.said.length > 0);
      expect(voice.said).toStrictEqual([
        {
          agentId: agent.id,
          callId: call.id,
          text: "Pronto. O prazo é sexta.",
        },
      ]);
      expect(asked).toHaveLength(1);
      // What the agent says of it is in the conversation already, also when the
      // person speaks over it.
      await hear(
        call.id,
        { speaker: `a:${agent.id}`, startMs: 45, text: "Pronto." },
        { speaker: `a:${agent.id}`, startMs: 50, text: "Pronto. O prazo é" },
        { speaker: `a:${agent.id}`, startMs: 90, text: "Mais alguma coisa?" }
      );
      // Told of twice, it is still that one. Said again, it is something new.
      await hear(
        call.id,
        { speaker: `a:${agent.id}`, startMs: 50, text: "Pronto. O prazo é" },
        { speaker: `a:${agent.id}`, startMs: 200, text: "Pronto." }
      );
      const all = await written();
      expect(all).toHaveLength(5);
      expect(all[0]).toBe(`person: ${text}`);
      expect(all[1]).toContain("## Pronto");
      expect(all.slice(2)).toStrictEqual([
        "agent: Pronto.",
        "agent: Mais alguma coisa?",
        "agent: Pronto.",
      ]);
    });

    it("takes work whose line never came, and refuses it from anyone else", async () => {
      const call = await start();
      const taken = await handoff(call.id, "Resume a semana");
      expect(taken.status).toBe(200);
      const other = await ask("/handoff", {
        agentId: agent.id,
        callId: call.id,
        speaker: `u:${FIXTURE.member}`,
        text: "Resume a semana",
      });
      await expect(refusal(other)).resolves.toStrictEqual([
        403,
        { error: { code: "call.speaker" } },
      ]);
      const lines = await written();
      const mine = lines.filter((line) => line.startsWith("person"));
      expect(mine).toStrictEqual(["person: Resume a semana"]);
      // The line comes late: the same one. Later still, they asked again.
      const line = { speaker: `u:${owner.id}`, text: "Resume a semana" };
      await hear(call.id, { ...line, startMs: 700 });
      await hear(call.id, { ...line, startMs: 700 });
      await hear(call.id, { ...line, startMs: 9000 });
      const after = await written();
      expect(after.filter((one) => one.startsWith("person"))).toStrictEqual([
        "person: Resume a semana",
        "person: Resume a semana",
      ]);
    });

    it("does the work again when it is asked for again", async () => {
      const call = await start();
      const first = await handoff(call.id, "Resume a semana");
      await waitFor("the first to be said", () => voice.said.length === 1);
      const second = await handoff(call.id, "Resume a semana");
      expect(second.status).toBe(200);
      const before = await first.text();
      await expect(second.text()).resolves.not.toBe(before);
      await waitFor("the second to be said", () => voice.said.length === 2);
      // Both lines come late, and no other is written.
      const line = { speaker: `u:${owner.id}`, text: "Resume a semana" };
      await hear(
        call.id,
        { ...line, startMs: 700 },
        { ...line, startMs: 9000 }
      );
      const lines = await written();
      const mine = lines.filter((one) => one.startsWith("person"));
      expect(mine).toHaveLength(2);
    });

    it("asks with the words just said, not with the same ones said long before", async () => {
      const call = await start();
      const line = { speaker: `u:${owner.id}`, text: "Resume a semana" };
      const mine = async (): Promise<(number | null)[]> => {
        const { rows } = await sql.query<{ asks: number; start_ms: number }>(
          `SELECT s.start_ms, (SELECT count(*)::int FROM agent_replies r WHERE r.request_id = m.id) AS asks
             FROM messages m JOIN spoken_lines s ON s.message_id = m.id
            WHERE m.conversation_id = $1 AND NOT s.by_agent ORDER BY m.seq`,
          [dm]
        );
        return rows.map((r) => (r.asks === 0 ? null : r.start_ms));
      };
      await hear(call.id, { ...line, startMs: 100 });
      await sql.query("UPDATE messages SET at = at - 120000 WHERE text = $1", [
        line.text,
      ]);
      await handoff(call.id, line.text);
      await hear(call.id, { ...line, startMs: 700 });
      await expect(mine()).resolves.toStrictEqual([null, 700]);
      await waitFor("the first to be said", () => voice.said.length === 1);
      // Asked again: neither the one that is done, nor the remark before it.
      await handoff(call.id, line.text);
      await hear(call.id, { ...line, startMs: 9000 });
      await expect(mine()).resolves.toStrictEqual([null, 700, 9000]);
    });

    it("opens no address that was only said", async () => {
      await page.call("updateAgent", { id: agent.id, web: true });
      const text = "Abre https://example.com/x";
      await page.call("sendMessage", { conversationId: dm, text });
      await waitFor("the typed one to be asked", () => asked.length === 1);
      expect(toolsOf(asked[0])).toContain("web_read");
      const call = await start();
      await handoff(call.id, text);
      await waitFor("the spoken one to be asked", () => asked.length === 2);
      expect(toolsOf(asked[1])).not.toContain("web_read");
    });

    it("lets the newest work asked for keep its question", async () => {
      const call = await start();
      const go = new AbortController();
      model = async (request) => {
        const which =
          request.input.at(-1)?.text === "Qual mês?" ? "new" : "old";
        if (which === "old") {
          await once(go.signal, "abort");
        }
        return question(which);
      };
      await handoff(call.id, "Faz o resumo");
      await waitFor("the old one to be asked", () => asked.length === 1);
      await handoff(call.id, "Qual mês?");
      // Said later, and asks for nothing.
      await hear(call.id, {
        speaker: `u:${owner.id}`,
        startMs: 9000,
        text: "Hum, certo.",
      });
      go.abort();
      await waitFor("both to be said", () => voice.said.length === 2);
      const { rows } = await sql.query<{ question: string; status: string }>(
        "SELECT question, status FROM agent_questions WHERE conversation_id = $1 ORDER BY question",
        [dm]
      );
      expect(rows).toStrictEqual([
        { question: "new", status: "open" },
        { question: "old", status: "replaced" },
      ]);
    });

    it("leaves an approval to the card in the chat, whatever is said", async () => {
      const call = await start();
      model = asksForChannel;
      await handoff(call.id, "Cria um canal chamado Obra");
      await waitFor("it to be said", () => voice.said.length > 0);
      expect(voice.said[0]?.text).toBe(L("core.calls.askWaits"));
      await hear(call.id, {
        speaker: `u:${owner.id}`,
        startMs: 700,
        text: "Eu aprovo.",
      });
      const { rows } = await sql.query<{ status: string }>(
        "SELECT status FROM tool_approvals WHERE conversation_id = $1",
        [dm]
      );
      expect(rows).toStrictEqual([{ status: "pending" }]);
      const answer = await reply(call.id);
      await answer.text();
      expect(asked.at(-1)?.instructions).toMatch(
        /^You are Clara, in a call\.\n\n.*Only the buttons on that card decide it/u
      );
    });

    it("says that work failed", async () => {
      const call = await start();
      model = async () =>
        await Promise.resolve({ ok: false, reason: "rejected" });
      await handoff(call.id, "Resume a semana");
      await waitFor("it to be said", () => voice.said.length > 0);
      expect(voice.said[0]?.text).toBe(L("core.calls.askFailed"));
    });

    it.each([
      [
        "the agents are paused",
        async () => await page.call("pauseAgents", { paused: true }),
      ],
      [
        "the agent is archived",
        async () =>
          await page.call("archiveAgent", { archived: true, id: agent.id }),
      ],
    ])(
      "ends the call once %s, and the service gets nothing more",
      async (_why, change) => {
        const call = await start();
        await change();
        const answers = await Promise.all([
          ask(`/calls/${call.id}/context?agentId=${agent.id}`),
          reply(call.id),
          handoff(call.id, "Resume a semana"),
        ]);
        expect(answers.map((a) => a.status)).toStrictEqual([409, 409, 409]);
        expect(asked).toStrictEqual([]);
        await callGone();
        await expect(start()).rejects.toThrow(L("core.calls.agentAway"));
      }
    );

    // The database says so before anyone was told, so the call is open still:
    // each request finds it out by itself.
    describe("someone who loses the agent in the middle of the call", () => {
      let hers: Page;
      let call: EnteredCall;
      let held: string[] = [];

      beforeEach(async () => {
        const { rows } = await sql.query<{ permissions: string[] }>(
          "SELECT permissions FROM member_permissions"
        );
        held = rows[0]?.permissions ?? [];
        await sql.query(
          "INSERT INTO person_keys (hash, person_id, created_at) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING",
          [LAPTOP, member.id]
        );
        hers = await openPage(base, { "x-person": member.id });
        const id = await hers.call<string>("openDm", { agentId: agent.id });
        call = await hers.call<EnteredCall>("startCall", {
          conversationId: id,
        });
      });

      afterEach(async () => {
        hers.close();
        await sql.query("UPDATE people SET access = NULL WHERE id = $1", [
          member.id,
        ]);
        await sql.query("UPDATE member_permissions SET permissions = $1", [
          held,
        ]);
      });

      const answers = async (): Promise<number[]> => {
        const all = [
          await ask(`/calls/${call.id}/context?agentId=${agent.id}`),
          await reply(call.id),
          await handoff(call.id, "Resume a semana", member),
        ];
        await Promise.all(all.map(async (one) => await one.text()));
        return all.map((one) => one.status);
      };

      it.each<[string, () => Promise<unknown>]>([
        [
          "may not talk to agents",
          async () =>
            await sql.query(
              "UPDATE member_permissions SET permissions = array_remove(permissions, 'dm_agents')"
            ),
        ],
        [
          "doesn't see that agent",
          async () =>
            await sql.query("UPDATE people SET access = $2 WHERE id = $1", [
              member.id,
              { agents: [], channels: [], mode: "picked", sectors: [] },
            ]),
        ],
        [
          "had the device disconnected",
          async () =>
            await sql.query("DELETE FROM person_keys WHERE person_id = $1", [
              member.id,
            ]),
        ],
        [
          "is out of the call",
          async () =>
            await sql.query("DELETE FROM call_people WHERE call_id = $1", [
              call.id,
            ]),
        ],
      ])("gives the service nothing once she %s", async (_why, lose) => {
        await expect(answers()).resolves.toStrictEqual([200, 200, 200]);
        expect(asked.filter(isSpoken)).toHaveLength(1);
        await lose();
        await expect(answers()).resolves.toStrictEqual([409, 409, 409]);
        expect(asked.filter(isSpoken)).toHaveLength(1);
        const ending = await end(call.id);
        expect(ending.status).toBe(409);
      });

      it.each(["open", "ending"])(
        "writes nothing said once she doesn't see the agent, in a call that is %s",
        async (state) => {
          const text = `Said while ${state}`;
          const kept = async (): Promise<number | null> => {
            const { rowCount } = await sql.query(
              "SELECT 1 FROM messages WHERE text = $1",
              [text]
            );
            return rowCount;
          };
          const line = { speaker: `u:${member.id}`, text };
          await sql.query("UPDATE calls SET state = $2 WHERE id = $1", [
            call.id,
            state,
          ]);
          await hear(call.id, { ...line, startMs: 5 });
          await expect(kept()).resolves.toBe(1);
          await sql.query("UPDATE people SET access = $2 WHERE id = $1", [
            member.id,
            { agents: [], channels: [], mode: "picked", sectors: [] },
          ]);
          await hear(call.id, { ...line, startMs: 9 });
          await expect(kept()).resolves.toBe(1);
        }
      );

      it("sends no answer that waited while she lost it", async () => {
        const seen: boolean[] = [];
        model = async ({ still }) => {
          seen.push((await still?.()) ?? false);
          await sql.query("DELETE FROM call_people WHERE call_id = $1", [
            call.id,
          ]);
          seen.push((await still?.()) ?? false);
          return { cut: false, ok: true, text: "" };
        };
        const answer = await reply(call.id);
        await answer.text();
        expect(seen).toStrictEqual([true, false]);
      });
    });

    it("stops an answer when the conversation is deleted", async () => {
      const call = await start();
      let over = false;
      model = async ({ wrote }, signal) => {
        wrote?.("Bom");
        await once(signal, "abort");
        over = true;
        return { ok: false, reason: "timeout" };
      };
      const answer = await reply(call.id);
      await page.call("deleteConversation", { id: dm });
      await waitFor("it to stop", () => over);
      await expect(answer.text()).resolves.toContain("reply_failed");
    });

    it("cleans up only once an answer that was cut short is counted", async () => {
      const call = await start();
      model = async ({ wrote }, signal) => {
        wrote?.("Bom");
        await once(signal, "abort");
        return { ok: false, reason: "timeout" };
      };
      const answer = await reply(call.id);
      const lock = await sql.connect();
      try {
        // Counted, it holds the person's month and then reads their limit,
        // before it goes on to the agent's month.
        await lock.query("BEGIN; LOCK TABLE ai_person_limits");
        await page.call("deleteConversation", { id: dm });
        await expect(answer.text()).resolves.toContain("reply_failed");
        await waitFor("the count to be under way", async () => {
          const { rowCount } = await sql.query(
            "SELECT 1 FROM pg_locks WHERE relation = 'ai_person_limits'::regclass AND NOT granted"
          );
          return rowCount === 1;
        });
        let over = false;
        const closed = once(http, "close");
        const stopping = (async () => {
          await stop();
          over = true;
        })();
        await closed;
        expect(over).toBeFalsy();
        await lock.query("COMMIT");
        await stopping;
      } finally {
        lock.release(true);
      }
      const { rows } = await sql.query(
        "SELECT going::int FROM ai_person_months UNION ALL SELECT going::int FROM ai_agent_months"
      );
      expect(rows).toStrictEqual([{ going: 0 }, { going: 0 }]);
    });

    it("keeps the last words said, for a minute and no more", async () => {
      const call = await start();
      const line = { speaker: `u:${owner.id}`, startMs: 5, text: "Tchau." };
      voice.status = 500;
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      await page.call("leaveCall", { callId: call.id, entry: call.entry });
      await hear(call.id, line);
      await expect(written()).resolves.toStrictEqual(["person: Tchau."]);
      // A room that can't be closed is tried again and again.
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
      await hear(call.id, { ...line, startMs: 9 });
      await expect(written()).resolves.toHaveLength(1);
      const { rowCount } = await sql.query(
        "SELECT 1 FROM calls WHERE id = $1 AND state = 'ending'",
        [call.id]
      );
      expect(rowCount).toBe(1);
      clock.mockRestore();
      said.mockRestore();
      voice.status = undefined;
    });

    it("reads no command in what was said, and tells nothing deleted or of a thread", async () => {
      const call = await start();
      const line = { speaker: `u:${owner.id}`, startMs: 5 };
      await hear(call.id, { ...line, text: "/goal Resume a semana" });
      await expect(written()).resolves.toStrictEqual([
        "person: Resume a semana",
      ]);
      await sql.query(
        "INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, deleted_at) VALUES ($1, $2, 'person', $3, '', 1, 2)",
        [`deleted-${serial}`, dm, owner.id]
      );
      await sql.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
         SELECT $1, $2, 'person', $3, 'In a thread', 3, id FROM messages WHERE conversation_id = $2 AND text = 'Resume a semana'`,
        [`thread-${serial}`, dm, owner.id]
      );
      const answer = await ask(`/calls/${call.id}/context?agentId=${agent.id}`);
      await expect(answer.json()).resolves.toMatchObject({ recentChat: [] });
    });

    it("tells no half of an emoji where a long message is cut", async () => {
      const call = await start();
      await sql.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT 'emoji-' || $1 || '-' || n, $2, 'person', $3, repeat('x', n) || '😀 and more', n FROM generate_series(3998, 4000) n`,
        [serial, dm, owner.id]
      );
      const answer = await ask(`/calls/${call.id}/context?agentId=${agent.id}`);
      await expect(answer.json()).resolves.toMatchObject({
        recentChat: [
          { text: `${"x".repeat(3998)}😀` },
          { text: "x".repeat(3999) },
          { text: "x".repeat(4000) },
        ],
      });
    });

    it("gives nothing about an agent that isn't in the call", async () => {
      const call = await start();
      const another = await page.call<Agent>("createAgent", {
        handle: `outro-${serial}`,
        name: `Outro ${serial}`,
      });
      await expect(
        refusal(await ask(`/calls/${call.id}/context?agentId=${another.id}`))
      ).resolves.toStrictEqual([403, { error: { code: "call.agent_not_in" } }]);
      const spoken = await reply(call.id, another.id);
      expect(spoken.status).toBe(403);
      await expect(
        refusal(await end(call.id, another.id))
      ).resolves.toStrictEqual([403, { error: { code: "call.agent_not_in" } }]);
      // It goes on.
      const still = await reply(call.id);
      expect(still.status).toBe(200);
    });

    // As if this much time had gone by since anything happened in the call.
    const later = async (ms: number): Promise<void> => {
      await sql.query("UPDATE calls SET started_at = started_at - $1", [ms]);
      await sql.query(
        "UPDATE messages SET at = at - $2 WHERE conversation_id = $1",
        [dm, ms]
      );
      await sql.query(
        "UPDATE agent_replies SET finished_at = finished_at - $2 WHERE conversation_id = $1",
        [dm, ms]
      );
    };
    const callNews = () =>
      page
        .events()
        .flatMap((e) =>
          (e.type === "call" || e.type === "call_ended") &&
          e.conversationId === dm
            ? [e]
            : []
        );
    const warned = (): boolean => {
      const last = callNews().at(-1);
      return last?.type === "call" && last.call.endsAt !== undefined;
    };
    const near = CALLS.quietMs - CALLS.quietWarnMs / 2;

    it("ends a call nobody talks in, and says so before", async () => {
      const call = await start();
      await hear(call.id, {
        speaker: `u:${owner.id}`,
        startMs: 10,
        text: "Olá",
      });
      await later(near);
      await waitFor("the warning", warned);
      // A page that opens now says so too.
      const opening = await page.call<{ calls: Call[] }>("snapshot", {});
      expect(opening.calls[0]?.endsAt).toBeGreaterThan(Date.now());
      await later(CALLS.quietWarnMs);
      await waitFor("the end", () => callNews().at(-1)?.type === "call_ended");
      expect(callNews().at(-1)).toStrictEqual({
        callId: call.id,
        conversationId: dm,
        type: "call_ended",
        why: "quiet",
      });
      await callGone();
    }, 60_000);

    it("goes on once someone talks, and takes the warning back", async () => {
      const call = await start();
      await later(near);
      await waitFor("the warning", warned);
      await hear(call.id, {
        speaker: `u:${owner.id}`,
        startMs: 10,
        text: "Ainda estou aqui",
      });
      await waitFor("it to be taken back", () => !warned());
      await later(CALLS.quietWarnMs);
      await delay(LOOKS_MS * 2.5);
      expect(callNews().at(-1)).toMatchObject({
        call: { id: call.id },
        type: "call",
      });
      expect(warned()).toBeFalsy();
    }, 60_000);

    it("waits for the work asked for in the call, however long it takes", async () => {
      const call = await start();
      const done = new AbortController();
      model = async () => {
        await once(done.signal, "abort");
        return { cut: false, ok: true, text: "Pronto." };
      };
      const text = "Qual é o prazo?";
      await hear(call.id, { speaker: `u:${owner.id}`, startMs: 10, text });
      await handoff(call.id, text);
      await waitFor("the model to be asked", () => asked.length > 0);
      await later(CALLS.quietMs * 2);
      await delay(LOOKS_MS * 2.5);
      expect(callNews().at(-1)?.type).toBe("call");
      expect(warned()).toBeFalsy();
      done.abort();
      await waitFor("it to be said", () => voice.said.length > 0);
      // From here on, the time counts again.
      await later(CALLS.quietMs);
      await callGone();
      expect(callNews().at(-1)).toMatchObject({ why: "quiet" });
    }, 60_000);

    it("isn't kept by what a routine asks and gets there", async () => {
      const call = await start();
      await handoff(call.id, "Resuma o dia");
      await waitFor("the answer", () => voice.said.length > 0);
      await sql.query(
        "UPDATE messages SET author_kind = 'routine' WHERE conversation_id = $1 AND author_kind = 'person'",
        [dm]
      );
      await sql.query("UPDATE calls SET started_at = started_at - $1", [near]);
      await waitFor("the warning", warned);
      expect(callNews().at(-1)).toMatchObject({
        call: { id: call.id },
        type: "call",
      });
    });

    const notice = async (): Promise<number | undefined> => {
      const opening = await page.call<{ calls: Call[] }>("snapshot", {});
      return opening.calls[0]?.endsAt;
    };
    const lastReply = async (): Promise<string | undefined> => {
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM agent_replies WHERE conversation_id = $1 ORDER BY created_at DESC, parent_reply_id NULLS LAST LIMIT 1",
        [dm]
      );
      return rows[0]?.id;
    };
    // Everything sent before this has come once its own message has.
    const speak = async (callId: string, text: string): Promise<void> => {
      const startMs = heard().length;
      await hear(callId, { speaker: `u:${owner.id}`, startMs, text });
      await waitFor("the line", () => heard().some((m) => m.text === text));
    };

    describe("looked at only when a test says", () => {
      let failed: ReturnType<typeof vi.fn<(error: unknown) => void>>;
      let byHand: PostgresCalls;

      beforeAll(() => {
        looksMs = 3_600_000;
      });

      beforeEach(() => {
        failed = vi.fn<(error: unknown) => void>();
        byHand = new PostgresCalls(
          pool,
          pages.chat,
          {
            bring: nothing,
            close: nothing,
            connected: () => [owner.id],
            open: nothing,
            people: async () => await Promise.resolve([owner.id]),
            putOut: nothing,
          },
          { failed }
        );
      });

      afterEach(async () => {
        await byHand.stop();
      });

      afterAll(() => {
        looksMs = LOOKS_MS;
      });

      it.each([
        ["the first look", false],
        ["a look before the last minute", true],
      ])(
        "takes back a notice that only an opening gave, after %s",
        async (_when, looked) => {
          const call = await start();
          if (looked) {
            await byHand.sweep();
          }
          await later(near);
          await expect(notice()).resolves.toBeGreaterThan(Date.now());
          await speak(call.id, "Ainda estou aqui");
          const before = callNews().length;
          await byHand.sweep();
          await waitFor("the news", () => callNews().length === before + 1);
          expect(warned()).toBeFalsy();
          // Told once.
          await byHand.sweep();
          await speak(call.id, "E continuo");
          expect(callNews()).toHaveLength(before + 1);
          expect(failed).not.toHaveBeenCalled();
        }
      );

      it("tells again what failed to be told, both ways", async () => {
        const call = await start();
        const down = new Error("the database went away");
        const breaks = () =>
          vi.spyOn(pages.chat, "changeChannel").mockRejectedValue(down);
        await later(near);
        const first = breaks();
        await byHand.sweep();
        expect(failed).toHaveBeenCalledWith(down);
        expect(warned()).toBeFalsy();
        first.mockRestore();
        await byHand.sweep();
        await waitFor("the warning", warned);
        await speak(call.id, "Ainda estou aqui");
        const second = breaks();
        await byHand.sweep();
        expect(warned()).toBeTruthy();
        second.mockRestore();
        await byHand.sweep();
        await waitFor("it to be taken back", () => !warned());
      });

      it("counts from the end of work that left no answer", async () => {
        const call = await start();
        model = stalls;
        await handoff(call.id, "Resuma o ano");
        await waitFor("the model to be asked", () => asked.length > 0);
        await later(CALLS.quietMs * 2);
        await page.call("cancelAgentReply", { id: await lastReply() });
        await waitFor("it to be let go", async () => {
          const { rowCount } = await sql.query("SELECT 1 FROM call_asks");
          return rowCount === 0;
        });
        await byHand.sweep();
        await expect(notice()).resolves.toBeUndefined();
        await speak(call.id, "Deixa para depois");
        await later(near);
        await byHand.sweep();
        await waitFor("the warning", warned);
      });

      it("takes back a notice given since it last looked, at work under way", async () => {
        const call = await start();
        model = stalls;
        await handoff(call.id, "Resuma o ano");
        await waitFor("the model to be asked", () => asked.length > 0);
        await later(CALLS.quietMs);
        await byHand.sweep();
        await page.call("cancelAgentReply", { id: await lastReply() });
        await later(near);
        await expect(notice()).resolves.toBeGreaterThan(Date.now());
        await speak(call.id, "Ainda estou aqui");
        const before = callNews().length;
        await byHand.sweep();
        await waitFor("the news", () => callNews().length === before + 1);
        expect(warned()).toBeFalsy();
      });

      it("waits for what was asked in writing, and for its next attempt", async () => {
        const call = await start();
        model = stalls;
        await page.call("sendMessage", {
          conversationId: dm,
          text: "O prazo?",
        });
        await waitFor("the model to be asked", () => asked.length === 1);
        await later(CALLS.quietMs * 2);
        await byHand.sweep();
        await expect(notice()).resolves.toBeUndefined();
        const id = await lastReply();
        await page.call("cancelAgentReply", { id });
        await page.call("retryAgentReply", { id });
        await waitFor("it to be asked again", () => asked.length === 2);
        await later(CALLS.quietMs * 2);
        await byHand.sweep();
        await expect(notice()).resolves.toBeUndefined();
        await speak(call.id, "Obrigada");
      });

      it("isn't kept by an approval that waits", async () => {
        const call = await start();
        model = asksForChannel;
        await handoff(call.id, "Cria um canal chamado Obra");
        await waitFor("it to be said", () => voice.said.length > 0);
        expect(voice.said[0]?.text).toBe(L("core.calls.askWaits"));
        await later(CALLS.quietMs);
        await byHand.sweep();
        await waitFor(
          "the end",
          () => callNews().at(-1)?.type === "call_ended"
        );
        expect(callNews().at(-1)).toMatchObject({ why: "quiet" });
      });

      it("isn't kept by work under way for a routine", async () => {
        await start();
        model = stalls;
        await page.call("sendMessage", { conversationId: dm, text: "O dia" });
        await waitFor("the model to be asked", () => asked.length > 0);
        await sql.query(
          "UPDATE messages SET author_kind = 'routine' WHERE conversation_id = $1",
          [dm]
        );
        await later(near);
        await byHand.sweep();
        await waitFor("the warning", warned);
        expect(callNews().at(-1)?.type).toBe("call");
      });

      it("ends a call whose finished work was never let go", async () => {
        const call = await start();
        await handoff(call.id, "Resuma o dia");
        await waitFor("the answer", () => voice.said.length > 0);
        await sql.query(
          "INSERT INTO call_asks (reply_id, call_id) SELECT id, $2 FROM agent_replies WHERE conversation_id = $1",
          [dm, call.id]
        );
        await later(CALLS.quietMs);
        await byHand.sweep();
        await waitFor(
          "the end",
          () => callNews().at(-1)?.type === "call_ended"
        );
        expect(callNews().at(-1)).toMatchObject({ why: "quiet" });
      });
    });

    it("reads out little of a long result, and all of a question", async () => {
      const call = await start();
      const long = "O contrato tem uma cláusula de prazo e outra de multa. ";
      model = async () =>
        await Promise.resolve({ cut: false, ok: true, text: long.repeat(6) });
      await handoff(call.id, "Leia o contrato");
      await waitFor("the result", () => voice.said.length === 1);
      expect(voice.said[0]?.text).toBe(
        `${long.repeat(2)}${L("core.calls.restThere")}`
      );
      const which = `${long.repeat(4)}Qual delas?`;
      model = async () => await Promise.resolve(question(which));
      await handoff(call.id, "Confira a outra");
      await waitFor("the question", () => voice.said.length === 2);
      expect(voice.said[1]?.text).toContain("Qual delas?");
    });

    it("ends the call its person asked the agent to end, once", async () => {
      const call = await start();
      const ended = await end(call.id);
      expect(ended.status).toBe(200);
      await waitFor("the page to hear of it", () =>
        page.events().some((e) => e.type === "call_ended")
      );
      expect(
        page.events().flatMap((e) => (e.type === "call_ended" ? [e] : []))
      ).toStrictEqual([
        {
          callId: call.id,
          conversationId: dm,
          type: "call_ended",
          why: "over",
        },
      ]);
      await callGone();
      await expect(refusal(await end(call.id))).resolves.toStrictEqual([
        409,
        { error: { code: "call.ended" } },
      ]);
      // And they may call again.
      await start();
    });

    it("keeps an agent from promising what an older service can't do", async () => {
      const call = await start();
      const old = await reply(call.id, agent.id, false);
      await old.text();
      const now = await reply(call.id);
      await now.text();
      expect(asked.map((request) => request.instructions)).toStrictEqual([
        expect.stringMatching(
          /^You are Clara, in a call\.\n\nYou can't end this call\..*red hang-up button/u
        ),
        "You are Clara, in a call.",
      ]);
    });

    it("tells who runs the server that the service can't be reached", async () => {
      const call = await start();
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      voice.status = 500;
      await handoff(call.id, "Resume a semana");
      await waitFor("it to be logged", () =>
        said.mock.calls.some((line) => /answered 500/u.test(String(line[1])))
      );
      expect(String(said.mock.calls.flat())).not.toContain("secret words");
      said.mockRestore();
      voice.status = undefined;
    });
  }
);
