// A new card of a team's board, or a new comment on one, asked for again after
// its answer was lost (clientId, src/core/postgres/made-once.ts), through
// signed-in pages: one of each, whatever was done to it meanwhile, and nothing
// for whoever no longer sees that board. Real PostgreSQL in Docker: only with
// POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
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
} from "vitest";

import { ADMINISTRATION_LOCK } from "../src/core/postgres/administration";
import { PostgresTeams } from "../src/core/postgres/teams";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveTeamBoards } from "../src/server/postgres-team-board";
import { L } from "../src/shared/lang";
import { TEAM_BOARD_LIMITS } from "../src/shared/team-board";
import type {
  TeamBoard,
  TeamCard,
  TeamCardComment,
} from "../src/shared/team-board";
import type { Person } from "../src/shared/types";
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

const someone = (id: string, role: Person["role"] = "member"): Person => ({
  about: "",
  id,
  name: id,
  role,
});
const owner = someone(FIXTURE.owner, "owner");
const bia = someone("bia");
const caio = someone("caio");
const PEOPLE = new Map([owner, bia, caio].map((one) => [one.id, one]));

const WANTED = { notes: "Ask for the price.", title: "Quote" };
const TEXT = "It was sent on Monday";
const UNAVAILABLE = {
  code: "not-allowed",
  message: L("core.postgresTeamBoard.unavailable"),
};
const WRONG_ID = L("shared.rpcShapes.invalidRequestField", {
  field: "clientId",
});

const refusal = async (asked: Promise<unknown>): Promise<string> => {
  try {
    await asked;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

const named = (clientId: string | undefined): { clientId?: string } =>
  clientId === undefined ? {} : { clientId };
const addCard = async (
  page: Page,
  team: string,
  clientId?: string,
  card: object = WANTED
): Promise<TeamCard> =>
  await page.call<TeamCard>("saveTeamCard", { card, team, ...named(clientId) });
const comment = async (
  page: Page,
  at: { card: string; team: string },
  clientId?: string,
  text = TEXT
): Promise<TeamCardComment> =>
  await page.call<TeamCardComment>("saveTeamCardComment", {
    ...at,
    text,
    ...named(clientId),
  });

const boardOf = async (
  page: Page,
  at: { card?: string; team: string }
): Promise<TeamBoard> => await page.call<TeamBoard>("teamBoard", at);
const cardsOf = async (page: Page, team: string): Promise<string[]> => {
  const { cards } = await boardOf(page, { team });
  return cards.map(({ id }) => id);
};
const saidOn = async (
  page: Page,
  at: { card: string; team: string }
): Promise<TeamCardComment[] | undefined> => {
  const { open } = await boardOf(page, at);
  return open?.comments;
};
const told = (page: Page): number =>
  page.events().filter(({ type }) => type === "team_board").length;

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a team's card or comment asked for again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let teams: PostgresTeams;
    let base = "";
    let count = 0;
    // Bia asks, and Caio is in the same teams.
    let hers: Page;
    let his: Page;
    let team = "";
    let other = "";

    const pageOf = async (who: Person): Promise<Page> =>
      await openPage(base, { "x-person": who.id });
    const newTeam = async (): Promise<string> => {
      count += 1;
      const made = await teams.createTeam(owner.id, { name: `Team ${count}` });
      const { id } = made.team;
      await teams.setPeople(owner.id, id, {
        add: [bia.id, caio.id],
        remove: [],
      });
      return id;
    };
    // Asked for while nobody may go on, and answered once all wait.
    const together = async <T>(ask: () => Promise<T>[]): Promise<T[]> => {
      const holder = await sql.connect();
      let all: Promise<T[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1)", [
          ADMINISTRATION_LOCK,
        ]);
        const asked = ask();
        all = Promise.all(asked);
        await waitFor("all of them waiting", async () => {
          const { rowCount } = await sql.query(
            "SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
          );
          return rowCount === asked.length;
        });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      return await all;
    };
    const failing = async (
      table: string,
      work: () => Promise<void>
    ): Promise<void> => {
      await sql.query(`
        CREATE FUNCTION fail_here() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_here AFTER INSERT ON ${table} DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_here()`);
      try {
        await work();
      } finally {
        await sql.query(
          `DROP TRIGGER fail_here ON ${table}; DROP FUNCTION fail_here()`
        );
      }
    };

    const onNewCard = async (
      where = team
    ): Promise<{ card: string; team: string }> => {
      const { id } = await addCard(his, where, undefined, { title: "Open" });
      return { card: id, team: where };
    };
    // How many rows each table has.
    const everything = async (): Promise<unknown[]> => {
      const { rows } = await sql.query<{ table: string }>(
        "SELECT quote_ident(table_name) AS table FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
      );
      const held: unknown[] = [];
      for (const { table } of rows) {
        const found = await sql.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table}`
        );
        held.push([table, found.rows[0]?.n]);
      }
      return held;
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-once-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {
        // The server stops before this pool ends.
      });
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ('bia', 'bia', 'member', 1), ('caio', 'caio', 'member', 1)"
      );
      pool = await startInstallation(alpha);
      teams = new PostgresTeams(pool);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {
          // Nothing here is asked of the log.
        },
      });
      serveTeamBoards(pages, pool);
      await pages.start();
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        // The server's sign-in, in short: whom the header names.
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a listening TCP server has an address
      const { port } = http.address() as AddressInfo;
      base = `http://127.0.0.1:${port}`;
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM made_receipts");
      team = await newTeam();
      other = await newTeam();
      hers = await pageOf(bia);
      his = await pageOf(caio);
    });

    afterEach(() => {
      hers.close();
      his.close();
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

    describe("a card", () => {
      it("is the one the first made, in its place", async () => {
        const made = await addCard(hers, team, "one");
        expect(made).toMatchObject({ ...WANTED, createdBy: bia.id });
        const above = await addCard(hers, team, "two", { title: "Later" });
        await expect(addCard(hers, team, "one")).resolves.toStrictEqual(made);
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([
          above.id,
          made.id,
        ]);
      });

      it("is one when both come at the same time", async () => {
        const [first, second] = await together(() => [
          addCard(hers, team, "one"),
          addCard(hers, team, "one"),
        ]);
        expect(second).toStrictEqual(first);
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([first?.id]);
      });

      it("is the one changed and moved meanwhile, as it is now", async () => {
        const { id } = await addCard(hers, team, "one");
        const { columns } = await boardOf(his, { team });
        const [, doing] = columns;
        const changed = await his.call<TeamCard>("saveTeamCard", {
          card: {
            dueAt: 1_800_000_000_000,
            id,
            personId: caio.id,
            title: "It",
          },
          team,
          was: { title: WANTED.title },
        });
        await his.call("moveTeamCard", { column: doing?.id, id, team });
        await expect(addCard(hers, team, "one")).resolves.toStrictEqual({
          ...changed,
          columnId: doing?.id,
        });
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([id]);
      });

      it("is found on a full board, where another one is refused", async () => {
        const { columns } = await boardOf(hers, { team });
        const [todo] = columns;
        await sql.query(
          `INSERT INTO team_cards (id, team_id, column_id, title, position, created_at)
           SELECT $1 || '-' || n, $1, $2, 'Many', n, 1 FROM generate_series(1, $3::int) AS n`,
          [team, todo?.id, TEAM_BOARD_LIMITS.cards - 1]
        );
        const last = await addCard(hers, team, "one");
        await expect(addCard(hers, team, "one")).resolves.toStrictEqual(last);
        await expect(refusal(addCard(hers, team, "two"))).resolves.toBe(
          L("core.postgresTeamBoard.tooManyCards")
        );
        await expect(cardsOf(hers, team)).resolves.toHaveLength(
          TEAM_BOARD_LIMITS.cards
        );
      });

      it("is there without its person, and in another column, once those are gone, instead of refused", async () => {
        const { columns } = await boardOf(hers, { team });
        const [todo, doing, done] = columns;
        const card = { columnId: doing?.id, personId: caio.id, title: "It" };
        const { personId, ...made } = await addCard(hers, team, "one", card);
        expect(personId).toBe(caio.id);
        await hers.call("moveTeamCard", {
          column: todo?.id,
          id: made.id,
          team,
        });
        const boss = await pageOf(owner);
        await boss.call("setTeamColumns", {
          columns: [todo, done],
          team,
          was: columns,
        });
        boss.close();
        await teams.setPeople(owner.id, team, { add: [], remove: [caio.id] });
        await expect(addCard(hers, team, "one", card)).resolves.toStrictEqual({
          ...made,
          columnId: todo?.id,
        });
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([made.id]);
      });

      it("isn't given back to whoever left the team, nor said to have been made", async () => {
        const made = await addCard(hers, team, "one");
        await teams.setPeople(owner.id, team, { add: [], remove: [bia.id] });
        for (const title of [WANTED.title, "Other"]) {
          await expect(
            addCard(hers, team, "one", { ...WANTED, title })
          ).rejects.toMatchObject(UNAVAILABLE);
        }
        await expect(cardsOf(his, team)).resolves.toStrictEqual([made.id]);
      });

      it("is another with another id, from another person, or with none", async () => {
        await addCard(hers, team, "one");
        await addCard(hers, team, "two");
        await addCard(his, team, "one");
        await addCard(hers, team);
        await addCard(hers, team);
        const ids = await cardsOf(hers, team);
        expect(new Set(ids)).toHaveProperty("size", 5);
      });

      it("is refused with anything else in it, or on another board, under the same id", async () => {
        const made = await addCard(hers, team, "one");
        const { columns } = await boardOf(hers, { team });
        for (const change of [
          { title: "Order" },
          { notes: "Other" },
          { notes: null },
          { columnId: columns[1]?.id },
          { dueAt: 1_800_000_000_000 },
          { personId: caio.id },
        ]) {
          const said = await refusal(
            addCard(hers, team, "one", { ...WANTED, ...change })
          );
          expect({ change, said }).toStrictEqual({
            change,
            said: L("core.madeOnce.conflict"),
          });
        }
        await expect(refusal(addCard(hers, other, "one"))).resolves.toBe(
          L("core.madeOnce.conflict")
        );
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([made.id]);
        await expect(cardsOf(hers, other)).resolves.toStrictEqual([]);
      });

      it("is the same request with a field empty or left out, and with spaces the server doesn't keep", async () => {
        const made = await addCard(hers, team, "one", { title: "Quote" });
        const again = await addCard(hers, team, "one", {
          columnId: "",
          dueAt: null,
          id: "",
          notes: " ",
          personId: null,
          title: "  Quote ",
        });
        expect(again).toStrictEqual(made);
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([made.id]);
      });

      it("isn't made again once deleted, and says so", async () => {
        const { id } = await addCard(hers, team, "one");
        await his.call("removeTeamCard", { id, team });
        await expect(addCard(hers, team, "one")).rejects.toMatchObject({
          code: "not-found",
          message: L("core.postgresTeamBoard.cardMadeAndGone"),
        });
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([]);
        await expect(addCard(hers, team, "two")).resolves.toMatchObject(WANTED);
      });

      it("takes an id only for a new one, and only one that can be an id", async () => {
        const { id } = await addCard(hers, team, "one");
        await expect(
          refusal(addCard(hers, team, "two", { id, personId: null }))
        ).resolves.toBe(WRONG_ID);
        for (const clientId of ["", "with space"]) {
          await expect(refusal(addCard(hers, team, clientId))).resolves.toBe(
            WRONG_ID
          );
        }
        await expect(
          refusal(addCard(hers, team, "x".repeat(101)))
        ).resolves.toContain("clientId");
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([id]);
      });

      it("keeps nothing of a request that failed: the next one makes it", async () => {
        const nobody = { ...WANTED, personId: "nobody" };
        await expect(refusal(addCard(hers, team, "one", nobody))).resolves.toBe(
          L("core.postgresTeamBoard.pickSomeone")
        );
        await failing("team_cards", async () => {
          const said = await refusal(addCard(hers, team, "one"));
          expect(said).not.toBe("ok");
          expect(said).not.toContain("test failure");
        });
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([]);
        const made = await addCard(hers, team, "one");
        await expect(cardsOf(hers, team)).resolves.toStrictEqual([made.id]);
      });
    });

    describe("a comment", () => {
      let at = { card: "", team: "" };
      beforeEach(async () => {
        at = await onNewCard();
      });

      it("is the one the first made, in its place", async () => {
        const made = await comment(hers, at, "one");
        expect(made).toMatchObject({ personId: bia.id, text: TEXT });
        const next = await comment(his, at, "two", "Thanks");
        await expect(comment(hers, at, "one")).resolves.toStrictEqual(made);
        await expect(saidOn(hers, at)).resolves.toStrictEqual([made, next]);
      });

      it("is one when both come at the same time", async () => {
        const [first, second] = await together(() => [
          comment(hers, at, "one"),
          comment(hers, at, "one"),
        ]);
        expect(second).toStrictEqual(first);
        await expect(saidOn(hers, at)).resolves.toStrictEqual([first]);
      });

      it("is the one changed meanwhile, as it is now", async () => {
        const { id } = await comment(hers, at, "one");
        const changed = await hers.call<TeamCardComment>(
          "saveTeamCardComment",
          { ...at, id, text: "On Tuesday", was: TEXT }
        );
        expect(changed.editedAt).toBeGreaterThan(0);
        await expect(comment(hers, at, "one")).resolves.toStrictEqual(changed);
        await expect(saidOn(hers, at)).resolves.toStrictEqual([changed]);
      });

      it("is found on a full card, where another one is refused", async () => {
        await sql.query(
          `INSERT INTO team_card_comments (id, card_id, person_id, text, created_at)
           SELECT $1 || '-' || n, $1, $2, 'Many', n FROM generate_series(1, $3::int) AS n`,
          [at.card, caio.id, TEAM_BOARD_LIMITS.comments - 1]
        );
        const last = await comment(hers, at, "one");
        await expect(comment(hers, at, "one")).resolves.toStrictEqual(last);
        await expect(refusal(comment(hers, at, "two"))).resolves.toBe(
          L("core.postgresTeamBoard.tooManyComments")
        );
        await expect(saidOn(hers, at)).resolves.toHaveLength(
          TEAM_BOARD_LIMITS.comments
        );
      });

      it("isn't given back to whoever left the team, nor said to have been made", async () => {
        const made = await comment(hers, at, "one");
        await teams.setPeople(owner.id, team, { add: [], remove: [bia.id] });
        for (const text of [TEXT, "Other"]) {
          await expect(comment(hers, at, "one", text)).rejects.toMatchObject(
            UNAVAILABLE
          );
        }
        await expect(saidOn(his, at)).resolves.toStrictEqual([made]);
      });

      it("is two on two cards with the same words, each asked for with its own id", async () => {
        const second = await onNewCard();
        const made = await comment(hers, at, "one");
        const also = await comment(hers, second, "two");
        expect(also.id).not.toBe(made.id);
        await expect(comment(hers, second, "two")).resolves.toStrictEqual(also);
        await expect(saidOn(hers, at)).resolves.toStrictEqual([made]);
        await expect(saidOn(hers, second)).resolves.toStrictEqual([also]);
      });

      it("is another with another id, from another person, or with none", async () => {
        await comment(hers, at, "one");
        await comment(hers, at, "two");
        await comment(his, at, "one");
        await comment(hers, at);
        await comment(hers, at);
        await expect(saidOn(hers, at)).resolves.toHaveLength(5);
      });

      it("is refused with other words, on another card or on another board, under the same id", async () => {
        const made = await comment(hers, at, "one");
        const conflict = L("core.madeOnce.conflict");
        await expect(refusal(comment(hers, at, "one", "Other"))).resolves.toBe(
          conflict
        );
        for (const place of [await onNewCard(), await onNewCard(other)]) {
          await expect(refusal(comment(hers, place, "one"))).resolves.toBe(
            conflict
          );
          await expect(saidOn(hers, place)).resolves.toStrictEqual([]);
        }
        await expect(
          refusal(comment(hers, { ...at, team: other }, "one"))
        ).resolves.toBe(conflict);
        await expect(saidOn(hers, at)).resolves.toStrictEqual([made]);
      });

      it("is the same request with spaces the server doesn't keep", async () => {
        const made = await comment(hers, at, "one");
        await expect(
          comment(hers, at, "one", ` ${TEXT}\n`)
        ).resolves.toStrictEqual(made);
      });

      it("isn't made again once deleted, or its card was, and says so", async () => {
        const { id } = await comment(hers, at, "one");
        await hers.call("removeTeamCardComment", { ...at, id });
        await expect(comment(hers, at, "one")).rejects.toMatchObject({
          code: "not-found",
          message: L("core.postgresTeamBoard.commentMadeAndGone"),
        });
        await expect(saidOn(hers, at)).resolves.toStrictEqual([]);
        await expect(comment(hers, at, "two")).resolves.toMatchObject({
          text: TEXT,
        });
        await his.call("removeTeamCard", { id: at.card, team });
        await expect(comment(hers, at, "two")).rejects.toMatchObject({
          code: "not-found",
          message: L("shared.teamBoard.cardGone"),
        });
      });

      it("takes an id only for a new one, and only one that can be an id", async () => {
        const made = await comment(hers, at, "one");
        const change = { ...at, clientId: "two", id: made.id, text: "Other" };
        await expect(
          refusal(hers.call("saveTeamCardComment", { ...change, was: TEXT }))
        ).resolves.toBe(WRONG_ID);
        for (const clientId of ["", "with space"]) {
          await expect(refusal(comment(hers, at, clientId))).resolves.toBe(
            WRONG_ID
          );
        }
        await expect(
          refusal(comment(hers, at, "x".repeat(101)))
        ).resolves.toContain("clientId");
        await expect(saidOn(hers, at)).resolves.toStrictEqual([made]);
      });

      it("keeps nothing of a request that failed: the next one makes it", async () => {
        await failing("team_card_comments", async () => {
          const said = await refusal(comment(hers, at, "one"));
          expect(said).not.toBe("ok");
          expect(said).not.toContain("test failure");
        });
        await expect(saidOn(hers, at)).resolves.toStrictEqual([]);
        const made = await comment(hers, at, "one");
        await expect(saidOn(hers, at)).resolves.toStrictEqual([made]);
      });
    });

    it("tells the pages of the board once, and writes nothing more, however many times it is asked for", async () => {
      const { id } = await addCard(hers, team, "one");
      const at = { card: id, team };
      await comment(hers, at, "one");
      const before = await everything();
      expect(before).toContainEqual(["team_card_comments", expect.any(Number)]);
      await addCard(hers, team, "one");
      await comment(hers, at, "one");
      await expect(everything()).resolves.toStrictEqual(before);
      // The next change is the third each page hears of.
      await his.call("removeTeamCard", { id, team });
      for (const page of [hers, his]) {
        await waitFor("the last change", () => told(page) >= 3);
        expect(told(page)).toBe(3);
      }
    });
  }
);
