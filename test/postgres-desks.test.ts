// The desktops of an installation's agents on PostgreSQL (docs/adr/0021): who
// sees one and takes it, that a no reaches a picture already on its way, and
// what the history says. The link and the HTTP door are the real ones, and so is
// the program that answers for each box (helpers/fake-desk.ts). Real PostgreSQL
// in Docker: only with POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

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

import type { DeskReplyTurn } from "../src/core/desk-replies.ts";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import { allowedFor, PostgresComputers } from "../src/core/postgres/computers";
import { DeskChangedError } from "../src/core/postgres/desk-changed-error";
import { PostgresDesks } from "../src/core/postgres/desks";
import type { DeskTimes, TurnAsk } from "../src/core/postgres/desks";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresTeamHistory } from "../src/core/postgres/team-history";
import { transaction } from "../src/core/postgres/transaction";
import { ReplyPlaces } from "../src/core/reply-places.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";
import type { PostgresRoute } from "../src/server/postgres-chat";
import { serveDesks } from "../src/server/postgres-desks";
import { AdministrationRefusal } from "../src/shared/administration";
import type { DeskState } from "../src/shared/desks";
import { L } from "../src/shared/lang";
import { noPrograms } from "./helpers/fake-claude";
import { FakeDesk, jpegOf, wordsIn } from "./helpers/fake-desk";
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
import { runnerDoor } from "./helpers/runner-door";
import type { RunnerDoor } from "./helpers/runner-door";

const { member, owner } = FIXTURE;
const PASSWORD = "correct horse battery";

// What it gave, the refusal's code, or its words.
async function outcomeOf(p: Promise<string>): Promise<string> {
  try {
    return await p;
  } catch (error) {
    if (error instanceof AdministrationRefusal) {
      return error.code;
    }
    return error instanceof Error ? error.message : String(error);
  }
}

const outcome = async (p: Promise<unknown>): Promise<string> =>
  await outcomeOf(p.then(() => "ok"));

const gate = (): { open: () => void; until: Promise<void> } => {
  const opening = new AbortController();
  const wait = async (): Promise<void> => {
    await once(opening.signal, "abort");
  };
  return {
    open: () => {
      opening.abort();
    },
    until: wait(),
  };
};

// Long, for a machine with much else to do.
const SOON = { timeout: 20_000 };

const typed = (text: string) => ({ do: "type", text });

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "agent desktops on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let sql: Pool;
    let root = "";
    let pool: Pool;
    let admin: PostgresAdministration;
    let agents: ReturnType<typeof agentChat>["agents"];
    let computers: PostgresComputers;
    let desks: PostgresDesks;
    let runners: Runners;
    let door: RunnerDoor;
    let web: Server | undefined;
    let joined = 0;

    const joins = async (role: "admin" | "member"): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role });
      const out = await new PostgresPeople(pool).join(
        code,
        `Fictional ${(joined += 1)}`
      );
      if ("error" in out) {
        throw new Error(out.error);
      }
      return out.person.id;
    };
    // By a role that lets them have an agent use a computer.
    const mayCompute = async (person: string): Promise<void> => {
      const { role } = await admin.createRole(owner, {
        name: `Analysts ${joined}`,
        permissions: ["use_computers"],
      });
      await admin.changePersonRoles(owner, person, {
        add: [role.id],
        remove: [],
      });
    };
    const holder = async (): Promise<string> => {
      const person = await joins("member");
      await mayCompute(person);
      return person;
    };
    // An administrator no more, who may still have an agent use a computer.
    const demoted = async (person: string): Promise<void> => {
      await admin.setBaseRole(owner, person, "member");
      await mayCompute(person);
    };
    const madeBy = async (person: string, id: string): Promise<void> => {
      await sql.query("UPDATE agents SET created_by = $1 WHERE id = $2", [
        person,
        id,
      ]);
    };
    const agent = async (by: string = owner): Promise<string> => {
      const handle = `desk${(joined += 1)}`;
      const { id } = await agents.create(owner, { handle, name: handle });
      await madeBy(by, id);
      await computers.setAccess(owner, { agentId: id, allowed: true });
      return id;
    };
    const connected = async (
      boxes = [new FakeDesk("1")]
    ): Promise<{ boxes: FakeDesk[]; id: string; key: string }> => {
      const { id, key } = await computers.add(owner, `Main ${(joined += 1)}`);
      door.link(key, boxes);
      await vi.waitFor(() => {
        expect(runners.line(id).free("desk")).toBe(boxes.length);
      }, SOON);
      return { boxes, id, key };
    };
    const state = async (by: string, agentId: string): Promise<DeskState> => {
      const view = await desks.view(by, agentId);
      if (!("id" in view)) {
        throw new Error(`It is ${view.state}`);
      }
      return view;
    };
    // As a page of theirs would ask now.
    const now = async (by: string, agentId: string): Promise<TurnAsk> => {
      const { id, turn } = await state(by, agentId);
      return { agentId, id, turn };
    };
    const seen = async (by: string, ask: TurnAsk): Promise<string> => {
      const picture = await desks.picture(by, { ...ask, after: 0 });
      return wordsIn(picture?.jpeg);
    };
    // One that waits for the desktop to change.
    const watches = async (
      box: FakeDesk,
      by: string,
      ask: TurnAsk
    ): Promise<{ next: Promise<string> }> => {
      const first = await desks.picture(by, { ...ask, after: 0 });
      const changes = async (): Promise<string> => {
        const picture = await desks.picture(by, {
          ...ask,
          after: first?.seq ?? 0,
        });
        return `saw ${wordsIn(picture?.jpeg)}`;
      };
      const waits = outcomeOf(changes());
      await vi.waitFor(() => {
        expect(box.waiting).toBe(1);
      }, SOON);
      return { next: waits };
    };
    const take = async (by: string, agentId: string): Promise<TurnAsk> => {
      await desks.change(by, { ...(await now(by, agentId)), step: "take" });
      return await now(by, agentId);
    };
    const opened = async (times?: DeskTimes) => {
      desks.stop();
      desks = new PostgresDesks(pool, {
        installation: alpha.identity.id,
        runners,
        ...(times && { times }),
      });
      const { boxes, id: runner, key } = await connected();
      const boss = await joins("admin");
      const agentId = await agent(boss);
      await desks.open(owner, agentId);
      const [box] = boxes;
      if (box === undefined) {
        throw new Error("No box");
      }
      box.shows = "a letter";
      return { agentId, boss, box, key, runner };
    };
    const history = async (): Promise<[string, string][]> => {
      const { rows } = await sql.query<{ kind: string; person_id: string }>(
        "SELECT kind, person_id FROM activity WHERE kind LIKE 'desk.%' ORDER BY at, kind"
      );
      return rows.map((row) => [row.kind, row.person_id]);
    };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-dk-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      pool = await startInstallation(alpha);
      runners = new Runners();
      computers = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      desks = new PostgresDesks(pool, {
        installation: alpha.identity.id,
        runners,
      });
      admin = new PostgresAdministration(pool);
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
      door = await runnerDoor(computers, runners, path.join(root, "disks"));
    });

    afterEach(async () => {
      desks.stop();
      web?.closeAllConnections();
      web?.close();
      web = undefined;
      await door.close();
      await sql.query("DROP TRIGGER IF EXISTS fail_telling ON activity");
      await sql.query("DELETE FROM runners");
      await sql.query("DELETE FROM computer_access");
      await sql.query("DELETE FROM activity WHERE kind LIKE 'desk.%'");
      await pool.end();
    });

    afterAll(async () => {
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const startReply = (
      agentId: string,
      o: {
        conversationId?: string;
        personId?: string;
        permit?: () => boolean;
        place?: ReplyPlaces;
        replyId?: string;
        work: (turn: DeskReplyTurn) => Promise<void>;
      }
    ) => {
      const places = o.place ?? new ReplyPlaces(1, () => {});
      const place = places.enter();
      if (place === undefined) {
        throw new Error("No reply place");
      }
      const stop = new AbortController();
      const result = desks
        .reply(
          {
            agentId,
            conversationId: o.conversationId ?? "one",
            permit: async () => await Promise.resolve(o.permit?.() ?? true),
            personId: o.personId ?? owner,
            place,
            replyId: o.replyId ?? "first",
            signal: stop.signal,
          },
          o.work
        )
        .finally(() => {
          place.give();
        });
      return { places, result, stop };
    };

    it("keeps a reply private, stops it before a human has the screen, and resumes in a new turn", async () => {
      const { agentId, boss, box } = await opened();
      const turns: DeskReplyTurn[] = [];
      const reply = startReply(agentId, {
        work: async (turn) => {
          turns.push(turn);
          if (!turn.resumed) {
            await once(turn.signal, "abort");
          }
        },
      });
      await vi.waitFor(() => {
        expect(turns).toHaveLength(1);
      }, SOON);
      const live = await now(owner, agentId);
      await expect(seen(boss, live)).rejects.toBeInstanceOf(DeskChangedError);
      const passes = gate();
      box.holds = passes.until;
      const taking = take(boss, agentId);
      try {
        await vi.waitFor(() => {
          expect(turns[0]?.signal.aborted).toBeTruthy();
        }, SOON);
        expect(reply.places.hasRoom).toBeTruthy();
        await expect(seen(boss, live)).rejects.toBeInstanceOf(DeskChangedError);
      } finally {
        passes.open();
      }
      const human = await taking;
      box.shows = "human's work";
      await expect(seen(boss, human)).resolves.toBe("human's work");
      const other = reply.places.enter();
      if (other === undefined) {
        throw new Error("No reply place");
      }
      await desks.change(boss, { ...human, step: "return" });
      expect(turns).toHaveLength(1);
      other.give();
      await expect(reply.result).resolves.toBe("done");
      expect(turns).toHaveLength(2);
      expect(turns[1]?.resumed).toBeTruthy();
      expect(turns[1]?.turn).toBeGreaterThan(human.turn);
      expect(box.shows).toBe("human's work");
      await expect(
        seen(owner, await now(owner, agentId))
      ).rejects.toBeInstanceOf(DeskChangedError);
    });

    it("keeps the windows only for the same requester and conversation", async () => {
      const { agentId, boss, box } = await opened();
      const work = async () => {
        box.shows = "previous work";
        await Promise.resolve();
      };
      await expect(startReply(agentId, { work }).result).resolves.toBe("done");
      const shown: string[] = [];
      const read = async () => {
        shown.push(box.shows);
        await work();
      };
      await expect(startReply(agentId, { work: read }).result).resolves.toBe(
        "done"
      );
      await expect(
        startReply(agentId, { conversationId: "another", work: read }).result
      ).resolves.toBe("done");
      await expect(
        startReply(agentId, {
          conversationId: "another",
          personId: boss,
          work: read,
        }).result
      ).resolves.toBe("done");
      expect(shown).toStrictEqual(["previous work", "nothing", "nothing"]);
    });

    it("keeps a parked desktop open if the reply waiting for its box stops", async () => {
      const { agentId, box } = await opened();
      const other = await agent();
      const before = await now(owner, agentId);
      const saving = gate();
      box.keepsAfter = saving.until;
      const keep = vi.spyOn(box, "keep");
      const work = vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      });
      const reply = startReply(other, { work });
      try {
        await vi.waitFor(() => {
          expect(keep).toHaveBeenCalledOnce();
        }, SOON);
        reply.stop.abort();
      } finally {
        saving.open();
      }
      await expect(reply.result).resolves.toBe("ended");
      expect(work).not.toHaveBeenCalled();
      await expect(now(owner, agentId)).resolves.toStrictEqual(before);
    });

    it.each([false, true])(
      "lets a member request work without desk control, with the desk open: %s",
      async (open) => {
        await connected();
        const agentId = await agent();
        const requester = await holder();
        if (open) {
          await desks.open(owner, agentId);
        }
        const work = vi.fn<() => Promise<void>>(async () => {
          await Promise.resolve();
        });
        await expect(
          startReply(agentId, { personId: requester, work }).result
        ).resolves.toBe("done");
        expect(work).toHaveBeenCalledOnce();
        await expect(history()).resolves.toContainEqual([
          "desk.opened",
          open ? owner : requester,
        ]);
        await expect(desks.view(requester, agentId)).resolves.toMatchObject({
          state: "none",
        });
        const current = await now(owner, agentId);
        await expect(
          outcome(desks.change(requester, { ...current, step: "take" }))
        ).resolves.toBe("not-allowed");
        await expect(outcome(desks.open(requester, agentId))).resolves.toBe(
          "not-allowed"
        );
      }
    );

    it("rechecks a waiter even when its agent has no open area", async () => {
      const { agentId: occupied, boss } = await opened();
      await take(owner, occupied);
      const agentId = await agent();
      const permitted = vi.fn<() => boolean>(() => true);
      const work = vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      });
      const head = startReply(agentId, { permit: permitted, work });
      const headDone = outcome(head.result);
      try {
        await vi.waitFor(() => {
          expect(permitted.mock.calls.length).toBeGreaterThanOrEqual(2);
        }, SOON);
        let mayWait = true;
        const laterPermit = vi.fn<() => boolean>(() => mayWait);
        const later = startReply(agentId, {
          permit: laterPermit,
          personId: boss,
          work,
        });
        const ended = vi.fn<(result: string) => void>();
        const laterDone = (async () => {
          try {
            ended(await later.result);
          } catch (error) {
            ended(error instanceof Error ? error.message : String(error));
          }
        })();
        try {
          await vi.waitFor(() => {
            expect(laterPermit).toHaveBeenCalledOnce();
          }, SOON);
          await expect(desks.view(owner, agentId)).resolves.not.toHaveProperty(
            "id"
          );
          mayWait = false;
          desks.recheck();
          await vi.waitFor(() => {
            expect(ended).toHaveBeenCalledWith("ended");
          }, SOON);
          expect(work).not.toHaveBeenCalled();
        } finally {
          later.stop.abort();
          await laterDone;
        }
      } finally {
        head.stop.abort();
        await headDone;
      }
    });

    it("refuses a reply without desk access and cuts one that loses access to the conversation", async () => {
      const { agentId } = await opened();
      const ordinary = await joins("member");
      const work = vi.fn<(turn: DeskReplyTurn) => Promise<void>>(
        async (turn) => {
          await once(turn.signal, "abort");
        }
      );
      await expect(
        outcome(startReply(agentId, { personId: ordinary, work }).result)
      ).resolves.toBe("not-allowed");
      expect(work).not.toHaveBeenCalled();
      let hasAccess = true;
      const reply = startReply(agentId, { permit: () => hasAccess, work });
      await vi.waitFor(() => {
        expect(work).toHaveBeenCalledOnce();
      }, SOON);
      hasAccess = false;
      desks.recheck();
      await expect(reply.result).resolves.toBe("ended");
      await expect(state(owner, agentId)).resolves.toMatchObject({
        state: "hidden",
      });
    });

    it("is for the owner and administrators, and not for whoever made the agent", async () => {
      const { agentId, boss } = await opened();
      for (const by of [owner, boss]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(seen(by, await now(owner, agentId))).resolves.toBe(
          "a letter"
        );
      }
      const maker = await holder();
      await madeBy(maker, agentId);
      const ask = await now(owner, agentId);
      for (const by of [member, maker, "nobody"]) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        const refused = await Promise.all([
          outcome(desks.open(by, agentId)),
          outcome(desks.picture(by, { ...ask, after: 0 })),
          outcome(desks.change(by, { ...ask, step: "take" })),
          outcome(desks.change(by, { ...ask, step: "close" })),
        ]);
        expect(new Set(refused)).toStrictEqual(new Set(["not-allowed"]));
        // oxlint-disable-next-line no-await-in-loop -- as above
        await expect(desks.view(by, agentId)).resolves.toStrictEqual({
          state: "none",
        });
      }

      // Nor do they open one that is closed.
      await desks.change(owner, { ...ask, step: "close" });
      await expect(outcome(desks.open(maker, agentId))).resolves.toBe(
        "not-allowed"
      );
      await expect(desks.view(owner, agentId)).resolves.toStrictEqual({
        files: "kept",
        state: "closed",
      });
    }, 60_000);

    it("stops at once for whoever made the agent and is no administrator any more", async () => {
      const { agentId, boss, box } = await opened();
      const { next } = await watches(box, boss, await now(boss, agentId));
      await demoted(boss);
      // They made it, and may still have it use a computer.
      await expect(
        transaction(pool, async (c) => await allowedFor(c, boss))
      ).resolves.toContain(agentId);
      box.shows = "a secret";
      await expect(next).resolves.toBe("not-allowed");
      const ask = await now(owner, agentId);
      await expect(
        Promise.all([
          outcome(seen(boss, ask)),
          outcome(desks.change(boss, { ...ask, step: "take" })),
          outcome(desks.open(boss, agentId)),
        ])
      ).resolves.toStrictEqual(["not-allowed", "not-allowed", "not-allowed"]);
      await expect(desks.view(boss, agentId)).resolves.toStrictEqual({
        state: "none",
      });
    }, 60_000);

    it("shows who watches and tells each time once", async () => {
      const { agentId, boss } = await opened();
      const ask = await now(owner, agentId);
      await Promise.all([seen(boss, ask), seen(boss, ask)]);
      await seen(boss, ask);
      await expect(state(owner, agentId)).resolves.toMatchObject({
        state: "shown",
        watching: [boss],
      });
      await expect(history()).resolves.toStrictEqual([
        ["desk.opened", owner],
        ["desk.watched", boss],
      ]);
      const [line] = await new PostgresTeamHistory(pool).activity(owner, {});
      expect(line).toMatchObject({ kind: "desk.watched", personId: boss });
    }, 60_000);

    it("gives nothing before the history has it", async () => {
      const { agentId, boss } = await opened();
      const ask = await now(owner, agentId);
      await sql.query(`
        CREATE OR REPLACE FUNCTION fail_telling() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          RAISE EXCEPTION 'not told';
        END $$;
        CREATE TRIGGER fail_telling BEFORE INSERT ON activity
          FOR EACH ROW EXECUTE FUNCTION fail_telling();
      `);
      await expect(outcome(seen(boss, ask))).resolves.toBe("not told");
      await expect(outcome(take(boss, agentId))).resolves.toBe("not told");
      // As it was, and on a turn that nobody has had.
      await expect(state(owner, agentId)).resolves.toMatchObject({
        state: "shown",
        turn: 2,
        watching: [],
      });
      await sql.query("DROP TRIGGER fail_telling ON activity");
      await expect(seen(boss, await now(boss, agentId))).resolves.toBe(
        "a letter"
      );
      await expect(history()).resolves.toStrictEqual([
        ["desk.opened", owner],
        ["desk.watched", boss],
      ]);
    }, 60_000);

    it("keeps a picture on its way from whoever lost access meanwhile", async () => {
      const { agentId, boss, box } = await opened();
      const { next } = await watches(box, boss, await now(boss, agentId));
      await demoted(boss);
      box.shows = "a secret";
      await expect(next).resolves.toBe("not-allowed");
      await expect(state(owner, agentId)).resolves.toMatchObject({
        watching: [],
      });
    }, 60_000);

    it("cuts whoever watches as soon as somebody takes it", async () => {
      const { agentId, boss, box } = await opened();
      const ask = await now(boss, agentId);
      const { next } = await watches(box, boss, ask);
      const { open, until } = gate();
      box.holds = until;
      const from = Date.now();
      const taking = take(owner, agentId);
      // Before the box has done anything about it, and long before the request
      // would have ended by itself.
      await expect(next).resolves.toContain(L("core.desks.changed"));
      expect(Date.now() - from).toBeLessThan(10_000);
      await expect(state(boss, agentId)).resolves.toMatchObject({
        personId: owner,
        state: "changing",
        watching: [],
      });
      for (const by of [boss, owner]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const early = await now(by, agentId);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await expect(outcome(seen(by, early))).resolves.toBe(
          L("core.desks.changed")
        );
      }
      open();
      const mine = await taking;
      box.shows = "a password";
      await expect(seen(owner, mine)).resolves.toBe("a password");
      await expect(outcome(seen(boss, mine))).resolves.toBe(
        L("core.desks.changed")
      );
      // With what was on it, since whoever takes it could see it already.
      expect(box.passes).toStrictEqual([
        { fresh: true, turn: 1 },
        { fresh: false, turn: 2 },
      ]);
      await expect(history()).resolves.toContainEqual(["desk.taken", owner]);
    }, 60_000);

    it("goes to one of two who take it together", async () => {
      const { agentId, boss } = await opened();
      const ask = await now(owner, agentId);
      const taken = await Promise.all(
        [owner, boss].map(
          async (by) =>
            await outcome(desks.change(by, { ...ask, step: "take" }))
        )
      );
      expect(taken.toSorted()).toStrictEqual(
        [L("core.desks.busy"), "ok"].toSorted()
      );
      const by = taken[0] === "ok" ? owner : boss;
      await expect(state(owner, agentId)).resolves.toMatchObject({
        personId: by,
        state: "held",
      });
      const told = await history();
      const others = told.filter(([kind]) => kind === "desk.taken");
      expect(others).toStrictEqual([["desk.taken", by]]);
      // Nor does the other one close it.
      const other = by === owner ? boss : owner;
      const again = { ...(await now(other, agentId)), step: "close" } as const;
      await expect(outcome(desks.change(other, again))).resolves.toBe(
        L("core.desks.busy")
      );
    }, 60_000);

    it.each(["broken", "timeout"] as const)(
      "closes when passing it on ends as %s",
      async (stuck) => {
        const { agentId, boss, box } = await opened();
        const { next } = await watches(box, boss, await now(boss, agentId));
        box.stuck = stuck;
        await expect(outcome(take(owner, agentId))).resolves.not.toBe("ok");
        await expect(next).resolves.toContain(L("core.desks.changed"));
        await expect(desks.view(owner, agentId)).resolves.toMatchObject({
          state: "closed",
        });
        await vi.waitFor(() => {
          expect(box.env).toBeUndefined();
        }, SOON);
        await expect(history()).resolves.not.toContainEqual([
          "desk.taken",
          owner,
        ]);
      },
      60_000
    );

    it("gives the box longer to pass it on than the box takes, once at a time", async () => {
      const { agentId, box, runner } = await opened();
      const ask = vi.spyOn(runners.line(runner), "ask");
      const { open, until } = gate();
      box.holds = until;
      const taking = take(owner, agentId);
      await vi.waitFor(() => {
        expect(ask).toHaveBeenCalledWith(
          expect.objectContaining({ fresh: false, op: "pass", turn: 2 }),
          "desk",
          expect.anything()
        );
      }, SOON);
      const last = ask.mock.calls.at(-1);
      expect(last?.[2].ms).toBeGreaterThan(BOX_LIMITS.passMs);
      const then = await now(owner, agentId);
      for (const step of ["take", "return", "clear", "close"] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          outcome(desks.change(owner, { ...then, step }))
        ).resolves.toBe(L("core.desks.busy"));
      }
      const passes = ask.mock.calls.filter(([{ op }]) => op === "pass");
      expect(passes).toHaveLength(1);
      open();
      await taking;
    }, 60_000);

    it("goes back as it is, or with nothing on it", async () => {
      const { agentId, boss, box } = await opened();
      let mine = await take(owner, agentId);
      box.shows = "a draft";
      await expect(
        outcome(desks.change(boss, { ...mine, step: "return" }))
      ).resolves.toBe(L("core.desks.changed"));
      await desks.change(owner, { ...mine, step: "return" });
      await expect(seen(boss, await now(boss, agentId))).resolves.toBe(
        "a draft"
      );
      mine = await take(owner, agentId);
      await desks.change(owner, { ...mine, step: "return-clean" });
      await expect(seen(boss, await now(boss, agentId))).resolves.toBe(
        "nothing"
      );
      // Whoever had it acts no more.
      await expect(
        outcome(desks.act(owner, { ...mine, all: [typed("x")] }))
      ).resolves.toBe(L("core.desks.changed"));
      expect(box.done).toStrictEqual([]);
    }, 60_000);

    it("hides what was left by whoever lost access while in control", async () => {
      const { agentId, boss, box } = await opened();
      const mine = await take(boss, agentId);
      box.shows = "a password";
      const { next } = await watches(box, boss, mine);
      await demoted(boss);
      desks.recheck();
      await expect(next).resolves.toContain(L("core.desks.changed"));
      await vi.waitFor(async () => {
        await expect(state(owner, agentId)).resolves.toMatchObject({
          state: "hidden",
        });
      }, SOON);
      const ask = await now(owner, agentId);
      await expect(outcome(seen(owner, ask))).resolves.toBe(
        L("core.desks.changed")
      );
      await expect(outcome(seen(boss, ask))).resolves.not.toBe("ok");
      // Whoever may take it finds what was left there.
      await expect(seen(owner, await take(owner, agentId))).resolves.toBe(
        "a password"
      );
    }, 60_000);

    it("hides it after a while without a sign of whoever has it, and clears it unseen", async () => {
      const { agentId, boss, box } = await opened({
        checkMs: 50,
        signalMs: 400,
        watchMs: 100,
      });
      await take(boss, agentId);
      box.shows = "a password";
      await vi.waitFor(async () => {
        await expect(state(owner, agentId)).resolves.toMatchObject({
          state: "hidden",
        });
      }, SOON);
      const ask = await now(owner, agentId);
      await desks.change(owner, { ...ask, step: "clear" });
      const after = await now(owner, agentId);
      await expect(seen(owner, after)).resolves.toBe("nothing");
      await expect(
        outcome(desks.change(owner, { ...after, step: "clear" }))
      ).resolves.toBe(L("core.desks.changed"));
    }, 60_000);

    it("loses nothing to a page that is behind", async () => {
      const { agentId, boss, box } = await opened();
      const behind = await now(owner, agentId);
      const mine = await take(boss, agentId);
      box.shows = "a draft";
      await expect(
        outcome(desks.change(boss, { ...behind, step: "close" }))
      ).resolves.toBe(L("core.desks.changed"));
      await desks.picture(boss, { ...mine, after: 0 });
      await demoted(boss);
      desks.recheck();
      await vi.waitFor(async () => {
        await expect(state(owner, agentId)).resolves.toMatchObject({
          state: "hidden",
        });
      }, SOON);
      const late = [behind, mine].flatMap((ask) => [
        { ...ask, step: "clear" } as const,
        { ...ask, step: "close" } as const,
      ]);
      const all = await Promise.all(
        late.map(async (ask) => await outcome(desks.change(owner, ask)))
      );
      expect(new Set(all)).toStrictEqual(new Set([L("core.desks.changed")]));
      await expect(seen(owner, await take(owner, agentId))).resolves.toBe(
        "a draft"
      );
    }, 60_000);

    it("stays with whoever has it while what they asked is being done", async () => {
      const { agentId, boss, box } = await opened({
        checkMs: 50,
        signalMs: 300,
        watchMs: 100,
      });
      const mine = await take(boss, agentId);
      const { open, until } = gate();
      box.typing = until;
      const typing = outcome(
        desks.act(boss, { ...mine, all: [typed("a long text")] })
      );
      await setTimeout(1500);
      await expect(state(owner, agentId)).resolves.toMatchObject({
        personId: boss,
        state: "held",
      });
      open();
      await expect(typing).resolves.toBe("ok");
      await vi.waitFor(async () => {
        await expect(state(owner, agentId)).resolves.toMatchObject({
          state: "hidden",
        });
      }, SOON);
    }, 60_000);

    it("closes when nobody uses it or watches, and only then", async () => {
      const { agentId, box } = await opened({
        checkMs: 50,
        idleMs: 500,
        watchMs: 200,
      });
      const ask = await now(owner, agentId);
      // Watched for longer than that.
      const until = Date.now() + 1200;
      while (Date.now() < until) {
        // oxlint-disable-next-line no-await-in-loop -- as a page does
        await seen(owner, ask);
      }
      await expect(state(owner, agentId)).resolves.toMatchObject({
        state: "shown",
      });
      await vi.waitFor(
        async () => {
          await expect(desks.view(owner, agentId)).resolves.toMatchObject({
            state: "closed",
          });
          expect(box.env).toBeUndefined();
        },
        { timeout: 5000 }
      );
    }, 60_000);

    it("closes when the agent may no longer have one", async () => {
      const { agentId, box } = await opened();
      const mine = await take(owner, agentId);
      await computers.setAccess(owner, { agentId, allowed: false });
      await expect(outcome(seen(owner, mine))).resolves.toBe("not-allowed");
      await expect(
        outcome(desks.act(owner, { ...mine, all: [typed("x")] }))
      ).resolves.not.toBe("ok");
      await vi.waitFor(
        () => {
          expect(box.env).toBeUndefined();
        },
        { timeout: 20_000 }
      );
      await computers.setAccess(owner, { agentId, allowed: true });
      await expect(desks.view(owner, agentId)).resolves.toMatchObject({
        state: "closed",
      });
    }, 60_000);

    it("does what the person in control does, and says nothing of it", async () => {
      const { agentId, box } = await opened();
      const mine = await take(owner, agentId);
      await desks.act(owner, {
        ...mine,
        all: [{ do: "click", x: 0.5, y: 0.5 }, typed("hi")],
      });
      expect(box.done).toHaveLength(2);
      expect(box.done[0]).toContain("mousemove 640 400");

      const said: string[] = [];
      const told = vi
        .spyOn(console, "error")
        .mockImplementation((...words: unknown[]) => {
          said.push(words.map(String).join(" "));
        });
      const wrong = [typed(PASSWORD), { do: "run", text: PASSWORD }];
      said.push(await outcome(desks.act(owner, { ...mine, all: wrong })));
      expect(box.done).toHaveLength(2);
      const many = Array.from({ length: 51 }, () => typed(PASSWORD));
      said.push(await outcome(desks.act(owner, { ...mine, all: many })));
      // Broken in the middle of it.
      const typing = outcome(
        desks.act(owner, { ...mine, all: [typed(PASSWORD)] })
      );
      box.attached.get("hands")?.destroy();
      said.push(await typing);
      expect(said.slice(0, 2)).toStrictEqual(["invalid", "invalid"]);
      const { rows } = await sql.query("SELECT * FROM activity");
      expect(JSON.stringify([said, rows])).not.toContain(PASSWORD);
      expect(JSON.stringify(rows)).toContain("desk.taken");
      told.mockRestore();
    }, 60_000);

    it("knows nothing after a restart of what was asked before it", async () => {
      const { agentId, box, key, runner } = await opened();
      const mine = await take(owner, agentId);
      // The server goes without a word, and comes back.
      await door.close();
      runners = new Runners();
      const before = desks;
      desks = new PostgresDesks(pool, {
        installation: alpha.identity.id,
        runners,
      });
      computers = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      door = await runnerDoor(computers, runners, path.join(root, "disks"));
      door.link(key, [box]);
      await vi.waitFor(() => {
        expect(runners.line(runner).free("desk")).toBe(1);
      }, SOON);
      before.stop();
      expect(box.env).toBeUndefined();
      await expect(desks.view(owner, agentId)).resolves.toStrictEqual({
        files: "kept",
        state: "closed",
      });

      // In a new one on the same turn, and with the same person in control.
      await desks.open(owner, agentId);
      const again = await take(owner, agentId);
      expect(again.turn).toBe(mine.turn);
      const old = L("core.desks.changed");
      await expect(outcome(seen(owner, mine))).resolves.toBe(old);
      await expect(
        outcome(desks.act(owner, { ...mine, all: [typed("x")] }))
      ).resolves.toBe(old);
      await expect(
        outcome(desks.change(owner, { ...mine, step: "return" }))
      ).resolves.toBe(old);
      expect(box.done).toStrictEqual([]);
      await expect(seen(owner, again)).resolves.toBe("nothing");
    }, 60_000);

    it("waits for a box that is on its way back, and says that it is opening", async () => {
      const { agentId, box } = await opened();
      box.away = true;
      const ask = await now(owner, agentId);
      await desks.change(owner, { ...ask, step: "close" });
      await vi.waitFor(() => {
        expect(box.env).toBeUndefined();
      }, SOON);
      const opens = outcome(desks.open(owner, agentId));
      await setTimeout(1500);
      await expect(desks.view(owner, agentId)).resolves.toStrictEqual({
        state: "opening",
      });
      box.away = false;
      await expect(opens).resolves.toBe("ok");
      await expect(state(owner, agentId)).resolves.toMatchObject({
        state: "shown",
      });
    }, 60_000);

    it("shows what a hand did without waiting for the next picture's time", async () => {
      const { agentId, box } = await opened({ pictureMs: 10_000 });
      const mine = await take(owner, agentId);
      const first = await desks.picture(owner, { ...mine, after: 0 });
      const next = desks.picture(owner, { ...mine, after: first?.seq ?? 0 });
      const began = performance.now();
      await desks.act(owner, { ...mine, all: [typed("x")] });
      box.shows = "x";
      const picture = await next;
      expect(wordsIn(picture?.jpeg)).toBe("x");
      expect(performance.now() - began).toBeLessThan(8000);
    }, 60_000);

    it("says why none opens, and opens for another once it is closed", async () => {
      const agentId = await agent();
      await expect(desks.view(owner, agentId)).resolves.toStrictEqual({
        state: "none",
      });
      await expect(outcome(desks.open(owner, agentId))).resolves.toBe(
        L("core.computers.away")
      );
      const box = new FakeDesk("1");
      await connected([box]);
      await desks.open(owner, agentId);
      const other = await agent();
      // Someone in control keeps it, and whoever only watches doesn't.
      const mine = await take(owner, agentId);
      await expect(outcome(desks.open(owner, other))).resolves.toBe(
        L("core.computers.taken")
      );
      await desks.change(owner, { ...mine, step: "return" });
      const ask = await now(owner, agentId);
      const boss = await joins("admin");
      const { next } = await watches(box, boss, ask);
      await desks.change(owner, { ...ask, step: "close" });
      await expect(next).resolves.toContain(L("core.desks.changed"));
      await vi.waitFor(async () => {
        await expect(outcome(desks.open(owner, other))).resolves.toBe("ok");
      }, SOON);
    }, 60_000);

    it("answers a page's requests, and only for a picture that is one", async () => {
      const { agentId, boss, box } = await opened();
      let route: PostgresRoute | undefined;
      const failed: unknown[] = [];
      serveDesks(
        {
          onAccess: () => {},
          register: () => {},
          route: (_owns, answer) => {
            route = answer;
          },
          tell: () => {},
        },
        desks
      );
      web = createServer((req, res) => {
        route?.({
          failed: (error) => {
            failed.push(error);
          },
          person: {
            id: String(req.headers["x-person"]),
            about: "",
            name: "",
            role: "member",
          },
          req,
          res,
          still: () => req.headers["x-gone"] === undefined,
          url: new URL(req.url ?? "/", "http://x"),
        });
      });
      // oxlint-disable-next-line promise/avoid-new -- listen has no promise
      await new Promise<void>((resolve) => {
        web?.listen(0, "127.0.0.1", resolve);
      });
      const at = web.address();
      const port = typeof at === "object" ? (at?.port ?? 0) : 0;
      const ask = async (
        what: string,
        o: { body?: string; by?: string; headers?: Record<string, string> } = {}
      ) =>
        await fetch(`http://127.0.0.1:${port}/desk/${agentId}/${what}`, {
          headers: { "x-person": o.by ?? owner, ...o.headers },
          signal: AbortSignal.timeout(30_000),
          ...(o.body === undefined ? {} : { body: o.body, method: "POST" }),
        });
      const { id, turn } = await now(owner, agentId);
      const shown = `picture?id=${id}&turn=${turn}&after=0`;
      const good = await ask(shown);
      expect(good.status).toBe(200);
      expect(Object.fromEntries(good.headers)).toMatchObject({
        "cache-control": "private, no-store",
        "content-type": "image/jpeg",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      expect(wordsIn(Buffer.from(await good.arrayBuffer()))).toBe("a letter");

      const { id: _, turn: held } = await take(owner, agentId);
      const acts = [typed("hi")];
      const hands = (o: object): string =>
        JSON.stringify({ acts, id, turn: held, ...o });
      const status = async (
        ...asked: Parameters<typeof ask>
      ): Promise<number> => {
        const { status: said } = await ask(...asked);
        return said;
      };
      const mine = `picture?id=${id}&turn=${held}&after=0`;
      await expect(
        Promise.all([
          status(shown),
          status(mine, { by: boss }),
          status(mine, { by: member }),
          status("picture?id=&turn=1&after=0"),
          status(`picture?id=${id}&turn=1`),
          status(mine, { body: "{}" }),
          status("hands"),
          status(mine, { headers: { "sec-fetch-site": "cross-site" } }),
          status(mine, { headers: { "x-gone": "1" } }),
        ])
      ).resolves.toStrictEqual([409, 409, 409, 400, 400, 405, 405, 403, 401]);
      await expect(status("hands", { body: hands({}) })).resolves.toBe(204);
      expect(box.done).toHaveLength(1);
      await expect(
        Promise.all([
          status("hands", { body: hands({ acts: [{ do: "run" }] }) }),
          status("hands", { body: hands({ turn: 1 }) }),
          status("hands", { body: "{" }),
          status("hands", { body: hands({ acts: "x".repeat(70_000) }) }),
        ])
      ).resolves.toStrictEqual([400, 409, 400, 413]);
      expect(box.done).toHaveLength(1);

      box.draws = () => Buffer.from("<html></html>\u{FF}\u{D9}");
      box.shows = "a page";
      await expect(status(mine)).resolves.toBe(503);
      box.draws = (words) => jpegOf(words, { height: 9000, width: 9000 });
      box.shows = "a bomb";
      await expect(status(mine)).resolves.toBe(503);
      expect(failed).toStrictEqual([]);
    }, 60_000);
  }
);
