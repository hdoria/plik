// A file or a folder of Documentos asked for again after its answer was lost
// (the clientId of docAdd, docInboxAdd and docFolderSave,
// src/core/postgres/made-once.ts): one of it, whatever was done to it since,
// and nothing of that for whoever doesn't see it any more. Real PostgreSQL in
// Docker: only with POSTGRES_PROOF=1.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { readAttachments } from "../src/core/postgres/attachments";
import { PostgresChat } from "../src/core/postgres/chat";
import type { Waiting } from "../src/core/postgres/document-approvals";
import { DOCS_LOCK, PostgresDocuments } from "../src/core/postgres/documents";
import type { DocumentsOptions } from "../src/core/postgres/documents";
import type { ReplyRequest } from "../src/core/postgres/openai-responses";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveDocuments } from "../src/server/postgres-documents";
import { noAccess } from "../src/shared/docs";
import type { Doc, DocFolder, FolderAccess } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import { waitFor } from "./helpers/postgres-page";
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

// Ahead of the words below, which are taken from it.
setLang("en");

const {
  general,
  member,
  owner,
}: Record<"general" | "member" | "owner", string> = FIXTURE;
const base64 = (text: string): string => Buffer.from(text).toString("base64");
const LEASE = "Rental agreement. Payment due 2030-01-08.";
const FILE = { data: base64(LEASE), name: "Lease.txt" };
const NOW = new Date(2030, 0, 7, 8).getTime();
const editable: FolderAccess = { ...noAccess(), people: { [member]: "edit" } };

const refusal = async (
  asked: Promise<unknown>
): Promise<{ code?: unknown; message: string }> => {
  try {
    await asked;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    const code: unknown = Reflect.get(error, "code");
    return { message: error.message, ...(code === undefined ? {} : { code }) };
  }
  return { message: "ok" };
};
const DOC_GONE = {
  code: "not-found",
  message: L("core.docsCore.thatDocumentDoesntExistOr"),
};
const IN_TRASH = {
  code: "not-found",
  message: L("core.docsCore.thisDocumentIsInTheTrash"),
};
const NO_FOLDER = { message: L("core.docsCore.thatFolderDoesntExistOrYou") };
const CONFLICT = { message: L("core.madeOnce.conflict") };

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a file or a folder asked for again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let chat: PostgresChat;
    // Whoever changes things meanwhile, on another screen.
    let docs: PostgresDocuments;

    // A server: whom it told, what began to wait there, what it read and what it asked of the AI.
    const serving = (o: DocumentsOptions = {}, advised?: Promise<unknown>) => {
      const methods = new Map<Method, PostgresMethod>();
      const told: (string | undefined)[] = [];
      const waited: Waiting[] = [];
      const asked: ReplyRequest[] = [];
      const extract = vi.fn<() => Promise<string>>(
        async () => await Promise.resolve(LEASE)
      );
      serveDocuments(
        {
          register: (method, answer) => {
            methods.set(method, answer);
          },
          tell: (_event, who) => {
            told.push(who);
          },
        },
        pool,
        {
          extract,
          service: {
            model: "fake",
            reply: async (request) => {
              asked.push(request);
              await advised;
              return {
                cut: false,
                ok: true,
                text: JSON.stringify({
                  datas: [],
                  nome: "Suggested lease",
                  pasta: null,
                  resumo: "A summary",
                }),
              };
            },
          },
          waits: (file) => {
            waited.push(file);
          },
          ...o,
        }
      );
      const call = async <M extends Method>(
        method: M,
        params: Params<M>,
        who = member
      ): Promise<Awaited<Result<M>>> =>
        // oxlint-disable-next-line no-unsafe-type-assertion -- the server's own answer to that method
        (await methods.get(method)?.({
          now: NOW,
          params,
          person: { about: "", id: who, name: "Someone", role: "member" },
        })) as Awaited<Result<M>>;
      return { asked, call, extract, told, waited };
    };
    type Server = ReturnType<typeof serving>;

    const mine = async (who = member): Promise<string> => {
      const { folders } = await docs.tree(who, NOW);
      const personal = folders.find(
        (f) => f.privateTo === who && f.parentId === null
      );
      if (personal === undefined) {
        throw new Error("A personal folder is needed");
      }
      return personal.id;
    };
    const team = async (
      name: string,
      access = editable,
      needsApproval = false
    ): Promise<DocFolder> => {
      const { value } = await docs.saveFolder(owner, {
        access,
        name,
        needsApproval,
        parentId: null,
        rule: "",
      });
      return value;
    };
    const keepOut = async (folder: DocFolder): Promise<void> => {
      await docs.saveFolder(owner, { access: noAccess(), id: folder.id });
    };
    const count = async (
      table: "document_folders" | "documents" | "made_receipts"
    ): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table}`
      );
      return rows[0]?.n ?? 0;
    };
    const waiting = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      );
      return rows[0]?.n ?? 0;
    };
    // While nothing in Documentos can be written.
    const held = async <T>(
      work: () => Promise<T>[],
      waits: number
    ): Promise<T[]> => {
      const holder = await sql.connect();
      let all: Promise<T[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [DOCS_LOCK]);
        all = Promise.all(work());
        await waitFor(
          "all of them waiting",
          async () => (await waiting()) === waits
        );
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      return await all;
    };
    // Asked for once this many wait.
    const after = async (before: number, ask: () => Promise<unknown>) => {
      await waitFor(
        "its place in the queue",
        async () => (await waiting()) === before
      );
      return await refusal(ask());
    };
    const failing = async (
      table: "document_folders" | "documents",
      work: () => Promise<void>
    ): Promise<void> => {
      await sql.query(`
        CREATE FUNCTION fail_made() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_made AFTER INSERT ON ${table} DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_made()`);
      try {
        await work();
      } finally {
        await sql.query(
          `DROP TRIGGER fail_made ON ${table}; DROP FUNCTION fail_made()`
        );
      }
    };

    const filing = async (id: string) => {
      const tree = await docs.tree(member, NOW);
      return tree.docs.find((d) => d.id === id)?.filing;
    };

    const addFolder = async (
      server: Server,
      clientId?: string,
      other: Partial<Params<"docFolderSave">> = {},
      who = member
    ): Promise<DocFolder> =>
      await server.call(
        "docFolderSave",
        {
          name: "Contracts",
          parentId: await mine(who),
          rule: "",
          ...(clientId === undefined ? {} : { clientId }),
          ...other,
        },
        who
      );
    const under = async (id: string): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM document_folders WHERE parent_id = $1",
        [id]
      );
      return rows[0]?.n ?? 0;
    };

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "pg-document-once-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      docs = new PostgresDocuments(pool);
      chat = new PostgresChat(pool, {
        deliver: () => {},
        revocations: revocationsOf(alpha),
      });
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM documents");
      await sql.query("DELETE FROM document_folders");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("UPDATE people SET removed_at = NULL");
    });

    afterAll(async () => {
      await Promise.all([pool?.end(), sql?.end()]);
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    // The two ways a file comes in: into a folder, and into Chegada, which is the person's own folder.
    describe.each(["docAdd", "docInboxAdd"] as const)("%s", (method) => {
      const add = async (
        server: Server,
        clientId?: string,
        other: Partial<Params<"docAdd"> & Params<"docInboxAdd">> = {}
      ): Promise<Doc> => {
        const asked = {
          ...FILE,
          ...(clientId === undefined ? {} : { clientId }),
          ...other,
        };
        return method === "docAdd"
          ? await server.call("docAdd", { folderId: await mine(), ...asked })
          : await server.call("docInboxAdd", asked);
      };

      it("is the one made the first time, and no one is told again", async () => {
        const server = serving();
        const made = await add(server, "one");
        expect(server.told).toStrictEqual([member]);
        await expect(add(server, "one")).resolves.toStrictEqual(made);
        // What a name can't have goes before it is kept, so it makes no other file.
        await expect(
          add(server, "one", { name: " Lease.txt" })
        ).resolves.toStrictEqual(made);
        expect(server.told).toStrictEqual([member]);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is another with another id, or with none", async () => {
        const server = serving();
        const names = [
          await add(server, "one"),
          await add(server, "two"),
          await add(server),
          await add(server),
        ].map(({ name }) => name);
        expect(names).toStrictEqual([
          "Lease.txt",
          "Lease (2).txt",
          "Lease (3).txt",
          "Lease (4).txt",
        ]);
        await expect(count("made_receipts")).resolves.toBe(2);
      });

      it("isn't read again", async () => {
        const server = serving();
        const pdf = { data: base64("%PDF-1.7 made up"), name: "Lease.pdf" };
        const made = await add(server, "one", pdf);
        await expect(add(server, "one", pdf)).resolves.toStrictEqual(made);
        expect(server.extract).toHaveBeenCalledOnce();
      });

      it("is one when it comes twice at the same time", async () => {
        const servers = [serving(), serving()];
        // Made ahead, or making it would wait too.
        await mine();
        const [one, other] = await held(
          () => servers.map(async (server) => await add(server, "one")),
          2
        );
        expect(one).toStrictEqual(other);
        await expect(count("documents")).resolves.toBe(1);
        expect(servers.flatMap(({ told }) => told)).toStrictEqual([member]);
      });

      it.each([{ name: "Other.txt" }, { data: base64("Other words") }])(
        "is refused with other content under the same id: %o",
        async (other) => {
          const server = serving();
          await add(server, "one");
          await expect(
            refusal(add(server, "one", other))
          ).resolves.toStrictEqual(CONFLICT);
          await expect(count("documents")).resolves.toBe(1);
        }
      );

      it("comes as it is now, renamed, with a new version and in another folder", async () => {
        const server = serving();
        const { id } = await add(server, "one");
        const place = await team("Contracts");
        await docs.rename(member, id, "Signed.txt", NOW);
        await docs.addVersion(member, {
          data: base64("Signed"),
          expectedVersion: 1,
          folderId: await mine(),
          id,
          name: "Signed.txt",
        });
        const { value } = await docs.move(member, id, place.id);
        await expect(add(server, "one")).resolves.toStrictEqual(value);
        expect(value).toMatchObject({
          folderId: place.id,
          name: "Signed.txt",
          version: 2,
        });
        await expect(count("documents")).resolves.toBe(1);
      });

      it("isn't made again while it is in the trash nor once it was deleted, and says so", async () => {
        const server = serving();
        const { id } = await add(server, "one");
        await docs.trash(member, id, NOW);
        await expect(refusal(add(server, "one"))).resolves.toStrictEqual(
          IN_TRASH
        );
        await docs.purge(member, id, NOW);
        await expect(refusal(add(server, "one"))).resolves.toStrictEqual(
          DOC_GONE
        );
        await expect(count("documents")).resolves.toBe(0);
        const next = await add(server, "two");
        expect(next).toMatchObject({ name: "Lease.txt" });
        expect(next.id).not.toBe(id);
      });

      it("says nothing of what became of it to whoever doesn't see it any more", async () => {
        const server = serving();
        const { id } = await add(server, "one");
        const place = await team("Contracts");
        await docs.move(member, id, place.id);
        await docs.rename(owner, id, "Raise.txt", NOW);
        await keepOut(place);
        // The same words as for one that was deleted, in the trash or not.
        await expect(refusal(add(server, "one"))).resolves.toStrictEqual(
          DOC_GONE
        );
        await docs.trash(owner, id, NOW);
        await expect(refusal(add(server, "one"))).resolves.toStrictEqual(
          DOC_GONE
        );
        await expect(count("documents")).resolves.toBe(1);
      });

      it("says nothing to someone who isn't here any more", async () => {
        const server = serving();
        const folderId = await mine();
        const asked = { ...FILE, ...(method === "docAdd" && { folderId }) };
        const ask = async (clientId: string, name: string) =>
          await refusal(server.call(method, { ...asked, clientId, name }));
        await ask("one", FILE.name);
        await expect(count("documents")).resolves.toBe(1);
        await sql.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
          member,
        ]);
        const denied = { message: L("core.postgresTasks.notAllowed") };
        await expect(
          Promise.all([
            ask("one", FILE.name),
            ask("one", "Other.txt"),
            ask("never", FILE.name),
          ])
        ).resolves.toStrictEqual([denied, denied, denied]);
      });

      it.each([
        {
          full: L("core.postgresDocuments.tooManyFiles", { max: 1 }),
          limits: { files: 1 },
        },
        {
          full: L("core.postgresDocuments.full", { mb: 0 }),
          limits: { totalBytes: LEASE.length },
        },
      ])(
        "is found after it took the last room there was, and a new one is refused: $full",
        async ({ full, limits }) => {
          const server = serving({ limits });
          const made = await add(server, "one");
          await expect(add(server, "one")).resolves.toStrictEqual(made);
          await expect(refusal(add(server, "two"))).resolves.toStrictEqual({
            message: full,
          });
          await expect(count("made_receipts")).resolves.toBe(1);
        }
      );

      it("leaves no receipt when it failed: the same request makes it later", async () => {
        const server = serving();
        await mine();
        await failing("documents", async () => {
          await expect(add(server, "one")).rejects.toThrow("test failure");
        });
        await expect(count("made_receipts")).resolves.toBe(0);
        expect(server.told).toStrictEqual([]);
        await expect(add(server, "one")).resolves.toMatchObject({
          name: "Lease.txt",
        });
      });

      it("takes only an id that can be one", async () => {
        const server = serving();
        for (const clientId of ["", "with space", "x".repeat(101)]) {
          // oxlint-disable-next-line no-await-in-loop -- one person's files are shared: the steps go in order
          const { message } = await refusal(add(server, clientId));
          expect(message).toContain("clientId");
        }
        await expect(count("documents")).resolves.toBe(0);
      });
    });

    describe("a file in a team folder", () => {
      it("is refused as always once the person can't get into the folder, whatever they send", async () => {
        const server = serving();
        const place = await team("Contracts");
        const ask = async (clientId: string, name = FILE.name) =>
          await refusal(
            server.call("docAdd", {
              ...FILE,
              clientId,
              folderId: place.id,
              name,
            })
          );
        await ask("one");
        await expect(count("documents")).resolves.toBe(1);
        const said = async () => [
          await ask("one"),
          await ask("one", "Other.txt"),
          await ask("never"),
        ];
        await docs.saveFolder(owner, {
          access: { ...noAccess(), everyone: "view" },
          id: place.id,
        });
        const denied = { message: L("core.postgresTasks.notAllowed") };
        await expect(said()).resolves.toStrictEqual([denied, denied, denied]);
        await keepOut(place);
        await expect(said()).resolves.toStrictEqual([
          NO_FOLDER,
          NO_FOLDER,
          NO_FOLDER,
        ]);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is refused when the person stops saving in the folder while the second one waits for its turn", async () => {
        const place = await team("Contracts");
        const servers = [serving(), serving()];
        const file = { ...FILE, clientId: "one", folderId: place.id };
        const answers = await held(
          () => [
            ...servers.map(
              async (server, turn) =>
                await after(
                  turn * 2,
                  async () => await server.call("docAdd", file)
                )
            ),
            after(1, async () => {
              await docs.saveFolder(owner, {
                access: { ...noAccess(), everyone: "view" },
                id: place.id,
              });
            }),
          ],
          3
        );
        expect(answers).toStrictEqual([
          { message: "ok" },
          { message: L("core.postgresTasks.notAllowed") },
          { message: "ok" },
        ]);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is another in another folder, or from another person, and conflicts under the same id", async () => {
        const server = serving();
        const [one, two] = [await team("Contracts"), await team("Leases")];
        const asked = { ...FILE, clientId: "one" };
        await server.call("docAdd", { ...asked, folderId: one.id });
        await expect(
          refusal(server.call("docAdd", { ...asked, folderId: two.id }))
        ).resolves.toStrictEqual(CONFLICT);
        await expect(
          refusal(
            server.call("docAdd", {
              ...asked,
              folderId: one.id,
              summary: "Other",
            })
          )
        ).resolves.toStrictEqual(CONFLICT);
        await expect(
          server.call("docAdd", { ...asked, folderId: one.id }, owner)
        ).resolves.toMatchObject({ name: "Lease (2).txt" });
      });

      it("waits for approval once, and no one is asked again", async () => {
        const server = serving();
        const place = await team("Contracts", editable, true);
        const asked = { ...FILE, clientId: "one", folderId: place.id };
        const made = await server.call("docAdd", asked);
        expect(made).toMatchObject({ status: "review" });
        const told = [...server.told];
        await expect(server.call("docAdd", asked)).resolves.toStrictEqual(made);
        expect(server.waited).toHaveLength(1);
        expect(server.told).toStrictEqual(told);
        await expect(docs.waitingFor(owner)).resolves.toHaveLength(1);
        const { value: decided } = {
          value: await docs.decide(owner, {
            id: made.id,
            ok: true,
            version: 1,
          }),
        };
        await expect(server.call("docAdd", asked)).resolves.toStrictEqual(
          decided
        );
        expect(server.waited).toHaveLength(1);
        await expect(docs.waitingFor(owner)).resolves.toStrictEqual([]);
      });
    });

    describe("a file for Chegada, with a suggestion", () => {
      const asked = { ...FILE, clientId: "one", consent: true };

      it("asks the AI once, and keeps what it suggested", async () => {
        const server = serving();
        const made = await server.call("docInboxAdd", asked);
        const suggested = await filing(made.id);
        expect(suggested).toMatchObject({
          suggestedName: "Suggested lease.txt",
        });
        await expect(server.call("docInboxAdd", asked)).resolves.toStrictEqual(
          made
        );
        expect(server.asked).toHaveLength(1);
        await expect(filing(made.id)).resolves.toStrictEqual(suggested);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is another request without it, or with it when it had none", async () => {
        const server = serving();
        await server.call("docInboxAdd", asked);
        await expect(
          refusal(server.call("docInboxAdd", { ...asked, consent: false }))
        ).resolves.toStrictEqual(CONFLICT);
        const plain = await server.call("docInboxAdd", {
          ...FILE,
          clientId: "two",
        });
        await expect(
          server.call("docInboxAdd", {
            ...FILE,
            clientId: "two",
            consent: false,
          })
        ).resolves.toStrictEqual(plain);
        await expect(
          refusal(server.call("docInboxAdd", { ...asked, clientId: "two" }))
        ).resolves.toStrictEqual(CONFLICT);
        expect(server.asked).toHaveLength(1);
      });

      it("is found while the AI still thinks, though another file would be refused", async () => {
        const line: { answer?: (value?: unknown) => void } = {};
        const server = serving(
          {},
          new Promise((resolve) => {
            line.answer = resolve;
          })
        );
        const first = server.call("docInboxAdd", asked);
        try {
          await waitFor("the AI asked", () => server.asked.length === 1);
          const found = await server.call("docInboxAdd", asked);
          expect(found).toMatchObject({ name: "Lease.txt" });
          await expect(
            refusal(server.call("docInboxAdd", { ...asked, clientId: "two" }))
          ).resolves.toStrictEqual({
            message: L("core.documentCatalogue.busy"),
          });
          line.answer?.();
          await expect(first).resolves.toStrictEqual(found);
        } finally {
          line.answer?.();
        }
        expect(server.asked).toHaveLength(1);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is one, asked of the AI once, when it comes twice at the same time", async () => {
        await mine();
        const servers = [serving(), serving()];
        const [one, other] = await held(
          () =>
            servers.map(
              async (server) => await server.call("docInboxAdd", asked)
            ),
          2
        );
        expect(one).toStrictEqual(other);
        expect(servers.flatMap((server) => server.asked)).toHaveLength(1);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("isn't said to be unsaved while the first is still being saved on the same server", async () => {
        await mine();
        const server = serving();
        const [one, other] = await held(
          () => [
            server.call("docInboxAdd", asked),
            server.call("docInboxAdd", asked),
          ],
          1
        );
        expect(one).toStrictEqual(other);
        expect(server.asked).toHaveLength(1);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("is made by the second when the first, still being saved, failed", async () => {
        await mine();
        const server = serving();
        await failing("documents", async () => {
          const both = await held(
            () => [
              refusal(server.call("docInboxAdd", asked)),
              refusal(server.call("docInboxAdd", asked)),
            ],
            1
          );
          expect(both.map(({ message }) => message)).toStrictEqual([
            "test failure",
            "test failure",
          ]);
        });
        await expect(server.call("docInboxAdd", asked)).resolves.toMatchObject({
          name: "Lease.txt",
        });
        expect(server.asked).toHaveLength(1);
      });
    });

    describe("a new folder", () => {
      it("is the one made the first time, and no one is told again", async () => {
        const server = serving();
        const made = await addFolder(server, "one");
        await expect(addFolder(server, "one")).resolves.toStrictEqual(made);
        // What a name can't have goes before it is kept, and no approval is what a folder has when it isn't said.
        await expect(
          addFolder(server, "one", {
            name: " Contracts ",
            needsApproval: false,
          })
        ).resolves.toStrictEqual(made);
        expect(server.told).toStrictEqual([member]);
        await expect(under(await mine())).resolves.toBe(1);
      });

      it("is another with another id, from another person, or with none", async () => {
        const server = serving();
        const place = await team("Clients");
        const inside = { parentId: place.id };
        const names = [
          await addFolder(server, "one", inside),
          await addFolder(server, "two", inside),
          await addFolder(server, undefined, inside),
          await addFolder(server, undefined, inside),
          await addFolder(server, "one", inside, owner),
        ].map(({ name }) => name);
        expect(names).toStrictEqual([
          "Contracts",
          "Contracts (2)",
          "Contracts (3)",
          "Contracts (4)",
          "Contracts (5)",
        ]);
        await expect(count("made_receipts")).resolves.toBe(3);
      });

      it("is one when it comes twice at the same time", async () => {
        const servers = [serving(), serving()];
        const parentId = await mine();
        const [one, other] = await held(
          () =>
            servers.map(
              async (server) => await addFolder(server, "one", { parentId })
            ),
          2
        );
        expect(one).toStrictEqual(other);
        await expect(under(parentId)).resolves.toBe(1);
      });

      it.each([
        { name: "Leases" },
        { rule: "Signed ones" },
        { parentId: null },
        { access: { ...noAccess(), everyone: "view" as const } },
        { access: editable },
        { needsApproval: true },
      ])(
        "is refused with other content under the same id: %o",
        async (other) => {
          const server = serving();
          const { id } = await team("Clients");
          await addFolder(server, "one", { parentId: id }, owner);
          await expect(
            refusal(addFolder(server, "one", { parentId: id, ...other }, owner))
          ).resolves.toStrictEqual(CONFLICT);
          await expect(count("made_receipts")).resolves.toBe(1);
        }
      );

      it("comes as it is now, renamed, shared and in another folder", async () => {
        const server = serving();
        const [one, two] = [await team("Clients"), await team("Suppliers")];
        const { id } = await addFolder(server, "one", { parentId: one.id });
        const { value } = await docs.saveFolder(owner, {
          access: { ...noAccess(), everyone: "edit" },
          id,
          name: "Signed",
          parentId: two.id,
        });
        await expect(
          addFolder(server, "one", { parentId: one.id })
        ).resolves.toStrictEqual(value);
        await expect(under(one.id)).resolves.toBe(0);
      });

      it("isn't made again once it was removed, or for whoever doesn't see it any more, with the same words", async () => {
        const server = serving();
        const place = await team("Clients");
        const inside = { parentId: place.id };
        const removed = await addFolder(server, "one", inside);
        await docs.removeFolder(member, removed.id);
        const hidden = await addFolder(server, "two", inside);
        await docs.saveFolder(owner, {
          access: noAccess(),
          id: hidden.id,
          name: "Raises",
        });
        const gone = { ...NO_FOLDER, code: "not-found" };
        await expect(
          Promise.all([
            refusal(addFolder(server, "one", inside)),
            refusal(addFolder(server, "two", inside)),
          ])
        ).resolves.toStrictEqual([gone, gone]);
        await expect(under(place.id)).resolves.toBe(1);
        await expect(addFolder(server, "three", inside)).resolves.toMatchObject(
          {
            name: "Contracts",
          }
        );
      });

      it("is refused as always once the person can't get into the one it is in, whatever they send", async () => {
        const server = serving();
        const place = await team("Clients");
        const ask = async (clientId: string, name = "Contracts") =>
          await refusal(
            addFolder(server, clientId, { name, parentId: place.id })
          );
        await ask("one");
        await expect(under(place.id)).resolves.toBe(1);
        await keepOut(place);
        await expect(
          Promise.all([ask("one"), ask("one", "Leases"), ask("never")])
        ).resolves.toStrictEqual([NO_FOLDER, NO_FOLDER, NO_FOLDER]);
      });

      it("at the top is only of who still looks after the team", async () => {
        const server = serving();
        const top = { parentId: null };
        const onlyAdmin = {
          message: L("core.docs.onlyTheOwnerOrAnAdminCan"),
        };
        await sql.query("UPDATE people SET role = 'admin' WHERE id = $1", [
          member,
        ]);
        try {
          await addFolder(server, "one", top);
        } finally {
          await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
            member,
          ]);
        }
        await expect(
          refusal(addFolder(server, "one", top))
        ).resolves.toStrictEqual(onlyAdmin);
        await expect(
          refusal(addFolder(server, "never", top))
        ).resolves.toStrictEqual(onlyAdmin);
      });

      it("is found after it took the last room there was, and a new one is refused", async () => {
        const server = serving({ limits: { folders: 2 } });
        const made = await addFolder(server, "one");
        await expect(addFolder(server, "one")).resolves.toStrictEqual(made);
        await expect(refusal(addFolder(server, "two"))).resolves.toStrictEqual({
          message: L("core.postgresDocuments.tooManyFolders", { max: 2 }),
        });
        await expect(count("made_receipts")).resolves.toBe(1);
      });

      it("leaves no receipt when it failed: the same request makes it later", async () => {
        const server = serving();
        const parentId = await mine();
        await failing("document_folders", async () => {
          await expect(addFolder(server, "one", { parentId })).rejects.toThrow(
            "test failure"
          );
        });
        await expect(count("made_receipts")).resolves.toBe(0);
        await expect(
          addFolder(server, "one", { parentId })
        ).resolves.toMatchObject({
          name: "Contracts",
        });
      });

      it("takes an id that can be one, and a change takes none", async () => {
        const server = serving();
        const wrong = {
          message: L("shared.rpcShapes.invalidRequestField", {
            field: "clientId",
          }),
        };
        await expect(
          refusal(addFolder(server, "with space"))
        ).resolves.toStrictEqual(wrong);
        const { id } = await addFolder(server);
        await expect(
          refusal(
            server.call("docFolderSave", { clientId: "one", id, name: "Other" })
          )
        ).resolves.toStrictEqual(wrong);
        await expect(
          server.call("docFolderSave", { id, name: "Other" })
        ).resolves.toMatchObject({ id, name: "Other" });
      });
    });

    // These two need no id: what they are asked with already tells a second try.
    describe("asked again without an id", () => {
      it("a file of a conversation is the copy already in that folder", async () => {
        const attachments = readAttachments([], [FILE]);
        const message = await chat.sendMessage(
          { id: member },
          { attachments, conversationId: general, text: "The lease" },
          NOW
        );
        const artifactId = message?.attachments?.[0]?.id ?? "";
        const folderId = await mine();
        const asked = { artifactId, consent: true, folderId };
        const servers = [serving(), serving()];
        const [one, other] = await held(
          () =>
            servers.map(
              async (server) => await server.call("docSaveArtifact", asked)
            ),
          2
        );
        expect(one).toStrictEqual(other);
        await expect(
          servers[0]?.call("docSaveArtifact", asked)
        ).resolves.toStrictEqual(one);
        await expect(count("documents")).resolves.toBe(1);
      });

      it("a new version isn't added twice, also from a page that saw the first", async () => {
        const server = serving();
        const folderId = await mine();
        const { id } = await server.call("docAdd", { ...FILE, folderId });
        const asked = {
          data: base64("Signed"),
          expectedVersion: 1,
          folderId,
          id,
          name: FILE.name,
        };
        const second = await server.call("docAddVersion", asked);
        expect(second).toMatchObject({ version: 2 });
        // From a page that hasn't heard of it.
        await expect(
          refusal(server.call("docAddVersion", asked))
        ).resolves.toStrictEqual({
          message: L("core.postgresDocuments.changed"),
        });
        // From one that did, as every page of the person does when it is saved.
        await expect(
          server.call("docAddVersion", { ...asked, expectedVersion: 2 })
        ).resolves.toStrictEqual(second);
        const { versions } = await docs.history(member, id);
        expect(versions).toHaveLength(2);
      });
    });
  }
);
