// Who gets into a team folder, changed by two people (docs/postgres-documents.md#sharing): each save brings only the rows
// its person changed, and the database lays them over what the folder, or the one above, says once that save has its
// turn. The two servers are of the same installation, so what makes them take turns is the database. Real PostgreSQL in
// Docker: only with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lockDocs, PostgresDocuments } from "../src/core/postgres/documents";
import { DOC_LIMITS } from "../src/core/postgres/documents-rules";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveDocuments } from "../src/server/postgres-documents";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, FolderAccess } from "../src/shared/docs";
import type { FolderAccessChange } from "../src/shared/folder-change";
import { setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const { owner } = FIXTURE;
const [admin, ana, bruno, davi, gone] = [
  "person-admin",
  "ana",
  "bruno",
  "davi",
  "gone",
];
const leo = "agent-leo";
const ONLY_ADMIN = "Only the owner or an admin can do that.";
const INVALID = "That request isn't valid.";
const TOO_MANY = "There are too many already. Remove one first.";
const UNSUPPORTED = "This isn't available on this server yet.";

const access = (more: Partial<FolderAccess> = {}): FolderAccess => ({
  ...noAccess(),
  ...more,
});
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "two people changing who gets into a folder on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let serial = 0;
    const pools: Pool[] = [];

    const server = async () => {
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const told: string[] = [];
      const docs = new PostgresDocuments(pool, {
        told: (ids) => {
          told.push(...ids);
        },
      });
      return { docs, pool, told };
    };
    let one: Awaited<ReturnType<typeof server>>;
    let two: Awaited<ReturnType<typeof server>>;

    const made = async (
      more: { access?: FolderAccess; parentId?: string } = {}
    ): Promise<DocFolder> => {
      serial += 1;
      const { value } = await one.docs.saveFolder(owner, {
        name: `Folder ${serial}`,
        parentId: null,
        rule: "",
        ...more,
      });
      one.told.length = 0;
      two.told.length = 0;
      return value;
    };
    const now = async ({ id }: DocFolder): Promise<DocFolder> => {
      const { folders } = await one.docs.tree(owner);
      return folders.find((f) => f.id === id)!;
    };
    const says = async (f: DocFolder): Promise<FolderAccess | null> => {
      const { access: own } = await now(f);
      return own;
    };
    // The owner changes it on one server, and the admin on the other.
    const byOwner = async (f: DocFolder, accessChange: FolderAccessChange) =>
      await one.docs.saveFolder(owner, { accessChange, id: f.id });
    const byAdmin = async (f: DocFolder, accessChange: FolderAccessChange) =>
      await two.docs.saveFolder(admin, { accessChange, id: f.id });
    const sees = async (who: string, f: DocFolder): Promise<string> => {
      const { can } = await one.docs.tree(who);
      return can[f.id] ?? "nothing";
    };
    // Both saves asked while the documents are held, so each waits its turn having seen neither.
    const atOnce = async (
      ...saves: (() => Promise<unknown>)[]
    ): Promise<void> => {
      const hold: PoolClient = await sql.connect();
      try {
        await hold.query("BEGIN");
        await lockDocs(hold);
        const asked = Promise.all(saves.map(async (save) => await save()));
        await waitFor(
          `${saves.length} waiting`,
          async () => {
            const { rowCount } = await sql.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
            );
            return (rowCount ?? 0) >= saves.length;
          },
          3000
        );
        await hold.query("COMMIT");
        await asked;
      } finally {
        hold.release(true);
      }
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-both-")), "proof");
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
        `INSERT INTO people (id, name, role, created_at, removed_at)
         SELECT id, id, CASE WHEN id = $2 THEN 'admin' ELSE 'member' END, 1, CASE WHEN id = $3 THEN 1 END
           FROM unnest($1::text[]) AS id`,
        [[admin, ana, bruno, davi, gone], admin, gone]
      );
      await sql.query(
        `INSERT INTO agents (id, name, handle, instructions, created_at, updated_at)
         VALUES ($1, 'Leo', 'leo', '', 1, 1)`,
        [leo]
      );
      one = await server();
      two = await server();
    }, 300_000);

    beforeEach(async () => {
      setLang("en");
      await sql.query(
        "UPDATE people SET role = CASE WHEN id = $1 THEN 'admin' ELSE role END",
        [admin]
      );
    });

    afterAll(async () => {
      setLang("pt");
      await Promise.all(
        [...pools, sql].map(async (pool) => {
          await pool?.end();
        })
      );
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("keeps both changes, asked at the same moment on two servers", async () => {
      const f = await made({
        access: access({ people: { [ana]: "view", [bruno]: "edit" } }),
      });
      await atOnce(
        async () => await byAdmin(f, { people: { [bruno]: null } }),
        async () =>
          await byOwner(f, {
            agents: { [leo]: "read" },
            people: { [davi]: "view" },
          })
      );
      await expect(says(f)).resolves.toStrictEqual(
        access({
          agents: { [leo]: "read" },
          people: { [ana]: "view", [davi]: "view" },
        })
      );
      // Whoever was taken out stays out, and hears of it.
      await expect(sees(bruno, f)).resolves.toBe("nothing");
      expect([...one.told, ...two.told]).toContain(bruno);
    }, 60_000);

    it("lets the last one count on the same row", async () => {
      const f = await made({ access: access({ people: { [bruno]: "edit" } }) });
      await byAdmin(f, { everyone: "view", people: { [bruno]: null } });
      await byOwner(f, { people: { [bruno]: "view" } });
      await byOwner(f, { allAgents: "read", everyone: "edit" });
      await byAdmin(f, { allAgents: null, everyone: null });
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [bruno]: "view" } })
      );
    }, 60_000);

    it("starts a folder that follows the one above from what that one says by then", async () => {
      const top = await made({
        access: access({
          agents: { [leo]: "read" },
          everyone: "view",
          people: { [bruno]: "edit" },
        }),
      });
      const inside = await made({ parentId: top.id });
      await atOnce(
        async () =>
          await byAdmin(top, {
            agents: { [leo]: null },
            everyone: null,
            people: { [bruno]: null },
          })
      );
      await byOwner(inside, { people: { [davi]: "view" } });
      await expect(says(inside)).resolves.toStrictEqual(
        access({ people: { [davi]: "view" } })
      );
      await expect(sees(ana, inside)).resolves.toBe("nothing");
      // What the one above gives later doesn't reach a folder with its own rule.
      await byAdmin(top, { everyone: "view" });
      await expect(sees(ana, inside)).resolves.toBe("nothing");
      await byOwner(inside, { follows: true });
      await expect(says(inside)).resolves.toBeNull();
      await expect(sees(ana, inside)).resolves.toBe("view");
    }, 60_000);

    it("leaves a folder following, and tells no one, when no row changes anything", async () => {
      const top = await made({ access: access({ people: { [ana]: "edit" } }) });
      const inside = await made({ parentId: top.id });
      for (const change of [
        {},
        { follows: true },
        // Someone who left, and an agent that never was, change nothing either.
        { agents: { ghost: "read" }, people: { [gone]: "edit" } },
        { everyone: null, people: { [ana]: "edit", [davi]: null } },
      ] as FolderAccessChange[]) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const { changed } = await byOwner(inside, change);
        expect(changed).toBeFalsy();
      }
      expect(one.told).toStrictEqual([]);
      await expect(says(inside)).resolves.toBeNull();
      // Asked to have its own, it says the same as the one above.
      await byOwner(inside, { follows: false });
      await expect(says(inside)).resolves.toStrictEqual(
        access({ people: { [ana]: "edit" } })
      );
    }, 60_000);

    it("keeps who gets in out of a new name, what it is for, a new place and approval", async () => {
      const [top, other] = [
        await made({ access: access({ everyone: "view" }) }),
        await made(),
      ];
      const f = await made({
        access: access({ people: { [bruno]: "edit" } }),
        parentId: top.id,
      });
      await byAdmin(f, { people: { [bruno]: null, [davi]: "view" } });
      await two.docs.saveFolder(admin, { id: f.id, name: "Fees 2030" });
      await two.docs.saveFolder(admin, { id: f.id, parentId: other.id });
      await one.docs.saveFolder(owner, { id: f.id, rule: "What goes out" });
      await one.docs.saveFolder(owner, { id: f.id, needsApproval: true });
      await expect(now(f)).resolves.toMatchObject({
        access: access({ people: { [davi]: "view" } }),
        name: "Fees 2030",
        needsApproval: true,
        parentId: other.id,
        rule: "What goes out",
      });
    }, 60_000);

    it("starts from the folder it goes to, when it moves and changes who gets in at once", async () => {
      const [open, closed] = [
        await made({ access: access({ everyone: "view" }) }),
        await made(),
      ];
      const f = await made({ parentId: open.id });
      await one.docs.saveFolder(owner, {
        accessChange: { people: { [davi]: "view" } },
        id: f.id,
        parentId: closed.id,
      });
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [davi]: "view" } })
      );
      await expect(sees(ana, f)).resolves.toBe("nothing");
    }, 60_000);

    it("lets only the owner and admins change it, as they are when it is their turn", async () => {
      const f = await made({ access: access({ people: { [ana]: "edit" } }) });
      const asAna = async (accessChange: FolderAccessChange) =>
        await refusal(one.docs.saveFolder(ana, { accessChange, id: f.id }));
      await expect(asAna({ people: { [davi]: "view" } })).resolves.toBe(
        ONLY_ADMIN
      );
      // Not even one that changes nothing: what is refused never says who is named.
      await expect(asAna({ people: { [ana]: "edit" } })).resolves.toBe(
        ONLY_ADMIN
      );
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        admin,
      ]);
      await expect(refusal(byAdmin(f, { everyone: "edit" }))).resolves.toBe(
        "That folder doesn't exist, or you don't have access to it."
      );
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [ana]: "edit" } })
      );
      // Whoever runs the place still gets in after taking themselves out: their role lets them.
      await byOwner(f, { people: { [ana]: null, [owner]: null } });
      await expect(sees(owner, f)).resolves.toBe("edit");
    }, 60_000);

    it("refuses what a folder can't hold, and changes nothing", async () => {
      const f = await made({ access: access({ people: { [ana]: "edit" } }) });
      const many = Object.fromEntries(
        Array.from({ length: DOC_LIMITS.grants + 1 }, (_, i) => [
          `someone-${i}`,
          "view",
        ])
      );
      const wrong: [object, string][] = [
        [{ agents: { [leo]: "write" } }, UNSUPPORTED],
        [{ allAgents: "write" }, UNSUPPORTED],
        [{ sectors: { [leo]: "read" } }, UNSUPPORTED],
        [{ people: { [davi]: "all" } }, INVALID],
        [{ everyone: "all" }, INVALID],
        [{ people: [davi] }, INVALID],
        [{ follows: "yes" }, INVALID],
        [{ people: many }, TOO_MANY],
      ];
      for (const [accessChange, why] of wrong) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const said = await refusal(
          one.docs.saveFolder(owner, { accessChange, id: f.id })
        );
        expect(said).toBe(why);
      }
      // Never the two ways at once, nor a change of a folder that isn't there yet.
      const change = { everyone: "view" };
      for (const params of [
        { access: access(), accessChange: change, id: f.id },
        { accessChange: change, name: "New", parentId: null, rule: "" },
        { name: "New", rule: "" },
        { name: "New", parentId: null },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const said = await refusal(one.docs.saveFolder(owner, params));
        expect(said).toBe(INVALID);
      }
      const { folders } = await one.docs.tree(owner);
      const personal = folders.find((x) => x.privateTo === owner)!;
      await expect(
        refusal(byOwner(personal, { people: { [ana]: "view" } }))
      ).resolves.toBe("A personal folder cannot be shared.");
      expect(folders.map((x) => x.name)).not.toContain("New");
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [ana]: "edit" } })
      );
    }, 60_000);

    it("never names more people than a folder holds, row by row", async () => {
      const small = new PostgresDocuments(one.pool, { limits: { grants: 2 } });
      const f = await made({
        access: access({ people: { [ana]: "view", [bruno]: "view" } }),
      });
      const change = async (people: FolderAccessChange["people"]) =>
        await refusal(
          small.saveFolder(owner, { accessChange: { people }, id: f.id })
        );
      await expect(change({ [davi]: "view" })).resolves.toBe(TOO_MANY);
      await expect(change({ [ana]: null, [davi]: "view" })).resolves.toBe("ok");
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [bruno]: "view", [davi]: "view" } })
      );
    }, 60_000);

    it("refuses at the door the whole list of a page from before, and leaves the folder as it is", async () => {
      const f = await made({ access: access({ people: { [bruno]: "edit" } }) });
      const methods = new Map<Method, PostgresMethod>();
      serveDocuments(
        {
          register: (method, answer) => {
            methods.set(method, answer);
          },
          tell: () => {},
        },
        one.pool
      );
      const page = async (params: object): Promise<string> => {
        const person = {
          about: "",
          id: owner,
          name: "",
          role: "owner",
        } as const;
        const save = methods.get("docFolderSave");
        return await refusal(
          Promise.resolve(save?.({ now: 1, params, person }))
        );
      };
      await byAdmin(f, { people: { [bruno]: null } });
      const { id, name, parentId, rule } = f;
      const whole = access({ people: { [bruno]: "edit", [davi]: "view" } });
      for (const old of [whole, null]) {
        // oxlint-disable-next-line no-await-in-loop -- one save after the other
        const said = await page({ access: old, id, name, parentId, rule });
        expect(said).toBe(
          "This page is out of date. Reload it to change who gets into the folder."
        );
      }
      await expect(says(f)).resolves.toStrictEqual(access());
      // After it reloads, only what its person marks goes.
      await expect(
        page({ accessChange: { people: { [davi]: "view" } }, id })
      ).resolves.toBe("ok");
      await expect(says(f)).resolves.toStrictEqual(
        access({ people: { [davi]: "view" } })
      );
    }, 60_000);
  }
);
