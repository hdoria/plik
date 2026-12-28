// Where agents' desktops keep their files, as written down on PostgreSQL
// (src/core/postgres/desk-homes.ts, docs/adr/0021). Real PostgreSQL in Docker:
// only with POSTGRES_PROOF=1.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import type { PoolClient } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { chosen, counted, nextMarks } from "../src/core/desk-files.ts";
import { agentChat } from "../src/core/postgres/agent-chat";
import { retireAgent } from "../src/core/postgres/agent-deletion";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import {
  deskHome,
  eraseDesk,
  erasedOn,
  erasuresOn,
  settleDesk,
} from "../src/core/postgres/desk-homes";
import { transaction } from "../src/core/postgres/transaction";
import { noPrograms } from "./helpers/fake-claude";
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

const mark = (n: number) => ({ id: `copy-${n}`, n });
const NEW = { given: [], last: 0, unsure: false, valid: undefined };

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the homes of agents' desktops on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let agents: ReturnType<typeof agentChat>["agents"];
    let made = 0;
    let agentId = "";

    const inside = async <T>(act: (c: PoolClient) => Promise<T>): Promise<T> =>
      await transaction(pool, act);

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-dh-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      pool = await startInstallation(alpha);
      const serverKey = Buffer.from(alpha.secrets.serverKey, "base64");
      ({ agents } = agentChat(pool, {
        deliver: () => {},
        revocations: revocationsOf(alpha),
        service: new PostgresAiConnections(pool, {
          env: {},
          keys: aiKeys(serverKey, alpha.identity.id),
          programs: noPrograms(),
        }),
      }));
    }, 300_000);

    beforeEach(async () => {
      made += 1;
      const handle = `desk${made}`;
      ({ id: agentId } = await agents.create(FIXTURE.owner, {
        handle,
        name: handle,
      }));
    });

    afterEach(async () => {
      await sql.query("DELETE FROM desk_erasures");
    });

    afterAll(async () => {
      await pool.end();
      await sql.end();
      await cleanProof(root);
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("are read as they were written, and are none before that", async () => {
      await expect(
        inside(async (c) => await deskHome(c, agentId))
      ).resolves.toBeUndefined();
      const { known } = nextMarks(NEW, () => `${agentId}-${(made += 1)}`);
      const first = { ...NEW, ...known };
      await inside(async (c) => {
        await settleDesk(c, agentId, { known: first, runnerId: "one" });
      });
      await expect(
        inside(async (c) => await deskHome(c, agentId))
      ).resolves.toStrictEqual({ known: first, runnerId: "one" });
      const [, spare] = first.given;
      if (spare === undefined) {
        throw new Error("Two marks are given");
      }
      const next = counted(first, spare);
      await inside(async (c) => {
        await settleDesk(c, agentId, { known: next, runnerId: "one" });
      });
      await expect(
        inside(async (c) => await deskHome(c, agentId))
      ).resolves.toStrictEqual({ known: next, runnerId: "one" });
    });

    it("have only the copies there were erased, and never one made later", async () => {
      const known = {
        ...NEW,
        given: [mark(4)],
        last: 4,
        valid: mark(3),
      };
      await inside(async (c) => {
        await settleDesk(c, agentId, { known, runnerId: "one" });
        await eraseDesk(c, agentId, { also: [mark(9)], at: 5 });
      });
      const [waits] = await inside(async (c) => await erasuresOn(c, "one"));
      expect(waits).toStrictEqual({
        agentId,
        askedAt: 5,
        ids: ["copy-4", "copy-9", "copy-3"],
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "two"))
      ).resolves.toStrictEqual([]);
      // It begins empty, with numbers no copy of before had.
      await expect(
        inside(async (c) => await deskHome(c, agentId))
      ).resolves.toStrictEqual({
        known: { ...NEW, last: 9 },
        runnerId: "one",
      });
    });

    it("wait for what was asked to be erased meanwhile too", async () => {
      const one = { ...NEW, last: 1, valid: mark(1) };
      await inside(async (c) => {
        await settleDesk(c, agentId, { known: one, runnerId: "one" });
        await eraseDesk(c, agentId, { at: 1 });
      });
      const [first] = await inside(async (c) => await erasuresOn(c, "one"));
      if (first === undefined) {
        throw new Error("One waits");
      }
      await inside(async (c) => {
        const two = { ...NEW, last: 2, valid: mark(2) };
        await settleDesk(c, agentId, { known: two, runnerId: "one" });
        await eraseDesk(c, agentId, { at: 1 });
        await erasedOn(c, "one", first);
      });
      const [both] = await inside(async (c) => await erasuresOn(c, "one"));
      expect(both?.ids).toStrictEqual(["copy-1", "copy-2"]);
      await inside(async (c) => {
        if (both !== undefined) {
          await erasedOn(c, "one", both);
        }
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "one"))
      ).resolves.toStrictEqual([]);
    });

    it("go with their agent, whose files are erased", async () => {
      await inside(async (c) => {
        const known = { ...NEW, last: 1, valid: mark(1) };
        await settleDesk(c, agentId, { known, runnerId: "one" });
        await retireAgent(c, agentId, 7);
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "one"))
      ).resolves.toStrictEqual([{ agentId, askedAt: 7, ids: ["copy-1"] }]);
    });

    it("say nothing to erase when nothing was ever kept", async () => {
      await inside(async (c) => {
        const known = chosen(NEW, { kept: undefined, takes: false });
        await settleDesk(c, agentId, { known, runnerId: "one" });
        await eraseDesk(c, agentId, { at: 1 });
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "one"))
      ).resolves.toStrictEqual([]);
    });
  }
);
