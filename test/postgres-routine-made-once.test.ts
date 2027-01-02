// A new routine asked for again after its answer was lost (saveRoutine's
// clientId, src/core/postgres/made-once.ts), through signed-in pages and the
// Android app's own form: one routine, whatever was done to it meanwhile, and
// nothing for whoever may no longer make one. Real PostgreSQL in Docker: only
// with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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
  test,
  vi,
} from "vitest";

import { beginFormSave } from "../src/core/postgres/form-save-window";
import { RECEIPT_RETENTION_MS } from "../src/core/postgres/message-receipts";
import {
  cleanRoutine,
  datePassed,
  routineAsked,
} from "../src/core/postgres/routine-rules";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import { MAX_AGENT_ROUTINES } from "../src/shared/types";
import type { Person, Routine, RoutineInput } from "../src/shared/types";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneApp, PhoneStore } from "./helpers/phone-app";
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

const owner: Person = {
  about: "",
  id: FIXTURE.owner,
  name: "Ana",
  role: "owner",
};
const admin: Person = {
  about: "",
  id: "person-admin",
  name: "Duda",
  role: "admin",
};
const PEOPLE = new Map([owner, admin].map((person) => [person.id, person]));

// A channel's, which both of them may change.
const digest = {
  agentId: "scribe",
  conversationId: FIXTURE.general,
  enabled: true,
  name: "Digest",
  prompt: "Sum up the week",
  schedule: { days: [1, 3], time: "09:00" },
  scope: "channel",
} satisfies RoutineInput;

// A date still to come at eight, and passed at ten.
const at = (hour: number): number => new Date(2030, 0, 7, hour).getTime();
const dated = {
  ...digest,
  schedule: { date: "2030-01-07", days: [1], once: true, time: "09:00" },
} satisfies RoutineInput;

const PASSED = datePassed(dated.schedule).message;
const GONE = L("core.index.thatRoutineNoLongerExists");

const refusal = async (
  asked: Promise<unknown>
): Promise<{ code?: unknown; message: string }> => {
  try {
    await asked;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {
      message: error.message,
      ...("code" in error ? { code: error.code } : {}),
    };
  }
  return { message: "ok" };
};

const create = async (
  page: Page,
  clientId?: string,
  routine: object = digest
): Promise<Routine> =>
  await page.call<Routine>("saveRoutine", {
    routine,
    ...(clientId === undefined ? {} : { clientId }),
  });

const madeBy = async (page: Page, clientId: string): Promise<string | null> =>
  await page.call<string | null>("routineMade", { clientId });

test("reads what was asked also once its date passed, and refuses that date only in what is to be made", () => {
  expect(routineAsked(dated)).toStrictEqual(dated);
  expect(cleanRoutine(dated, at(8))).toStrictEqual(dated);
  expect(() => cleanRoutine(dated, at(10))).toThrow(PASSED);
});

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a routine asked for again on PostgreSQL",
  () => {
    let app: PhoneApp;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let base = "";
    let mine: Page;
    let theirs: Page;
    const phones: PhoneStore[] = [];

    const pageOf = async (who: Person): Promise<Page> =>
      await openPage(base, { "x-person": who.id });
    const listed = async (): Promise<Routine[]> =>
      await mine.call<Routine[]>("listRoutines");
    // How many times the other page was told that the routines changed.
    const told = (): number =>
      theirs.events().filter(({ type }) => type === "routines_changed").length;

    // A new routine in the phone's form: nine there, which is noon on the server.
    const phoneForm = async () => {
      const store = new app.Store(
        { id: randomUUID(), origin: base, pin: null },
        owner.id
      );
      phones.push(store);
      store.start();
      await waitFor("the phone opens", () => store.phase === "live");
      const form = new app.RoutineForm(
        null,
        -new Date().getTimezoneOffset() - 180,
        null
      );
      const fields = {
        ...form.opened("scribe", () => false, []),
        name: "Digest",
        prompt: "Sum up the week",
      };
      const desk = new app.RoutineDesk(store);
      const save = async (intent?: "retry"): Promise<void> => {
        const list = await listed();
        await desk.save(
          form,
          fields,
          FIXTURE.general,
          list.map((routine) => app.Routine.decode(routine)),
          intent
        );
      };
      // The next save is done there, `meanwhile` happens, and its answer never comes.
      const lose = async (
        meanwhile: (made: Routine) => Promise<unknown>
      ): Promise<void> => {
        const { request } = store;
        store.request = async (method, params) => {
          const answer = await request.call(store, method, params);
          if (method !== "saveRoutine") {
            return answer;
          }
          store.request = request;
          const [made] = await listed();
          if (made === undefined) {
            throw new Error("Nothing was made");
          }
          await meanwhile(made);
          throw Object.assign(new Error("the line fell"), { offline: true });
        };
        await save();
      };
      return { lose, save };
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-once-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool({
        ...connection(alpha, "admin"),
        connectionTimeoutMillis: 5000,
        statement_timeout: 10_000,
      });
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'admin', 1)",
        [admin.id, admin.name]
      );
      await sql.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('scribe', 'Scribe', 'scribe', 1, 1), ('other', 'Other', 'other', 1, 1)"
      );
      await sql.query(
        "UPDATE conversations SET agent_ids = '{scribe,other}' WHERE id IN ($1, $2)",
        [FIXTURE.general, FIXTURE.closed]
      );
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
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
      app = await phoneApp();
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM routines");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("UPDATE agents SET archived_at = NULL");
      await sql.query("UPDATE people SET role = 'admin' WHERE id = $1", [
        admin.id,
      ]);
      await sql.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING",
        [FIXTURE.closed, admin.id]
      );
      mine = await pageOf(owner);
      theirs = await pageOf(admin);
    });

    afterEach(() => {
      mine.close();
      theirs.close();
      for (const phone of phones.splice(0)) {
        phone.stop();
      }
    });

    afterAll(async () => {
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

    it("issues separate creation IDs to active people and validates the request", async () => {
      const first = await mine.call<string>("beginFormSave");
      const second = await mine.call<string>("beginFormSave");
      expect(first).toMatch(/^form1:/u);
      expect(second).not.toBe(first);
      await expect(mine.call("beginFormSave", [])).rejects.toThrow(
        L("shared.rpcShapes.invalidRequestField", { field: "params" })
      );
      const store = new PostgresRoutines(pool);
      await expect(store.beginFormSave("absent-person")).rejects.toThrow(
        L("core.people.thatPersonIsNoLongerHere")
      );
      const closed = new Pool();
      await closed.end();
      await expect(
        new PostgresRoutines(closed).beginFormSave(owner.id)
      ).rejects.toThrow(/pool/u);
    });

    it("checks the deadline at reservation even when the request arrived earlier", async () => {
      const start = Date.now() - RECEIPT_RETENTION_MS;
      const id = beginFormSave(start);
      const store = new PostgresRoutines(pool);
      await expect(
        store.make(owner.id, id, digest, start + 1)
      ).rejects.toMatchObject({
        code: "form-expired",
      });
      await expect(listed()).resolves.toStrictEqual([]);
    });

    it("refuses to recreate a routine if its receipt expires while the retry waits", async () => {
      const id = await mine.call<string>("beginFormSave");
      const first = await create(mine, id);
      await expect(create(mine, id)).resolves.toStrictEqual(first);
      await expect(madeBy(theirs, id)).resolves.toBeNull();
      const holder = await sql.connect();
      const store = new PostgresRoutines(pool);
      const time = vi.spyOn(Date, "now");
      try {
        await holder.query("BEGIN");
        await holder.query("DELETE FROM made_receipts WHERE client_id = $1", [
          id,
        ]);
        const retry = refusal(store.make(owner.id, id, digest));
        await waitFor("the retry to wait for cleanup", async () => {
          const { rows } = await sql.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
          );
          return rows[0]?.n === 1;
        });
        time.mockReturnValue(Date.now() + RECEIPT_RETENTION_MS);
        await holder.query("COMMIT");
        await expect(retry).resolves.toMatchObject({ code: "form-expired" });
      } finally {
        time.mockRestore();
        await holder.query("ROLLBACK");
        holder.release();
      }
      const reservations = await sql.query(
        "SELECT 1 FROM made_receipts WHERE client_id = $1",
        [id]
      );
      expect(reservations.rows).toHaveLength(0);
      await expect(madeBy(mine, id)).resolves.toBeNull();
      await expect(listed()).resolves.toStrictEqual([first]);
    });

    it("is the one someone else changed meanwhile, as it is now", async () => {
      const made = await create(mine, "one");
      expect(made).toMatchObject(digest);
      const edited = await create(theirs, undefined, {
        ...digest,
        id: made.id,
        name: "Monthly",
        prompt: "Sum up the month",
        schedule: { days: [5], time: "17:00" },
      });
      expect(edited).toMatchObject({ id: made.id, name: "Monthly" });
      await expect(create(mine, "one")).resolves.toStrictEqual(edited);
      await expect(listed()).resolves.toStrictEqual([edited]);
    });

    it("is the one someone else turned off meanwhile, and stays off", async () => {
      const made = await create(mine, "one");
      await create(theirs, undefined, {
        ...digest,
        enabled: false,
        id: made.id,
      });
      const again = await create(mine, "one");
      expect(again).toMatchObject({ enabled: false, id: made.id });
      expect(again).not.toHaveProperty("nextAt");
      await expect(listed()).resolves.toStrictEqual([again]);
    });

    it("is the one that ran its only time since, off and with its date passed", async () => {
      const store = new PostgresRoutines(pool);
      const first = await store.make(owner.id, "one", dated, at(8));
      expect(first).toMatchObject({
        before: false,
        routine: { enabled: true, nextAt: at(9) },
      });
      await sql.query(
        "UPDATE routines SET enabled = false, next_at = NULL, last_at = $1",
        [at(9)]
      );
      const again = await store.make(owner.id, "one", dated, at(10));
      expect(again).toMatchObject({
        before: true,
        routine: { enabled: false, id: first.routine.id, lastAt: at(9) },
      });
      expect(again.routine).not.toHaveProperty("nextAt");
      // Never made, it is still refused.
      await expect(store.make(owner.id, "two", dated, at(10))).rejects.toThrow(
        PASSED
      );
      await expect(listed()).resolves.toHaveLength(1);
    });

    it("tells no one again", async () => {
      const made = await create(mine, "one");
      await create(mine, "one");
      await create(mine, "one");
      // The other page hears of this one after all that came before it.
      await theirs.call("removeRoutine", { id: made.id });
      await waitFor("the removal", () => told() >= 2);
      expect(told()).toBe(2);
    });

    it("is one when both come at the same time", async () => {
      const holder = await sql.connect();
      let both: Promise<Routine[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("LOCK TABLE routines IN SHARE MODE");
        both = Promise.all([create(mine, "one"), create(mine, "one")]);
        // One at the table, and the other at the receipt that one holds.
        await waitFor("both waiting", async () => {
          const { rows } = await sql.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE 'insert into%'"
          );
          return rows[0]?.n === 2;
        });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      const [first, second] = await both;
      expect(second).toStrictEqual(first);
      await expect(listed()).resolves.toStrictEqual([first]);
    });

    it("is another request with another id, from another person, or with none", async () => {
      const all = [
        await create(mine, "one"),
        await create(mine, "two"),
        await create(theirs, "one"),
        await create(mine),
        await create(mine),
      ];
      expect(new Set(all.map(({ id }) => id))).toHaveProperty("size", 5);
      await expect(listed()).resolves.toHaveLength(5);
    });

    it("is refused with other words under the same id, and known by the same ones written another way", async () => {
      const made = await create(mine, "one");
      for (const change of [
        { name: "Other" },
        { prompt: "Other" },
        { agentId: "other" },
        { conversationId: FIXTURE.closed },
        { schedule: { days: [1, 3], time: "10:00" } },
        { enabled: false },
        { scope: "me" },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one installation is shared: its steps go in order
        const said = await refusal(
          create(mine, "one", { ...digest, ...change })
        );
        expect(said.message).toBe(L("core.madeOnce.conflict"));
      }
      const same = {
        ...digest,
        name: " Digest ",
        prompt: "Sum up the week\n",
        schedule: { days: [3, 1], time: "09:00", times: ["09:00"] },
      };
      await expect(create(mine, "one", same)).resolves.toStrictEqual(made);
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    it("isn't made again once someone deleted it, and says so", async () => {
      const made = await create(mine, "one");
      await theirs.call("removeRoutine", { id: made.id });
      await expect(refusal(create(mine, "one"))).resolves.toStrictEqual({
        code: "not-found",
        message: GONE,
      });
      await expect(listed()).resolves.toStrictEqual([]);
      await expect(create(mine, "two")).resolves.toMatchObject(digest);
    });

    it("is told by its id to whoever asked for it, and asking makes none", async () => {
      await expect(madeBy(mine, "one")).resolves.toBeNull();
      const made = await create(mine, "one");
      const twin = await create(theirs, "one");
      const other = await create(theirs, "two");
      await expect(madeBy(mine, "one")).resolves.toBe(made.id);
      await expect(madeBy(theirs, "one")).resolves.toBe(twin.id);
      await expect(madeBy(theirs, "two")).resolves.toBe(other.id);
      await expect(madeBy(mine, "two")).resolves.toBeNull();
      // The same id names another request in another method.
      await sql.query(
        "UPDATE made_receipts SET method = 'saveTask' WHERE client_id = 'two'"
      );
      await expect(madeBy(theirs, "two")).resolves.toBeNull();
      await expect(refusal(madeBy(mine, "with space"))).resolves.toStrictEqual({
        message: L("shared.rpcShapes.invalidRequestField", {
          field: "clientId",
        }),
      });
      await expect(listed()).resolves.toHaveLength(3);
      await theirs.call("removeRoutine", { id: made.id });
      await expect(madeBy(mine, "one")).resolves.toBeNull();
      await expect(listed()).resolves.toHaveLength(2);
    });

    it("isn't told of to someone who can't see it any more", async () => {
      const made = await create(theirs, "one", {
        ...digest,
        conversationId: FIXTURE.closed,
      });
      await expect(madeBy(theirs, "one")).resolves.toBe(made.id);
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = $1 AND person_id = $2",
        [FIXTURE.closed, admin.id]
      );
      await expect(madeBy(theirs, "one")).resolves.toBeNull();
    });

    it("says nothing to someone who may no longer make it", async () => {
      await create(theirs, "one");
      const own = {
        ...digest,
        conversationId: FIXTURE.closed,
        scope: "me",
      };
      await create(theirs, "two", own);
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        admin.id,
      ]);
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = $1 AND person_id = $2",
        [FIXTURE.closed, admin.id]
      );
      // Without the code of one that was deleted, which would say that it had been made.
      await expect(refusal(create(theirs, "one"))).resolves.toStrictEqual({
        message: GONE,
      });
      await expect(refusal(create(theirs, "two", own))).resolves.toStrictEqual({
        message: GONE,
      });
    });

    it("is answered also when it took its agent's last place", async () => {
      await sql.query(
        `INSERT INTO routines (id, name, agent_id, conversation_id, owner, scope, prompt, days, time, schedule, enabled, created_at)
         SELECT 'fill-' || n, 'Fill', 'scribe', $2, $1, 'channel', 'x', '[1]', '09:00', '{"days":[1],"time":"09:00"}', true, 1 FROM generate_series(1, $3::int) AS n`,
        [owner.id, FIXTURE.general, MAX_AGENT_ROUTINES - 1]
      );
      const made = await create(mine, "one");
      await expect(create(mine, "one")).resolves.toStrictEqual(made);
      const full = L("core.docsBrain.thatAgentAlreadyHasTooMany");
      const second = await refusal(create(mine, "two"));
      expect(second.message).toBe(full);
      // Refused, it left nothing: with a place free, the same request makes it.
      await mine.call("removeRoutine", { id: "fill-1" });
      const late = await create(mine, "two");
      expect(late.id).not.toBe(made.id);
    });

    it("takes an id only for a new routine, and only one that can be an id", async () => {
      const made = await create(mine, "one");
      const wrong = L("shared.rpcShapes.invalidRequestField", {
        field: "clientId",
      });
      const edit = { ...digest, id: made.id, name: "Other" };
      const edited = await refusal(create(mine, "two", edit));
      expect(edited.message).toBe(wrong);
      for (const clientId of ["", "with space"]) {
        // oxlint-disable-next-line no-await-in-loop -- one installation is shared: its steps go in order
        const said = await refusal(create(mine, clientId));
        expect(said.message).toBe(wrong);
      }
      const long = await refusal(create(mine, "x".repeat(101)));
      expect(long.message).not.toBe("ok");
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    it("keeps nothing of a request that failed midway: the next one makes it", async () => {
      await sql.query(`
        CREATE FUNCTION fail_routine() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_routine AFTER INSERT ON routines DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_routine()`);
      try {
        const said = await refusal(create(mine, "one"));
        expect(said.message).not.toBe("ok");
        expect(said.message).not.toContain("test failure");
      } finally {
        await sql.query(
          "DROP TRIGGER fail_routine ON routines; DROP FUNCTION fail_routine()"
        );
      }
      await expect(listed()).resolves.toStrictEqual([]);
      const made = await create(mine, "one");
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    describe("from the phone's form, three hours behind the server", () => {
      it("is one, with its time put right and what was changed meanwhile kept", async () => {
        const { lose } = await phoneForm();
        await lose(
          async (made) =>
            await create(mine, undefined, { ...made, name: "Mine" })
        );
        const now = await listed();
        expect(now).toHaveLength(1);
        expect(now[0]).toMatchObject({
          enabled: true,
          name: "Mine",
          schedule: { time: "12:00" },
        });
      }, 60_000);

      it("is one, still off when it was turned off meanwhile", async () => {
        const { lose } = await phoneForm();
        await lose(
          async (made) =>
            await create(mine, undefined, { ...made, enabled: false })
        );
        const now = await listed();
        expect(now).toHaveLength(1);
        expect(now[0]).toMatchObject({ enabled: false });
      }, 60_000);

      it("is said to be gone when it was deleted meanwhile, and made only when saved once more", async () => {
        const { lose, save } = await phoneForm();
        await expect(
          lose(async ({ id }) => await mine.call("removeRoutine", { id }))
        ).rejects.toThrow("the line fell");
        const said = await refusal(save("retry"));
        expect(said.code).toBe("not-found");
        await expect(listed()).resolves.toStrictEqual([]);
        await save();
        const now = await listed();
        expect(now).toHaveLength(1);
        expect(now[0]).toMatchObject({ schedule: { time: "12:00" } });
      }, 60_000);
    });
  }
);
