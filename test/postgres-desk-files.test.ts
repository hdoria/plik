// The files of agents' desktops from one opening to the next (docs/adr/0021, "A
// pasta guardada" and "Em qual executor ela mora"): on PostgreSQL, with the real
// link, door and store, and a desktop that is only an object
// (helpers/fake-desk.ts). Only with POSTGRES_PROOF=1.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import { PostgresComputers } from "../src/core/postgres/computers";
import { PostgresDesks } from "../src/core/postgres/desks";
import type { DeskTimes, TurnAsk } from "../src/core/postgres/desks";
import { PostgresPeople } from "../src/core/postgres/people";
import { reconcile } from "../src/core/postgres/restore";
import { RunnerLine } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";
import { Store } from "../src/runner/store.ts";
import { JobError } from "../src/runner/wire.ts";
import type { Copy } from "../src/runner/wire.ts";
import { AdministrationRefusal } from "../src/shared/administration";
import { BEGIN_EMPTY } from "../src/shared/desks";
import type { DeskStep, DeskView } from "../src/shared/desks";
import { L } from "../src/shared/lang";
import { noPrograms } from "./helpers/fake-claude";
import { FakeDesk } from "./helpers/fake-desk";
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
import type { Linked, RunnerDoor } from "./helpers/runner-door";

const { member, owner } = FIXTURE;
const SOON = { timeout: 20_000 };

// ok, the refusal's code, or its words.
const outcome = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "ok";
  } catch (error) {
    if (error instanceof AdministrationRefusal) {
      return error.code;
    }
    return error instanceof Error ? error.message : String(error);
  }
};

interface Machine {
  box: FakeDesk;
  disk: string;
  id: string;
  key: string;
  linked: Linked;
}

const free = async ({ box }: Machine): Promise<void> => {
  await vi.waitFor(() => {
    expect(box.env).toBeUndefined();
  }, SOON);
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the files of agents' desktops on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let admin: PostgresAdministration;
    let agents: ReturnType<typeof agentChat>["agents"];
    let computers: PostgresComputers;
    let desks: PostgresDesks;
    let door: RunnerDoor;
    let runners: Runners;
    let made = 0;

    const disks = (): string => path.join(root, "disks");
    const start = async (times?: DeskTimes): Promise<void> => {
      runners = new Runners();
      computers = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      desks = new PostgresDesks(pool, {
        installation: alpha.identity.id,
        runners,
        times: { checkMs: 50, ...times },
      });
      door = await runnerDoor(computers, runners, disks());
    };
    const stop = async (): Promise<void> => {
      desks.stop();
      await door.close();
    };
    const links = async (
      { box, disk, id, key }: Omit<Machine, "linked">,
      keeps = true
    ): Promise<Machine> => {
      const linked = door.link(key, [box], true, { openMs: 3000 }, disk);
      await vi.waitFor(() => {
        const line = runners.line(id);
        expect([line.free("desk"), line.keeps]).toStrictEqual([1, keeps]);
      }, SOON);
      return { box, disk, id, key, linked };
    };
    // A machine with one desktop, whose files are on that disk.
    const machine = async (disk = `disk-${(made += 1)}`): Promise<Machine> => {
      const { id, key } = await computers.add(owner, `Main ${(made += 1)}`);
      return await links({ box: new FakeDesk("1"), disk, id, key });
    };
    // Its link stopped, and the server has noticed: it waits WIRE.lostMs for one.
    const gone = async ({ id, linked }: Machine): Promise<void> => {
      await linked.stop();
      runners.line(id).end();
    };
    const agent = async (): Promise<string> => {
      const handle = `desk${(made += 1)}`;
      const { id } = await agents.create(owner, { handle, name: handle });
      await computers.setAccess(owner, { agentId: id, allowed: true });
      return id;
    };
    const kept = async (
      { disk }: Machine,
      agentId: string
    ): Promise<Copy | undefined> =>
      await new Store(path.join(disks(), disk), 0).find({
        agent: agentId,
        installation: alpha.identity.id,
      });
    const now = async (agentId: string): Promise<TurnAsk> => {
      const view = await desks.view(owner, agentId);
      if (!("id" in view)) {
        throw new Error(`It is ${view.state}`);
      }
      return { agentId, id: view.id, turn: view.turn };
    };
    const change = async (agentId: string, step: DeskStep): Promise<void> => {
      await desks.change(owner, { ...(await now(agentId)), step });
    };
    const view = async (agentId: string): Promise<DeskView> =>
      await desks.view(owner, agentId);
    // Opened, with something in its folder.
    const works = async (
      { box }: Machine,
      agentId: string,
      desktop: string
    ): Promise<void> => {
      await desks.open(owner, agentId);
      box.desktop = desktop;
    };
    // Worked on, and closed with that in it.
    const leaves = async (
      one: Machine,
      agentId: string,
      desktop: string
    ): Promise<void> => {
      await works(one, agentId, desktop);
      await change(agentId, "close");
      await free(one);
    };
    // Opened again, and closed: what was there.
    const finds = async (one: Machine, agentId: string): Promise<string> => {
      await desks.open(owner, agentId);
      await expect(view(agentId)).resolves.toMatchObject({ state: "shown" });
      const { desktop } = one.box;
      await change(agentId, "close");
      await free(one);
      return desktop;
    };
    const asks = async (agentId: string): Promise<DeskView> => {
      await desks.open(owner, agentId);
      const said = await view(agentId);
      expect(said.state).toBe("asks");
      return said;
    };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-df-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      pool = await startInstallation(alpha);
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
    }, 300_000);

    beforeEach(async () => {
      await start();
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await stop();
      await sql.query("DELETE FROM runners");
      await sql.query("DELETE FROM desk_homes");
      await sql.query("DELETE FROM desk_erasures");
    });

    afterAll(async () => {
      await pool.end();
      await sql.end();
      rmSync(disks(), { force: true, recursive: true });
      await cleanProof(root);
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("are there the next time, and only for their agent", async () => {
      const one = await machine();
      const agentId = await agent();
      await expect(view(agentId)).resolves.toStrictEqual({ state: "closed" });
      await leaves(one, agentId, "a letter");
      // Once while people could still use it, and then for the last time.
      expect(one.box.keeps).toStrictEqual([
        { desktop: "a letter", ends: false },
        { desktop: "a letter", ends: true },
      ]);
      await expect(view(agentId)).resolves.toStrictEqual({
        files: "kept",
        state: "closed",
      });
      await expect(finds(one, await agent())).resolves.toBe("");
      await expect(finds(one, agentId)).resolves.toBe("a letter");
    }, 60_000);

    it("are gone back to, whatever other runner has room", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      const other = await machine();
      await expect(finds(one, agentId)).resolves.toBe("a letter");
      await gone(one);
      await expect(outcome(desks.open(owner, agentId))).resolves.toBe(
        L("core.computers.away")
      );
      // Only by its own link, to check it before saying it is there.
      expect(other.box.opened).toHaveLength(1);
      await links(one);
      await expect(finds(one, agentId)).resolves.toBe("a letter");
    }, 90_000);

    it("have the time to be read and put back, past what a box takes to open", async () => {
      const one = await machine();
      const agentId = await agent();
      const asked = vi.spyOn(RunnerLine.prototype, "ask");
      await desks.open(owner, agentId);
      const [request, , o] = asked.mock.calls[0] ?? [];
      expect(request).toMatchObject({ files: { agent: agentId }, op: "open" });
      // The link's own time for a box, reading them whole and then bringing them.
      const least = 25_000 + 60_000 + BOX_LIMITS.keepMs;
      expect(o?.ms).toBeGreaterThan(least);
      expect(one.box.env).toBeDefined();
    }, 60_000);

    it("are the newer ones when the server had stopped before it heard of them", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "first");
      await works(one, agentId, "second");
      await stop();
      await free(one);
      await start();
      await links(one);
      await expect(finds(one, agentId)).resolves.toBe("second");
      await expect(finds(one, agentId)).resolves.toBe("second");
    }, 60_000);

    it("are the new ones that were there though the runner said they weren't kept", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "first");
      await works(one, agentId, "second");
      const store = new Store(path.join(disks(), one.disk), 0);
      vi.spyOn(Store.prototype, "save").mockImplementationOnce(
        async (...asked) => {
          await store.save(...asked);
          throw new JobError("unkept");
        }
      );
      await expect(outcome(change(agentId, "close"))).resolves.toBe(
        L("core.desks.unkept")
      );
      // And nothing after it could be kept.
      one.box.unkept = "too-big";
      await change(agentId, "close-anyway");
      await free(one);
      one.box.unkept = undefined;
      await expect(finds(one, agentId)).resolves.toBe("second");
    }, 60_000);

    it("keep a desktop open and usable for as long as they can't be kept", async () => {
      const one = await machine();
      const agentId = await agent();
      await works(one, agentId, "first");
      one.box.unkept = "too-big";
      await expect(outcome(change(agentId, "close"))).resolves.toBe(
        L("core.desks.unkept")
      );
      await expect(view(agentId)).resolves.toMatchObject({
        state: "shown",
        unkept: true,
      });
      await change(agentId, "take");
      await desks.act(owner, {
        ...(await now(agentId)),
        all: [{ do: "type", text: "hi" }],
      });
      expect(one.box.done).toHaveLength(1);
      // Another agent's doesn't take its place either.
      await change(agentId, "return");
      await expect(outcome(desks.open(owner, await agent()))).resolves.toBe(
        L("core.computers.taken")
      );
      await expect(view(agentId)).resolves.toMatchObject({ unkept: true });
      one.box.unkept = undefined;
      await change(agentId, "close");
      await expect(finds(one, agentId)).resolves.toBe("first");
    }, 60_000);

    it("are kept while it is used, and when control ends", async () => {
      await stop();
      await start({ keepMs: 300, signalMs: 1500 });
      const one = await machine();
      const agentId = await agent();
      await works(one, agentId, "first");
      const times = (): number => one.box.keeps.length;
      await vi.waitFor(() => {
        expect(times()).toBe(0);
      });
      await setTimeout(800);
      // Nobody did anything on it.
      expect(times()).toBe(0);
      await change(agentId, "take");
      await vi.waitFor(() => {
        expect(times()).toBe(1);
      }, SOON);
      await change(agentId, "return");
      await vi.waitFor(() => {
        expect(times()).toBeGreaterThan(1);
      }, SOON);
      await change(agentId, "take");
      const before = times();
      one.box.desktop = "second";
      // Whoever had it is gone.
      await vi.waitFor(async () => {
        await expect(view(agentId)).resolves.toMatchObject({ state: "hidden" });
        expect(times()).toBeGreaterThan(before);
      }, SOON);
      expect(one.box.keeps.every(({ ends }) => !ends)).toBeTruthy();
      await expect(kept(one, agentId)).resolves.toBeDefined();
    }, 60_000);

    it("are kept by a desktop that closes for another agent's", async () => {
      const one = await machine();
      const [first, second] = [await agent(), await agent()];
      await works(one, first, "a letter");
      await change(first, "take");
      await expect(outcome(desks.open(owner, second))).resolves.toBe(
        L("core.computers.taken")
      );
      await change(first, "return");
      await works(one, second, "a sheet");
      await expect(view(first)).resolves.toStrictEqual({
        files: "kept",
        gaveWay: true,
        state: "closed",
      });
      // And the other way round.
      await desks.open(owner, first);
      expect(one.box.desktop).toBe("a letter");
      await change(first, "close");
      await expect(view(first)).resolves.toStrictEqual({
        files: "kept",
        state: "closed",
      });
      await expect(finds(one, second)).resolves.toBe("a sheet");
    }, 60_000);

    it("stay when their agent may use no computer, and open again when it may", async () => {
      const one = await machine();
      const agentId = await agent();
      await works(one, agentId, "a letter");
      await computers.setAccess(owner, { agentId, allowed: false });
      desks.recheck();
      await free(one);
      await expect(view(agentId)).resolves.toStrictEqual({
        files: "kept",
        state: "none",
      });
      await expect(outcome(desks.open(owner, agentId))).resolves.toBe(
        "not-allowed"
      );
      await computers.setAccess(owner, { agentId, allowed: true });
      await expect(finds(one, agentId)).resolves.toBe("a letter");
      // Whoever may erase them still may, without giving it back.
      await computers.setAccess(owner, { agentId, allowed: false });
      await desks.erase(owner, agentId);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
        await expect(view(agentId)).resolves.toStrictEqual({ state: "none" });
      }, SOON);
    }, 60_000);

    it("go with their agent, also with its desktop open", async () => {
      await stop();
      await start({ sweepMs: 200 });
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "first");
      await works(one, agentId, "second");
      await agents.archive(owner, agentId, true);
      desks.recheck();
      await free(one);
      // Only put away, it may come back to them.
      await expect(kept(one, agentId)).resolves.toBeDefined();
      await agents.archive(owner, agentId, false);
      await desks.open(owner, agentId);
      expect(one.box.desktop).toBe("second");
      // Deleted before its desktop was seen to close.
      await agents.archive(owner, agentId, true);
      await agents.delete(owner, agentId);
      desks.recheck();
      await free(one);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
        const { rows } = await sql.query("SELECT * FROM desk_erasures");
        expect(rows).toStrictEqual([]);
      }, SOON);
    }, 60_000);

    it("are erased by administrators alone, open or not", async () => {
      const one = await machine();
      const agentId = await agent();
      const { code } = await admin.createInvite(owner, { role: "admin" });
      const joined = await new PostgresPeople(pool).join(code, "Fictional");
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      const boss = joined.person.id;
      await works(one, agentId, "a letter");
      await change(agentId, "take");
      await expect(outcome(desks.erase(member, agentId))).resolves.toBe(
        "not-allowed"
      );
      // Not under somebody else who is in control.
      await expect(outcome(desks.erase(boss, agentId))).resolves.toBe(
        L("core.desks.busy")
      );
      await desks.erase(owner, agentId);
      await free(one);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
        await expect(view(agentId)).resolves.toStrictEqual({ state: "closed" });
      }, SOON);
      const { rows } = await sql.query(
        "SELECT person_id FROM activity WHERE kind = 'desk.erased' AND target = $1",
        [agentId]
      );
      expect(rows).toStrictEqual([{ person_id: owner }]);
      await expect(finds(one, agentId)).resolves.toBe("");
    }, 60_000);

    it("are erased when their runner comes, and are nobody's until then", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      const copy = await kept(one, agentId);
      await gone(one);
      const other = await machine();
      await desks.erase(owner, agentId);
      await expect(view(agentId)).resolves.toStrictEqual({
        files: "erasing",
        state: "closed",
      });
      // It begins again on the other meanwhile, and stays there.
      await leaves(other, agentId, "a sheet");
      await expect(kept(one, agentId)).resolves.toStrictEqual(copy);
      runners.changed = () => {
        desks.sweep();
      };
      await links(one);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
      }, SOON);
      await expect(finds(other, agentId)).resolves.toBe("a sheet");
    }, 60_000);

    it("are erased too when their machine is back with another key", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await gone(one);
      await desks.erase(owner, agentId);
      await computers.remove(owner, one.id);
      // One that never had them says nothing of them.
      const other = await machine();
      await expect(finds(other, agentId)).resolves.toBe("");
      await expect(kept(one, agentId)).resolves.toBeDefined();
      const again = await machine(one.disk);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(again, agentId)).resolves.toBeUndefined();
      }, SOON);
    }, 60_000);

    it("aren't there any more, and the desktop begins empty only once someone says so", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      rmSync(path.join(disks(), one.disk), { recursive: true });
      mkdirSync(path.join(disks(), one.disk));
      await expect(asks(agentId)).resolves.toStrictEqual({ state: "asks" });
      // Asking again changes nothing, and nobody makes up a copy.
      await expect(asks(agentId)).resolves.toStrictEqual({ state: "asks" });
      await expect(outcome(desks.open(owner, agentId, "a copy"))).resolves.toBe(
        L("core.desks.changed")
      );
      await asks(agentId);
      await desks.open(owner, agentId, BEGIN_EMPTY);
      one.box.desktop = "a sheet";
      await change(agentId, "close");
      await free(one);
      await expect(finds(one, agentId)).resolves.toBe("a sheet");
    }, 60_000);

    it.each([
      ["used", "first"],
      ["left, to begin empty", ""],
    ])(
      "are older ones, which are %s as someone says",
      async (_how, after) => {
        const one = await machine();
        const agentId = await agent();
        await leaves(one, agentId, "first");
        const old = await kept(one, agentId);
        // The machine came back from a copy of before.
        const owns = { agent: agentId, installation: alpha.identity.id };
        const store = new Store(path.join(disks(), one.disk), 0);
        let package_ = Buffer.alloc(0);
        await store.take(owns, async (from) => {
          package_ = Buffer.concat(await from.toArray());
        });
        await leaves(one, agentId, "second");
        if (old === undefined) {
          throw new Error("There is one");
        }
        await store.save(owns, old, async (to) => {
          // oxlint-disable-next-line promise/avoid-new -- a stream's own way
          await new Promise<void>((resolve) => {
            to.end(package_, resolve);
          });
          return package_.length;
        });
        const said = await asks(agentId);
        expect(said).toMatchObject({ kept: { id: old.id } });
        const isEmpty = after === "";
        await desks.open(owner, agentId, isEmpty ? BEGIN_EMPTY : old.id);
        expect(one.box.desktop).toBe(after);
        await change(agentId, "close");
        await free(one);
        // It isn't asked again.
        await expect(finds(one, agentId)).resolves.toBe(after);
      },
      60_000
    );

    it("wait for someone's word once the database came back from a backup", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      const unwanted = await agent();
      await leaves(one, unwanted, "an old one");
      await gone(one);
      await desks.erase(owner, unwanted);
      await reconcile(sql, revocationsOf(alpha), Date.now());
      await computers.setAccess(owner, { agentId, allowed: true });
      await expect(outcome(desks.open(owner, agentId))).resolves.toBe(
        L("core.computers.away")
      );
      const again = await machine(one.disk);
      // What somebody had erased still goes, and nothing else does.
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(again, unwanted)).resolves.toBeUndefined();
      }, SOON);
      const copy = await kept(again, agentId);
      await expect(asks(agentId)).resolves.toStrictEqual({
        kept: { at: copy?.at, id: copy?.id },
        state: "asks",
      });
      await desks.open(owner, agentId, copy?.id);
      expect(again.box.desktop).toBe("a letter");
      await change(agentId, "close");
      await free(again);
      await expect(finds(again, agentId)).resolves.toBe("a letter");
    }, 60_000);

    it("are found on a runner nobody wrote down, instead of opening empty on another", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      // From a backup of before it first opened.
      await sql.query("DELETE FROM desk_homes");
      const other = await machine();
      const copy = await kept(one, agentId);
      await expect(asks(agentId)).resolves.toMatchObject({
        kept: { id: copy?.id },
      });
      expect(other.box.opened).toHaveLength(1);
    }, 60_000);

    it("need a runner that can keep them", async () => {
      await door.close();
      runners = new Runners();
      computers = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      desks.stop();
      desks = new PostgresDesks(pool, {
        installation: alpha.identity.id,
        runners,
      });
      door = await runnerDoor(computers, runners);
      const { id, key } = await computers.add(owner, `Main ${(made += 1)}`);
      const box = new FakeDesk("1");
      await links({ box, disk: "none", id, key }, false);
      await expect(outcome(desks.open(owner, await agent()))).resolves.toBe(
        L("core.desks.nowhere")
      );
    }, 60_000);
  }
);
