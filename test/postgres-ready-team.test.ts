// The team that came with an installation (src/core/postgres/ready-team.ts),
// through signed-in pages: who sees it, that nothing of it is here before the owner
// confirms, and that it comes in once however many pages ask. Real PostgreSQL in
// Docker: only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { firstSetup, putOffFirstSetup } from "../src/core/postgres/first-setup";
import { NAME_LOCK } from "../src/core/postgres/person-names";
import { teamId } from "../src/core/postgres/ready-team";
import { PostgresChatPages } from "../src/server/postgres-chat";
import {
  leaveTeam,
  READY_TEAM_FILE,
  readyTeamFile,
} from "../src/server/ready-team-file";
import type { AgentFileImport } from "../src/shared/agent-transfer";
import { L } from "../src/shared/lang";
import type { ReadyTeam } from "../src/shared/ready-team";
import type { Snapshot } from "../src/shared/rpc";
import type { Agent, Person } from "../src/shared/types";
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
const admin = person("person-admin", "Duda", "admin");
const member = person(FIXTURE.member, "Bia", "member");
const PEOPLE = new Map([owner, admin, member].map((p) => [p.id, p]));

const agentIn = (name: string) => ({
  effort: "medium",
  handle: name.toLowerCase(),
  instructions: `Work as ${name}.`,
  look: { color: "teal" },
  name,
  role: "Support",
});
// Not in the order of the alphabet: the first of the file is the one to talk to.
const TEAM = JSON.stringify({
  agents: ["Zoe", "Lia"].map((name) => agentIn(name)),
  channels: [
    { agents: ["zoe"], label: "", name: "orders", threads: false, topic: "" },
  ],
  format: "popos-agents",
  routines: [
    {
      agent: "zoe",
      name: "Morning",
      prompt: "Sum up the orders.",
      schedule: { days: [1], time: "09:00" },
      shared: false,
    },
  ],
  skills: [
    {
      agents: ["zoe"],
      body: "1. Read the numbers.",
      description: "When asked for the week.",
      name: "weekly",
    },
  ],
  version: 2,
});
const fileOf = (...names: string[]): string =>
  JSON.stringify({
    agents: names.map((name) => agentIn(name)),
    format: "popos-agents",
    skills: [],
    version: 1,
  });
const TUCANO = `# My team\n\n\`\`\`json tucano-team\n${JSON.stringify({
  agents: [{ handle: "nina", instructions: "Answer.", name: "Nina" }],
  version: 1,
})}\n\`\`\`\n`;

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

const waiting = async (page: Page): Promise<ReadyTeam> => {
  const team = await page.call<ReadyTeam | null>("readyTeam");
  if (team === null) {
    throw new Error("No team waits");
  }
  return team;
};
const bring = async (page: Page, id: string): Promise<AgentFileImport | null> =>
  await page.call<AgentFileImport | null>("bringReadyTeam", { id });
// A file in place of a job, on the first setup.
const pick = async (
  page: Page,
  clientId: string,
  name: string
): Promise<AgentFileImport> =>
  await page.call<AgentFileImport>("importAgentFile", {
    clientId,
    first: true,
    text: fileOf(name),
    whole: true,
  });

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the team that came with an installation on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let data = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let base = "";
    let open: Page[] = [];
    const kept = (): boolean => existsSync(path.join(data, READY_TEAM_FILE));

    const pageOf = async (who: Person): Promise<Page> => {
      const page = await openPage(base, { "x-person": who.id });
      open.push(page);
      return page;
    };
    const leave = async (text: string): Promise<string> =>
      await leaveTeam(pool, data, text);
    const table = async <T extends object>(text: string): Promise<T[]> => {
      const { rows } = await sql.query<T>(text);
      return rows;
    };
    // Everything an import makes, and nothing else does here.
    const tally = async (): Promise<string> => {
      const [count] = await table<{ n: string }>(
        "SELECT concat_ws(' ', (SELECT count(*) FROM agents), (SELECT count(*) FROM skills), (SELECT count(*) FROM routines), (SELECT count(*) FROM conversations WHERE name = 'orders')) AS n"
      );
      return count?.n ?? "";
    };
    const NONE = "0 0 0 0";
    const ALL = "2 1 1 1";
    // What the owner's setup says, as the pages ask it.
    const setup = async (connected = false): Promise<unknown> =>
      await firstSetup(
        pool,
        owner.id,
        connected,
        await pages.readyTeams.waits(owner.id)
      );

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-ready-")), "proof");
      data = mkdtempSync(path.join(tmpdir(), "pg-ready-data-"));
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
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'admin', 1)",
        [admin.id, admin.name]
      );
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
        readyTeam: readyTeamFile(data),
      });
      await pages.start();
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const who = PEOPLE.get(String(req.headers["x-person"]));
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
      for (const page of open) {
        page.close();
      }
      open = [];
      rmSync(path.join(data, READY_TEAM_FILE), { force: true });
      await sql.query("DELETE FROM routines");
      await sql.query("DELETE FROM skills");
      await sql.query("DELETE FROM conversations WHERE name = 'orders'");
      await sql.query(
        'TRUNCATE agents, activity CASCADE; UPDATE people SET prefs = \'{"theme":"dark"}\''
      );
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
      rmSync(data, { force: true, recursive: true });
    }, 120_000);

    it("waits for the owner, who sees all of it, and nothing of it is here yet", async () => {
      await expect(leave(TEAM)).resolves.toBe(
        "The agents file waits for the owner: 2 agents, 1 skill, 1 channel, 1 routine. They see all of it on their first entry, and nothing comes in before they confirm."
      );
      const boss = await pageOf(owner);
      const { postgres } = await boss.call<Snapshot>("snapshot");
      expect(postgres?.readyTeam).toBeTruthy();
      expect(postgres?.firstSetup).toStrictEqual({ later: false });
      const { id, preview, refused } = await waiting(boss);
      expect(id).toBe(teamId(TEAM));
      expect(refused).toBeUndefined();
      expect(
        preview?.agents.map(({ instructions, name }) => [name, instructions])
      ).toStrictEqual([
        ["Zoe", "Work as Zoe."],
        ["Lia", "Work as Lia."],
      ]);
      expect(preview?.skills.map(({ body }) => body)).toStrictEqual([
        "1. Read the numbers.",
      ]);
      expect(preview?.channels?.map(({ name }) => name)).toStrictEqual([
        "orders",
      ]);
      expect(preview?.routines?.map(({ prompt }) => prompt)).toStrictEqual([
        "Sum up the orders.",
      ]);
      await expect(tally()).resolves.toBe(NONE);
      expect(kept()).toBeTruthy();
    });

    it("is never shown to anyone else, nor theirs to choose", async () => {
      await leave(TEAM);
      for (const who of [admin, member]) {
        const page = await pageOf(who);
        const { postgres } = await page.call<Snapshot>("snapshot");
        expect(postgres?.readyTeam).toBeUndefined();
        for (const [method, params] of [
          ["readyTeam", undefined],
          ["bringReadyTeam", { id: teamId(TEAM) }],
          ["refuseReadyTeam", { id: teamId(TEAM) }],
        ] as const) {
          await expect(
            refusal(page.call(method, params)),
            `${who.name}: ${method}`
          ).resolves.toBe(L("server.postgresAgents.notAllowed"));
        }
      }
      expect(kept()).toBeTruthy();
      await expect(tally()).resolves.toBe(NONE);
      const boss = await pageOf(owner);
      await expect(waiting(boss)).resolves.toHaveProperty("id", teamId(TEAM));
    });

    it("comes in once when two pages confirm together, in test, closed and off", async () => {
      await leave(TEAM);
      const [desk, phone] = [await pageOf(owner), await pageOf(owner)];
      const { id } = await waiting(desk);
      const hold = await sql.connect();
      await hold.query("BEGIN");
      await hold.query("SELECT pg_advisory_xact_lock($1)", [NAME_LOCK]);
      const both = Promise.all([bring(desk, id), bring(phone, id)]);
      await waitFor("both held back", async () => {
        const [row] = await table<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        );
        return row?.n === 2;
      });
      await hold.query("COMMIT");
      hold.release();
      const answers = await both;
      const made = answers.filter((one) => one !== null);
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({ channels: 1, routines: 1, skills: 1 });
      expect(made[0]?.agents.map(({ name }) => name)).toStrictEqual([
        "Zoe",
        "Lia",
      ]);
      await expect(tally()).resolves.toBe(ALL);
      expect(kept()).toBeFalsy();

      const { agents, postgres } = await desk.call<Snapshot>("snapshot");
      expect(agents.map(({ testing }) => testing)).toStrictEqual([true, true]);
      await expect(
        table("SELECT enabled FROM routines")
      ).resolves.toStrictEqual([{ enabled: false }]);
      expect(postgres?.readyTeam).toBeUndefined();
      // It goes on with the first of the file, on every page.
      expect(postgres?.firstSetup).toStrictEqual({
        agentId: made[0]?.agents[0]?.id,
        later: false,
      });
      for (const page of [desk, phone]) {
        await waitFor("the news", () =>
          page.events().some(({ type }) => type === "ready_team")
        );
      }
      // The people of the team see no agent and no channel before the release.
      const other = await pageOf(member);
      const seen = await other.call<Snapshot>("snapshot");
      expect(seen.agents).toStrictEqual([]);
      expect(
        seen.conversations.some(({ name }) => name === "orders")
      ).toBeFalsy();
      // The same request again, after an answer that got lost.
      await expect(bring(desk, id)).resolves.toBeNull();
      await expect(desk.call("readyTeam")).resolves.toBeNull();
      await expect(tally()).resolves.toBe(ALL);
    });

    it("is known by the owner's choice when a server stopped before it deleted the file", async () => {
      await leave(TEAM);
      const boss = await pageOf(owner);
      await bring(boss, teamId(TEAM));
      const left = (): void => {
        writeFileSync(path.join(data, READY_TEAM_FILE), TEAM);
      };
      left();
      await expect(bring(boss, teamId(TEAM))).resolves.toBeNull();
      expect(kept()).toBeFalsy();
      left();
      await expect(boss.call("readyTeam")).resolves.toBeNull();
      expect(kept()).toBeFalsy();
      left();
      const { postgres } = await boss.call<Snapshot>("snapshot");
      expect(postgres?.readyTeam).toBeUndefined();
      expect(kept()).toBeFalsy();
      await expect(tally()).resolves.toBe(ALL);
    });

    it("brings only what was seen: with another file left meanwhile, it asks again", async () => {
      await leave(TEAM);
      const boss = await pageOf(owner);
      const { id } = await waiting(boss);
      await expect(leave(fileOf("Nina"))).resolves.toContain(
        "1 agent, 0 skills"
      );
      const again = L("core.readyTeam.changed");
      await expect(refusal(bring(boss, id))).resolves.toBe(again);
      await expect(refusal(boss.call("refuseReadyTeam", { id }))).resolves.toBe(
        again
      );
      await expect(tally()).resolves.toBe(NONE);
      const now = await waiting(boss);
      expect(now.preview?.agents.map(({ name }) => name)).toStrictEqual([
        "Nina",
      ]);
      await bring(boss, now.id);
      await expect(tally()).resolves.toBe("1 0 0 0");
    });

    it("is gone for good once turned down, and another file may come", async () => {
      await leave(TEAM);
      const boss = await pageOf(owner);
      await boss.call("refuseReadyTeam", { id: teamId(TEAM) });
      expect(kept()).toBeFalsy();
      await expect(tally()).resolves.toBe(NONE);
      await expect(boss.call("readyTeam")).resolves.toBeNull();
      await expect(setup()).resolves.toStrictEqual({ later: false });
      // Asked again, and confirmed by a page that was late.
      await boss.call("refuseReadyTeam", { id: teamId(TEAM) });
      await expect(bring(boss, teamId(TEAM))).resolves.toBeNull();
      await expect(leave(TEAM)).resolves.toContain(
        "turned this same file down"
      );
      expect(kept()).toBeFalsy();
      await expect(leave(fileOf("Nina"))).resolves.toContain("1 agent");
      await expect(waiting(boss)).resolves.toHaveProperty("preview");
    });

    it("is not kept where there is or there was an agent", async () => {
      const boss = await pageOf(owner);
      const agent = await boss.call<Agent>("createAgent", { name: "Faro" });
      const said = "this installation has an agent, or had one";
      await expect(leave(TEAM)).resolves.toContain(said);
      await boss.call("archiveAgent", { archived: true, id: agent.id });
      await boss.call("deleteAgent", { id: agent.id });
      await expect(leave(TEAM)).resolves.toContain(said);
      expect(kept()).toBeFalsy();
      await expect(boss.call("readyTeam")).resolves.toBeNull();
    });

    it("opens the setup where an AI was there from the start, and ends it", async () => {
      await expect(setup(true)).resolves.toBeNull();
      await leave(TEAM);
      await expect(setup(true)).resolves.toStrictEqual({ later: false });
      // Put off, the team waits, on this device and on any other.
      await putOffFirstSetup(pool, owner.id, true);
      await expect(setup(true)).resolves.toStrictEqual({ later: true });
      await putOffFirstSetup(pool, owner.id, false);
      const boss = await pageOf(owner);
      await boss.call("refuseReadyTeam", { id: teamId(TEAM) });
      // The jobs come in its place.
      await expect(setup(true)).resolves.toStrictEqual({ later: false });
      await leave(fileOf("Nina"));
      await bring(boss, teamId(fileOf("Nina")));
      await expect(setup(true)).resolves.toBeNull();
    });

    it("still waits after a first agent made on an app that knows nothing of it", async () => {
      await leave(TEAM);
      const boss = await pageOf(owner);
      const agent = await boss.call<Agent>("createAgent", {
        first: true,
        name: "Lia",
      });
      const { postgres } = await boss.call<Snapshot>("snapshot");
      expect(postgres?.readyTeam).toBeTruthy();
      expect(postgres?.firstSetup).toStrictEqual({
        agentId: agent.id,
        later: false,
      });
      const { id, preview } = await waiting(boss);
      expect(preview?.agents.map(({ name, was }) => [name, was])).toStrictEqual(
        [
          ["Zoe", undefined],
          ["Lia 2", "Lia"],
        ]
      );
      await bring(boss, id);
      await expect(tally()).resolves.toBe("3 1 1 1");
    });

    it("says why one can't come in, and lets the owner turn it down", async () => {
      const bad = fileOf("Zoe").replace('"handle":"zoe"', '"handle":"Z O E"');
      writeFileSync(path.join(data, READY_TEAM_FILE), bad);
      const boss = await pageOf(owner);
      const { id, preview, refused } = await waiting(boss);
      expect(preview).toBeUndefined();
      expect(refused).toMatch(/\w/u);
      await expect(refusal(bring(boss, id))).resolves.toBe(refused);
      await expect(tally()).resolves.toBe(NONE);
      expect(kept()).toBeTruthy();
      await expect(refusal(leave(bad))).resolves.not.toBe("ok");
      await boss.call("refuseReadyTeam", { id });
      expect(kept()).toBeFalsy();
    });

    it("takes the team file that Tucano exports", async () => {
      await expect(leave(TUCANO)).resolves.toContain("1 agent");
      const boss = await pageOf(owner);
      const { id, preview } = await waiting(boss);
      expect(preview?.agents.map(({ name }) => name)).toStrictEqual(["Nina"]);
      await expect(bring(boss, id)).resolves.toMatchObject({
        agents: [{ name: "Nina" }],
      });
    });

    it("makes one first team of the files that two pages pick in its place", async () => {
      const [desk, phone] = [await pageOf(owner), await pageOf(owner)];
      const [one, other] = await Promise.all([
        pick(desk, "desk", "Zoe"),
        pick(phone, "phone", "Nina"),
      ]);
      const [came, late] = one.before === true ? [other, one] : [one, other];
      expect(came.before).toBeUndefined();
      expect(late).toMatchObject({ agents: came.agents, before: true });
      await expect(tally()).resolves.toBe("1 0 0 0");
      await expect(setup()).resolves.toStrictEqual({
        agentId: came.agents[0]?.id,
        later: false,
      });
      // Each asked again hears what it heard before, and makes nothing.
      await expect(pick(desk, "desk", "Zoe")).resolves.toStrictEqual(one);
      await expect(pick(phone, "phone", "Nina")).resolves.toStrictEqual(other);
      await expect(tally()).resolves.toBe("1 0 0 0");
      // An administrator imports files, and the first setup isn't theirs.
      const page = await pageOf(admin);
      await expect(refusal(pick(page, "admin", "Rui"))).resolves.toBe(
        L("server.postgresAgents.notAllowed")
      );
    });
  }
);
