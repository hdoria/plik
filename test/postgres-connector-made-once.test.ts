// A service connected again after its answer was lost (the clientId of
// connectService, src/core/postgres/made-once.ts): one connector, whatever was
// done to it since, and nothing of it for whoever no longer manages connectors.
// The services are servers of the test's own. Real PostgreSQL in Docker: only
// with POSTGRES_PROOF=1.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresConnectors } from "../src/core/postgres/connectors";
import { PostgresPeople } from "../src/core/postgres/people";
import { sealer } from "../src/core/postgres/sealing";
import { remoteFetch } from "../src/core/remote-mcp/reach";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveConnectors } from "../src/server/postgres-connectors";
import { CONNECTION_LIMITS } from "../src/shared/connections";
import type { ConnectOutcome } from "../src/shared/connections";
import { CATALOG } from "../src/shared/connector-catalog";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import { fakeRemote } from "./helpers/fake-remote-mcp";
import type { FakeRemote } from "./helpers/fake-remote-mcp";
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

// Ahead of the words below, which are taken from it.
setLang("en");

const TOKEN = "fixture-service-token-that-opens-nothing-AbC1";
const OTHER_TOKEN = "fixture-service-token-that-opens-nothing-XyZ2";
const CALLBACK = "https://popos.example/connectors/callback";
const { owner }: { owner: string } = FIXTURE;
const TOOLS = [
  { annotations: { readOnlyHint: true }, name: "list_issues" },
  { name: "create_issue" },
];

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
const CONFLICT = { message: L("core.madeOnce.conflict") };
const REMOVED = { code: "not-found", message: L("core.remote.gone") };
const NOT_ALLOWED = {
  code: "not-allowed",
  message: L("server.postgresPeople.youDontHavePermission"),
};
const WRONG_KEY = { message: L("core.remote.unauthorized") };
const FULL = {
  message: L("core.remote.tooMany", { max: CONNECTION_LIMITS.connections }),
};

type Asked = Params<"connectService">;
const idOf = (outcome: ConnectOutcome): string => {
  if (!("id" in outcome)) {
    throw new Error(`Not connected: ${JSON.stringify(outcome)}`);
  }
  return outcome.id;
};
const asks = (fake: FakeRemote): number => fake.asked.length;

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a service connected again on PostgreSQL",
  () => {
    let installation: ProofInstallation;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let admin: PostgresAdministration;
    let people: PostgresPeople;
    let fake: FakeRemote;
    let joined = 0;
    let logged: unknown[][] = [];
    const keepLog = (...args: unknown[]): void => {
      logged.push(args);
    };

    // A server. `alias`: an address of the catalog's that is the test's service.
    // `over`: how it reaches the database.
    const serving = (
      o: { alias?: string; over?: Pool; serverKey?: Buffer } = {}
    ) => {
      const methods = new Map<Method, PostgresMethod>();
      const told = vi.fn<() => void>();
      const internal = [
        fake.origin,
        ...(o.alias === undefined ? [] : [new URL(o.alias).origin]),
      ];
      const real = remoteFetch({ internal });
      const connectors = new PostgresConnectors(o.over ?? pool, {
        callback: CALLBACK,
        fetch: async (url, init) =>
          await real(String(url) === o.alias ? fake.url : String(url), init),
        internal,
        name: "PopOS",
        sealer: sealer(
          o.serverKey ?? Buffer.from(installation.secrets.serverKey, "base64"),
          installation.identity.id,
          "connectors v1"
        ),
      });
      serveConnectors(
        {
          connectionsChanged: told,
          register: (method, answer) => {
            methods.set(method, answer);
          },
        },
        connectors
      );
      const call = async <M extends Method>(
        method: M,
        params: Params<M>,
        who = owner
      ): Promise<Awaited<Result<M>>> =>
        // oxlint-disable-next-line no-unsafe-type-assertion -- the server's own answer to that method
        (await methods.get(method)?.({
          now: Date.now(),
          params,
          person: { about: "", id: who, name: "Someone", role: "member" },
        })) as Awaited<Result<M>>;
      const connect = async (
        clientId?: string,
        other: Asked = {},
        who = owner
      ): Promise<string> =>
        idOf(
          await call(
            "connectService",
            {
              auth: "token",
              name: "Tracker",
              token: TOKEN,
              url: fake.url,
              ...other,
              ...(clientId === undefined ? {} : { clientId }),
            },
            who
          )
        );
      const names = async (): Promise<string[]> => {
        const { connections } = await call("connections", undefined);
        return connections.map((c) => c.name);
      };
      return { call, connect, connectors, names, told };
    };

    const joins = async (role: "admin" | "member"): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role });
      joined += 1;
      const out = await people.join(code, `Fictional ${joined}`);
      if ("error" in out) {
        throw new Error(out.error);
      }
      return out.person.id;
    };
    const receipts = async (): Promise<string[]> => {
      const { rows } = await sql.query<{ hash: string }>(
        "SELECT content_hash AS hash FROM made_receipts ORDER BY client_id"
      );
      return rows.map((r) => r.hash);
    };
    const written = async (): Promise<string[]> => {
      const { rows } = await sql.query<{ kind: string }>(
        "SELECT kind FROM activity WHERE kind LIKE 'connector.%' ORDER BY at, id"
      );
      return rows.map((r) => r.kind);
    };
    // Everything the database holds, as a dump would have it.
    const everything = async (): Promise<string> => {
      const { rows } = await sql.query<{ name: string }>(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'"
      );
      const all = await Promise.all(
        rows.map(async ({ name }) => await sql.query(`SELECT * FROM "${name}"`))
      );
      return JSON.stringify(all.map((r) => r.rows as unknown));
    };
    // The next answers of the service with its tools wait here, until all of
    // them are said or, with `lost`, dropped.
    const holdLists = () => {
      const waiting: { drop: (error: Error) => void; say: () => void }[] = [];
      fake.beforeList = async () => {
        await new Promise<void>((resolve, reject) => {
          waiting.push({ drop: reject, say: resolve });
        });
      };
      return {
        here: async (n: number): Promise<void> => {
          await waitFor("the service asked", () => waiting.length === n);
        },
        release: (lost = false): void => {
          delete fake.beforeList;
          for (const { drop, say } of waiting.splice(0)) {
            if (lost) {
              drop(new Error("The service went away"));
            } else {
              say();
            }
          }
        },
      };
    };
    // The first one is with the service, held by `lists`, and the others wait
    // for it, each in its turn: past its own look at who asks. The first gives
    // several connections back on its way, and none once it is there. So only
    // from then on is the next one given back that of whoever just asked.
    const inTurn = async <T>(
      lists: ReturnType<typeof holdLists>,
      asked: (() => Promise<T>)[]
    ) => {
      const going: Promise<T>[] = [];
      for (const ask of asked) {
        const looked = once(pool, "release");
        going.push(ask());
        // oxlint-disable-next-line no-await-in-loop -- one behind the other, on purpose
        await (going.length === 1 ? lists.here(1) : looked);
      }
      return going;
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-mcp-")), "proof");
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      installation = first;
      sql = new Pool(connection(installation, "admin"));
      sql.on("error", () => {});
      pool = await startInstallation(installation);
      admin = new PostgresAdministration(pool);
      people = new PostgresPeople(pool);
    }, 300_000);

    beforeEach(async () => {
      fake = await fakeRemote({ auth: { token: TOKEN }, tools: TOOLS });
      logged = [];
      for (const level of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation(keepLog);
      }
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await fake.close();
      await sql.query("DELETE FROM connectors");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("DELETE FROM allowed_destinations");
      await sql.query(
        "DELETE FROM activity WHERE kind LIKE 'connector.%' OR kind LIKE 'destination.%'"
      );
    });

    afterAll(async () => {
      await pool?.end();
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("is the one connected before, and the service isn't asked again", async () => {
      const s = serving();
      const id = await s.connect("lost");
      const before = asks(fake);
      // The same, as someone types it again.
      await expect(
        s.connect("lost", { token: ` ${TOKEN} `, url: ` ${fake.url}` })
      ).resolves.toBe(id);
      // A server started since knows it too.
      await expect(serving().connect("lost")).resolves.toBe(id);
      expect(asks(fake)).toBe(before);
      await expect(s.names()).resolves.toStrictEqual(["Tracker"]);
      await expect(written()).resolves.toStrictEqual(["connector.connected"]);
      // The window closes on the list, which this page may not have read since.
      expect(s.told).toHaveBeenCalledTimes(2);
    }, 60_000);

    it("is found with nothing but its address, and from the catalog", async () => {
      fake.auth = "none";
      const open: Asked = { auth: "none", token: undefined };
      const s = serving();
      const byAddress = await s.connect("address", open);
      await expect(s.connect("address", open)).resolves.toBe(byAddress);

      const entry = CATALOG.find((e) => e.id === "github");
      if (entry === undefined) {
        throw new Error("The catalog's service is missing");
      }
      const catalog = serving({ alias: entry.url });
      const pick = async (clientId: string, token: string): Promise<string> =>
        idOf(
          await catalog.call("connectService", {
            catalog: entry.id,
            clientId,
            values: { token },
          })
        );
      const id = await pick("catalog", TOKEN);
      await expect(pick("catalog", TOKEN)).resolves.toBe(id);
      await expect(
        refusal(pick("catalog", OTHER_TOKEN))
      ).resolves.toStrictEqual(CONFLICT);
      await expect(s.names()).resolves.toStrictEqual([entry.name, "Tracker"]);
    }, 60_000);

    it("is another one with another id, or with none", async () => {
      const s = serving();
      const ids = [
        await s.connect("one"),
        await s.connect("two"),
        await s.connect(),
        await s.connect(),
      ];
      expect(new Set(ids).size).toBe(4);
      await expect(receipts()).resolves.toHaveLength(2);
      // The id is each person's own.
      const other = await joins("admin");
      const theirs = await s.connect("one", {}, other);
      expect(ids).not.toContain(theirs);
    }, 60_000);

    it.each<[what: string, other: () => Asked]>([
      ["key", () => ({ token: OTHER_TOKEN })],
      ["name", () => ({ name: "Support desk" })],
      ["address", () => ({ url: `${fake.url}?team=2` })],
      ["way to sign in", () => ({ auth: "none", token: undefined })],
    ])(
      "is refused with the same id and another %s",
      async (_what, other) => {
        const s = serving();
        const id = await s.connect("lost");
        const before = asks(fake);
        await expect(
          refusal(s.connect("lost", other()))
        ).resolves.toStrictEqual(CONFLICT);
        expect(asks(fake)).toBe(before);
        // What it made is still what the first one asks for.
        await expect(s.connect("lost")).resolves.toBe(id);
        await expect(s.names()).resolves.toStrictEqual(["Tracker"]);
      },
      60_000
    );

    it("tries the key that was corrected, and never says yes for the one before", async () => {
      const s = serving();
      const first = await s.connect("before");
      fake.auth = { token: OTHER_TOKEN };
      const second = await s.connect("corrected", { token: OTHER_TOKEN });
      expect(second).not.toBe(first);
      // One the service doesn't take stays a no, with the right one connected.
      await expect(
        refusal(s.connect("wrong", { token: TOKEN }))
      ).resolves.toStrictEqual(WRONG_KEY);
    }, 60_000);

    it("is found with its new name, and keeps it", async () => {
      const s = serving();
      const id = await s.connect("lost");
      await s.call("renameConnection", { id, name: "Support desk" });
      await expect(s.connect("lost")).resolves.toBe(id);
      await expect(s.names()).resolves.toStrictEqual(["Support desk"]);
    }, 60_000);

    it("keeps the key it was connected with since", async () => {
      const s = serving();
      const id = await s.connect("lost");
      fake.auth = { token: OTHER_TOKEN };
      await s.call("reconnectService", { id, token: OTHER_TOKEN });
      await expect(s.connect("lost")).resolves.toBe(id);
      // The service takes only the new one.
      await s.call("checkConnection", { id });
      await expect(s.call("connections", undefined)).resolves.toMatchObject({
        connections: [{ id, state: "ready" }],
      });
    }, 60_000);

    it("doesn't come back once removed, until asked for as another", async () => {
      const s = serving();
      const id = await s.connect("lost");
      await s.call("removeConnection", { id });
      const before = asks(fake);
      await expect(refusal(s.connect("lost"))).resolves.toStrictEqual(REMOVED);
      expect(asks(fake)).toBe(before);
      await expect(s.names()).resolves.toStrictEqual([]);
      await expect(s.connect("again")).resolves.not.toBe(id);
    }, 60_000);

    it("tells nothing to whoever no longer manages connectors", async () => {
      const s = serving();
      const person = await joins("admin");
      await s.connect("there", {}, person);
      const removed = await s.connect("removed", {}, person);
      await s.call("removeConnection", { id: removed });
      await admin.suspendPerson(owner, person);
      const before = asks(fake);
      const answers = await Promise.all([
        refusal(s.connect("there", {}, person)),
        refusal(s.connect("there", { token: OTHER_TOKEN }, person)),
        refusal(s.connect("removed", {}, person)),
        refusal(s.connect("never", {}, person)),
        // Not even that what they typed is no address.
        refusal(s.connect("there", { url: "no address" }, person)),
      ]);
      expect(answers).toStrictEqual(answers.map(() => NOT_ALLOWED));
      expect(asks(fake)).toBe(before);
    }, 60_000);

    it("is one when both arrive together, and the service is asked by one", async () => {
      const s = serving();
      const lists = holdLists();
      const both = [s.connect("lost"), s.connect("lost")];
      await lists.here(1);
      lists.release();
      const [first, second] = await Promise.all(both);
      expect(second).toBe(first);
      expect(fake.asked.filter((a) => a.rpc === "tools/list")).toHaveLength(1);
      await expect(s.names()).resolves.toStrictEqual(["Tracker"]);
    }, 60_000);

    it("is one when both were already with the service", async () => {
      // Two servers, so neither knows of the other's.
      const lists = holdLists();
      const both = [serving().connect("lost"), serving().connect("lost")];
      await lists.here(2);
      lists.release();
      const [first, second] = await Promise.all(both);
      expect(second).toBe(first);
      await expect(serving().names()).resolves.toStrictEqual(["Tracker"]);
      await expect(written()).resolves.toStrictEqual(["connector.connected"]);
    }, 60_000);

    // Any of those waiting may try next. Whichever it is, the service is asked
    // about that one, and no more than one is connected. Here they go in the
    // order they asked, which is how each case picks the next one.
    it.each<
      [what: string, next: Asked, then: Asked, answers: unknown[], left: string]
    >([
      [
        "the same one",
        {},
        { token: OTHER_TOKEN },
        [{ message: "ok" }, CONFLICT],
        "Tracker",
      ],
      [
        "one with another key, that the service refuses",
        { token: OTHER_TOKEN },
        {},
        [WRONG_KEY, { message: "ok" }],
        "Tracker",
      ],
      [
        "one with another name, that the service takes",
        { name: "Support desk" },
        {},
        [{ message: "ok" }, CONFLICT],
        "Support desk",
      ],
    ])(
      "tries by itself when the one it waited for got a no: %s",
      async (_what, next, then, answers, left) => {
        const s = serving();
        const lists = holdLists();
        const all = await inTurn(
          lists,
          [{}, next, then].map(
            (other) => async () => await refusal(s.connect("lost", other))
          )
        );
        lists.release(true);
        await expect(Promise.all(all)).resolves.toStrictEqual([
          { message: L("core.remote.unreachable") },
          ...answers,
        ]);
        await expect(s.names()).resolves.toStrictEqual([left]);
        await expect(written()).resolves.toStrictEqual(["connector.connected"]);
      },
      60_000
    );

    it("tells nothing to who lost access while it waited", async () => {
      const s = serving();
      const person = await joins("admin");
      const lists = holdLists();
      const lose = async () => await refusal(s.connect("lost", {}, person));
      const both = await inTurn(lists, [lose, lose]);
      await admin.suspendPerson(owner, person);
      await admin.reactivatePerson(owner, person);
      lists.release();
      await expect(Promise.all(both)).resolves.toStrictEqual([
        NOT_ALLOWED,
        NOT_ALLOWED,
      ]);
      await expect(s.names()).resolves.toStrictEqual([]);
    }, 60_000);

    it("tells nothing to who lost access since it was let in", async () => {
      const person = await joins("admin");
      await serving().connect("lost", {}, person);
      // Let in by its first transaction, and suspended before the next.
      let begun = 0;
      const slow = new Proxy(pool, {
        get: (real, key): unknown =>
          key === "connect"
            ? async () => {
                begun += 1;
                if (begun === 2) {
                  await admin.suspendPerson(owner, person);
                }
                return await real.connect();
              }
            : Reflect.get(real, key),
      });
      const s = serving({ over: slow });
      await expect(
        refusal(s.connect("lost", {}, person))
      ).resolves.toStrictEqual(NOT_ALLOWED);
    }, 60_000);

    it("leaves no receipt when nothing was connected", async () => {
      const s = serving();
      fake.auth = { token: OTHER_TOKEN };
      await expect(refusal(s.connect("lost"))).resolves.toStrictEqual(
        WRONG_KEY
      );
      await expect(receipts()).resolves.toStrictEqual([]);
      fake.auth = { token: TOKEN };
      await sql.query(`
        CREATE FUNCTION fail_made() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_made AFTER INSERT ON connectors DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_made()`);
      try {
        await expect(refusal(s.connect("lost"))).resolves.toMatchObject({
          message: "test failure",
        });
      } finally {
        await sql.query(
          "DROP TRIGGER fail_made ON connectors; DROP FUNCTION fail_made()"
        );
      }
      await expect(receipts()).resolves.toStrictEqual([]);
      await expect(s.connect("lost")).resolves.toBeTruthy();
      await expect(receipts()).resolves.toHaveLength(1);
    }, 60_000);

    it("is found with no room left, the service down and its address left out", async () => {
      const s = serving();
      const id = await s.connect("lost");
      await sql.query(
        `INSERT INTO connectors (auth, checked_at, created_at, id, left_out, name, origin, sealed, signed_in_at)
         SELECT auth, checked_at, created_at, 'filler-' || n, left_out, 'Filler ' || n, origin, sealed, signed_in_at
         FROM connectors, generate_series(2, $1) AS n`,
        [CONNECTION_LIMITS.connections]
      );
      await expect(refusal(s.connect("new"))).resolves.toStrictEqual(FULL);
      await expect(s.connect("lost")).resolves.toBe(id);
      const { destinations } = await s.call("connections", undefined);
      await s.call("setDestinations", {
        domains: ["elsewhere.example"],
        restricted: true,
        revision: destinations.revision,
      });
      await expect(refusal(s.connect("new"))).resolves.not.toStrictEqual(FULL);
      fake.before = (_req, res) => {
        res.destroy();
        return true;
      };
      await expect(s.connect("lost")).resolves.toBe(id);
    }, 60_000);

    it("leaves the key nowhere, nor what would tell a guess of it", async () => {
      const s = serving();
      await s.connect("one");
      await s.connect("two");
      await refusal(s.connect("two", { token: OTHER_TOKEN }));
      const seen = JSON.stringify([await everything(), logged]);
      for (const hidden of [
        TOKEN,
        OTHER_TOKEN,
        createHash("sha256").update(TOKEN).digest("hex"),
      ]) {
        expect(seen).not.toContain(hidden);
      }
      // The same request leaves two that don't match,
      const [one, two] = await receipts();
      expect(one).not.toBe(two);
      // and only this server's key makes them: a copy of the database can't.
      const elsewhere = serving({ serverKey: Buffer.alloc(32, 7) });
      await expect(refusal(elsewhere.connect("one"))).resolves.toStrictEqual(
        CONFLICT
      );
    }, 60_000);

    it("refuses an id that is none before the service is asked", async () => {
      const s = serving();
      const wrong = await Promise.all(
        ["", "ação", "x".repeat(101)].map(
          async (clientId) => await refusal(s.connect(clientId))
        )
      );
      expect(wrong.map((w) => w.message)).not.toContain("ok");
      expect(asks(fake)).toBe(0);
    }, 60_000);

    it("has nothing to add for a service with its own page: the way back given twice connects once", async () => {
      fake.auth = "oauth";
      const s = serving();
      const asked: Asked = { auth: "oauth", token: undefined };
      const begin = async (): Promise<ConnectOutcome> =>
        await s.call("connectService", {
          ...asked,
          clientId: "lost",
          name: "Tracker",
          url: fake.url,
        });
      // The page of the first never came: it is only started again.
      await begin();
      const begun = await begin();
      if (!("page" in begun)) {
        throw new Error("No page to sign in at");
      }
      await expect(receipts()).resolves.toStrictEqual([]);
      const there = await fetch(begun.page, { redirect: "manual" });
      const at = new URL(there.headers.get("location") ?? "").searchParams;
      const back = {
        code: at.get("code"),
        iss: at.get("iss"),
        state: at.get("state") ?? "",
      };
      const finish = async () => await s.connectors.finish(owner, back);
      await expect(Promise.all([finish(), finish()])).resolves.toStrictEqual([
        { name: "Tracker" },
        { name: "Tracker" },
      ]);
      await expect(finish()).resolves.toStrictEqual({ name: "Tracker" });
      await expect(s.names()).resolves.toStrictEqual(["Tracker"]);
    }, 60_000);

    it("needs no id to connect again one that is there", async () => {
      const s = serving();
      const id = await s.connect();
      fake.auth = { token: OTHER_TOKEN };
      const again = { id, token: OTHER_TOKEN };
      await expect(s.call("reconnectService", again)).resolves.toStrictEqual({
        id,
      });
      const { connections: before } = await s.call("connections", undefined);
      await expect(s.call("reconnectService", again)).resolves.toStrictEqual({
        id,
      });
      const { connections: after } = await s.call("connections", undefined);
      const [previous] = before;
      const [current] = after;
      expect(current?.revision).toBeGreaterThan(previous?.revision ?? Infinity);
      expect(
        after.map((c) => ({
          ...c,
          checkedAt: previous?.checkedAt,
          revision: previous?.revision,
        }))
      ).toStrictEqual(before);
      await s.call("checkConnection", { id });
    }, 60_000);
  }
);
