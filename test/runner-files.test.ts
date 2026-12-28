// How a runner keeps the files of agents' desktops on its own disk
// (docs/adr/0021, "A pasta guardada"): the real store, link and HTTP door, with
// a desktop that is only an object. With a real one it is in
// runner-desk-docker.test.ts.
import { once } from "node:events";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { Writable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { finished, pipeline } from "node:stream/promises";
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerLine } from "../src/core/runners/line.ts";
import type { Done } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { BoxError } from "../src/runner/box-error.ts";
import { openDoors } from "../src/runner/closed.ts";
import { BOX_LIMITS } from "../src/runner/protocol.ts";
import { serve } from "../src/runner/serve.ts";
import { Store } from "../src/runner/store.ts";
import type { Erased } from "../src/runner/store.ts";
import { JobError, nextOf } from "../src/runner/wire.ts";
import type { Files, JobRequest, Mark } from "../src/runner/wire.ts";
import { answerRunner } from "../src/server/runner-door.ts";
import { CLOSED_DESK, FakeBox, packageOf } from "./helpers/fake-box";

const KEY = `popos-runner-${"a".repeat(43)}`;
const LIFE = 120_000;
const OWNER = { agent: "agent-1", installation: "here" };
const mark = (n: number, id = `copy-${n}`): Mark => ({ id, n });

const failure = async (work: Promise<unknown>): Promise<JobError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof JobError) {
      return error;
    }
    throw error;
  }
  throw new Error("It went well");
};
const soon = async (seen: () => Promise<void> | void): Promise<void> => {
  await vi.waitFor(seen, { timeout: 4000 });
};

type Fill = (to: Writable) => Promise<number>;
// What `text` is, as a box gives it.
const fills =
  (text: string, said = packageOf(text).length) =>
  async (to: Writable): Promise<number> => {
    await pipeline(Readable.from([packageOf(text)]), to);
    return said;
  };

const erased = async (
  store: Store,
  ids: string[],
  spoiled = false
): Promise<Erased> => await store.erase(OWNER, { ids, spoiled });

const given = async (store: Store, owner = OWNER): Promise<string> => {
  let text = "";
  await store.take(owner, async (from, size) => {
    const all = await buffer(from);
    expect(all).toHaveLength(size);
    text = all.toString("utf-8", 0, size - 32);
  });
  return text;
};

const ask = async (line: RunnerLine, request: JobRequest): Promise<Done> =>
  await line.ask(request, "desk", { ms: LIFE });

const open = async (
  line: RunnerLine,
  env: string,
  files: Partial<Files>
): Promise<Done> =>
  await ask(line, {
    env,
    files: { ...OWNER, spare: mark(100), ...files },
    lifeMs: LIFE,
    op: "open",
  });

const pass = async (line: RunnerLine, env: string): Promise<Done> =>
  await ask(line, { env, fresh: true, op: "pass", turn: 1 });

const save = async (
  line: RunnerLine,
  env: string,
  n: number,
  ends = false
): Promise<Done> =>
  await ask(line, {
    ends,
    env,
    mark: mark(n),
    op: "save",
    spare: mark(n + 1),
  });

// The runner is always Linux, and Windows has none of these folders' ways.
describe.skipIf(process.platform === "win32")("kept files", () => {
  let folder: string;
  let store: Store;

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "kept-"));
    store = new Store(folder, 0);
  });
  afterEach(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  const only = (): string => {
    const names = readdirSync(folder);
    expect(names).toHaveLength(1);
    return path.join(folder, names[0] ?? "");
  };
  // Of the package, not of the line that says which one it is.
  const spoil = (): void => {
    const all = readFileSync(only());
    all[all.length - 40] = 255 - (all.at(-40) ?? 0);
    writeFileSync(only(), all);
  };

  describe("on the disk", () => {
    it("come back as they were, and as the copy they are", async () => {
      await expect(store.find(OWNER)).resolves.toBeUndefined();
      const kept = await store.save(OWNER, mark(1), fills("mine"));
      expect(kept).toMatchObject({ id: "copy-1", n: 1, size: 36 });
      await expect(store.find(OWNER)).resolves.toStrictEqual(kept);
      await expect(given(store)).resolves.toBe("mine");
      expect(statSync(only()).mode % 0o1000).toBe(0o600);
    });

    it("are only of who they were kept for", async () => {
      await store.save(OWNER, mark(1), fills("mine"));
      const others = [
        { ...OWNER, agent: "agent-2" },
        { ...OWNER, installation: "there" },
      ];
      await expect(
        Promise.all(others.map(async (one) => await store.find(one)))
      ).resolves.toStrictEqual([undefined, undefined]);
    });

    it("are the ones before until all of the new ones are there", async () => {
      await store.save(OWNER, mark(1), fills("before"));
      let meanwhile: string | undefined;
      await store.save(OWNER, mark(2), async (to) => {
        const size = await fills("after")(to);
        meanwhile = await given(store);
        return size;
      });
      expect(meanwhile).toBe("before");
      await expect(given(store)).resolves.toBe("after");
      expect(readdirSync(folder)).toHaveLength(1);
    });

    it.each([
      [
        "the box stops in the middle",
        async (to: Writable) => {
          to.write("half");
          return await Promise.reject<number>(new BoxError("broken"));
        },
        "broken",
      ],
      ["fewer bytes came than it said", fills("after", 1000), "unkept"],
      [
        // The box only sees that nobody takes the rest.
        "the disk is full",
        async (to: Writable) => {
          const full = Object.assign(new Error("No space"), { code: "ENOSPC" });
          to.destroy(full);
          await finished(to).catch(() => null);
          throw new BoxError("broken");
        },
        "no-room",
      ],
    ])("are still the ones before when %s", async (_why, fill, code) => {
      const kept = await store.save(OWNER, mark(1), fills("before"));
      await expect(store.save(OWNER, mark(2), fill)).rejects.toMatchObject({
        code,
      });
      await expect(store.find(OWNER)).resolves.toStrictEqual(kept);
      await expect(given(store)).resolves.toBe("before");
      expect(readdirSync(folder)).toHaveLength(1);
    });

    it("leave the disk some room, and say when that is what lacks", async () => {
      const full = new Store(folder, Number.MAX_SAFE_INTEGER);
      const fill = vi.fn<Fill>(fills("mine"));
      const none = await failure(full.save(OWNER, mark(1), fill));
      expect(none.code).toBe("no-room");
      expect(fill).not.toHaveBeenCalled();
      // Room for some, and less than the box has.
      const { bavail, bsize } = statfsSync(folder);
      const some = new Store(folder, bavail * bsize - BOX_LIMITS.kept / 2);
      const few = await failure(
        some.save(
          OWNER,
          mark(1),
          async () => await Promise.reject<number>(new BoxError("too-big"))
        )
      );
      expect(few.code).toBe("no-room");
    });

    it("are given to nobody once they aren't what was written", async () => {
      await store.save(OWNER, mark(1), fills("mine, all of it"));
      spoil();
      const give = vi.fn<() => Promise<void>>(async () => {
        await Promise.resolve();
      });
      const one = await failure(store.take(OWNER, give));
      expect(one.code).toBe("spoiled");
      writeFileSync(only(), "nothing it would write");
      const other = await failure(store.find(OWNER));
      expect(other.code).toBe("spoiled");
      expect(give).not.toHaveBeenCalled();
    });

    it("are erased when they are the copy meant, and stay when they aren't", async () => {
      await expect(erased(store, ["copy-1"])).resolves.toStrictEqual({
        erased: false,
        kept: undefined,
      });
      const kept = await store.save(OWNER, mark(2), fills("mine"));
      const other = { ...OWNER, agent: "agent-2" };
      await store.save(other, mark(1), fills("theirs"));
      await expect(erased(store, ["copy-1"])).resolves.toStrictEqual({
        erased: false,
        kept,
      });
      await expect(store.find(OWNER)).resolves.toStrictEqual(kept);
      const both = ["copy-1", "copy-2"];
      await expect(erased(store, both)).resolves.toMatchObject({
        erased: true,
      });
      await expect(store.find(OWNER)).resolves.toBeUndefined();
      await expect(given(store, other)).resolves.toBe("theirs");
    });

    it("are erased when nothing says which copy they are only if that is meant", async () => {
      await store.save(OWNER, mark(1), fills("mine"));
      writeFileSync(only(), "nothing it would write");
      await expect(erased(store, ["copy-1"])).resolves.toStrictEqual({
        erased: false,
      });
      expect(readdirSync(folder)).toHaveLength(1);
      await expect(erased(store, [], true)).resolves.toStrictEqual({
        erased: true,
      });
      expect(readdirSync(folder)).toStrictEqual([]);
    });

    it("outlive a start, whatever their agent is called", async () => {
      const owner = { ...OWNER, agent: "new" };
      const kept = await store.save(owner, mark(1), fills("mine"));
      await expect(store.isReady()).resolves.toBeTruthy();
      await expect(store.find(owner)).resolves.toStrictEqual(kept);
    });

    it("can be kept where there is a folder, which loses what was half written", async () => {
      await store.save(OWNER, mark(1), fills("mine"));
      writeFileSync(path.join(folder, "here.agent-1~new"), "half");
      await expect(store.isReady()).resolves.toBeTruthy();
      expect(readdirSync(folder)).toStrictEqual(["here.agent-1"]);
      const nowhere = new Store(path.join(folder, "none"));
      await expect(nowhere.isReady()).resolves.toBeFalsy();
      const lost = await failure(nowhere.save(OWNER, mark(1), fills("mine")));
      expect(lost.code).toBe("unkept");
    });
  });

  describe("of a desktop", () => {
    let desk: FakeBox;
    let runners: Runners;
    let said: string[];
    let server: Server;
    let url: URL;
    let links: { done: Promise<void>; stop: AbortController }[];

    const start = async (
      own: Store | undefined = store,
      openMs = 4000
    ): Promise<RunnerLine> => {
      const stop = new AbortController();
      const done = serve({
        boxes: [desk, new FakeBox("1")],
        key: KEY,
        say: (line) => {
          said.push(line);
        },
        signal: stop.signal,
        store: own,
        times: { openMs },
        url,
      });
      links.push({ done, stop });
      const line = runners.line("runner");
      await soon(() => {
        expect(line.free("desk")).toBe(1);
      });
      return line;
    };
    // Somebody works on it.
    const used = async (
      line: RunnerLine,
      env: string,
      files: Partial<Files>,
      desktop: string
    ): Promise<void> => {
      await open(line, env, files);
      await pass(line, env);
      desk.desktop = desktop;
    };
    // Nothing is kept until what this returns is called.
    const keepsWait = (): (() => void) => {
      const gate = new EventTarget();
      desk.keepsAfter = once(gate, "go");
      return () => {
        gate.dispatchEvent(new Event("go"));
      };
    };
    const closed = async (): Promise<void> => {
      await soon(() => {
        expect(desk.env).toBeUndefined();
      });
    };

    beforeEach(async () => {
      desk = new FakeBox("1", "desk");
      runners = new Runners();
      said = [];
      links = [];
      const door = {
        runnerOf: async () => await Promise.resolve("runner"),
        runners,
      };
      server = createServer((req, res) => {
        const at = new URL(req.url ?? "/", "http://x");
        answerRunner(door, req, res, at).catch(() => {
          res.writeHead(503).end();
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const at = server.address();
      if (at === null || typeof at === "string") {
        throw new Error("The server has no port");
      }
      url = new URL(`http://127.0.0.1:${at.port}/`);
    });
    afterEach(async () => {
      for (const { stop } of links) {
        stop.abort();
      }
      await Promise.all(
        links.map(async ({ done }) => {
          await done;
        })
      );
      runners.stop();
      server.closeAllConnections();
      server.close();
    });

    it("are kept when the server asks, and are on the next one", async () => {
      const line = await start();
      await used(line, "one", {}, "first");
      // Its box waits for the last copy after the server's time is over.
      expect(desk.lifeMs).toBe(LIFE + BOX_LIMITS.leaveMs);
      const { kept } = await save(line, "one", 1);
      expect(kept).toMatchObject({ id: "copy-1", n: 1 });
      desk.desktop = "second";
      await save(line, "one", 2, true);
      line.close("one");
      await closed();
      // That was the last time, and they aren't asked for again.
      expect(desk.keeps).toStrictEqual([
        { desktop: "first", ends: false },
        { desktop: "second", ends: true },
      ]);
      await open(line, "two", { opens: "copy-2" });
      expect(desk.desktop).toBe("second");
    });

    it("are kept when it ends without the server asking, as the copy it said", async () => {
      const line = await start();
      await used(line, "one", { spare: mark(5) }, "first");
      line.close("one");
      await closed();
      await expect(store.find(OWNER)).resolves.toMatchObject(mark(5));
      await used(line, "two", { opens: "copy-5", spare: mark(6) }, "second");
      await save(line, "two", 6);
      desk.desktop = "third";
      line.close("two");
      await closed();
      await expect(store.find(OWNER)).resolves.toMatchObject(mark(7));
      await expect(given(store)).resolves.toBe("third");
    });

    it("are left as they were by one that nobody had", async () => {
      const line = await start();
      await used(line, "one", {}, "first");
      await save(line, "one", 1, true);
      line.close("one");
      await closed();
      await open(line, "two", { opens: "copy-1" });
      line.close("two");
      await closed();
      await expect(store.find(OWNER)).resolves.toMatchObject(mark(1));
      expect(desk.keeps).toHaveLength(1);
    });

    it("are kept before the link stops, however long that takes", async () => {
      const line = await start();
      await used(line, "one", { spare: mark(5) }, "first");
      const go = keepsWait();
      const [link] = links;
      const stopped = vi.fn<() => void>();
      const over = link?.done.then(stopped);
      link?.stop.abort();
      await pause(200);
      expect(stopped).not.toHaveBeenCalled();
      go();
      await over;
      await expect(given(store)).resolves.toBe("first");
    });

    it("are waited for by the next desktop with them", async () => {
      const line = await start();
      await used(line, "one", { spare: mark(5) }, "first");
      const go = keepsWait();
      line.close("one");
      const next = open(line, "two", { opens: "copy-5" });
      await soon(() => {
        expect(line.holds("two")).toBeTruthy();
      });
      expect(desk.opened).not.toContain("two");
      go();
      await next;
      expect(desk.desktop).toBe("first");
    });

    it("are of one desktop at a time", async () => {
      const line = await start(store, 300);
      await open(line, "one", {});
      const { code } = await failure(open(line, "two", {}));
      expect(code).toBe("taken");
      expect(desk.env).toBe("one");
    });

    it("don't open when the server means another copy, and say which one is there", async () => {
      const line = await start();
      const none = await failure(open(line, "one", { opens: "copy-1" }));
      expect(none).toMatchObject({ code: "another", kept: undefined });
      const kept = await store.save(OWNER, mark(3), fills("first"));
      const opens = ["copy-2", undefined];
      for (const [n, id] of opens.entries()) {
        const files = id === undefined ? {} : { opens: id };
        // oxlint-disable-next-line no-await-in-loop -- there is one desktop
        const other = await failure(open(line, `other-${n}`, files));
        expect(other).toMatchObject({ code: "another", kept });
      }
      // No desktop was opened for that, and the copy is as it was.
      await expect(given(store)).resolves.toBe("first");
      expect(desk.opened.filter((env) => env.startsWith("o"))).toStrictEqual(
        []
      );
    });

    it.each([
      ["no-room", "no-room"],
      ["invalid", "spoiled"],
      ["timeout", "timeout"],
    ] as const)(
      "stay where they are when the box says %s, and the server hears %s",
      async (says, code) => {
        const line = await start();
        const kept = await store.save(OWNER, mark(1), fills("first"));
        desk.unbrought = says;
        const one = await failure(open(line, "one", { opens: "copy-1" }));
        expect(one.code).toBe(code);
        await closed();
        await expect(store.find(OWNER)).resolves.toStrictEqual(kept);
        // Nothing is left of that try.
        desk.unbrought = undefined;
        await open(line, "two", { opens: "copy-1" });
        expect(desk.desktop).toBe("first");
      }
    );

    it("don't open when the disk changed them", async () => {
      const line = await start();
      await store.save(OWNER, mark(1), fills("as they were written"));
      spoil();
      const one = await failure(open(line, "one", { opens: "copy-1" }));
      expect(one.code).toBe("spoiled");
      await closed();
      expect(readdirSync(folder)).toHaveLength(1);
    });

    it.each(["too-big", "timeout", "broken"] as const)(
      "leave the desktop as it is when they can't be kept now: %s",
      async (why) => {
        const line = await start();
        await used(line, "one", {}, "first");
        await save(line, "one", 1);
        desk.unkept = why;
        const one = await failure(save(line, "one", 3));
        expect(one.code).toBe(why);
        expect(line.holds("one")).toBeTruthy();
        await expect(store.find(OWNER)).resolves.toMatchObject(mark(1));
        desk.unkept = undefined;
        desk.desktop = "second";
        line.close("one");
        await closed();
        // As the copy that came with the one that failed.
        await expect(store.find(OWNER)).resolves.toMatchObject(mark(4));
      }
    );

    it.each([
      ["the link, as it closes", false, mark(4)],
      ["the server, which asks again", true, mark(5)],
    ])(
      "are kept for the last time by %s, when the first try failed",
      async (_who, asks, last) => {
        const line = await start();
        await used(line, "one", {}, "first");
        await save(line, "one", 1);
        desk.desktop = "second";
        desk.unkept = "too-big";
        const one = await failure(save(line, "one", 3, true));
        expect(one.code).toBe("too-big");
        desk.unkept = undefined;
        if (asks) {
          await save(line, "one", 5, true);
        }
        line.close("one");
        await closed();
        await expect(store.find(OWNER)).resolves.toMatchObject(last);
        await expect(given(store)).resolves.toBe("second");
        expect(desk.keeps).toHaveLength(2);
      }
    );

    it("tell whoever runs it when the last changes were lost", async () => {
      const line = await start();
      await used(line, "one", {}, "first");
      desk.unkept = "too-big";
      line.close("one");
      await closed();
      expect(said.at(-1)).toBe(
        "desk 1: its last changes weren't kept: too-big"
      );
    });

    it("are kept between two uses, never during one's change", async () => {
      const line = await start();
      await used(line, "one", {}, "first");
      const go = keepsWait();
      const saving = save(line, "one", 1);
      const passing = ask(line, {
        env: "one",
        fresh: false,
        op: "pass",
        turn: 2,
      });
      await pause(200);
      expect(desk.passes).toHaveLength(1);
      go();
      await Promise.all([saving, passing]);
      expect(desk.passes).toHaveLength(2);
    });

    it("are found with no desktop open", async () => {
      const line = await start();
      const finds = async (): Promise<Done> =>
        await line.askStore({ ...OWNER, op: "find" }, LIFE);
      await expect(finds()).resolves.toStrictEqual({ kept: undefined });
      const kept = await store.save(OWNER, mark(3), fills("first"));
      await expect(finds()).resolves.toStrictEqual({ kept });
      writeFileSync(only(), "nothing it would write");
      await expect(failure(finds())).resolves.toMatchObject({
        code: "spoiled",
      });
      expect(line.free("desk")).toBe(1);
      runners.drop("runner");
      await expect(failure(finds())).resolves.toMatchObject({ code: "away" });
    });

    it("are erased once the desktop that had them has kept them", async () => {
      const line = await start();
      await used(line, "one", { spare: mark(5) }, "first");
      const go = keepsWait();
      line.close("one");
      const erases = line.askStore(
        { ...OWNER, ids: ["copy-5"], op: "erase", spoiled: false },
        LIFE
      );
      await pause(200);
      go();
      await expect(erases).resolves.toMatchObject({ erased: true });
      await expect(store.find(OWNER)).resolves.toBeUndefined();
      // And they are free for the next one.
      await open(line, "two", {});
      expect(desk.desktop).toBe("");
    });

    it("aren't erased under a desktop that is open", async () => {
      const line = await start(store, 300);
      await used(line, "one", {}, "first");
      await save(line, "one", 1);
      const one = await failure(
        line.askStore(
          { ...OWNER, ids: ["copy-1"], op: "erase", spoiled: false },
          LIFE
        )
      );
      expect(one.code).toBe("taken");
      expect(line.holds("one")).toBeTruthy();
      await expect(given(store)).resolves.toBe("first");
    });

    it("are nothing to a box that was opened without any", async () => {
      const line = await start();
      await store.save(OWNER, mark(1), fills("first"));
      await ask(line, { env: "one", lifeMs: LIFE, op: "open" });
      await pass(line, "one");
      const code = { env: "two", lifeMs: LIFE, op: "open" } as const;
      await line.ask(code, "code", { ms: LIFE });
      desk.desktop = "second";
      // Asked for all the same, it goes on.
      const one = await failure(save(line, "one", 2));
      expect(one.code).toBe("invalid");
      expect(line.holds("one")).toBeTruthy();
      line.close("one");
      await closed();
      await expect(given(store)).resolves.toBe("first");
      expect(desk.keeps).toStrictEqual([]);
    });

    it("are never of a box for code", async () => {
      const line = await start();
      const files = { ...OWNER, spare: mark(1) };
      const code = { env: "one", lifeMs: LIFE, op: "open" } as const;
      const one = line.ask({ ...code, files }, "code", { ms: LIFE });
      await expect(failure(one)).resolves.toMatchObject({ code: "invalid" });
      await open(line, "two", {});
      expect(desk.env).toBe("two");
    });

    it("are asked for only of a runner that says it keeps them", async () => {
      const line = await start();
      expect(line.boxes).toStrictEqual([
        { keeps: true, kind: "desk", name: "1", standing: "closed" },
        { kind: "code", name: "1", standing: "closed" },
      ]);
    });

    it("are refused, and never left out, where there is nowhere to keep them", async () => {
      const line = await start(new Store(path.join(folder, "none")));
      expect(line.boxes.some(({ keeps }) => keeps)).toBeFalsy();
      const one = await failure(open(line, "one", {}));
      expect(one.code).toBe("unkept");
      expect(desk.opened).not.toContain("one");
    });
  });
});

const read = (job: object) => nextOf({ hold: [], jobs: [job] })?.jobs;

describe("what is asked of kept files", () => {
  const files = { ...OWNER, spare: mark(1) };
  const opening = {
    env: "one",
    id: "job",
    kind: "desk",
    lifeMs: 1,
    op: "open",
  };
  const saving = {
    ends: true,
    env: "one",
    id: "job",
    kind: "desk",
    mark: mark(1),
    op: "save",
    spare: mark(2),
  };
  const finding = { ...OWNER, id: "job", kind: "desk", op: "find" };
  const erasing = { ...finding, ids: ["copy-1"], op: "erase", spoiled: true };

  it("is read as it was said", () => {
    const jobs = [opening, { ...opening, files }, saving, finding, erasing];
    expect(jobs.flatMap((job) => read(job))).toStrictEqual(jobs);
  });

  it.each([
    { ...opening, files: {} },
    { ...opening, files: { ...files, agent: "../agent" } },
    { ...opening, files: { ...files, installation: "a.b" } },
    { ...opening, files: { ...files, opens: 1 } },
    { ...opening, files: { ...files, spare: { id: "copy", n: 0 } } },
    { ...opening, files, kind: "code" },
    { ...opening, lifeMs: BOX_LIMITS.deskMs + 1 },
    { ...saving, kind: "code" },
    { ...saving, spare: mark(1, "other") },
    { ...saving, mark: undefined },
    { ...finding, kind: "code" },
    { ...finding, agent: "../agent" },
    { ...erasing, ids: "copy-1" },
    { ...erasing, ids: [1] },
    { ...erasing, spoiled: undefined },
  ])("is left out when it is anything else: %j", (job) => {
    expect(read(job)).toStrictEqual([]);
  });

  it("needs a folder that fits in what is kept", () => {
    const room = BOX_LIMITS.files;
    expect(openDoors({ ...CLOSED_DESK, room }, "desk")).toStrictEqual([]);
    const doors = ["a folder too large to be kept"];
    expect(
      openDoors({ ...CLOSED_DESK, room: room + 4096 }, "desk")
    ).toStrictEqual(doors);
    expect(
      openDoors({ ...CLOSED_DESK, room: undefined }, "desk")
    ).toStrictEqual(doors);
  });
});

const SAID = { at: 1, id: "copy-1", n: Number.MAX_SAFE_INTEGER, size: 1 };
// The only link of a runner, which says what a test has it say.
const asked = async (
  work: (line: RunnerLine) => Promise<Done>,
  answer: object
): Promise<Done> => {
  const line = new RunnerLine(() => {
    // Nobody asks what changed.
  });
  const { signal } = new AbortController();
  const question = { boxes: [], hold: [] };
  await line.next("link", question, signal);
  const done = work(line);
  const next = await line.next("link", question, signal);
  line.answered(next?.jobs.at(-1)?.id ?? "", answer);
  return await done;
};

const saves = async (n: number): Promise<Done> =>
  await asked(
    async (line) => {
      const env = "one";
      const lifeMs = LIFE;
      const opens = line.ask({ env, lifeMs, op: "open" }, "desk", {
        ms: LIFE,
      });
      opens.catch(() => null);
      return await line.ask(
        { ends: false, env, mark: mark(1), op: "save", spare: mark(2) },
        "desk",
        { ms: LIFE }
      );
    },
    { kept: { ...SAID, n } }
  );

describe("what a runner says of a copy", () => {
  it("leaves numbers for the ones after it", async () => {
    const { kept } = await asked(
      async (line) => await line.askStore({ ...OWNER, op: "find" }, LIFE),
      { kept: SAID }
    );
    expect(kept?.id).toBe("copy-1");
    expect(kept?.n).toBeLessThan(SAID.n - 2 ** 51);
  });

  it("is of the mark it was given, number and all", async () => {
    await expect(saves(1)).resolves.toMatchObject({ kept: { n: 1 } });
    const wrong = await failure(saves(7));
    expect(wrong.code).toBe("broken");
  });
});
