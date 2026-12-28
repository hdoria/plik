// The form of an agent on the phone, when the answer to its creation never comes and when someone else changes the agent
// meanwhile: the Android app's own Store, against a real server. Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { FACE } from "../src/shared/felt";
import type { Agent, Conversation, Person } from "../src/shared/types";
import { phoneApp } from "./helpers/phone-app";
import type {
  PhoneAgent,
  PhoneAgentFields,
  PhoneApp,
  PhoneKnown,
  PhoneStore,
} from "./helpers/phone-app";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";

const someone = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const owner = someone(FIXTURE.owner, "Ana", "owner");
/** Manages agents, and sees only the ones picked for them. */
const picked = someone("person-picked", "Enzo", "member");
const PEOPLE = new Map([owner, picked].map((p) => [p.id, p]));

const agentOn = (store: PhoneStore, id: string): PhoneAgent => {
  const agent = store.agent(id);
  if (agent === null) {
    throw new Error("The phone doesn't have the agent");
  }
  return agent;
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the form of an agent, on the phone",
  () => {
    let app: PhoneApp;
    let boss: Page;
    let http: Server;
    let origin = "";
    let pages: PostgresChatPages;
    let pool: Pool;
    let root = "";
    /** Whose phone hears nothing of the next agent it makes, and the agent's name. */
    let lost: { name: string; who: Person } | null = null;
    /** The phones hear nothing of any agent: what they know of one stays as it was. */
    let deaf = false;
    const closing: (() => void)[] = [];

    /** The line of a phone falls as the server tells it that the agent was made. */
    const losing = (res: ServerResponse, who: Person): void => {
      const write = res.write.bind(res);
      res.write = ((chunk: unknown, ...rest: never[]) => {
        if (lost?.who === who && String(chunk).includes(lost.name)) {
          lost = null;
          res.destroy();
          return false;
        }
        if (deaf && String(chunk).includes('"type":"agent"')) {
          // The line goes on: its queue waits for each piece to leave.
          write("", ...rest);
          return true;
        }
        return write(chunk, ...rest);
      }) as typeof res.write;
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-form-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      await pool.query(
        "INSERT INTO people (id, name, role, access, created_at) VALUES ($1, $2, $3, $4, 1)",
        [
          picked.id,
          picked.name,
          picked.role,
          { agents: [], channels: [], mode: "picked", sectors: [] },
        ]
      );
      await pool.query(
        "INSERT INTO roles (id, name, permissions, created_at, updated_at) VALUES ('role-agents', 'Agentes', '{manage_agents}', 1, 1)"
      );
      await pool.query(
        "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ($1, 'role-agents', 1)",
        [picked.id]
      );
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveChannels(pages, pool);
      await pages.start();
      // The server's sign-in, in short: whom the header names, or a phone's cookie.
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const cookie = req.headers.cookie?.replace(/^tucano=/u, "");
        const who = PEOPLE.get(String(req.headers["x-person"] ?? cookie));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        if (cookie !== undefined) {
          // What is written has to be readable here.
          delete req.headers["accept-encoding"];
          losing(res, who);
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      app = await phoneApp();
      boss = await openPage(origin, { "x-person": owner.id });
      closing.push(boss.close);
    }, 300_000);

    // Each phone hears only of its own test.
    const phones: PhoneStore[] = [];
    afterEach(() => {
      deaf = false;
      for (const phone of phones.splice(0)) {
        phone.stop();
      }
    });

    afterAll(async () => {
      for (const close of closing) {
        close();
      }
      await pages?.stop();
      http?.closeAllConnections();
      http?.close();
      await pool?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    const phoneOf = async (who: Person): Promise<PhoneStore> => {
      const store = new app.Store(
        { id: randomUUID(), origin, pin: null },
        who.id
      );
      phones.push(store);
      store.start();
      await waitFor("the phone opens", () => store.phase === "live");
      expect(store.managesAgents).toBeTruthy();
      return store;
    };
    const named = async (name: string): Promise<string[]> => {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM agents WHERE name = $1",
        [name]
      );
      return rows.map((row) => row.id);
    };
    const onServer = async (id: string): Promise<Agent | undefined> => {
      const { agents } = await boss.call<{ agents: Agent[] }>("snapshot");
      return agents.find((a) => a.id === id);
    };
    /** What the form does when its answer never comes, and the person taps again once the line is back. */
    const twice = async (
      who: Person,
      name: string
    ): Promise<{ id: string | null; problem: string | null }> => {
      const fields = { ...app.newAgent, instructions: "Escreva.", name };
      const store = await phoneOf(who);
      lost = { name, who };
      await expect(
        store.createAgent(fields, false, false)
      ).rejects.toMatchObject({ offline: true });
      expect(lost).toBeNull();
      await waitFor("the line is back", () => store.phase === "live");
      const id = await store.createAgent(fields, false, false);
      return { id, problem: store.problem };
    };

    it("goes on with the agent it made when the answer was lost, and makes no other", async () => {
      const { id } = await twice(owner, "Vera");
      await expect(named("Vera")).resolves.toStrictEqual([id]);
    }, 90_000);

    it("makes no other for who can't see the one it made, and says it was made, as the first answer would have", async () => {
      const { id, problem } = await twice(picked, "Nico");
      expect(id).toBeNull();
      expect(problem).toContain(
        "foi criado, mas você ainda não vê esse agente"
      );
      await expect(named("Nico")).resolves.toHaveLength(1);
    }, 90_000);

    it("tells a name in use apart from the other refusals, as the form is created and as it is changed", async () => {
      const store = await phoneOf(owner);
      await boss.call("createAgent", { name: "Rui" });
      const fields = { ...app.newAgent, instructions: "Escreva.", name: "Rui" };
      await expect(
        store.createAgent(fields, false, false)
      ).rejects.toMatchObject({ code: "name-taken", name: "NameTaken" });

      const { id } = await boss.call<Agent>("createAgent", { name: "Teo" });
      await waitFor("the phone hears of it", () => store.agent(id) !== null);
      const agent = store.agent(id);
      if (agent === null) {
        throw new Error("The phone doesn't have the agent");
      }
      const was = app.agentFields(agent);
      await expect(
        store.updateAgent(agent, was, { ...was, name: "Rui" })
      ).rejects.toMatchObject({ code: "name-taken", name: "NameTaken" });
      await expect(named("Rui")).resolves.toHaveLength(1);
    }, 90_000);

    it("asks before a role replaces the one someone else gave meanwhile, and replaces it when told to", async () => {
      const { id } = await boss.call<Agent>("createAgent", {
        name: "Lia",
        role: "Pesquisa",
      });
      const store = await phoneOf(owner);
      const live = (): PhoneAgent => {
        const agent = store.agent(id);
        if (agent === null) {
          throw new Error("The phone doesn't have the agent");
        }
        return agent;
      };
      const roleOf = async (): Promise<string | undefined> => {
        const { agents } = await boss.call<{ agents: Agent[] }>("snapshot");
        return agents.find((a) => a.id === id)?.role;
      };
      const was = app.agentFields(live());
      const now = { ...was, role: "Redação" };
      expect(app.overwritten(was, now, live())).toStrictEqual([]);

      await boss.call("updateAgent", { id, name: "Lia Nova", role: "Vendas" });
      await waitFor("the phone hears of it", () => live().name === "Lia Nova");
      expect(app.overwritten(was, now, live())).toStrictEqual(["role"]);
      await expect(roleOf()).resolves.toBe("Vendas");

      const chosen = [app.knownOf(app.agentFields(live()), ["role"])];
      expect(app.overwritten(was, now, live(), chosen)).toStrictEqual([]);
      await store.updateAgent(live(), was, now, () => {}, chosen);
      await expect(roleOf()).resolves.toBe("Redação");
      // What only the other person changed stays theirs.
      await waitFor("the phone hears of its own", () => {
        const { name, role } = app.agentFields(live());
        return name === "Lia Nova" && role === "Redação";
      });
    }, 90_000);

    it("asks before a save goes over a change the phone never heard of, and again when it changes once more", async () => {
      const { id } = await boss.call<Agent>("createAgent", {
        name: "Nina",
        role: "Pesquisa",
      });
      const store = await phoneOf(owner);
      const agent = agentOn(store, id);
      const was = app.agentFields(agent);
      const now = { ...was, role: "Redação" };
      const known: PhoneKnown[] = [];
      const save = async (): Promise<unknown> => {
        const saving = store.updateAgent(agent, was, now, () => {}, known);
        return await saving.catch((error: unknown) => error);
      };
      deaf = true;
      const asked = async (role: string): Promise<void> => {
        await boss.call("updateAgent", { id, role });
        expect(app.agentFields(agentOn(store, id)).role).not.toBe(role);
        const why = await save();
        await expect(onServer(id)).resolves.toMatchObject({ role });
        expect(why).toMatchObject({ fields: ["role"], theirs: { role } });
        // The person says that theirs goes over it.
        const theirs = app.agentFields(agentOn(store, id));
        known.push(app.knownOf(theirs, ["role"]));
      };
      await asked("Vendas");
      await asked("Suporte");
      await expect(save()).resolves.toBeUndefined();
      await expect(onServer(id)).resolves.toMatchObject({ role: "Redação" });
    }, 90_000);

    it("takes its own save for no one else's before the phone hears of it, and still asks about a field it did not save", async () => {
      const { id } = await boss.call<Agent>("createAgent", {
        instructions: "Pesquise.",
        name: "Olga",
        role: "Pesquisa",
      });
      const store = await phoneOf(owner);
      const agent = agentOn(store, id);
      const was = app.agentFields(agent);
      const known: PhoneKnown[] = [];
      const save = async (chosen: Partial<PhoneAgentFields>): Promise<void> => {
        const keep = (sent: PhoneKnown): void => {
          known.push(sent);
        };
        await store.updateAgent(agent, was, { ...was, ...chosen }, keep, known);
      };
      deaf = true;
      await save({ role: "Redação" });
      expect(app.agentFields(agentOn(store, id)).role).toBe("Pesquisa");
      await save({ role: "Revisão" });
      await expect(onServer(id)).resolves.toMatchObject({ role: "Revisão" });

      await boss.call("updateAgent", { id, instructions: "Venda." });
      await expect(
        save({ instructions: "Revise.", role: "Revisão" })
      ).rejects.toMatchObject({
        fields: ["instructions"],
        theirs: { instructions: "Venda." },
      });
      await expect(onServer(id)).resolves.toMatchObject({
        instructions: "Venda.",
      });
    }, 90_000);

    it("says each field it read as the server has it, and asks about none of them", async () => {
      const { id } = await boss.call<Agent>("createAgent", {
        instructions: "Pesquise.",
        look: { avatar: FACE, avatarFinish: "felt", color: "rose" },
        name: "Íris",
        role: "Pesquisa",
      });
      await pool.query(
        "UPDATE agents SET web = true, web_search = true, wiki = 'read', ai_provider = 'openai', ai_model = 'gone' WHERE id = $1",
        [id]
      );
      const store = await phoneOf(owner);
      const agent = agentOn(store, id);
      const was = app.agentFields(agent);
      expect(was.look.avatar).toBeTruthy();
      expect(was).toMatchObject({
        ai: { model: "gone", provider: "openai" },
        look: { avatarFinish: "felt", color: "rose" },
        web: true,
        webSearch: true,
        wiki: "read",
      });
      await store.updateAgent(agent, was, {
        ...was,
        ai: null,
        effort: "high",
        handle: "iris-nova",
        instructions: "Escreva.",
        look: { color: "teal" },
        name: "Íris Nova",
        role: "Redação",
        web: false,
        wiki: "none",
      });
      const saved = await onServer(id);
      expect(saved?.avatar).toBeUndefined();
      expect(saved).toMatchObject({
        color: "teal",
        effort: "high",
        handle: "iris-nova",
        instructions: "Escreva.",
        name: "Íris Nova",
        role: "Redação",
      });
      const { rows } = await pool.query(
        "SELECT web, web_search, wiki, ai_provider FROM agents WHERE id = $1",
        [id]
      );
      expect(rows).toStrictEqual([
        { ai_provider: null, web: false, web_search: false, wiki: "none" },
      ]);
    }, 90_000);

    it("asks before the web takes away the search someone else turned on", async () => {
      const { id } = await boss.call<Agent>("createAgent", { name: "Jade" });
      await pool.query("UPDATE agents SET web = true WHERE id = $1", [id]);
      const store = await phoneOf(owner);
      const agent = agentOn(store, id);
      const was = app.agentFields(agent);
      await pool.query("UPDATE agents SET web_search = true WHERE id = $1", [
        id,
      ]);
      const off = { ...was, web: false };
      await expect(store.updateAgent(agent, was, off)).rejects.toMatchObject({
        fields: ["web"],
      });
      const known = [app.knownOf(app.agentFields(agentOn(store, id)), ["web"])];
      await store.updateAgent(agent, was, off, () => {}, known);
      const saved = await onServer(id);
      expect(saved?.web ?? false).toBeFalsy();
    }, 90_000);

    it("asks about what someone else changed of the agent whose creation it goes on with", async () => {
      const fields = {
        ...app.newAgent,
        instructions: "Escreva.",
        name: "Zeca",
      };
      const store = await phoneOf(owner);
      lost = { name: "Zeca", who: owner };
      await expect(
        store.createAgent(fields, false, false)
      ).rejects.toMatchObject({ offline: true });
      await waitFor("the line is back", () => store.phase === "live");
      const [id = ""] = await named("Zeca");
      deaf = true;
      await boss.call("updateAgent", { id, role: "Vendas" });
      const mine = { ...fields, role: "Redação" };
      await expect(store.createAgent(mine, false, false)).rejects.toMatchObject(
        { fields: ["role"], theirs: { role: "Vendas" } }
      );
      await expect(onServer(id)).resolves.toMatchObject({ role: "Vendas" });
      const known = [{ role: "Vendas" }];
      await expect(store.createAgent(mine, false, false, known)).resolves.toBe(
        id
      );
      await expect(onServer(id)).resolves.toMatchObject({ role: "Redação" });
      await expect(named("Zeca")).resolves.toStrictEqual([id]);
    }, 90_000);

    it("keeps who someone else put in a channel and took out of it while a form was open", async () => {
      const make = async (name: string): Promise<string> => {
        const { id } = await boss.call<Agent>("createAgent", { name });
        return id;
      };
      const taken = await make("Bento");
      const left = await make("Caio");
      const theirs = await make("Davi");
      const mine = await make("Elis");
      const id = await boss.call<string>("createChannel", {
        agentIds: [taken, left],
        name: "colheita",
      });
      const store = await phoneOf(owner);
      const onPhone = (): string[] =>
        store.conversations.find((c) => c.id === id)?.members ?? [];
      const inChannel = async (): Promise<string[]> => {
        const { conversations } = await boss.call<{
          conversations: Conversation[];
        }>("snapshot");
        const now = conversations.find((c) => c.id === id);
        return (now?.members ?? []).toSorted();
      };
      await waitFor("the phone hears of the agent", () => {
        const agent = store.agent(mine);
        return agent !== null && onPhone().includes(left);
      });
      const agent = store.agent(mine);
      if (agent === null) {
        throw new Error("The phone doesn't have the agent");
      }
      // The page of an agent opens, and someone else changes the channel.
      const was = app.agentFields(agent);
      await boss.call("setChannelMembers", {
        add: [theirs],
        id,
        remove: [taken],
      });
      await waitFor("the phone hears of it", () => onPhone().includes(theirs));
      await store.updateAgent(agent, was, {
        ...was,
        channels: { add: [id], remove: [] },
      });
      await expect(inChannel()).resolves.toStrictEqual(
        [left, theirs, mine].toSorted()
      );

      // And the channel's own settings: what the other person puts back stays.
      await boss.call("setChannelMembers", { add: [taken], id });
      await store.changeAgents(id, { add: [], remove: [left] });
      await expect(inChannel()).resolves.toStrictEqual(
        [taken, theirs, mine].toSorted()
      );
    }, 90_000);

    it("tells by its no a server that takes only the whole list", async () => {
      const id = await boss.call<string>("createChannel", { name: "poda" });
      const store = await phoneOf(owner);
      // To one from before the changes, a change is a request without its list.
      await expect(store.request("setChannelMembers", { id })).rejects.toThrow(
        "(agentIds)"
      );
      const gone = store.changeAgents("gone", { add: ["x"], remove: [] });
      await expect(gone).rejects.toSatisfy(
        (e) => e instanceof Error && !e.message.includes("(agentIds)")
      );
    }, 90_000);
  }
);
