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
  erasuresOf,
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
      await sql.query("DELETE FROM runners");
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
        const found = { copy: { ...mark(9), at: 1, size: 1 }, runnerId: "one" };
        await eraseDesk(c, agentId, { at: 5, found });
      });
      const [waits] = await inside(async (c) => await erasuresOn(c, "one"));
      expect(waits).toStrictEqual({
        agentId,
        askedAt: 5,
        ids: ["copy-4", "copy-3", "copy-9"],
        isForGood: false,
        runnerId: "one",
      });
      // Its runner isn't here any more, and may be back as any other.
      await expect(
        inside(async (c) => await erasuresOn(c, "two"))
      ).resolves.toStrictEqual([waits]);
      await sql.query(
        "INSERT INTO runners (id, name, key_hash, created_at) VALUES ('one', 'One', 'x', 1)"
      );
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
        await erasedOn(c, first, true);
      });
      const [both] = await inside(async (c) => await erasuresOn(c, "one"));
      expect(both?.ids).toStrictEqual(["copy-2"]);
      await inside(async (c) => {
        if (both !== undefined) {
          await erasedOn(c, both, true);
        }
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "one"))
      ).resolves.toStrictEqual([]);
    });

    it("are waited for nowhere else once one was erased, and only then", async () => {
      const order = { agentId, askedAt: 1, ids: ["copy-1"], runnerId: "two" };
      await inside(async (c) => {
        const known = { ...NEW, given: [mark(2)], last: 2, valid: mark(1) };
        await settleDesk(c, agentId, { known, runnerId: "one" });
        const found = { copy: { ...mark(1), at: 1, size: 1 }, runnerId: "two" };
        await eraseDesk(c, agentId, { at: 1, found });
        await erasedOn(c, order, false);
      });
      const left = async (): Promise<string[][]> => {
        const all = await inside(async (c) => await erasuresOf(c, agentId));
        return all.map(({ ids }) => ids);
      };
      await expect(left()).resolves.toStrictEqual([["copy-2", "copy-1"]]);
      await inside(async (c) => {
        await erasedOn(c, order, true);
      });
      await expect(left()).resolves.toStrictEqual([["copy-2"]]);
    });

    it("go with their agent, whose files are erased", async () => {
      await inside(async (c) => {
        const known = { ...NEW, last: 1, valid: mark(1) };
        await settleDesk(c, agentId, { known, runnerId: "one" });
        await retireAgent(c, agentId, 7);
      });
      await expect(
        inside(async (c) => await erasuresOn(c, "one"))
      ).resolves.toStrictEqual([
        {
          agentId,
          askedAt: 7,
          ids: [],
          isForGood: true,
          runnerId: "",
        },
        {
          agentId,
          askedAt: 7,
          ids: ["copy-1"],
          isForGood: true,
          runnerId: "one",
        },
      ]);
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
