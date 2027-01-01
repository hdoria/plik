// Agents in a file, out of an installation on PostgreSQL and into it
// (docs/agent-transfer.md), through signed-in pages: who may, what goes, what a
// preview keeps, and what an import gives, which is nothing. Real PostgreSQL in
// Docker: only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { isRecord } from "../src/core/ai/service";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { CHANNEL_NAMES_LOCK } from "../src/core/postgres/channels";
import { pruneMade } from "../src/core/postgres/made-once";
import { RECEIPT_RETENTION_MS } from "../src/core/postgres/message-receipts";
import { NAME_LOCK } from "../src/core/postgres/person-names";
import { PostgresTeams } from "../src/core/postgres/teams";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { servePeople } from "../src/server/postgres-people";
import { accessSummary, EVERYTHING, withTeams } from "../src/shared/access";
import { AGENT_FILE, AGENT_FILE_OUT } from "../src/shared/agent-transfer";
import type {
  AgentFileExport,
  AgentFileImport,
  AgentFilePreview,
} from "../src/shared/agent-transfer";
import { AGENT_LIMITS } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import { FAILED } from "../src/shared/rpc";
import type { Snapshot } from "../src/shared/rpc";
import type {
  Agent,
  Person,
  PersonAccess,
  Routine,
  RoutineInput,
  Skill,
} from "../src/shared/types";
import {
  FULL,
  packageOf,
  SECRETS,
  templateOf,
} from "./helpers/openclaw-package";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneTeam } from "./helpers/phone-app";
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

const person = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const owner = person(FIXTURE.owner, "Ana", "owner");
// Everything a member has, and one role that manages agents.
const keeper = person("person-keeper", "Duda", "member");
const only = (agents: string[]): PersonAccess => ({
  agents,
  channels: [],
  mode: "picked",
  sectors: [],
});
// The same role, for two people who see only the agents picked for them. The
// sign-in reads what each sees; here it is enough that it is a selection.
const narrow = {
  ...person("person-narrow", "Enzo", "member"),
  access: only([]),
};
const alike = { ...person("person-alike", "Gil", "member"), access: only([]) };
const member = person(FIXTURE.member, "Bia", "member");
// A member with a selection, for a while an administrator.
const passing = {
  ...person("person-passing", "Igor", "member"),
  access: only([]),
};
const PEOPLE = new Map<string, Person>(
  [owner, keeper, narrow, alike, member, passing].map((p) => [p.id, p])
);

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

// The server's reason, as the phone's line throws it.
const reason = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error && "why" in error ? error.why : error;
  }
  return "ok";
};
// A file, as the phone's picker gives it.
const picked = (bytes: Uint8Array) => ({
  bytes: async () => await Promise.resolve(bytes),
  size: bytes.length,
});

const agentIn = (name: string, handle = name.toLowerCase()) => ({
  effort: "medium",
  handle,
  instructions: `Work as ${name}.`,
  look: { color: "teal" },
  name,
  role: "Support",
});
const fileOf = (
  agents: ReturnType<typeof agentIn>[],
  skills: Record<string, unknown>[] = []
): string =>
  JSON.stringify({ agents, format: "popos-agents", skills, version: 1 });
const file = (names: string[], skills?: Record<string, unknown>[]): string =>
  fileOf(
    names.map((name) => agentIn(name)),
    skills
  );
// As the page does: what it shows of a file, and the yes to that.
const shownIn = async (page: Page, text: string): Promise<AgentFilePreview> =>
  await page.call("previewAgentFile", { text, whole: true });
const yes = async (
  page: Page,
  text: string,
  plan?: string
): Promise<AgentFileImport> =>
  await page.call("importAgentFile", {
    text,
    whole: true,
    ...(plan !== undefined && { plan }),
  });
// The import as a page asks for it: of what it showed, when it could show it.
const send = async (
  page: Page,
  params: { clientId?: string; text: string; whole?: boolean }
): Promise<AgentFileImport> => {
  const { text, whole = false } = params;
  let seen: { plan?: string } = {};
  try {
    const { plan } = await page.call<AgentFilePreview>("previewAgentFile", {
      text,
      whole,
    });
    seen = { plan };
  } catch {
    // Refused, as the import should be.
  }
  return await page.call("importAgentFile", { ...params, ...seen });
};
const ask = async (
  page: Page,
  text: string,
  clientId: string
): Promise<AgentFileImport> => await send(page, { clientId, text });
const recipe = (name: string, agents: string[]) => ({
  agents,
  body: "1. Read the numbers.",
  description: "When asked for the week.",
  name,
});

const parsedFile = (text: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) {
    throw new Error("The file holds an object");
  }
  return value;
};

// The parts of a file of the second version, and one with them.
const roomIn = (name: string, agents: string[], over: object = {}) => ({
  agents,
  label: "",
  name,
  threads: false,
  topic: "",
  ...over,
});
const workIn = (name: string, agent: string, over: object = {}) => ({
  agent,
  name,
  prompt: `Do ${name}.`,
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
  shared: false,
  ...over,
});
const teamFile = (
  names: string[],
  channels: ReturnType<typeof roomIn>[],
  routines: ReturnType<typeof workIn>[]
): string =>
  JSON.stringify({
    agents: names.map((name) => agentIn(name)),
    channels,
    format: "popos-agents",
    routines,
    skills: [],
    version: 2,
  });

const room = async (
  page: Page,
  name: string,
  agentIds: string[],
  people?: string[]
): Promise<string> =>
  await page.call<string>("createChannel", {
    agentIds,
    name,
    ...(people && { people }),
  });
const routineOf = async (
  page: Page,
  input: Partial<RoutineInput>
): Promise<Routine> =>
  await page.call<Routine>("saveRoutine", {
    routine: {
      enabled: true,
      prompt: `Do ${input.name}.`,
      schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
      ...input,
    },
  });

const many = <T>(n: number, one: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => one(i));
const make = async (boss: Page, name: string): Promise<Agent> =>
  await boss.call<Agent>("createAgent", {
    instructions: `Be ${name}.`,
    name,
    wiki: "read",
  });
const bring = async (page: Page, names: string[]): Promise<string[]> => {
  const { agents } = await send(page, {
    text: file(names),
  });
  return agents.map(({ id }) => id);
};
// As a page that shows all of it asks.
const shownOf = async (page: Page, text: string): Promise<AgentFilePreview> =>
  await page.call<AgentFilePreview>("previewAgentFile", { text, whole: true });
const listed = async (page: Page): Promise<string[]> => {
  const { agents } = await page.call<Snapshot>("snapshot");
  return agents.map(({ id }) => id).toSorted();
};
// How many times a page was told of the people.
const rosters = (page: Page): number =>
  page.events().filter(({ type }) => type === "people").length;
// The last thing a page was told of someone.
const heardOf = (page: Page, who: Person): Person | undefined =>
  page
    .events()
    .flatMap((e) => (e.type === "people" ? e.people : []))
    .findLast(({ id }) => id === who.id);
const skill = async (
  boss: Page,
  name: string,
  agents: string[]
): Promise<Skill> =>
  await boss.call<Skill>("saveSkill", { skill: recipe(name, agents) });

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "agents in a file on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let base = "";
    const open: Page[] = [];

    const pageOf = async (who: Person): Promise<Page> => {
      const page = await openPage(base, { "x-person": who.id });
      open.push(page);
      return page;
    };
    const store = async (who: Person, access: object): Promise<void> => {
      await sql.query("UPDATE people SET access = $2 WHERE id = $1", [
        who.id,
        access,
      ]);
    };
    const select = async (who: Person, agents: string[]): Promise<void> => {
      await store(who, only(agents));
    };
    const selection = async (who: Person): Promise<PersonAccess | null> => {
      const { rows } = await sql.query<{ access: PersonAccess | null }>(
        "SELECT access FROM people WHERE id = $1",
        [who.id]
      );
      return rows[0]?.access ?? null;
    };
    // Whether they manage agents, and their pages hear of it.
    const manages = async (who: Person, on: boolean): Promise<void> => {
      await sql.query(
        on
          ? "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ($1, 'role-agents', 1)"
          : "DELETE FROM person_roles WHERE person_id = $1",
        [who.id]
      );
      await pages.peopleChanged();
    };
    const kept = async (): Promise<string> => {
      const { rows } = await sql.query<{ kept: string }>(
        "SELECT (SELECT count(*) FROM agents) || ' ' || (SELECT count(*) FROM skills) || ' ' || (SELECT count(*) FROM activity) AS kept"
      );
      return rows[0]?.kept ?? "";
    };
    const table = async <T extends object>(
      text: string,
      values: unknown[] = []
    ): Promise<T[]> => {
      const found = await sql.query<T>(text, values);
      return found.rows;
    };
    const teamHere = async (): Promise<unknown[]> =>
      await table(
        "SELECT name FROM routines UNION ALL SELECT '#' || name FROM conversations WHERE kind = 'channel' AND created_at > 1000000000000 ORDER BY name"
      );
    // How much there is of all that an import makes.
    const tally = async (): Promise<string> => {
      const [count] = await table<{ n: string }>(
        "SELECT concat_ws(' ', (SELECT count(*) FROM agents), (SELECT count(*) FROM conversations), (SELECT count(*) FROM routines), (SELECT count(*) FROM messages), (SELECT count(*) FROM activity)) AS n"
      );
      return count?.n ?? "";
    };
    // The same and the skills, each by its name.
    const amounts = async (): Promise<Record<string, string>> => {
      const [count = {}] = await table<Record<string, string>>(
        "SELECT (SELECT count(*) FROM agents) AS agents, (SELECT count(*) FROM skills) AS skills, (SELECT count(*) FROM routines) AS routines, (SELECT count(*) FROM conversations) AS conversations, (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM activity) AS activity"
      );
      return count;
    };
    // While members may, or may not, do one thing.
    const may = async (
      permission: string,
      on: boolean,
      what: () => Promise<void>
    ): Promise<void> => {
      const change = async (add: boolean): Promise<void> => {
        await sql.query(
          `UPDATE member_permissions SET permissions = ${add ? "array_append" : "array_remove"}(permissions, $1)`,
          [permission]
        );
      };
      await change(on);
      try {
        await what();
      } finally {
        await change(!on);
      }
    };
    const allHere = async (): Promise<string> =>
      `${await kept()} ${await tally()}`;
    // While this person is an administrator.
    const asAdmin = async (
      who: Person,
      what: () => Promise<void>
    ): Promise<void> => {
      const role = async (is: Person["role"]): Promise<void> => {
        await sql.query("UPDATE people SET role = $2 WHERE id = $1", [
          who.id,
          is,
        ]);
      };
      await role("admin");
      try {
        await what();
      } finally {
        await role(who.role);
      }
    };
    // Until so many are held back by a lock.
    const heldBack = async (what: string, n: number): Promise<void> => {
      await waitFor(what, async () => {
        const { rows } = await sql.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        );
        return rows[0]?.n === n;
      });
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-files-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO roles (id, name, permissions, created_at, updated_at) VALUES ('role-agents', 'Agents', '{manage_agents}', 1, 1)"
      );
      for (const { id, name, role } of [keeper, narrow, alike, passing]) {
        await sql.query(
          "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, $3, 1)",
          [id, name, role]
        );
        await sql.query(
          "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ($1, 'role-agents', 1)",
          [id]
        );
      }
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveChannels(pages, pool);
      servePeople(pages, pool);
      await pages.start();
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        // The server's sign-in, in short: whom the header names, or a phone's cookie.
        const who = PEOPLE.get(
          String(
            req.headers["x-person"] ??
              req.headers.cookie?.replace(/^tucano=/u, "")
          )
        );
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      const { port } = http.address() as AddressInfo;
      base = `http://127.0.0.1:${port}`;
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM skills");
      await sql.query("DELETE FROM agents");
    });

    afterAll(async () => {
      for (const page of open) {
        page.close();
      }
      await pages?.stop();
      http?.closeAllConnections();
      http?.close();
      await pool?.end();
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("is only for whoever manages agents", async () => {
      const boss = await pageOf(owner);
      const agent = await make(boss, "Faro");
      const other = await pageOf(member);
      const text = file(["Lia"]);
      const before = await kept();
      for (const [method, input] of [
        ["exportAgents", { agentIds: [agent.id] }],
        ["previewAgentFile", { text }],
        ["importAgentFile", { text }],
        // A file that isn't one says nothing else to who may not.
        ["importAgentFile", { text: "{" }],
      ] as const) {
        await expect(refusal(other.call(method, input))).resolves.toBe(
          L("server.postgresAgents.notAllowed")
        );
      }
      await expect(kept()).resolves.toBe(before);

      // Whoever sees some agents takes out only those, and can't tell another
      // from one that isn't there.
      const secret = await make(boss, "Secret");
      await select(narrow, [agent.id]);
      const some = await pageOf(narrow);
      const one = await some.call<AgentFileExport>("exportAgents", {
        agentIds: [agent.id],
      });
      expect(one.agents).toStrictEqual(["Faro"]);
      for (const agentIds of [
        [secret.id],
        [agent.id, secret.id],
        ["nobody"],
        [],
      ]) {
        await expect(
          refusal(some.call("exportAgents", { agentIds }))
        ).resolves.toBe(L("server.postgresAgents.notFound"));
      }
    });

    it("takes out the agents and their skills, and nothing of the rest", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      const lia = await make(boss, "Lia");
      await boss.call("updateAgent", {
        id: faro.id,
        instructions: "Send doubts to Duda, at duda@example.com.",
      });
      await skill(boss, "of-all", []);
      await skill(boss, "of-both", [faro.id, lia.id]);
      await skill(boss, "of-lia", [lia.id]);
      const old = await skill(boss, "old-one", [faro.id]);
      await boss.call("archiveSkill", {
        archived: true,
        expectedAt: old.updatedAt,
        id: old.id,
      });
      const out = await boss.call<AgentFileExport>("exportAgents", {
        agentIds: [faro.id],
      });
      expect(out.agents).toStrictEqual(["Faro"]);
      expect(out.skills).toStrictEqual(["of-all", "of-both"]);
      expect(JSON.parse(out.text)).toStrictEqual({
        agents: [
          {
            effort: "low",
            handle: "faro",
            instructions: "Send doubts to Duda, at duda@example.com.",
            // The color everyone sees here, which comes from its id.
            look: { color: faro.color },
            name: "Faro",
            role: "",
          },
        ],
        format: "popos-agents",
        skills: [recipe("of-all", ["faro"]), recipe("of-both", ["faro"])],
        version: 1,
      });
      expect(out.text).not.toMatch(/lia|pomar/iu);
      expect(out.findings).toStrictEqual([
        { kind: "email", text: "duda@example.com", where: "Faro" },
        { kind: "person", text: "Duda", where: "Faro" },
        { kind: "person", text: "duda", where: "Faro" },
      ]);
    });

    it("gives imported agents a free handle when theirs mentions the channel", async () => {
      const boss = await pageOf(owner);
      const preview = await boss.call<AgentFilePreview>("previewAgentFile", {
        text: file(["Everyone", "All"]),
      });
      expect(preview.agents.map(({ handle }) => handle)).toStrictEqual([
        "everyone-2",
        "all-2",
      ]);
    });

    it("shows what would come in, and keeps none of it", async () => {
      const boss = await pageOf(owner);
      await make(boss, "Faro");
      await skill(boss, "week", []);
      const before = await kept();
      const text = file(
        ["Faro", "Duda", "Lia"],
        [recipe("week", ["faro", "lia"])]
      );
      const preview = await boss.call<AgentFilePreview>("previewAgentFile", {
        text,
      });
      expect(
        preview.agents.map(({ handle, name, skills, was }) => ({
          handle,
          name,
          skills,
          was,
        }))
      ).toStrictEqual([
        { handle: "faro-2", name: "Faro 2", skills: ["week-2"], was: "Faro" },
        // Someone here is called Duda.
        { handle: "duda-2", name: "Duda 2", skills: [], was: "Duda" },
        { handle: "lia", name: "Lia", skills: ["week-2"], was: undefined },
      ]);
      expect(preview.agents[2]).toMatchObject({
        effort: "medium",
        instructions: "Work as Lia.",
        look: { color: "teal" },
        role: "Support",
      });
      expect(preview.skills).toStrictEqual([
        {
          body: "1. Read the numbers.",
          description: "When asked for the week.",
          name: "week-2",
          was: "week",
        },
      ]);
      expect(preview.left).toStrictEqual([]);
      await expect(kept()).resolves.toBe(before);
    });

    it("brings them in test, with access to nothing, and their skills for them alone", async () => {
      const boss = await pageOf(owner);
      const other = await pageOf(member);
      const faro = await make(boss, "Faro");
      const made = await send(boss, {
        text: file(["Faro", "Lia"], [recipe("week", ["faro"])]),
      });
      expect(made.agents.map(({ name }) => name)).toStrictEqual([
        "Faro 2",
        "Lia",
      ]);
      expect(made.skills).toBe(1);
      const ids = made.agents.map(({ id }) => id);
      const { rows } = await sql.query(
        "SELECT name, handle, role, effort, instructions, look, testing, wiki, ai_provider, ai_model, ai_account, created_by FROM agents WHERE id = ANY($1) ORDER BY name",
        [ids]
      );
      const nothing = {
        ai_account: null,
        ai_model: null,
        ai_provider: null,
        created_by: owner.id,
        testing: true,
        wiki: "none",
      };
      expect(rows).toStrictEqual([
        {
          ...nothing,
          effort: "medium",
          handle: "faro-2",
          instructions: "Work as Faro.",
          look: { color: "teal" },
          name: "Faro 2",
          role: "Support",
        },
        {
          ...nothing,
          effort: "medium",
          handle: "lia",
          instructions: "Work as Lia.",
          look: { color: "teal" },
          name: "Lia",
          role: "Support",
        },
      ]);
      const recipes = await boss.call<Skill[]>("listSkills");
      expect(
        recipes.map(({ agents, name }) => ({ agents, name }))
      ).toStrictEqual([{ agents: [ids[0]], name: "week" }]);
      const routines = await sql.query(
        "SELECT 1 FROM routines WHERE agent_id = ANY($1)",
        [ids]
      );
      const channels = await sql.query(
        "SELECT 1 FROM conversations WHERE agent_ids && $1",
        [ids]
      );
      expect([routines.rowCount, channels.rowCount]).toStrictEqual([0, 0]);
      // Whoever manages agents has them on the page at once.
      await waitFor("the skills", () =>
        boss.events().some(({ type }) => type === "skills_changed")
      );
      expect(
        boss
          .events()
          .flatMap((event) => (event.type === "agent" ? [event.agent.id] : []))
      ).toStrictEqual(expect.arrayContaining(ids));
      // The one that was here is as it was, and no one else hears of the new.
      expect(ids).not.toContain(faro.id);
      const told = JSON.stringify([
        other.events(),
        await other.call("snapshot"),
      ]);
      for (const id of ids) {
        expect(told).not.toContain(id);
      }
      expect(told).not.toContain("Work as");
    });

    it("numbers only a name in use, and keeps the number within its limit", async () => {
      const boss = await pageOf(owner);
      const long = `L${"i".repeat(39)}`;
      const text = fileOf(
        [agentIn("Ay-", "a-"), agentIn(long, "x".repeat(32))],
        [recipe("w".repeat(40), ["a-"])]
      );
      const handles = async (): Promise<string[]> => {
        await send(boss, { text });
        const { rows } = await sql.query<{ handle: string; name: string }>(
          "SELECT handle, name FROM agents ORDER BY handle"
        );
        return rows.map(({ handle, name }) => `${name} @${handle}`);
      };
      const first = [`Ay- @a-`, `${long} @${"x".repeat(32)}`];
      await expect(handles()).resolves.toStrictEqual(first);
      const all = await handles();
      expect(all).toHaveLength(4);
      expect(all).toStrictEqual(
        expect.arrayContaining([
          ...first,
          "Ay 2 @a-2",
          `${long.slice(0, 38)} 2 @${"x".repeat(30)}-2`,
        ])
      );
      const recipes = await boss.call<Skill[]>("listSkills");
      expect(recipes.map(({ name }) => name).toSorted()).toStrictEqual([
        `${"w".repeat(38)}-2`,
        "w".repeat(40),
      ]);
    });

    it("leaves the skills out for whoever can't add to the library", async () => {
      const helper = await pageOf(keeper);
      const text = file(["Lia"], [recipe("week", ["lia"])]);
      const preview = await helper.call<AgentFilePreview>("previewAgentFile", {
        text,
      });
      expect([preview.left, preview.skills]).toStrictEqual([["skills"], []]);
      await expect(send(helper, { text })).resolves.toMatchObject({
        agents: [{ name: "Lia" }],
        skills: 0,
      });
      const { rowCount } = await sql.query("SELECT 1 FROM skills");
      expect(rowCount).toBe(0);
    });

    it("gives whoever sees some agents the ones they bring, on the page already open", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      const secret = await make(boss, "Secret");
      await select(narrow, [faro.id]);
      await select(alike, [faro.id]);
      const some = await pageOf(narrow);
      const [same, other] = [await pageOf(alike), await pageOf(member)];
      const ids = await bring(some, ["Lia", "Nilo"]);
      const [lia = "", nilo = ""] = ids;
      await expect(selection(narrow)).resolves.toStrictEqual(
        only([faro.id, lia, nilo])
      );
      await waitFor("the agents and what they see now", () => {
        const news = new Set(
          some.events().flatMap((e) => (e.type === "agent" ? [e.agent.id] : []))
        );
        const mine = new Set(heardOf(some, narrow)?.access?.agents);
        return ids.every((id) => news.has(id) && mine.has(id));
      });
      await expect(listed(some)).resolves.toStrictEqual(
        [faro.id, ...ids].toSorted()
      );
      for (const [method, input] of [
        ["openDm", { agentId: lia }],
        ["updateAgent", { id: lia, role: "Sales" }],
        ["exportAgents", { agentIds: ids }],
        ["releaseAgent", { id: lia }],
      ] as const) {
        expect([method, await refusal(some.call(method, input))]).toStrictEqual(
          [method, "ok"]
        );
      }

      // No other agent comes with them, and no one else gets these: not someone
      // with the same role and selection, not even after the release.
      await expect(
        refusal(some.call("openDm", { agentId: secret.id }))
      ).resolves.toBe(L("server.postgresAgents.notFound"));
      for (const id of ids) {
        for (const method of ["updateAgent", "releaseAgent"]) {
          await expect(refusal(same.call(method, { id }))).resolves.toBe(
            L("server.postgresAgents.notFound")
          );
        }
      }
      await expect(listed(same)).resolves.toStrictEqual([faro.id]);
      await expect(listed(other)).resolves.toStrictEqual(
        [faro.id, secret.id, lia].toSorted()
      );
      expect(JSON.stringify([same.events(), other.events()])).not.toContain(
        nilo
      );
      await expect(selection(alike)).resolves.toStrictEqual(only([faro.id]));

      // Whoever sees every agent has no selection to add them to.
      await bring(await pageOf(keeper), ["Rita"]);
      await expect(selection(keeper)).resolves.toBeNull();
    });

    it("takes them from whoever stops managing agents, until the permission or the release", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      await select(narrow, [faro.id]);
      const before = await pageOf(narrow);
      const ids = await bring(before, ["Lia", "Nilo"]);
      const [lia = "", nilo = ""] = ids;
      const dm = await before.call<string>("openDm", { agentId: lia });
      const roster = async (): Promise<Person | undefined> => {
        const { people } = await boss.call<Snapshot>("snapshot");
        return people.find(({ id }) => id === narrow.id);
      };
      await expect(roster()).resolves.not.toHaveProperty("sees");

      await manages(narrow, false);
      const without = await pageOf(narrow);
      await expect(listed(without)).resolves.toStrictEqual([faro.id]);
      const { conversations } = await without.call<Snapshot>("snapshot");
      expect(conversations.map(({ id }) => id)).not.toContain(dm);
      await expect(
        refusal(without.call("openDm", { agentId: lia }))
      ).resolves.toBe(L("server.postgresAgents.notFound"));
      expect(
        JSON.stringify([without.events(), await without.call("snapshot")])
      ).not.toContain(lia);
      // What was given stays, and an administrator is told what they see.
      await expect(roster()).resolves.toMatchObject({
        access: only([faro.id, ...ids]),
        sees: only([faro.id]),
      });

      await manages(narrow, true);
      await expect(listed(await pageOf(narrow))).resolves.toStrictEqual(
        [faro.id, ...ids].toSorted()
      );
      await manages(narrow, false);
      const waiting = await pageOf(narrow);
      await boss.call("releaseAgent", { id: nilo });
      await waitFor("the release, on a page already open", () => {
        const seen = heardOf(waiting, narrow)?.access?.agents;
        return seen?.includes(nilo) === true && seen.length === 2;
      });
      await expect(listed(waiting)).resolves.toStrictEqual(
        [faro.id, nilo].toSorted()
      );
      await waitFor(
        "the administrator to hear what they see",
        () => heardOf(boss, narrow)?.sees?.agents.includes(nilo) === true
      );
      // With a conversation to show again, their page opens anew instead.
      await boss.call("releaseAgent", { id: lia });
      await waitFor("the page to open again", () => waiting.ended());
      const again = await pageOf(narrow);
      const now = await again.call<Snapshot>("snapshot");
      expect(now.agents.map(({ id }) => id).toSorted()).toStrictEqual(
        [faro.id, ...ids].toSorted()
      );
      expect(now.conversations.map(({ id }) => id)).toContain(dm);
      await manages(narrow, true);
    });

    it("keeps them through a time as administrator, when the selection waits", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      const secret = await make(boss, "Secret");
      await select(passing, [faro.id]);
      // As the server changes it: a list of people read before is not sent.
      await boss.call("setRole", { id: passing.id, role: "admin" });
      PEOPLE.set(passing.id, { ...passing, role: "admin" });
      const chief = await pageOf(passing);
      const [lia = "", nilo = ""] = await bring(chief, ["Lia", "Nilo"]);
      // Only what they import: one made by hand, or that was here, stays out.
      const rita = await make(chief, "Rita");
      await expect(selection(passing)).resolves.toStrictEqual(
        only([faro.id, lia, nilo])
      );
      // Meanwhile they see every agent, as any administrator.
      await expect(listed(chief)).resolves.toStrictEqual(
        [faro.id, secret.id, lia, nilo, rita.id].toSorted()
      );
      await boss.call("releaseAgent", { id: nilo });

      await boss.call("setRole", { id: passing.id, role: "member" });
      PEOPLE.set(passing.id, passing);
      // A member without the permission sees none in test, not even theirs.
      const without = await pageOf(passing);
      await expect(listed(without)).resolves.toStrictEqual(
        [faro.id, nilo].toSorted()
      );
      const now = await without.call("snapshot");
      const told = JSON.stringify([without.events(), now]);
      for (const id of [lia, secret.id, rita.id]) {
        expect(told).not.toContain(id);
      }
      await manages(passing, true);
      const again = await pageOf(passing);
      await expect(listed(again)).resolves.toStrictEqual(
        [faro.id, lia, nilo].toSorted()
      );
      await expect(
        refusal(again.call("releaseAgent", { id: lia }))
      ).resolves.toBe("ok");
      for (const { id } of [secret, rita]) {
        await expect(
          refusal(again.call("openDm", { agentId: id }))
        ).resolves.toBe(L("server.postgresAgents.notFound"));
      }
    });

    it("adds to nothing but a selection, and to one it can't read only what came in", async () => {
      const boss = await pageOf(owner);
      const secret = await make(boss, "Secret");
      // Everything, written out instead of left empty.
      await store(narrow, EVERYTHING);
      await bring(await pageOf(narrow), ["Lia"]);
      await expect(selection(narrow)).resolves.toStrictEqual(EVERYTHING);

      const { agents: _none, ...without } = only([]);
      for (const access of [
        without,
        { ...without, agents: null },
        { ...without, agents: secret.id },
        { ...without, agents: { [secret.id]: true } },
      ]) {
        await store(narrow, access);
        const some = await pageOf(narrow);
        await expect(listed(some)).resolves.toStrictEqual([]);
        const ids = await bring(some, ["Nilo"]);
        await expect(selection(narrow)).resolves.toStrictEqual(only(ids));
        await expect(listed(some)).resolves.toStrictEqual(ids);
      }
    });

    it("sends the people again only to who the import or the release gave something, and who looks after them", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      await select(narrow, [faro.id]);
      await select(alike, [faro.id]);
      const some = await pageOf(narrow);
      // One sees the same selection without what came in, the other everything.
      const rest = [await pageOf(alike), await pageOf(member)];
      const before = rest.map(rosters);
      // One goes out to every page at once, and an answer comes after it.
      const quiet = async (): Promise<void> => {
        for (const page of rest) {
          await page.call("snapshot");
        }
        expect(rest.map(rosters)).toStrictEqual(before);
      };
      const [lia = ""] = await bring(some, ["Lia"]);
      await waitFor(
        "the import",
        () =>
          heardOf(some, narrow)?.access?.agents.includes(lia) === true &&
          heardOf(boss, narrow)?.access?.agents.includes(lia) === true
      );
      await quiet();
      const heard = [some, boss].map(rosters);
      await boss.call("releaseAgent", { id: lia });
      await waitFor("the release", () =>
        [some, boss].every((page, i) => rosters(page) > (heard[i] ?? 0))
      );
      await quiet();
    });

    it("counts the same agents for someone as the list of what they see", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      await select(narrow, [faro.id]);
      const teams = new PostgresTeams(pool);
      const said = async (): Promise<{ agents: number; line: string }> => {
        const { agents, people } = await boss.call<Snapshot>("snapshot");
        const who = people.find(({ id }) => id === narrow.id);
        const read = await teams.effectiveAccess(owner.id, narrow.id);
        return {
          agents: read.agents.length,
          line: accessSummary(who && withTeams(who), agents, []),
        };
      };
      const one = {
        agents: 1,
        line: L("shared.access.seesParts", {
          parts: L("shared.access.n1Agent"),
        }),
      };
      await expect(said()).resolves.toStrictEqual(one);
      const [lia = "", nilo = ""] = await bring(await pageOf(narrow), [
        "Lia",
        "Nilo",
      ]);
      await expect(said()).resolves.toStrictEqual(one);
      await manages(narrow, false);
      await expect(said()).resolves.toStrictEqual(one);
      await manages(narrow, true);
      await boss.call("releaseAgent", { id: lia });
      const two = {
        agents: 2,
        line: L("shared.access.seesParts", {
          parts: L("shared.access.teamAgents", { team: 2 }),
        }),
      };
      await expect(said()).resolves.toStrictEqual(two);
      // Deleted, still in test, it counts for nothing.
      await boss.call("archiveAgent", { archived: true, id: nilo });
      await boss.call("deleteAgent", { id: nilo });
      await expect(said()).resolves.toStrictEqual(two);
    });

    it("leaves one deleted in test to whoever had it, and unknown to the others", async () => {
      const boss = await pageOf(owner);
      await select(narrow, []);
      await select(alike, []);
      const some = await pageOf(narrow);
      const others = [await pageOf(alike), await pageOf(member)];
      const [lia = ""] = await bring(some, ["Lia"]);
      const dm = await some.call<string>("openDm", { agentId: lia });
      await boss.call("archiveAgent", { archived: true, id: lia });
      await boss.call("deleteAgent", { id: lia });

      // Their conversation goes on, under its name.
      const again = await pageOf(narrow);
      const now = await again.call<Snapshot>("snapshot");
      expect(now.conversations.map(({ id }) => id)).toContain(dm);
      expect(now.agents).toMatchObject([
        { deleted: true, id: lia, name: "Lia" },
      ]);
      for (const page of [
        ...others,
        await pageOf(alike),
        await pageOf(member),
      ]) {
        // The answer comes after whatever news was on its way.
        const opening = await page.call("snapshot");
        const told = JSON.stringify([page.events(), opening]);
        expect(told).not.toContain(lia);
        expect(told).not.toContain("Lia");
      }
      // Without the permission, it isn't there for them either.
      await manages(narrow, false);
      await expect(listed(await pageOf(narrow))).resolves.toStrictEqual([]);
      await manages(narrow, true);
    });

    it("keeps them when an administrator changes the selection, where they don't show", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      const rita = await make(boss, "Rita");
      await select(narrow, [faro.id]);
      const [lia = ""] = await bring(await pageOf(narrow), ["Lia"]);
      const administration = new PostgresAdministration(pool);
      const change = async (next: string[], was: string[]): Promise<string> =>
        await refusal(
          administration.setPersonAccess(
            owner.id,
            narrow.id,
            only(next),
            Date.now(),
            only(was)
          )
        );
      // The editor has the released ones alone, before and after.
      await expect(change([rita.id], [faro.id])).resolves.toBe("ok");
      await expect(selection(narrow)).resolves.toStrictEqual(
        only([rita.id, lia])
      );
      // One in test still can't be picked for anyone by hand.
      await expect(change([rita.id, lia], [rita.id])).resolves.not.toBe("ok");
      await boss.call("releaseAgent", { id: lia });
      await expect(change([rita.id], [rita.id, lia])).resolves.toBe("ok");
      await expect(selection(narrow)).resolves.toStrictEqual(only([rita.id]));
    });

    it("is all or nothing", async () => {
      const boss = await pageOf(owner);
      const text = file(["Faro", "Lia"], [recipe("week", ["lia"])]);
      const before = await kept();
      const news = boss.events().length;
      await sql.query(
        "ALTER TABLE skills ADD CONSTRAINT no_week CHECK (name <> 'week')"
      );
      await expect(refusal(send(boss, { text }))).resolves.not.toBe("ok");
      await sql.query("ALTER TABLE skills DROP CONSTRAINT no_week");
      await expect(kept()).resolves.toBe(before);
      expect(
        boss
          .events()
          .slice(news)
          .filter(({ type }) => type === "agent" || type === "skills_changed")
      ).toStrictEqual([]);

      await sql.query(
        "INSERT INTO agents (id, name, handle, instructions, wiki, created_by, created_at, updated_at) SELECT 'full-' || n, 'Full ' || n, 'full-' || n, '', 'none', $1, 1, 1 FROM generate_series(1, $2::int) n",
        [owner.id, AGENT_LIMITS.agents - 1]
      );
      const full = await kept();
      for (const method of ["previewAgentFile", "importAgentFile"] as const) {
        await expect(refusal(boss.call(method, { text }))).resolves.toBe(
          L("server.postgresAgents.limit")
        );
      }
      await expect(kept()).resolves.toBe(full);
      await expect(refusal(send(boss, { text: file(["Lia"]) }))).resolves.toBe(
        "ok"
      );
    });

    it("gives different names to the same file brought twice at once", async () => {
      const boss = await pageOf(owner);
      const text = file(["Faro"], [recipe("week", ["faro"])]);
      const both = await Promise.all(
        [boss, await pageOf(owner)].map(
          async (page) => await send(page, { text })
        )
      );
      const names = both.flatMap(({ agents }) => agents.map((a) => a.name));
      expect(names.toSorted()).toStrictEqual(["Faro", "Faro 2"]);
      const recipes = await boss.call<Skill[]>("listSkills");
      expect(recipes.map(({ name }) => name)).toStrictEqual(["week", "week-2"]);
      expect(new Set(recipes.flatMap(({ agents }) => agents)).size).toBe(2);
    });

    it("asks again who imports, whatever they had seen", async () => {
      const helper = await pageOf(keeper);
      const text = file(["Lia"]);
      await helper.call("previewAgentFile", { text });
      await sql.query("DELETE FROM person_roles WHERE person_id = $1", [
        keeper.id,
      ]);
      await expect(refusal(send(helper, { text }))).resolves.toBe(
        L("server.postgresAgents.notAllowed")
      );
      await sql.query(
        "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ($1, 'role-agents', 1)",
        [keeper.id]
      );
    });

    describe("between the preview and the yes", () => {
      const CHANGED = L("core.agentTransfer.changed");
      const UNMARKED = L("core.agentTransfer.unmarked");
      const everything = JSON.stringify({
        agents: [agentIn("Lia")],
        channels: [roomIn("sales", ["lia"])],
        format: "popos-agents",
        routines: [
          workIn("In it", "lia", { channel: "sales" }),
          workIn("Alone", "lia"),
        ],
        skills: [recipe("week", ["lia"])],
        version: 2,
      });
      beforeEach(async () => {
        await sql.query("DELETE FROM routines");
        await sql.query(
          "DELETE FROM conversations WHERE kind = 'channel' AND created_at > 1000000000000"
        );
      });

      it("brings no skill that the preview left out", async () => {
        const helper = await pageOf(keeper);
        const text = file(["Lia"], [recipe("week", ["lia"])]);
        const shown = await shownIn(helper, text);
        expect([shown.left, shown.skills]).toStrictEqual([["skills"], []]);
        const before = await allHere();
        await asAdmin(keeper, async () => {
          await expect(yes(helper, text, shown.plan)).rejects.toMatchObject({
            code: "plan-changed",
            message: CHANGED,
          });
          // A page from before this says nothing of what it showed.
          await expect(yes(helper, text)).rejects.toMatchObject({
            code: "plan-changed",
            message: UNMARKED,
          });
          await expect(allHere()).resolves.toBe(before);
          // Shown now, it comes in.
          const { plan, skills } = await shownIn(helper, text);
          expect(skills).toMatchObject([{ name: "week" }]);
          await expect(yes(helper, text, plan)).resolves.toMatchObject({
            agents: [{ name: "Lia" }],
            skills: 1,
          });
        });
      });

      it("brings no channel and no routine that the preview left out", async () => {
        const helper = await pageOf(keeper);
        const text = teamFile(
          ["Lia"],
          [roomIn("sales", ["lia"])],
          [workIn("In it", "lia", { channel: "sales" }), workIn("Alone", "lia")]
        );
        const before = await allHere();
        const given = async (permission: string, why: string) => {
          const shown: AgentFilePreview[] = [];
          await may(permission, false, async () => {
            shown.push(await shownIn(helper, text));
          });
          expect(shown).toMatchObject([{ stays: [{ why }] }]);
          await expect(yes(helper, text, shown[0]?.plan)).rejects.toMatchObject(
            { code: "plan-changed", message: CHANGED }
          );
          await expect(yes(helper, text)).rejects.toMatchObject({
            message: UNMARKED,
          });
        };
        await given("create_channels", "no-channels");
        await given("talk_to_agents", "no-routines");
        await expect(allHere()).resolves.toBe(before);
        const { plan } = await shownIn(helper, text);
        await expect(yes(helper, text, plan)).resolves.toMatchObject({
          channels: 1,
          routines: 2,
        });
      });

      it("brings the agents, and no more, for an app that doesn't say what it showed", async () => {
        const helper = await pageOf(keeper);
        const text = teamFile(
          ["Lia"],
          [roomIn("sales", ["lia"])],
          [workIn("Alone", "lia")]
        );
        await asAdmin(keeper, async () => {
          await expect(
            helper.call("importAgentFile", { text })
          ).resolves.toMatchObject({
            agents: [{ name: "Lia" }],
            channels: 0,
            routines: 0,
            skills: 0,
          });
        });
        await expect(teamHere()).resolves.toStrictEqual([]);
      });

      it("says so when what it showed can't come any more", async () => {
        const helper = await pageOf(keeper);
        const team = teamFile(["Lia"], [roomIn("sales", ["lia"])], []);
        const { channels, plan } = await shownIn(helper, team);
        expect(channels).toHaveLength(1);
        const text = file(["Lia"], [recipe("week", ["lia"])]);
        const shown: AgentFilePreview[] = [];
        await asAdmin(keeper, async () => {
          shown.push(await shownIn(helper, text));
        });
        expect(shown[0]?.skills).toHaveLength(1);
        const before = await allHere();
        await may("create_channels", false, async () => {
          await expect(yes(helper, team, plan)).rejects.toMatchObject({
            message: CHANGED,
          });
        });
        await expect(yes(helper, text, shown[0]?.plan)).rejects.toMatchObject({
          message: CHANGED,
        });
        await expect(allHere()).resolves.toBe(before);
      });

      it("takes the yes to one file for no other, nor for more of the same", async () => {
        const boss = await pageOf(owner);
        const { plan } = await shownIn(boss, everything);
        const other = everything.replace(
          "Read the numbers",
          "Send the numbers"
        );
        const agents = await boss.call<AgentFilePreview>("previewAgentFile", {
          text: everything,
        });
        const before = await allHere();
        await expect(yes(boss, other, plan)).rejects.toMatchObject({
          message: CHANGED,
        });
        await expect(yes(boss, everything, agents.plan)).rejects.toMatchObject({
          message: CHANGED,
        });
        await expect(allHere()).resolves.toBe(before);
      });

      it("goes on when only a name was taken meanwhile, and once when asked again", async () => {
        const boss = await pageOf(owner);
        const { plan } = await shownIn(boss, everything);
        await make(boss, "Lia");
        await skill(boss, "week", []);
        await room(boss, "sales", []);
        const asked = {
          clientId: "meanwhile",
          plan,
          text: everything,
          whole: true,
        };
        const made = await boss.call<AgentFileImport>("importAgentFile", asked);
        expect(made).toMatchObject({
          agents: [{ name: "Lia 2" }],
          channels: 1,
          routines: 2,
          skills: 1,
        });
        const after = await allHere();
        // The answer was lost, and by now another preview says something else.
        await expect(
          boss.call("importAgentFile", { ...asked, plan: "another" })
        ).resolves.toStrictEqual(made);
        await expect(allHere()).resolves.toBe(after);
      });
    });

    it("goes out of the person's phone and comes back in, through the app's own line", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      const { ExportDesk, ImportDesk, Link, fetchHttp } = await phoneApp();
      const phoneOf = (
        who: Person
      ): { hangUp: () => void; team: PhoneTeam } => {
        const link = new Link(base, who.id, null, undefined, fetchHttp);
        const team: PhoneTeam = {
          agents: [faro],
          reload: async () => {
            const { agents } = await boss.call<Snapshot>("snapshot");
            team.agents = agents;
          },
          request: link.call.bind(link),
        };
        return { hangUp: link.incoming(() => {}), team };
      };
      const mine = phoneOf(owner);
      const other = phoneOf(member);
      try {
        const out = new ExportDesk(mine.team, faro.id);
        await out.prepare();
        expect(out.file?.name).toBe("agent-faro.json");
        expect(out.file?.agents).toStrictEqual(["Faro"]);
        const taken = new TextEncoder().encode(out.file?.text);

        // A preview keeps nothing, and says the name it will have here.
        const before = await kept();
        const desk = new ImportDesk(mine.team);
        await desk.pick(picked(taken));
        expect(desk.preview?.agents).toMatchObject([
          { name: "Faro 2", was: "Faro" },
        ]);
        expect(desk.preview?.agents[0]?.instructions).toBe("Be Faro.");
        await expect(kept()).resolves.toBe(before);
        await desk.confirm();
        expect(desk.done?.map(({ name }) => name)).toStrictEqual(["Faro 2"]);
        await expect(listed(boss)).resolves.toStrictEqual(
          [faro.id, ...(desk.done ?? []).map(({ id }) => id)].toSorted()
        );

        // Cut short, not a file of agents, of a version to come, or a picture: the
        // server's reason, and nothing comes in.
        const now = await kept();
        for (const bytes of [
          taken.slice(0, -20),
          new TextEncoder().encode("shopping: milk, bread"),
          new TextEncoder().encode(
            file(["Lia"]).replace('"version":1', '"version":99')
          ),
          Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0xfe, 0]),
        ]) {
          const bad = new ImportDesk(mine.team);
          const text = new TextDecoder().decode(bytes);
          const said = await refusal(boss.call("previewAgentFile", { text }));
          expect(said).not.toBe("ok");
          await expect(reason(bad.pick(picked(bytes)))).resolves.toBe(said);
          expect(bad.preview).toBeNull();
        }

        // Whoever doesn't manage agents is told so, for both.
        const why = L("server.postgresAgents.notAllowed");
        await expect(
          reason(new ExportDesk(other.team, faro.id).prepare())
        ).resolves.toBe(why);
        await expect(
          reason(new ImportDesk(other.team).pick(picked(taken)))
        ).resolves.toBe(why);
        await expect(kept()).resolves.toBe(now);
      } finally {
        mine.hangUp();
        other.hangUp();
      }
    }, 90_000);

    describe("asked again with the same id", () => {
      it("answers with what the first one made, and makes and tells nothing more", async () => {
        const boss = await pageOf(owner);
        const text = file(["Faro", "Lia"], [recipe("week", ["lia"])]);
        const first = await ask(boss, text, "one");
        expect(first).toMatchObject({
          agents: [{ name: "Faro" }, { name: "Lia" }],
          skills: 1,
        });
        const after = await kept();
        await boss.call("snapshot");
        const news = boss.events().length;
        await expect(ask(boss, text, "one")).resolves.toStrictEqual(first);
        // One more line of the same person, as a phone that came back.
        await expect(
          ask(await pageOf(owner), text, "one")
        ).resolves.toStrictEqual(first);
        await expect(kept()).resolves.toBe(after);
        await boss.call("snapshot");
        expect(
          boss
            .events()
            .slice(news)
            .filter(({ type }) => type === "agent" || type === "skills_changed")
        ).toStrictEqual([]);

        // A new id is a new import, and so is each one without any.
        const again = await ask(boss, text, "two");
        expect(again.agents.map(({ name }) => name)).toStrictEqual([
          "Faro 2",
          "Lia 2",
        ]);
        await bring(boss, ["Faro"]);
        await bring(boss, ["Faro"]);
        await expect(listed(boss)).resolves.toHaveLength(6);
      }, 30_000);

      it("waits for the first one while it is being written, and makes one", async () => {
        const text = file(["Faro"], [recipe("week", ["faro"])]);
        const boss = await pageOf(owner);
        const lines = [boss, await pageOf(owner), await pageOf(owner)];
        const holder = await sql.connect();
        const answered: AgentFileImport[] = [];
        try {
          // The names are held, so the first one can't finish.
          await holder.query("BEGIN");
          await holder.query("SELECT pg_advisory_xact_lock($1)", [NAME_LOCK]);
          const all = lines.map(async (page) => {
            answered.push(await ask(page, text, "at-once"));
          });
          await heldBack("the three to be waiting", 3);
          expect(answered).toStrictEqual([]);
          await holder.query("COMMIT");
          await Promise.all(all);
        } finally {
          holder.release();
        }
        expect(new Set(answered.map((a) => JSON.stringify(a))).size).toBe(1);
        await expect(listed(boss)).resolves.toStrictEqual(
          answered[0]?.agents.map(({ id }) => id)
        );
      });

      it("lets a change of access through between the first one and the one that waits", async () => {
        const text = file(["Faro"], [recipe("week", ["faro"])]);
        const [boss, again] = [await pageOf(owner), await pageOf(owner)];
        const administration = new PostgresAdministration(pool);
        const rita = await make(boss, "Rita");
        await select(narrow, [rita.id]);
        const holder = await sql.connect();
        const ended: string[] = [];
        const all: Promise<unknown>[] = [];
        const run = (name: string, work: Promise<unknown>): void => {
          all.push(
            (async () => {
              const made = await work;
              ended.push(name);
              return made;
            })()
          );
        };
        try {
          // The first one has its receipt and waits for the names. The change
          // waits for it, and the second one waits behind the change.
          await holder.query("BEGIN");
          await holder.query("SELECT pg_advisory_xact_lock($1)", [NAME_LOCK]);
          run("first", ask(boss, text, "between"));
          await heldBack("the first to wait for the names", 1);
          run(
            "change",
            administration.setPersonAccess(owner.id, narrow.id, only([]))
          );
          await heldBack("the change to wait for the first", 2);
          run("second", ask(again, text, "between"));
          await heldBack("the second to wait too", 3);
          expect(ended).toStrictEqual([]);
          await holder.query("COMMIT");
          const [first, , second] = await Promise.all(all);
          expect(second).toStrictEqual(first);
        } finally {
          holder.release();
        }
        expect(ended.toSorted()).toStrictEqual(["change", "first", "second"]);
        await expect(selection(narrow)).resolves.toStrictEqual(only([]));
        await expect(listed(boss)).resolves.toHaveLength(2);
      }, 30_000);

      it("counts only the skills that are still here", async () => {
        const boss = await pageOf(owner);
        const text = file(
          ["Faro"],
          [recipe("week", ["faro"]), recipe("month", ["faro"])]
        );
        const first = await ask(boss, text, "gone");
        expect(first.skills).toBe(2);
        await sql.query("DELETE FROM skills WHERE name = 'week'");
        await expect(ask(boss, text, "gone")).resolves.toStrictEqual({
          ...first,
          skills: 1,
        });
      });

      it("leaves out the agents that were removed since", async () => {
        const boss = await pageOf(owner);
        const text = file(["Faro", "Lia"]);
        const first = await ask(boss, text, "removed");
        const [faro = "", lia = ""] = first.agents.map(({ id }) => id);
        const remove = async (id: string): Promise<void> => {
          await boss.call("archiveAgent", { archived: true, id });
          await boss.call("deleteAgent", { id });
        };
        await remove(faro);
        await expect(ask(boss, text, "removed")).resolves.toStrictEqual({
          ...first,
          agents: [{ id: lia, name: "Lia" }],
        });
        await remove(lia);
        await expect(ask(boss, text, "removed")).resolves.toStrictEqual({
          ...first,
          agents: [],
        });
      });

      it("is each person's own: the same id from someone else is another import", async () => {
        const boss = await pageOf(owner);
        const mine = await ask(boss, file(["Faro"]), "shared");
        const helper = await pageOf(keeper);
        // The same file, and another one: neither finds the first person's.
        const theirs = await ask(helper, file(["Faro"]), "shared");
        expect(theirs.agents[0]?.name).toBe("Faro 2");
        expect(theirs.agents[0]?.id).not.toBe(mine.agents[0]?.id);
        await select(narrow, []);
        const some = await pageOf(narrow);
        const other = await ask(some, file(["Lia"]), "shared");
        expect(other.agents.map(({ name }) => name)).toStrictEqual(["Lia"]);
        await expect(listed(some)).resolves.toStrictEqual(
          other.agents.map(({ id }) => id)
        );
      });

      it("refuses the id with another file, and an id that isn't one", async () => {
        const boss = await pageOf(owner);
        await ask(boss, file(["Faro"]), "taken");
        const after = await kept();
        await expect(refusal(ask(boss, file(["Lia"]), "taken"))).resolves.toBe(
          L("core.madeOnce.conflict")
        );
        for (const clientId of ["", "with space", "x".repeat(101)]) {
          await expect(
            refusal(ask(boss, file(["Lia"]), clientId))
          ).resolves.not.toBe("ok");
        }
        await expect(kept()).resolves.toBe(after);
      });

      it("asks again who asks, before it says what was made", async () => {
        const helper = await pageOf(keeper);
        await ask(helper, file(["Faro"]), "before");
        await manages(keeper, false);
        await expect(
          refusal(ask(helper, file(["Faro"]), "before"))
        ).resolves.toBe(L("server.postgresAgents.notAllowed"));
        await manages(keeper, true);
      });

      it("keeps no mark of one that failed, and says that it failed", async () => {
        const boss = await pageOf(owner);
        const text = file(["Faro"], [recipe("week", ["faro"])]);
        await sql.query(
          "ALTER TABLE skills ADD CONSTRAINT no_week CHECK (name <> 'week')"
        );
        await expect(ask(boss, text, "failed")).rejects.toMatchObject({
          code: FAILED,
          message: L("server.postgresChat.couldntAnswerTryAgain"),
        });
        await sql.query("ALTER TABLE skills DROP CONSTRAINT no_week");
        // A refusal explained isn't one.
        await expect(ask(boss, "{", "failed")).rejects.not.toHaveProperty(
          "code",
          FAILED
        );
        await expect(ask(boss, text, "failed")).resolves.toMatchObject({
          agents: [{ name: "Faro" }],
        });
      });

      it("keeps a digest and the ids, for a week, and nothing of the file", async () => {
        const boss = await pageOf(owner);
        const { agents } = await ask(boss, file(["Secretive"]), "digest");
        const { rows } = await sql.query<{ at: string; content_hash: string }>(
          "SELECT * FROM made_receipts WHERE client_id = 'digest'"
        );
        expect(rows).toMatchObject([
          {
            made: [agents[0]?.id],
            method: "importAgentFile",
            person_id: owner.id,
          },
        ]);
        expect(rows[0]?.content_hash).toMatch(/^[0-9a-f]{64}$/u);
        expect(JSON.stringify(rows)).not.toMatch(/secretive/iu);
        const count = async (): Promise<number> => {
          const left = await sql.query(
            "SELECT 1 FROM made_receipts WHERE client_id = 'digest'"
          );
          return left.rows.length;
        };
        const at = Number(rows[0]?.at);
        await pruneMade(pool, at + RECEIPT_RETENTION_MS);
        await expect(count()).resolves.toBe(1);
        await pruneMade(pool, at + RECEIPT_RETENTION_MS + 1);
        await expect(count()).resolves.toBe(0);
      });

      it("brings them in once when the answer never reaches the phone, through the app's own line", async () => {
        const boss = await pageOf(owner);
        const { ImportDesk, Link, fetchHttp } = await phoneApp();
        const link = new Link(base, owner.id, null, undefined, fetchHttp);
        const sent: unknown[] = [];
        let lost = 2;
        const team: PhoneTeam = {
          agents: [],
          // The team stays as it was: only the server can say that they came in.
          reload: async () => {
            await Promise.resolve();
          },
          request: new Proxy(link.call, {
            apply: async (call, _team, args: unknown[]): Promise<unknown> => {
              const answer: unknown = await Reflect.apply(call, link, args);
              if (args[0] === "importAgentFile") {
                sent.push(args[1]);
                lost -= 1;
                if (lost >= 0) {
                  throw new Error("the answer was lost");
                }
              }
              return answer;
            },
          }),
        };
        const hangUp = link.incoming(() => {});
        try {
          const desk = new ImportDesk(team);
          const bytes = new TextEncoder().encode(file(["Faro", "Lia"]));
          await desk.pick(picked(bytes));
          await desk.confirm();
          expect([desk.unsure, desk.repeats, desk.done]).toStrictEqual([
            true,
            true,
            null,
          ]);
          await desk.confirm();
          expect(desk.unsure).toBeTruthy();
          await desk.confirm();
          expect(desk.done?.map(({ name }) => name)).toStrictEqual([
            "Faro",
            "Lia",
          ]);
          expect(sent).toHaveLength(3);
          expect(new Set(sent.map((p) => JSON.stringify(p))).size).toBe(1);
          await expect(listed(boss)).resolves.toStrictEqual(
            desk.done?.map(({ id }) => id).toSorted()
          );
        } finally {
          hangUp();
        }
      }, 90_000);
    });

    describe("with their routines and channels", () => {
      const whole = true;
      beforeEach(async () => {
        await sql.query("DELETE FROM routines");
        await sql.query(
          "DELETE FROM conversations WHERE created_at > 1000000000000"
        );
      });

      it("takes out only those the person sees, and says nothing of the rest", async () => {
        const boss = await pageOf(owner);
        const other = await pageOf(member);
        const helper = await pageOf(keeper);
        const faro = await make(boss, "Faro");
        const lia = await make(boss, "Lia");
        const sales = await room(boss, "sales", [faro.id, lia.id]);
        await boss.call("renameChannel", {
          id: sales,
          label: "Sales of Enzo",
          threads: true,
          topic: "Doubts to sales@example.com",
        });
        await boss.call("setChannelAnswers", {
          agentId: lia.id,
          answers: "lead",
          id: sales,
        });
        const inner = await room(boss, "partners", [faro.id], [keeper.id]);
        const hidden = await room(other, "layoffs", [faro.id], []);
        await room(boss, "of-lia", [lia.id]);
        // Set aside by its last person, who still sees it.
        const aside = await room(boss, "put-away", [faro.id], []);
        await boss.call("leaveChannel", { id: aside });
        const { conversations } = await boss.call<Snapshot>("snapshot");
        expect(conversations.find(({ id }) => id === aside)).toMatchObject({
          archived: true,
        });
        const place = { agentId: faro.id, conversationId: sales };
        await routineOf(boss, {
          ...place,
          name: "Team report",
          scope: "channel",
        });
        await routineOf(boss, {
          ...place,
          name: "Mine",
          prompt: "Call Duda. password: tr0ub4dor",
        });
        await routineOf(helper, { ...place, name: "Diary of the keeper" });
        await routineOf(other, {
          ...place,
          conversationId: hidden,
          name: "Severance",
        });
        await routineOf(helper, {
          agentId: faro.id,
          conversationId: await helper.call<string>("openDm", {
            agentId: faro.id,
          }),
          name: "Private of the keeper",
        });
        const dm = await boss.call<string>("openDm", { agentId: faro.id });
        await routineOf(boss, {
          agentId: faro.id,
          conversationId: dm,
          name: "Alone",
        });
        const old =
          "INSERT INTO routines (id, name, agent_id, conversation_id, owner, prompt, days, time, enabled, created_at) VALUES ('old-one', 'From before', $1, $2, $3, 'Go.', '', '', false, 1)";
        await sql.query(old, [faro.id, dm, owner.id]);
        await boss.call("sendMessage", {
          conversationId: sales,
          text: "Said in the channel",
        });

        const out = await boss.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
          channels: true,
          routines: true,
        });
        const written = parsedFile(out.text);
        expect(written.version).toBe(2);
        expect(written.channels).toStrictEqual([
          // Its lead stays, and so nothing is said of who answers.
          roomIn("sales", ["faro"], {
            label: "Sales of Enzo",
            threads: true,
            topic: "Doubts to sales@example.com",
          }),
          roomIn("partners", ["faro"]),
        ]);
        const inSales = { channel: "sales" };
        expect(written.routines).toStrictEqual([
          workIn("Team report", "faro", { ...inSales, shared: true }),
          workIn("Mine", "faro", {
            ...inSales,
            prompt: "Call Duda. password: tr0ub4dor",
          }),
          workIn("Alone", "faro"),
        ]);
        expect(out.stays).toStrictEqual([
          { names: ["From before"], why: "unfit" },
        ]);
        expect(
          out.channels?.map(({ closed, name }) => [name, closed])
        ).toStrictEqual([
          ["sales", undefined],
          ["partners", true],
        ]);
        expect(out.routines).toMatchObject([
          { agent: "Faro", channel: "sales", name: "Team report" },
          { agent: "Faro", channel: "sales", name: "Mine" },
          { agent: "Faro", name: "Alone" },
        ]);
        // What to look at is of these too, and the password doesn't show.
        expect(out.findings).toStrictEqual([
          { kind: "secret", text: "Call Duda. password: ••••", where: "Mine" },
          { kind: "email", text: "sales@example.com", where: "#sales" },
          { kind: "person", text: "Enzo", where: "#sales" },
          { kind: "person", text: "Duda", where: "Mine" },
        ]);
        expect(JSON.stringify(out.findings)).not.toContain("tr0ub4dor");
        const said = JSON.stringify(out);
        for (const never of [
          /layoffs|severance|keeper|of-lia|put-away|lia\b/iu,
          /Said in the channel|Pomar/u,
          ...[owner, keeper, member].map(({ id }) => new RegExp(id, "u")),
          ...[sales, inner, hidden, dm, faro.id].map(
            (id) => new RegExp(id, "u")
          ),
        ]) {
          expect(said).not.toMatch(never);
        }

        // Whoever else asks takes theirs: not the boss's own, nor their DM.
        const theirs = await helper.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
          routines: true,
        });
        expect(theirs.routines?.map(({ name }) => name)).toStrictEqual([
          "Team report",
          "Diary of the keeper",
          "Private of the keeper",
        ]);
        // Only the channels where they answer, since only the routines were asked for.
        expect(theirs.channels?.map(({ name }) => name)).toStrictEqual([
          "sales",
        ]);

        // Whoever sees some channels takes out only those.
        await store(narrow, {
          ...only([faro.id]),
          channels: [],
        });
        const some = await pageOf(narrow);
        const none = await some.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
          channels: true,
          routines: true,
        });
        expect([none.channels, none.routines, none.stays]).toStrictEqual([
          [],
          [],
          [],
        ]);
        expect(JSON.parse(none.text)).toMatchObject({ version: 1 });

        // Not asked for, as by an app from before: the file it always was.
        const plain = await boss.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
        });
        expect(Object.keys(plain).toSorted()).toStrictEqual([
          "agents",
          "findings",
          "more",
          "skills",
          "text",
        ]);
        expect(Object.keys(parsedFile(plain.text))).toStrictEqual([
          "agents",
          "format",
          "skills",
          "version",
        ]);
      }, 60_000);

      it("shows each one with the name it will have, and brings it closed, off and only theirs", async () => {
        const boss = await pageOf(owner);
        const other = await pageOf(member);
        const mine = await room(boss, "sales", []);
        const text = teamFile(
          ["Faro", "Lia"],
          [
            roomIn("sales", ["faro", "lia"], {
              answers: "lead",
              label: "Sales",
              lead: "faro",
              threads: true,
              topic: "All of it",
            }),
            roomIn("open", ["lia"], { answers: "auto" }),
          ],
          [
            workIn("Report", "faro", { channel: "sales", shared: true }),
            workIn("Mine", "lia", { channel: "open" }),
            workIn("Alone", "faro", {
              schedule: {
                date: "2020-01-02",
                days: [4],
                once: true,
                time: "08:00",
              },
            }),
            workIn("Alone too", "faro"),
          ]
        );
        const before = await tally();
        const preview = await boss.call<AgentFilePreview>("previewAgentFile", {
          text,
          whole,
        });
        await expect(tally()).resolves.toBe(before);
        expect(preview.left).toStrictEqual([]);
        expect(preview.stays).toStrictEqual([]);
        expect(preview.channels).toStrictEqual([
          {
            agents: ["Faro", "Lia"],
            answers: "lead",
            label: "Sales",
            lead: "Faro",
            name: "sales-2",
            threads: true,
            topic: "All of it",
            was: "sales",
          },
          {
            agents: ["Lia"],
            answers: "auto",
            label: "",
            name: "open",
            threads: false,
            topic: "",
          },
        ]);
        expect(preview.routines).toMatchObject([
          { agent: "Faro", channel: "sales-2", prompt: "Do Report." },
          { agent: "Lia", channel: "open", name: "Mine" },
          { agent: "Faro", name: "Alone", schedule: { date: "2020-01-02" } },
          { agent: "Faro", name: "Alone too" },
        ]);

        const made = await send(boss, {
          text,
          whole,
        });
        expect(made).toMatchObject({ channels: 2, routines: 4, skills: 0 });
        const [faroId = "", liaId = ""] = made.agents.map(({ id }) => id);
        const channels = await table<{ id: string; name: string }>(
          "SELECT id, name, closed, label, topic, threads, answers, lead_agent_id, agent_ids, created_by, ARRAY(SELECT person_id FROM conversation_people WHERE conversation_id = c.id) AS people FROM conversations c WHERE kind = 'channel' AND created_at > 1000000000000 AND id <> $1 ORDER BY name",
          [mine]
        );
        const fresh = {
          agent_ids: [],
          closed: true,
          created_by: owner.id,
          lead_agent_id: null,
          people: [owner.id],
        };
        expect(channels).toMatchObject([
          { ...fresh, answers: "auto", label: null, name: "open", topic: null },
          {
            ...fresh,
            answers: null,
            label: "Sales",
            name: "sales-2",
            threads: true,
            topic: "All of it",
          },
        ]);
        const [plain, sales] = channels;
        const stored = await table(
          "SELECT r.name, r.agent_id, r.owner, r.scope, r.enabled, r.next_at, c.kind, c.name AS at, c.owner AS whose FROM routines r JOIN conversations c ON c.id = r.conversation_id ORDER BY r.name"
        );
        const off = { enabled: false, next_at: null, owner: owner.id };
        const dm = { at: faroId, kind: "dm", whose: owner.id };
        expect(stored).toStrictEqual([
          { ...off, ...dm, agent_id: faroId, name: "Alone", scope: "me" },
          { ...off, ...dm, agent_id: faroId, name: "Alone too", scope: "me" },
          {
            ...off,
            agent_id: liaId,
            at: "open",
            kind: "channel",
            name: "Mine",
            scope: "me",
            whose: null,
          },
          {
            ...off,
            agent_id: faroId,
            at: "sales-2",
            kind: "channel",
            name: "Report",
            scope: "channel",
            whose: null,
          },
        ]);
        // Each channel says who to put there, and the page already open hears of all.
        await waitFor("the channels", () =>
          boss.events().some(({ type }) => type === "routines_changed")
        );
        const heard = JSON.stringify(boss.events());
        for (const { id } of channels) {
          expect(heard).toContain(id);
        }
        await expect(
          table(
            "SELECT text FROM messages WHERE author_kind = 'system' AND conversation_id = $1",
            [sales?.id]
          )
        ).resolves.toStrictEqual([
          {
            text: `${L("core.agentTransfer.channelCameIn", { names: "Faro, Lia" })} ${L("core.agentTransfer.channelRoutines")}`,
          },
        ]);
        // Nobody else hears a word of any.
        const told = JSON.stringify([
          other.events(),
          await other.call("snapshot"),
          await other.call("listRoutines"),
        ]);
        expect(told).not.toMatch(/sales-2|Do Report|Do Mine/u);

        // The ones in a channel wait for its agent, which waits for the release.
        const seen = async (): Promise<string[]> => {
          const list = await boss.call<Routine[]>("listRoutines");
          return list
            .map(({ enabled, name }) => `${name} ${enabled}`)
            .toSorted();
        };
        await expect(seen()).resolves.toStrictEqual([
          "Alone false",
          "Alone too false",
        ]);
        await boss.call("releaseAgent", { id: liaId });
        await boss.call("setChannelMembers", {
          agentIds: [liaId],
          id: plain?.id,
        });
        await expect(seen()).resolves.toStrictEqual([
          "Alone false",
          "Alone too false",
          "Mine false",
        ]);

        // Turning one on is today's rule: a date that passed is refused.
        const list = await boss.call<Routine[]>("listRoutines");
        const turnOn = async (name: string): Promise<string> =>
          await refusal(
            boss.call("saveRoutine", {
              routine: { ...list.find((r) => r.name === name), enabled: true },
            })
          );
        await expect(turnOn("Alone")).resolves.not.toBe("ok");
        await expect(turnOn("Alone too")).resolves.toBe("ok");
        await expect(turnOn("Mine")).resolves.toBe("ok");
        await expect(seen()).resolves.toStrictEqual([
          "Alone false",
          "Alone too true",
          "Mine true",
        ]);
      }, 60_000);

      it("leaves them out for whoever doesn't show them, and says so", async () => {
        const boss = await pageOf(owner);
        const text = teamFile(
          ["Faro"],
          [roomIn("sales", ["faro"])],
          [workIn("Report", "faro", { channel: "sales" })]
        );
        const preview = await boss.call<AgentFilePreview>("previewAgentFile", {
          text,
        });
        expect(preview.left).toStrictEqual(["routines", "channels"]);
        expect(Object.keys(preview).toSorted()).toStrictEqual([
          "agents",
          "left",
          "once",
          "plan",
          "skills",
        ]);
        expect(preview.plan).toBeTypeOf("string");
        await expect(send(boss, { text })).resolves.toMatchObject({
          channels: 0,
          routines: 0,
        });
        await expect(
          table(
            "SELECT 1 AS n FROM routines UNION ALL SELECT 2 FROM conversations WHERE created_at > 1000000000000"
          )
        ).resolves.toStrictEqual([]);
      }, 60_000);

      it("goes out of the person's phone and comes back in with them, through the app's own line", async () => {
        const boss = await pageOf(owner);
        const faro = await make(boss, "Faro");
        const sales = await room(boss, "sales", [faro.id]);
        await routineOf(boss, {
          agentId: faro.id,
          conversationId: sales,
          name: "Report",
          scope: "channel",
        });
        const { ExportDesk, ImportDesk, Link, fetchHttp } = await phoneApp();
        const link = new Link(base, owner.id, null, undefined, fetchHttp);
        const hangUp = link.incoming(() => {});
        const team: PhoneTeam = {
          agents: [faro],
          reload: async () => {
            await Promise.resolve();
          },
          request: link.call.bind(link),
        };
        try {
          // Without the choice, the agent alone.
          const out = new ExportDesk(team, faro.id);
          await out.prepare();
          expect(out.file).toMatchObject({ asked: false, team: null });
          expect(out.file?.text).not.toContain("Report");

          out.take("routines");
          await out.prepare();
          expect(out.file?.asked).toBeTruthy();
          expect(out.file?.team).toMatchObject({
            channels: [{ name: "sales" }],
            routines: [{ channel: "sales", name: "Report" }],
          });
          const asked = out.file?.team?.routines[0]?.prompt ?? "";
          expect(asked).not.toBe("");
          expect(out.file?.text).toContain(asked);

          const desk = new ImportDesk(team);
          await desk.pick(picked(new TextEncoder().encode(out.file?.text)));
          expect(desk.preview?.left).toStrictEqual([]);
          expect(desk.preview?.team).toMatchObject({
            channels: [{ name: "sales-2" }],
            routines: [{ channel: "sales-2", name: "Report", prompt: asked }],
            stays: [],
          });
          await desk.confirm();
          expect(desk.brought).toStrictEqual({ channels: 1, routines: 1 });
        } finally {
          hangUp();
        }
        // What came is off, and in a closed channel.
        await expect(
          table(
            "SELECT c.closed, c.name, r.enabled FROM routines r JOIN conversations c ON c.id = r.conversation_id WHERE c.name = 'sales-2'"
          )
        ).resolves.toStrictEqual([
          { closed: true, enabled: false, name: "sales-2" },
        ]);
      }, 60_000);

      it("brings none that the person can't have here, and asks again at the import", async () => {
        const helper = await pageOf(keeper);
        const text = teamFile(
          ["Faro"],
          [roomIn("sales", ["faro"])],
          [
            workIn("In it", "faro", { channel: "sales" }),
            workIn("Of it", "faro", { channel: "sales", shared: true }),
            workIn("Alone", "faro"),
          ]
        );
        const look = async (): Promise<
          Pick<AgentFilePreview, "channels" | "routines" | "stays">
        > => await helper.call("previewAgentFile", { text, whole });
        const bringAll = async (): Promise<AgentFileImport> =>
          await send(helper, { text, whole });

        // The channel's own routine is for an administrator.
        await expect(look()).resolves.toMatchObject({
          channels: [{ name: "sales" }],
          routines: [{ name: "In it" }, { name: "Alone" }],
          stays: [{ names: ["Of it"], why: "shared" }],
        });

        // Who saw them all may have lost the permission since.
        await may("create_channels", false, async () => {
          await expect(look()).resolves.toMatchObject({
            channels: [],
            routines: [{ name: "Alone" }],
            stays: [
              { names: ["#sales", "In it", "Of it"], why: "no-channels" },
            ],
          });
          await expect(bringAll()).resolves.toMatchObject({
            agents: [{ name: "Faro" }],
            channels: 0,
            routines: 1,
          });
          await expect(teamHere()).resolves.toStrictEqual([{ name: "Alone" }]);
        });
        await sql.query("DELETE FROM routines");
        await may("talk_to_agents", false, async () => {
          await expect(look()).resolves.toMatchObject({
            channels: [{ name: "sales" }],
            routines: [],
            stays: [{ names: ["In it", "Of it", "Alone"], why: "no-routines" }],
          });
          await expect(bringAll()).resolves.toMatchObject({
            channels: 1,
            routines: 0,
          });
          await expect(teamHere()).resolves.toStrictEqual([{ name: "#sales" }]);
        });
        // In a channel, but not alone with an agent.
        await may("dm_agents", false, async () => {
          await expect(look()).resolves.toMatchObject({
            routines: [{ name: "In it" }],
            stays: [
              { names: ["Alone"], why: "no-routines" },
              { names: ["Of it"], why: "shared" },
            ],
          });
        });
      }, 60_000);

      it("tells nobody of a closed channel by its name, before there is one to number", async () => {
        const other = await pageOf(member);
        await room(other, "layoffs", [], []);
        const helper = await pageOf(keeper);
        const text = teamFile(["Faro"], [roomIn("layoffs", ["faro"])], []);
        const preview = await helper.call<AgentFilePreview>(
          "previewAgentFile",
          {
            text,
            whole,
          }
        );
        expect(preview.channels).toMatchObject([{ name: "layoffs" }]);
        expect(preview.channels?.[0]).not.toHaveProperty("was");
        await send(helper, { text, whole });
        await expect(
          table(
            "SELECT name FROM conversations WHERE kind = 'channel' AND created_by = $1",
            [keeper.id]
          )
        ).resolves.toStrictEqual([{ name: "layoffs-2" }]);
      });

      it("gives whoever sees some channels the ones they bring", async () => {
        await select(narrow, []);
        const some = await pageOf(narrow);
        await send(some, {
          text: teamFile(
            ["Faro"],
            [roomIn("sales", ["faro"])],
            [workIn("Alone", "faro")]
          ),
          whole,
        });
        const [channel] = await table<{ id: string }>(
          "SELECT id FROM conversations WHERE kind = 'channel' AND created_by = $1",
          [narrow.id]
        );
        await expect(selection(narrow)).resolves.toMatchObject({
          channels: [channel?.id],
        });
        const { conversations } = await some.call<Snapshot>("snapshot");
        expect(conversations.map(({ id }) => id)).toContain(channel?.id);
        await expect(some.call("listRoutines")).resolves.toMatchObject([
          { enabled: false, name: "Alone" },
        ]);
      });

      it("is all or nothing, and once for the same request", async () => {
        const boss = await pageOf(owner);
        const text = teamFile(
          ["Faro"],
          [roomIn("sales", ["faro"])],
          [
            workIn("In it", "faro", { channel: "sales" }),
            workIn("Alone", "faro"),
          ]
        );
        const before = await tally();
        // The last thing an import writes fails.
        await sql.query(
          "ALTER TABLE routines ADD CONSTRAINT no_alone CHECK (name <> 'Alone')"
        );
        const params = { clientId: "team", text, whole };
        await expect(refusal(send(boss, params))).resolves.not.toBe("ok");
        await sql.query("ALTER TABLE routines DROP CONSTRAINT no_alone");
        await expect(tally()).resolves.toBe(before);

        const first = await send(boss, params);
        expect(first).toMatchObject({ channels: 1, routines: 2 });
        const after = await tally();
        await expect(send(boss, params)).resolves.toStrictEqual(first);
        await expect(tally()).resolves.toBe(after);
        // Without them it is another request, and that id is taken.
        await expect(
          refusal(send(boss, { clientId: "team", text }))
        ).resolves.toBe(L("core.madeOnce.conflict"));
        // It counts what is still here.
        await sql.query("DELETE FROM routines WHERE name = 'Alone'");
        await expect(send(boss, params)).resolves.toStrictEqual({
          ...first,
          routines: 1,
        });
      });

      it("never waits with the person's own row in hand for the names of channels", async () => {
        await select(narrow, []);
        const some = await pageOf(narrow);
        const holder = await sql.connect();
        try {
          // As someone who makes a channel: the names first, then their own row.
          await holder.query("BEGIN");
          await holder.query("SELECT pg_advisory_xact_lock($1)", [
            CHANNEL_NAMES_LOCK,
          ]);
          const coming = send(some, {
            text: teamFile(["Faro"], [roomIn("sales", ["faro"])], []),
            whole,
          });
          await heldBack("the import to be waiting", 1);
          await holder.query("SET LOCAL lock_timeout = '3s'");
          await holder.query(
            "UPDATE people SET access = access WHERE id = $1",
            [narrow.id]
          );
          await holder.query("COMMIT");
          await expect(coming).resolves.toMatchObject({ channels: 1 });
        } finally {
          holder.release();
        }
      });

      it("says a routine's name as the other installation reads it, and leaves what wouldn't fit", async () => {
        const boss = await pageOf(owner);
        const faro = await make(boss, "Faro");
        const conversationId = await boss.call<string>("openDm", {
          agentId: faro.id,
        });
        const long = `${"a".repeat(79)}…`;
        for (const name of ["Orders…", long]) {
          await routineOf(boss, { agentId: faro.id, conversationId, name });
        }
        const out = await boss.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
          routines: true,
        });
        expect(out.stays).toStrictEqual([{ names: [long], why: "unfit" }]);
        await expect(
          boss.call("previewAgentFile", { text: out.text, whole })
        ).resolves.toMatchObject({ routines: [{ name: "Orders..." }] });
      });

      it("speaks of routines in a new channel only when one answers there", async () => {
        const boss = await pageOf(owner);
        await send(boss, {
          text: teamFile(
            ["Faro"],
            [roomIn("sales", ["faro"])],
            [workIn("Alone", "faro")]
          ),
          whole,
        });
        await expect(
          table("SELECT text FROM messages WHERE author_kind = 'system'")
        ).resolves.toStrictEqual([
          { text: L("core.agentTransfer.channelCameIn", { names: "Faro" }) },
        ]);
      });

      it("brings as many as a file holds", async () => {
        const boss = await pageOf(owner);
        await expect(
          send(boss, {
            text: teamFile(
              ["Faro"],
              many(AGENT_FILE.channels, (i) => roomIn(`room-${i}`, ["faro"])),
              many(AGENT_FILE.routines, (i) =>
                workIn(`Work ${i}`, "faro", {
                  channel: `room-${i % AGENT_FILE.channels}`,
                })
              )
            ),
            whole,
          })
        ).resolves.toMatchObject({
          channels: AGENT_FILE.channels,
          routines: AGENT_FILE.routines,
        });
      }, 60_000);

      it("takes out no more than a file holds", async () => {
        const boss = await pageOf(owner);
        const faro = await make(boss, "Faro");
        const fill = async (n: number): Promise<void> => {
          await sql.query(
            "INSERT INTO conversations (id, kind, name, agent_ids, created_at) SELECT 'room-' || n, 'channel', 'room-' || n, ARRAY[$1], 2000000000000 + n FROM generate_series((SELECT count(*) + 1 FROM conversations WHERE id LIKE 'room-%'), $2) AS n",
            [faro.id, n]
          );
        };
        const out = async (): Promise<AgentFileExport> =>
          await boss.call("exportAgents", {
            agentIds: [faro.id],
            channels: true,
          });
        await fill(AGENT_FILE.channels);
        const { channels, text } = await out();
        expect(channels).toHaveLength(AGENT_FILE.channels);
        await expect(
          boss.call("previewAgentFile", { text, whole })
        ).resolves.toMatchObject({ stays: [] });
        await fill(AGENT_FILE.channels + 1);
        await expect(refusal(out())).resolves.toBe(
          L("core.agentTransfer.tooMuchTeam", {
            channels: AGENT_FILE.channels,
            routines: AGENT_FILE.routines,
          })
        );
      });

      it("comes back as it went, from what the export wrote", async () => {
        const boss = await pageOf(owner);
        const faro = await make(boss, "Faro");
        const sales = await room(boss, "sales", [faro.id]);
        await boss.call("setChannelAnswers", {
          agentId: faro.id,
          answers: "lead",
          id: sales,
        });
        await routineOf(boss, {
          agentId: faro.id,
          conversationId: sales,
          name: "Report",
          schedule: { days: [1], time: "18:00", times: ["18:00", "09:00"] },
          scope: "channel",
        });
        const out = await boss.call<AgentFileExport>("exportAgents", {
          agentIds: [faro.id],
          channels: true,
          routines: true,
        });
        const back = await boss.call<AgentFilePreview>("previewAgentFile", {
          text: out.text,
          whole,
        });
        expect(back.channels).toMatchObject([
          { answers: "lead", lead: "Faro 2", name: "sales-2", was: "sales" },
        ]);
        expect(back.routines).toMatchObject([
          {
            agent: "Faro 2",
            channel: "sales-2",
            schedule: { days: [1], time: "09:00", times: ["09:00", "18:00"] },
            shared: true,
          },
        ]);
      });
    });

    describe("from the package of an OpenClaw Template", () => {
      it("shows all of it and what stays, and keeps none", async () => {
        const boss = await pageOf(owner);
        await make(boss, "Incident triage");
        await skill(boss, "checklist", []);
        const before = await amounts();
        const preview = await shownOf(boss, templateOf(FULL));
        expect(preview).toMatchObject({
          agents: [
            {
              effort: "low",
              handle: "incident-triage-2",
              name: "Incident triage 2",
              role: "Reviews incidents and says who takes each one.",
              skills: ["checklist-2", "handoff"],
              was: "Incident triage",
            },
          ],
          from: "openclaw",
          left: [],
          once: true,
          skills: [
            { name: "checklist-2", was: "checklist" },
            { name: "handoff" },
          ],
        });
        expect(preview.out?.map(({ what }) => what)).toStrictEqual([
          ...AGENT_FILE_OUT,
        ]);
        for (const secret of SECRETS) {
          expect(JSON.stringify(preview)).not.toContain(secret);
        }
        await expect(amounts()).resolves.toStrictEqual(before);
      });

      it("brings it in test, with access to nothing and nothing that runs", async () => {
        const boss = await pageOf(owner);
        const other = await pageOf(member);
        const before = await amounts();
        const made = await ask(boss, templateOf(FULL), "claw-1");
        expect(made).toMatchObject({
          agents: [{ name: "Incident triage" }],
          skills: 2,
        });
        const ids = made.agents.map(({ id }) => id);
        await expect(
          table(
            "SELECT testing, wiki, ai_provider, ai_model, ai_account, effort, created_by FROM agents WHERE id = ANY($1)",
            [ids]
          )
        ).resolves.toStrictEqual([
          {
            ai_account: null,
            ai_model: null,
            ai_provider: null,
            created_by: owner.id,
            effort: "low",
            testing: true,
            wiki: "none",
          },
        ]);
        const recipes = await boss.call<Skill[]>("listSkills");
        expect(
          recipes
            .map(({ agents, name }) => ({ agents, name }))
            .toSorted((a, b) => a.name.localeCompare(b.name))
        ).toStrictEqual([
          { agents: ids, name: "checklist" },
          { agents: ids, name: "handoff" },
        ]);
        const { activity: _, ...after } = await amounts();
        expect(after).toStrictEqual({
          agents: "1",
          conversations: before.conversations,
          messages: before.messages,
          routines: before.routines,
          skills: "2",
        });
        // Nothing of the package that stayed is anywhere, nor told to anyone.
        const written = JSON.stringify([
          await table("SELECT * FROM agents"),
          await table("SELECT * FROM skills"),
          await table("SELECT * FROM activity"),
          boss.events(),
        ]);
        for (const secret of SECRETS) {
          expect(written).not.toContain(secret);
        }
        expect(JSON.stringify(other.events())).not.toContain("Incident");
      });

      it("asks again who imports, whatever they had seen", async () => {
        const some = await pageOf(narrow);
        await expect(shownOf(some, templateOf())).resolves.toMatchObject({
          from: "openclaw",
        });
        await manages(narrow, false);
        try {
          const before = await amounts();
          // Before a word of the package is read: this one wouldn't open.
          for (const text of [templateOf(), packageOf([])]) {
            for (const method of ["previewAgentFile", "importAgentFile"]) {
              await expect(
                refusal(some.call(method, { clientId: "claw-2", text }))
              ).resolves.toBe(L("server.postgresAgents.notAllowed"));
            }
          }
          await expect(amounts()).resolves.toStrictEqual(before);
        } finally {
          await manages(narrow, true);
        }
      });

      it("adds to what someone sees only the agent they bring", async () => {
        const boss = await pageOf(owner);
        const faro = await make(boss, "Faro");
        await make(boss, "Secret");
        await select(narrow, [faro.id]);
        const some = await pageOf(narrow);
        const preview = await shownOf(some, templateOf(FULL));
        // Who can't add to the library hears nothing of skills that stay whole.
        expect([preview.left, preview.skills]).toStrictEqual([["skills"], []]);
        expect(preview.out?.map(({ what }) => what)).not.toContain(
          "skill-parts"
        );
        const made = await ask(some, templateOf(FULL), "claw-3");
        expect(made.skills).toBe(0);
        const ids = made.agents.map(({ id }) => id);
        await expect(selection(narrow)).resolves.toStrictEqual(
          only([faro.id, ...ids])
        );
        await expect(listed(some)).resolves.toStrictEqual(
          [faro.id, ...ids].toSorted()
        );
      });

      it("answers the same request with the same agent, and makes one", async () => {
        const boss = await pageOf(owner);
        const first = await ask(boss, templateOf(FULL), "claw-4");
        const before = await amounts();
        await expect(
          ask(boss, templateOf(FULL), "claw-4")
        ).resolves.toStrictEqual(first);
        await expect(amounts()).resolves.toStrictEqual(before);
        // The same request with another package is no answer to this one.
        await expect(
          refusal(ask(boss, templateOf(), "claw-4"))
        ).resolves.not.toBe("ok");
        await expect(amounts()).resolves.toStrictEqual(before);
      });

      it("keeps nothing of one that it refuses, and says why", async () => {
        const boss = await pageOf(owner);
        const before = await amounts();
        const text = templateOf({
          more: [{ data: "x", name: "package/../../etc/passwd" }],
        });
        for (const method of ["previewAgentFile", "importAgentFile"]) {
          await expect(
            refusal(boss.call(method, { clientId: "claw-5", text }))
          ).resolves.toBe(L("core.agentTransfer.openclaw.unsafe"));
        }
        // An agents file still has its own limit, and not the package's.
        await expect(
          refusal(shownOf(boss, `{"a":"${"x".repeat(AGENT_FILE.text)}"}`))
        ).resolves.toBe(L("shared.agentTransfer.tooLong"));
        await expect(amounts()).resolves.toStrictEqual(before);
      });
    });

    it("takes back what it gave, as long as a file may be", async () => {
      const boss = await pageOf(owner);
      const faro = await make(boss, "Faro");
      await boss.call("saveSkill", {
        skill: { ...recipe("long", [faro.id]), body: "é".repeat(990_000) },
      });
      const { text } = await boss.call<AgentFileExport>("exportAgents", {
        agentIds: [faro.id],
      });
      const { skills } = await boss.call<AgentFilePreview>("previewAgentFile", {
        text,
      });
      expect(skills[0]?.body).toHaveLength(990_000);
      await expect(
        refusal(boss.call("previewAgentFile", { text: "x".repeat(1_000_001) }))
      ).resolves.not.toBe("ok");
    });
  }
);
