// The files of agents' desktops from one opening to the next (docs/adr/0021, "A
// pasta guardada" and "Em qual executor ela mora"): on PostgreSQL, with the real
// link, door and store, and a desktop that is only an object
// (helpers/fake-desk.ts). Only with POSTGRES_PROOF=1.
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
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
import { DeskKeeping } from "../src/core/postgres/desk-keeping";
import { PostgresDesks } from "../src/core/postgres/desks";
import type { DeskTimes, TurnAsk } from "../src/core/postgres/desks";
import { PostgresPeople } from "../src/core/postgres/people";
import { reconcile } from "../src/core/postgres/restore";
import { RunnerLine } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";
import { Store } from "../src/runner/store.ts";
import { JobError } from "../src/runner/wire.ts";
import type { Copy, Owner } from "../src/runner/wire.ts";
import { AdministrationRefusal } from "../src/shared/administration";
import type { RunnerView } from "../src/shared/computers";
import { BEGIN_EMPTY } from "../src/shared/desks";
import type { DeskStep, DeskView } from "../src/shared/desks";
import { L } from "../src/shared/lang";
import { packageOf } from "./helpers/fake-box";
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

// Until what this returns is called, no files are kept there.
const keepsWait = ({ box }: Machine): (() => void) => {
  const gate = new EventTarget();
  box.keepsAfter = once(gate, "go");
  return () => {
    gate.dispatchEvent(new Event("go"));
  };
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
    const administrator = async (): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role: "admin" });
      const name = `Fictional ${(made += 1)}`;
      const joined = await new PostgresPeople(pool).join(code, name);
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };
    const storeOf = ({ disk }: Machine): Store =>
      new Store(path.join(disks(), disk), 0);
    const ownerOf = (agentId: string): Owner => ({
      agent: agentId,
      installation: alpha.identity.id,
    });
    // A copy this server knows nothing of, as from another day of that machine.
    const puts = async (
      one: Machine,
      agentId: string,
      desktop: string
    ): Promise<Copy> => {
      const all = packageOf(desktop);
      const mark = { id: `unknown-${(made += 1)}`, n: 50 };
      return await storeOf(one).save(ownerOf(agentId), mark, async (to) => {
        await pipeline(Readable.from([all]), to);
        return all.length;
      });
    };
    // Damages the only copy it has.
    const spoils = ({ disk }: Machine): void => {
      const folder = path.join(disks(), disk);
      const [name] = readdirSync(folder);
      writeFileSync(path.join(folder, name ?? ""), "nothing it would write");
    };
    const rekeyed = async (one: Machine): Promise<void> => {
      await gone(one);
      await computers.remove(owner, one.id);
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
    const isEmptied = async (one: Machine, agentId: string): Promise<void> => {
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
        await expect(view(agentId)).resolves.toStrictEqual({ state: "closed" });
      }, SOON);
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
      // Sooner than the box's own check, every five seconds, would.
      await vi.waitFor(
        () => {
          expect(one.box.env).toBeUndefined();
        },
        { timeout: 2000 }
      );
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
        const { rows } = await sql.query(
          "SELECT runner_id, ids FROM desk_erasures"
        );
        // Whatever turns up later goes too.
        expect(rows).toStrictEqual([{ ids: [], runner_id: "" }]);
      }, SOON);
    }, 60_000);

    it("are erased by administrators alone, open or not", async () => {
      const one = await machine();
      const agentId = await agent();
      const boss = await administrator();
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
      await isEmptied(one, agentId);
      const { rows } = await sql.query(
        "SELECT person_id FROM activity WHERE kind = 'desk.erased' AND target = $1",
        [agentId]
      );
      expect(rows).toStrictEqual([{ person_id: owner }]);
      await expect(finds(one, agentId)).resolves.toBe("");
    }, 60_000);

    it("are erased for an agent that was put away, and the history has its name", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await agents.archive(owner, agentId, true);
      await desks.erase(owner, agentId);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
      }, SOON);
      const history = async (): Promise<unknown[]> => {
        const { rows } = await sql.query<{ named: boolean }>(
          "SELECT detail::jsonb->>'agent' = a.name AS named FROM activity JOIN agents a ON a.id = target WHERE kind = 'desk.erased' AND target = $1",
          [agentId]
        );
        return rows;
      };
      await expect(history()).resolves.toStrictEqual([{ named: true }]);
      // Nor is one that isn't there named, or written about.
      await agents.delete(owner, agentId);
      await expect(outcome(desks.erase(owner, agentId))).resolves.toBe(
        "not-found"
      );
      await expect(history()).resolves.toHaveLength(1);
    }, 60_000);

    const listed = async (id: string): Promise<RunnerView | undefined> => {
      const { runners: all } = await computers.list(owner);
      return all.find((one) => one.id === id);
    };

    it("are said of each runner, and erased there before it is removed", async () => {
      const one = await machine();
      const other = await machine();
      const boss = await administrator();
      const ids = [await agent(), await agent(), await agent()];
      const { rows } = await sql.query<{ id: string; name: string }>(
        "SELECT id, name FROM agents WHERE id = ANY($1)",
        [ids]
      );
      // As they are gone through: the one in control isn't the first.
      const [first, second, third] = rows.toSorted((x, y) =>
        x.name.localeCompare(y.name)
      );
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error("Three agents are needed");
      }
      const [closed, open, away] = [first.id, second.id, third.id];
      await gone(other);
      await leaves(one, closed, "a letter");
      await agents.archive(owner, closed, true);
      await gone(one);
      const back = await links(other);
      await leaves(back, away, "a list");
      await gone(back);
      await links(one);
      await works(one, open, "a sheet");
      await change(open, "take");

      await expect(listed(one.id)).resolves.toMatchObject({
        holds: [first, second],
      });
      await expect(listed(other.id)).resolves.toMatchObject({
        holds: [third],
      });
      const both = [closed, open];
      await expect(outcome(desks.eraseOn(member, one.id, both))).resolves.toBe(
        "not-allowed"
      );
      // None goes while somebody is in control of one of them.
      await expect(outcome(desks.eraseOn(boss, one.id, both))).resolves.toBe(
        L("core.desks.busy")
      );
      await expect(kept(one, closed)).resolves.toBeDefined();

      await desks.eraseOn(owner, one.id, [...both, away]);
      await expect(kept(one, closed)).resolves.toBeUndefined();
      await expect(kept(one, open)).resolves.toBeUndefined();
      // Nor is what the other one has to be erased when it is back.
      await expect(kept(other, away)).resolves.toBeDefined();
      const theirs = await listed(other.id);
      expect(theirs).toMatchObject({ holds: [third] });
      expect(theirs).not.toHaveProperty("leaving");
      const left = await listed(one.id);
      expect(left).not.toHaveProperty("holds");
      expect(left).not.toHaveProperty("leaving");
    }, 60_000);

    it("aren't said to be erased from a runner that didn't do it", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await gone(one);
      await expect(
        outcome(desks.eraseOn(owner, one.id, [agentId]))
      ).resolves.toBe(L("core.desks.notErased"));
      await expect(kept(one, agentId)).resolves.toBeDefined();
      const left = await listed(one.id);
      expect(left).not.toHaveProperty("holds");
      expect(left).toHaveProperty("leaving");
      // Asked again once it is back, it does.
      await links(one);
      await desks.eraseOn(owner, one.id, []);
      await expect(kept(one, agentId)).resolves.toBeUndefined();
      await expect(listed(one.id)).resolves.not.toHaveProperty("leaving");
    }, 60_000);

    it("aren't erased before a removal for an agent that nobody agreed to", async () => {
      const one = await machine();
      const [said, later] = [await agent(), await agent()];
      await leaves(one, said, "a letter");
      const before = await listed(one.id);
      const agreed = (before?.holds ?? []).map(({ id }) => id);
      expect(agreed).toStrictEqual([said]);
      // Between the list and the answer to it, another one closes there.
      await leaves(one, later, "a list");
      const copies = [await kept(one, said), await kept(one, later)];
      expect(copies).not.toContain(undefined);
      await expect(outcome(desks.eraseOn(owner, one.id, agreed))).resolves.toBe(
        L("core.desks.others")
      );
      // Not even of the one that was agreed to.
      await expect(
        Promise.all([kept(one, said), kept(one, later)])
      ).resolves.toStrictEqual(copies);
      const after = await listed(one.id);
      expect(after).not.toHaveProperty("leaving");
      await desks.eraseOn(owner, one.id, [said, later]);
      expect([await kept(one, said), await kept(one, later)]).toStrictEqual([
        undefined,
        undefined,
      ]);
    }, 60_000);

    it("are said of whoever was in control of them, until they are erased", async () => {
      const one = await machine();
      const boss = await administrator();
      const [theirs, erased, watched, deleted] = [
        await agent(),
        await agent(),
        await agent(),
        await agent(),
      ];
      const by = async (
        personId: string,
        agentId: string,
        step: DeskStep
      ): Promise<void> => {
        await desks.change(personId, { ...(await now(agentId)), step });
      };
      for (const agentId of [theirs, erased, deleted]) {
        // oxlint-disable-next-line no-await-in-loop -- one desktop there at a time
        await works(one, agentId, "a letter");
        // oxlint-disable-next-line no-await-in-loop -- as above
        await by(boss, agentId, "take");
        // oxlint-disable-next-line no-await-in-loop -- as above
        await by(boss, agentId, "close");
        // oxlint-disable-next-line no-await-in-loop -- as above
        await free(one);
      }
      // Somebody else's, which this one only opened.
      await desks.open(boss, watched);
      await by(owner, watched, "take");
      await by(owner, watched, "close");
      await free(one);
      const idsOf = async (whose: string): Promise<string[]> => {
        const found = await desks.takenBy(owner, whose);
        return found.map(({ id }) => id);
      };
      await expect(idsOf(boss)).resolves.toHaveLength(3);
      await desks.erase(owner, erased);
      await agents.archive(owner, theirs, true);
      await agents.archive(owner, deleted, true);
      await agents.delete(owner, deleted);
      await expect(idsOf(boss)).resolves.toStrictEqual([theirs]);
      await expect(idsOf(owner)).resolves.toStrictEqual([watched]);
      await expect(outcome(desks.takenBy(member, boss))).resolves.toBe(
        "not-allowed"
      );
      // What somebody else kept there since isn't this one's.
      await isEmptied(one, erased);
      await leaves(one, erased, "a list");
      await expect(idsOf(boss)).resolves.toStrictEqual([theirs]);
    }, 90_000);

    it("are erased at once when whoever was in control is removed", async () => {
      // Nobody looks again by itself meanwhile.
      await stop();
      await start({ checkMs: 60_000 });
      const one = await machine();
      const boss = await administrator();
      const agentId = await agent();
      await works(one, agentId, "a letter");
      await desks.change(boss, { ...(await now(agentId)), step: "take" });
      await expect(outcome(desks.erase(owner, agentId))).resolves.toBe(
        L("core.desks.busy")
      );
      await admin.removePerson(owner, boss);
      await expect(desks.takenBy(owner, boss)).resolves.toMatchObject([
        { id: agentId },
      ]);
      await desks.erase(owner, agentId);
      await free(one);
      await isEmptied(one, agentId);
      await expect(desks.takenBy(owner, boss)).resolves.toStrictEqual([]);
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
      const changed = vi.fn<() => void>();
      desks.changed = changed;
      runners.changed = () => {
        desks.sweep();
      };
      await links(one);
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
      }, SOON);
      // Whoever looks at it was reading that they were still to go.
      await vi.waitFor(() => {
        expect(changed).toHaveBeenCalledWith();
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
      const none = { state: "asks", why: "gone" };
      await expect(asks(agentId)).resolves.toStrictEqual(none);
      // Asking again changes nothing, and nobody makes up a copy.
      await expect(asks(agentId)).resolves.toStrictEqual(none);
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
        why: "other",
      });
      await desks.open(owner, agentId, copy?.id);
      expect(again.box.desktop).toBe("a letter");
      await change(agentId, "close");
      await free(again);
      await expect(finds(again, agentId)).resolves.toBe("a letter");
    }, 60_000);

    it.each([
      ["that had been emptied by then", true],
      ["that had never opened by then", false],
    ])(
      "aren't forgotten by a backup of a desktop %s, with their machine away",
      async (_which, isEmptiedBefore) => {
        const one = await machine();
        const agentId = await agent();
        if (isEmptiedBefore) {
          await leaves(one, agentId, "a letter");
          await desks.erase(owner, agentId);
          await isEmptied(one, agentId);
        }
        // Kept after the backup, so the database has no word of it.
        const copy = await puts(one, agentId, "a sheet");
        await gone(one);
        await reconcile(sql, revocationsOf(alpha), Date.now());
        await computers.setAccess(owner, { agentId, allowed: true });
        const other = await machine();
        await expect(asks(agentId)).resolves.toStrictEqual({
          state: "asks",
          why: "unseen",
        });
        expect(other.box.opened).toHaveLength(1);
        await machine(one.disk);
        await expect(asks(agentId)).resolves.toMatchObject({
          kept: { id: copy.id },
          why: "other",
        });
      },
      60_000
    );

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

    it("may be on a machine that isn't here, and nobody says that there are none", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await rekeyed(one);
      const other = await machine();
      await expect(asks(agentId)).resolves.toStrictEqual({
        state: "asks",
        why: "unseen",
      });
      // Nobody chose, and it comes back.
      const again = await machine(one.disk);
      const copy = await kept(again, agentId);
      await expect(asks(agentId)).resolves.toMatchObject({
        kept: { id: copy?.id },
        why: "other",
      });
      expect(other.box.opened).toHaveLength(1);
    }, 60_000);

    it("are erased while it asks, unknown as they are", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      const copy = await puts(one, agentId, "from another day");
      await expect(asks(agentId)).resolves.toMatchObject({
        kept: { id: copy.id },
      });
      await desks.erase(owner, agentId);
      await isEmptied(one, agentId);
      await expect(finds(one, agentId)).resolves.toBe("");
      // Every page that shows a desktop reads it again when it is told.
      const changed = vi.fn<() => void>();
      desks.changed = changed;
      desks.sweep();
      await setTimeout(300);
      expect(changed).not.toHaveBeenCalled();
    }, 60_000);

    it("are erased before anybody knew of them", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await puts(one, agentId, "from another day");
      await desks.erase(owner, agentId);
      await isEmptied(one, agentId);
      await expect(finds(one, agentId)).resolves.toBe("");
    }, 60_000);

    it("of a deleted agent are erased, unknown and on a machine with another key", async () => {
      const one = await machine();
      const [deleted, stays] = [await agent(), await agent()];
      await leaves(one, deleted, "a letter");
      await leaves(one, stays, "a sheet");
      await puts(one, deleted, "from another day");
      await puts(one, stays, "from another day");
      await rekeyed(one);
      await desks.erase(owner, stays);
      await agents.archive(owner, deleted, true);
      await agents.delete(owner, deleted);
      const again = await machine(one.disk);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(again, deleted)).resolves.toBeUndefined();
      }, SOON);
      // Nobody asked for this copy to be erased, and it asks.
      await expect(asks(stays)).resolves.toMatchObject({ why: "other" });
    }, 60_000);

    it("of a deleted agent are erased on every machine, whenever it comes", async () => {
      const [one, two] = [await machine(), await machine()];
      const agentId = await agent();
      const older = await puts(one, agentId, "an older one");
      // Of two kept in the same millisecond, neither is the newer one.
      await vi.waitUntil(() => Date.now() > older.at, SOON);
      const newer = await puts(two, agentId, "a newer one");
      await asks(agentId);
      await desks.open(owner, agentId, newer.id);
      await change(agentId, "close");
      await free(two);
      await gone(one);
      await agents.archive(owner, agentId, true);
      await agents.delete(owner, agentId);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(two, agentId)).resolves.toBeUndefined();
      }, SOON);
      await expect(kept(one, agentId)).resolves.toBeDefined();
      await links(one);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
      }, SOON);
      // And ones that nobody ever saw, after the server started again. That one
      // of them went, too damaged to say which it is, says nothing of the other.
      await puts(one, agentId, "from another day");
      await puts(two, agentId, "from another day");
      spoils(one);
      await stop();
      await start();
      await links(one);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(one, agentId)).resolves.toBeUndefined();
      }, SOON);
      await links(two);
      desks.sweep();
      await vi.waitFor(async () => {
        await expect(kept(two, agentId)).resolves.toBeUndefined();
      }, SOON);
    }, 60_000);

    it("aren't said to be leaving a machine that was removed", async () => {
      const one = await machine();
      const agentId = await agent();
      await leaves(one, agentId, "a letter");
      await rekeyed(one);
      await puts(one, agentId, "a newer one");
      const again = await machine(one.disk);
      await asks(agentId);
      await desks.open(owner, agentId, BEGIN_EMPTY);
      await change(agentId, "close");
      await free(again);
      await desks.erase(owner, agentId);
      await vi.waitFor(async () => {
        await expect(view(agentId)).resolves.toStrictEqual({ state: "closed" });
      }, SOON);
    }, 60_000);

    it("are nowhere after a first opening that failed", async () => {
      const one = await machine();
      const agentId = await agent();
      one.box.away = true;
      await expect(outcome(desks.open(owner, agentId))).resolves.not.toBe("ok");
      await expect(view(agentId)).resolves.toStrictEqual({ state: "closed" });
      await gone(one);
      const other = await machine();
      await expect(finds(other, agentId)).resolves.toBe("");
    }, 60_000);

    it("ask, when they are damaged, and are erased to begin empty", async () => {
      const one = await machine();
      const agentId = await agent();
      await puts(one, agentId, "a letter");
      spoils(one);
      await expect(asks(agentId)).resolves.toStrictEqual({
        state: "asks",
        why: "spoiled",
      });
      await desks.open(owner, agentId, BEGIN_EMPTY);
      one.box.desktop = "a sheet";
      await change(agentId, "close");
      await free(one);
      await expect(finds(one, agentId)).resolves.toBe("a sheet");
    }, 60_000);

    it.each(["closed", "closed for another agent's"])(
      "don't take a desktop from whoever takes it while it is being %s",
      async (how) => {
        const one = await machine();
        const [agentId, other] = [await agent(), await agent()];
        const boss = await administrator();
        await works(one, agentId, "a letter");
        const go = keepsWait(one);
        const closing = outcome(
          how === "closed" ? change(agentId, "close") : desks.open(owner, other)
        );
        await setTimeout(200);
        const taking = desks.change(boss, {
          ...(await now(agentId)),
          step: "take",
        });
        await setTimeout(200);
        go();
        await taking;
        await expect(closing).resolves.toBe(
          how === "closed" ? L("core.desks.changed") : L("core.computers.taken")
        );
        await expect(view(agentId)).resolves.toMatchObject({
          personId: boss,
          state: "held",
        });
        expect(one.box.desktop).toBe("a letter");
      },
      60_000
    );

    it("are lost for nobody who may no longer close it without them", async () => {
      const one = await machine();
      const agentId = await agent();
      const boss = await administrator();
      await works(one, agentId, "a letter");
      const go = keepsWait(one);
      one.box.unkept = "too-big";
      const asked = { ...(await now(agentId)), step: "close-anyway" } as const;
      const closing = outcome(desks.change(boss, asked));
      await setTimeout(200);
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        boss,
      ]);
      go();
      await expect(closing).resolves.toBe("not-allowed");
      await expect(view(agentId)).resolves.toMatchObject({ unkept: true });
    }, 60_000);

    it("get no mark from a copy that waited while they were erased", async () => {
      const one = await machine();
      const agentId = await agent();
      await works(one, agentId, "a letter");
      const go = keepsWait(one);
      await change(agentId, "take");
      await change(agentId, "return");
      const closing = outcome(change(agentId, "close"));
      await setTimeout(200);
      // The next one is slow to be given, and would come after.
      const keeping = new DeskKeeping(pool, {
        installation: alpha.identity.id,
        runners,
      });
      vi.spyOn(DeskKeeping.prototype, "marks").mockImplementation(
        async (id) => {
          await setTimeout(300);
          vi.restoreAllMocks();
          return await keeping.marks(id);
        }
      );
      await desks.erase(owner, agentId);
      go();
      await closing;
      await setTimeout(500);
      const { rows } = await sql.query(
        "SELECT * FROM desk_marks WHERE agent_id = $1",
        [agentId]
      );
      expect(rows).toStrictEqual([]);
      await isEmptied(one, agentId);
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
