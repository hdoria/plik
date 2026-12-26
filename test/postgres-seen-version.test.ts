// The version whose news someone closed, against a real PostgreSQL
// (setMySeenVersion): each person's own, only a version this server has, and
// never back. Whoever comes in starts with the server's. Needs Docker: runs
// only with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresPeople } from "../src/core/postgres/people";
import { Refusal } from "../src/core/postgres/refusal";
import { postgresSettings } from "../src/server/postgres-chat";
import type {
  PostgresChatPages,
  PostgresMethod,
} from "../src/server/postgres-chat";
import { servePeople } from "../src/server/postgres-people";
import type { Person } from "../src/shared/types";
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

vi.mock(import("../src/core/version"), () => ({ VERSION: "0.10.2" }));

type Prefs = Record<string, unknown>;

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the news someone closed, on PostgreSQL",
  () => {
    let root = "";
    let pool: Pool;
    // The server's side of the pages, without a page.
    const heard: [string, Prefs][] = [];
    const methods = new Map<string, PostgresMethod>();
    let ana: Person;
    let bia: Person;

    let joined = 0;
    const join = async (): Promise<Person> => {
      joined += 1;
      const { code } = await new PostgresAdministration(pool).createInvite(
        FIXTURE.owner,
        { role: "member" }
      );
      const out = await new PostgresPeople(pool).join(
        code,
        `Pessoa ${String(joined)}`
      );
      if ("error" in out) {
        throw new Error(out.error);
      }
      return out.person;
    };
    const prefsOf = async (person: Person): Promise<Prefs> => {
      const { rows } = await pool.query<{ prefs: Prefs }>(
        "SELECT prefs FROM people WHERE id = $1",
        [person.id]
      );
      return rows[0]?.prefs ?? {};
    };
    const call = async (
      person: Person,
      method: string,
      params: unknown
    ): Promise<unknown> =>
      await methods.get(method)?.({ now: Date.now(), params, person });
    const close = async (person: Person, version: unknown): Promise<unknown> =>
      await call(person, "setMySeenVersion", { version });

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-seen-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("the proof made no installation");
      }
      revocationsOf(alpha);
      pool = await startInstallation(alpha);
      const pages = {
        register: (method: string, answer: PostgresMethod) => {
          methods.set(method, answer);
        },
        sendSettings: (person: string, row: { prefs: Prefs }) => {
          heard.push([person, row.prefs]);
        },
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the only two of its methods that these calls use
      servePeople(pages as unknown as PostgresChatPages, pool);
    }, 300_000);

    // Two people from before their version was kept.
    beforeEach(async () => {
      ana = await join();
      bia = await join();
      await pool.query(
        `UPDATE people SET prefs = '{"theme":"dark"}' WHERE id = ANY($1)`,
        [[ana.id, bia.id]]
      );
      heard.length = 0;
    });

    afterAll(async () => {
      await pool?.end();
      if (root !== "" && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("keeps it for whoever is signed in alone, and tells their other pages", async () => {
      await call(ana, "setMySeenVersion", {
        id: bia.id,
        paused: true,
        theme: "light",
        version: "0.10.0",
      });
      const prefs = { seenVersion: "0.10.0", theme: "dark", themeRev: 1 };
      await expect(prefsOf(ana)).resolves.toStrictEqual(prefs);
      await expect(prefsOf(bia)).resolves.toStrictEqual({ theme: "dark" });
      expect(heard).toStrictEqual([[ana.id, prefs]]);
    });

    it("never goes back, whichever device closes them last", async () => {
      await close(ana, "0.10.0");
      await close(ana, "0.9.0");
      await close(ana, "0.10.0");
      // Nothing changed, so nothing is told: the devices don't trade it.
      expect(heard).toHaveLength(1);
      await Promise.all(
        ["0.9.1", "0.10.2", "0.2.0", "0.10.1"].map(
          async (version) => await close(ana, version)
        )
      );
      await expect(prefsOf(ana)).resolves.toMatchObject({
        seenVersion: "0.10.2",
      });
    });

    it.each([
      ["a newer one than the server's", "0.10.3"],
      ["words", "latest"],
      ["part of one", "0.10"],
      ["something after it", "0.10.0\n"],
      ["a long one", `0.10.0-${"a".repeat(60)}`],
      ["a number", 1],
      ["an object", { version: "0.10.0" }],
      ["nothing", undefined],
    ])("refuses %s", async (_what, version) => {
      await expect(close(ana, version)).rejects.toBeInstanceOf(Refusal);
      await expect(prefsOf(ana)).resolves.toStrictEqual({ theme: "dark" });
      expect(heard).toStrictEqual([]);
    });

    it("refuses someone whose access ended while the news were open", async () => {
      await pool.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
        ana.id,
      ]);
      await expect(close(ana, "0.10.0")).rejects.toMatchObject({
        code: "not-allowed",
      });
      await expect(prefsOf(ana)).resolves.toStrictEqual({ theme: "dark" });
    });

    it("starts whoever comes in with the server's version", async () => {
      await expect(prefsOf(await join())).resolves.toMatchObject({
        onboarding: { done: true },
        seenVersion: "0.10.2",
      });
    });

    it("stays through the choices a page from before it saves", async () => {
      await close(ana, "0.10.0");
      await call(ana, "setMyTheme", { theme: "light" });
      const prefs = await prefsOf(ana);
      expect(prefs).toMatchObject({ seenVersion: "0.10.0", theme: "light" });
      const person = { installation: "Team", name: ana.name };
      expect(postgresSettings({ ...person, prefs })).toMatchObject({
        seenVersion: "0.10.0",
        theme: "light",
      });
      expect(
        postgresSettings({ ...person, prefs: { seenVersion: "<b>" } })
      ).not.toHaveProperty("seenVersion");
    });
  }
);
