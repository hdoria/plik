// `npm run installations -- --alert` (ops/alerts.ts): one email when something
// goes wrong and one when it is over, against an SMTP server on this machine.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { alert, alertTest } from "../ops/alerts";
import { hostStatus, UnmeasuredError } from "../ops/installations";
import type { HostStatus } from "../ops/installations";
import { rootFlag } from "../ops/new-client";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";

// What the disk answers to what would change the folder of the alerts, and to
// which of it. The folder in memory takes all, unless a test says otherwise.
const storage = vi.hoisted(() => ({
  code: "",
  refuses: (what: string): boolean => what !== "write in memory",
}));
const change = vi.hoisted(() => (what: string): void => {
  if (storage.code !== "" && storage.refuses(what)) {
    throw Object.assign(new Error(storage.code), { code: storage.code });
  }
});
vi.mock(import("../ops/installation"), async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    dropHalf: (file) => {
      change("drop half");
      real.dropHalf(file);
    },
    privateDir: (folder) => {
      change("close");
      real.privateDir(folder);
    },
    takeTurn: (folder) => {
      change("take turn");
      const done = real.takeTurn(folder);
      return () => {
        change("end turn");
        done();
      };
    },
    writeFile: (file, ...rest) => {
      change(file.endsWith("_alerts/state.json") ? "write" : "write in memory");
      real.writeFile(file, ...rest);
    },
  };
});

const START = Date.UTC(2026, 11, 24, 12);
const MINUTE = 60_000;
const PASSWORD = "not a real one";

type Problems = Record<string, string>;
interface Host {
  own?: Problems;
  unchecked?: Record<string, string[]>;
  [slug: string]: Problems | Record<string, string[]> | undefined;
}

let root = "";
// The folder in memory that systemd gives, when it does.
let memory = "";
let smtp: FakeSmtp;
let now = START;
let said: string[] = [];

const folder = (): string => path.join(root, "_alerts");
const settings = (): string => path.join(folder(), "email.env");
const state = (): string => path.join(folder(), "state.json");
const keptIn = (file = state()): unknown =>
  JSON.parse(readFileSync(file, "utf-8"));
const modeOf = (file: string): string =>
  statSync(file).mode.toString(8).slice(-3);
const lines = (): string[] => [
  "POPOS_ALERTS_TO=ops@example.com",
  "TUCANO_SMTP_HOST=127.0.0.1",
  `TUCANO_SMTP_PORT=${smtp.port}`,
  "TUCANO_SMTP_SECURITY=none",
  "TUCANO_SMTP_FROM=popos@example.com",
  "TUCANO_SMTP_USER=popos",
  `TUCANO_SMTP_PASSWORD='${PASSWORD}'`,
];
const configure = (...text: string[]): void => {
  writeFileSync(settings(), `${text.join("\n")}\n`);
};

// What the command measured: by installation, each problem by its kind.
const hostOf = ({
  own = {},
  unchecked = {},
  ...installations
}: Host): HostStatus => ({
  checkedAt: now,
  disk: null,
  installations: Object.entries(installations).map(([slug, problems = {}]) => ({
    backupAt: null,
    database: "healthy",
    databaseBytes: null,
    image: null,
    kinds: Object.keys(problems),
    problems: Object.values(problems).map(String),
    replies: null,
    server: "healthy",
    slug,
    unchecked: unchecked[slug] ?? [],
    url: null,
  })),
  kinds: Object.keys(own),
  problems: Object.values(own),
  unchecked: unchecked.own ?? [],
});

const alertOf = async (
  look: () => Promise<HostStatus>,
  more: Partial<Parameters<typeof alert>[2]> = {}
): Promise<boolean> =>
  await alert(root, look, {
    now: () => now,
    say: (line) => {
      said.push(line);
    },
    signal: new AbortController().signal,
    ...more,
  });
const run = async (
  host: Host,
  after = 5 * MINUTE,
  more: Parameters<typeof alertOf>[1] = {}
): Promise<boolean> => {
  now += after;
  return await alertOf(async () => await Promise.resolve(hostOf(host)), more);
};
// Enough runs to know how often they come.
const settle = async (
  gaps = [5, 5, 5, 5],
  more: Parameters<typeof run>[2] = {}
): Promise<void> => {
  for (const minutes of gaps) {
    // One run after the other, as the timer does.
    // eslint-disable-next-line no-await-in-loop
    await run(WELL, minutes * MINUTE, more);
  }
};
// As by the service, which has a folder in memory.
const serve = async (host: Host, after = 5 * MINUTE): Promise<boolean> =>
  await run(host, after, { runtime: memory });
const fail = async (
  thrown: Error,
  more: Parameters<typeof alertOf>[1] = {}
): Promise<boolean> => {
  now += 5 * MINUTE;
  return await alertOf(async () => await Promise.reject(thrown), more);
};
// The emails since the last time this was asked.
const mails = (): FakeSmtp["mails"] => smtp.mails.splice(0);
const subjects = (): string[] => mails().map(({ subject }) => subject);

const DOWN = { acme: { server: "server: missing" }, globex: {} };
const WELL = { acme: {}, globex: {} };
const BOTH = { ...DOWN, globex: { server: "server: missing" } };

// A run that is killed once it kept what it is going to tell.
const kill = async (host: Host): Promise<void> => {
  const stop = new AbortController();
  storage.code = "ENOSPC";
  storage.refuses = (what) => {
    if (what === "write") {
      stop.abort(new Error("Killed"));
    }
    return false;
  };
  await expect(run(host, 5 * MINUTE, { signal: stop.signal })).rejects.toThrow(
    "Killed"
  );
  storage.code = "";
};

// The commands are for Linux and macOS.
describe.skipIf(process.platform === "win32")("the alerts of a host", () => {
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "alerts-")));
    memory = realpathSync(mkdtempSync(path.join(tmpdir(), "alerts-run-")));
    smtp = await fakeSmtp();
    now = START;
    said = [];
    storage.code = "";
    storage.refuses = (what) => what !== "write in memory";
    mkdirSync(folder(), { mode: 0o755 });
    configure(...lines());
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await smtp.close();
    rmSync(root, { force: true, recursive: true });
    rmSync(memory, { force: true, recursive: true });
  });

  it("tells a problem once, however its numbers change, and once when it is over", async () => {
    for (const minutes of [12, 17, 22, 27]) {
      const replies = `replies: one has waited ${minutes} minutes for its agent`;
      // One run after the other, as the timer does.
      // eslint-disable-next-line no-await-in-loop
      await expect(
        run({ acme: { replies }, globex: {} })
      ).resolves.toBeTruthy();
    }
    expect(mails()).toStrictEqual([
      {
        from: "popos@example.com",
        subject: "PopOS: problem: acme (replies)",
        text: [
          "PROBLEM",
          "- acme: replies: one has waited 17 minutes for its agent (since 2026-12-24 12:05 UTC)",
          "",
          "This host has: acme, globex",
          `Seen at 2026-12-24 12:10 UTC. To see how it is now: npm run installations --${rootFlag(root)}`,
          "",
        ].join("\n"),
        to: "ops@example.com",
      },
    ]);
    await run(WELL);
    expect(mails()).toStrictEqual([]);
    await run(WELL);
    await run(WELL);
    const [over, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(over?.subject).toBe("PopOS: over: acme (replies)");
    expect(over?.text).toContain(
      "OVER\n- acme: replies: one has waited 27 minutes for its agent (2026-12-24 12:05 UTC to 2026-12-24 12:25 UTC)\n"
    );
    expect(said).toStrictEqual([
      "Told ops@example.com: PopOS: problem: acme (replies)",
      "Told ops@example.com: PopOS: over: acme (replies)",
    ]);
  });

  it("tells nobody of a stumble, nor of what two runs in a row see at once", async () => {
    await run(DOWN);
    await run(WELL);
    await run(WELL);
    await run(DOWN);
    await run(DOWN, 10_000);
    await run(WELL);
    await run(WELL);
    expect(mails()).toStrictEqual([]);
    expect(keptIn()).toStrictEqual({
      at: now,
      entries: [],
      format: 1,
      gaps: [5, 5, 5, 1 / 6, 5, 5].map((minutes) => minutes * MINUTE),
      slugs: ["acme", "globex"],
    });
  });

  it("one good run doesn't end a problem, and one that comes back is told again", async () => {
    await run(DOWN);
    await run(DOWN);
    await run(WELL);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    await run(WELL);
    await run(WELL);
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual([
      "PopOS: over: acme (server)",
      "PopOS: problem: acme (server)",
    ]);
  });

  it("one that comes and goes is told, since it was there twice", async () => {
    await run(DOWN);
    await run(WELL);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it("what a run finds goes in one email, with what is over and what is not", async () => {
    const disk = { disk: "disk: 3.9 GB free of 80.0 GB (4%)" };
    const site = "site: https://chat.acme.com: it answered 502";
    await run({ acme: {}, globex: {}, own: disk });
    await run({ acme: {}, globex: {}, own: disk });
    await run({ ...DOWN, own: disk });
    await run({ ...DOWN, own: disk });
    mails();
    // Of the same installation, another kind is another problem.
    const later = { acme: { site }, globex: { backup: "backup: never made" } };
    await run({ ...later, own: disk });
    await run({ ...later, own: disk });
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe(
      "PopOS: problem: acme (site), globex (backup); over: acme (server)"
    );
    expect(mail?.text).toBe(
      [
        "PROBLEM",
        `- acme: ${site} (since 2026-12-24 12:25 UTC)`,
        "- globex: backup: never made (since 2026-12-24 12:25 UTC)",
        "",
        "OVER",
        "- acme: server: missing (2026-12-24 12:15 UTC to 2026-12-24 12:25 UTC)",
        "",
        "NOT OVER YET",
        "- this host: disk: 3.9 GB free of 80.0 GB (4%) (since 2026-12-24 12:05 UTC)",
        "",
        "This host has: acme, globex",
        `Seen at 2026-12-24 12:30 UTC. To see how it is now: npm run installations --${rootFlag(root)}`,
        "",
      ].join("\n")
    );
  });

  it("a subject with too much to name says how many", async () => {
    const all = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        `company-number-${i}`,
        { server: "server: missing" },
      ])
    );
    await run(all);
    await run(all);
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: problem: 9");
    expect(mail?.text).toContain("- company-number-8: server: missing");
  });

  it("what can't be looked at is not over", async () => {
    const waiting = { acme: { replies: "replies: one has waited" } };
    await run(waiting);
    await run(waiting);
    mails();
    const down = {
      acme: { database: "database: missing" },
      unchecked: { acme: ["replies"] },
    };
    await run(down);
    await run(down);
    await run(down);
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe("PopOS: problem: acme (database)");
    expect(mail?.text).toContain("NOT OVER YET\n- acme: replies: ");
    await run({ acme: {} });
    await run({ acme: {} });
    expect(subjects()).toStrictEqual(["PopOS: over: acme (replies, database)"]);
  });

  it("only a run that looked says that something is over", async () => {
    await run(DOWN);
    await run(DOWN);
    mails();
    await run(WELL);
    const error = new UnmeasuredError(
      "docker",
      ["acme", "globex"],
      "Docker is away"
    );
    await fail(error);
    expect(mails()).toStrictEqual([]);
    await fail(error);
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: problem: this host (docker)");
    expect(mail?.text).toContain("NOT OVER YET\n- acme: server: missing");
    await run(WELL);
    const [over] = mails();
    expect(over?.subject).toBe("PopOS: over: acme (server)");
    // Since the run that first found it well.
    expect(over?.text).toContain("to 2026-12-24 12:15 UTC)");
  });

  it("tells once that an installation is gone, although nothing was wrong with it", async () => {
    await run(WELL);
    await run({ globex: {} });
    expect(mails()).toStrictEqual([]);
    await run({ globex: {} });
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: gone: acme");
    expect(mail?.text).toBe(
      [
        "GONE",
        `- acme: folder: missing from ${root} (since 2026-12-24 12:10 UTC)`,
        "",
        'If this was on purpose, there is nothing else to do, and no other email comes about it. If not, docs/backup.md, "Restore", says how to bring an installation back.',
        "",
        "This host has: globex",
        `Seen at 2026-12-24 12:15 UTC. To see how it is now: npm run installations --${rootFlag(root)}`,
        "",
      ].join("\n")
    );
    await run({ globex: {} });
    await run({ globex: {} });
    await run({ globex: {} });
    expect(mails()).toStrictEqual([]);
    expect(keptIn()).toMatchObject({ entries: [], slugs: ["globex"] });
  });

  it("an installation that is gone takes its problems along, and the email says so", async () => {
    const other = { globex: { backup: "backup: never made" } };
    await run({ ...DOWN, ...other });
    await run({ ...DOWN, ...other });
    mails();
    // Found well once, and then gone: that isn't an end to tell apart.
    await run({ acme: {}, ...other });
    await run(other);
    expect(mails()).toStrictEqual([]);
    await run(other);
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe("PopOS: gone: acme");
    expect(mail?.text).toContain(
      "12:20 UTC, and with it ends what was told of it: server)\n"
    );
    expect(mail?.text).not.toContain("acme: server");
    expect(mail?.text).toContain("NOT OVER YET\n- globex: backup: never made");
    await run(other);
    await run(other);
    expect(mails()).toStrictEqual([]);
  });

  it("names every installation that is gone when none is left", async () => {
    await run(DOWN);
    await run(DOWN);
    mails();
    const error = new UnmeasuredError("empty", [], "There is no installation");
    await fail(error);
    await fail(error);
    await fail(error);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: this host (empty); gone: acme, globex",
    ]);
  });

  it("a subject with too many that are gone says how many", async () => {
    const all = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`company-number-${i}`, {}])
    );
    await run({ ...all, globex: {} });
    await run({ globex: {} });
    await run({ globex: {} });
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe("PopOS: gone: 9");
    expect(mail?.text).toContain("- company-number-8: folder: missing from ");
  });

  it("one that is away for a moment is not gone, and one that comes back can be gone again", async () => {
    await run(WELL);
    await run({ globex: {} });
    await run(WELL);
    await run(WELL);
    expect(mails()).toStrictEqual([]);
    await run({ globex: {} });
    await run({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: gone: acme"]);
    await run(WELL);
    await run(WELL);
    await run(WELL);
    expect(mails()).toStrictEqual([]);
    await run({ globex: {} });
    await run({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: gone: acme"]);
  });

  it("nobody is gone for a run that couldn't look, and Docker isn't needed to know", async () => {
    await run(WELL);
    await fail(new Error("no such thing"));
    await fail(new Error("no such thing"));
    await fail(new Error("no such thing"));
    expect(subjects()).toStrictEqual(["PopOS: problem: this host (check)"]);
    const error = new UnmeasuredError("docker", ["globex"], "Docker is away");
    await fail(error);
    await fail(error);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: this host (docker); gone: acme",
    ]);
  });

  it("a run that couldn't look doesn't start over who is gone", async () => {
    await run(WELL);
    await run({ globex: {} });
    const error = new Error("no such thing");
    await fail(error);
    await fail(error);
    await fail(error);
    mails();
    await run({ globex: {} });
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: gone: acme");
    expect(mail?.text).toContain("(since 2026-12-24 12:10 UTC)");
  });

  it("an email about one that is gone, when it doesn't go, is sent by the next run", async () => {
    await run(WELL);
    await run({ globex: {} });
    smtp.refuse("451 later");
    await expect(run({ globex: {} })).resolves.toBeFalsy();
    smtp.refuse(undefined);
    await run({ globex: {} });
    await run({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: gone: acme"]);
  });

  it("one that is gone is told once, also by a run that couldn't look", async () => {
    await run(WELL);
    await run({ globex: {} });
    smtp.refuse("451 later");
    await expect(run({ globex: {} })).resolves.toBeFalsy();
    smtp.refuse(undefined);
    await fail(new Error("the root can't be read"));
    await run({ globex: {} });
    await run({ globex: {} });
    await run({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: gone: acme"]);
  });

  it("goes on from what the first version of the alerts kept", async () => {
    const entry = {
      at: START - 60 * MINUTE,
      kind: "server",
      slug: "acme",
      stage: "told",
      text: "server: missing",
      wellAt: null,
    };
    writeFileSync(state(), JSON.stringify({ entries: [entry], format: 1 }));
    await run(DOWN);
    await run(DOWN);
    expect(mails()).toStrictEqual([]);
    expect(said).toStrictEqual([]);
    await run({ acme: DOWN.acme });
    await run({ acme: DOWN.acme });
    expect(subjects()).toStrictEqual(["PopOS: gone: globex"]);
  });

  it("a Docker that doesn't answer is told, and ends nothing else", async () => {
    await run(DOWN);
    await run(DOWN);
    mails();
    const error = new UnmeasuredError(
      "docker",
      ["acme", "globex"],
      "docker ps failed:\nCannot connect"
    );
    await expect(fail(error)).resolves.toBeTruthy();
    await fail(error);
    await fail(error);
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe("PopOS: problem: this host (docker)");
    expect(mail?.text).toContain(
      "- this host: docker ps failed: Cannot connect (since"
    );
    expect(mail?.text).toContain("NOT OVER YET\n- acme: server: missing");
    expect(mail?.text).toContain("This host has: acme, globex\n");
    expect(said).toContain(error.message);
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: over: this host (docker)"]);
    // Whatever nobody expected is told too.
    await fail(new Error("no such thing"));
    await fail(new Error("no such thing"));
    expect(subjects()).toStrictEqual(["PopOS: problem: this host (check)"]);
  });

  it("a root without installations is told", async () => {
    const look = async (): Promise<HostStatus> =>
      await hostStatus(
        root,
        { maxHours: 24, minFree: 10 },
        {
          docker: () => async () => await Promise.resolve(""),
          now: () => now,
          signal: new AbortController().signal,
          site: async () => await Promise.resolve("nobody asks"),
        }
      );
    await alertOf(look);
    now += 5 * MINUTE;
    await alertOf(look);
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: problem: this host (empty)");
    expect(mail?.text).toContain(`There is no installation in ${root}`);
  });

  it("an email that didn't go is sent by the next run, and the reason has no password", async () => {
    await run(DOWN);
    smtp.refuse(`535 5.7.8 not with ${PASSWORD}`);
    await expect(run(DOWN)).resolves.toBeFalsy();
    expect(said).toStrictEqual([
      `The email did not go, so a later run sends it again. 127.0.0.1:${smtp.port}, signing in: it answered 535 5.7.8`,
    ]);
    smtp.refuse(undefined);
    await expect(run(DOWN)).resolves.toBeTruthy();
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    expect(said.join("\n")).not.toContain(PASSWORD);
    // Its end, refused once, isn't lost either.
    await run(WELL);
    smtp.refuse("451 later");
    await expect(run(WELL)).resolves.toBeFalsy();
    smtp.refuse(undefined);
    await run(WELL);
    await run(WELL);
    expect(subjects()).toStrictEqual(["PopOS: over: acme (server)"]);
  });

  it("one that ended before any email went is told all the same", async () => {
    await run(DOWN);
    smtp.refuse("451 later");
    await run(DOWN);
    await run(WELL);
    smtp.refuse(undefined);
    await run(WELL);
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe("PopOS: over: acme (server)");
    expect(mail?.text).toContain("12:05 UTC to 2026-12-24 12:15 UTC)");
  });

  it("an email whose answer was lost may come twice, and is never lost", async () => {
    await run(DOWN);
    smtp.hangUp(true);
    await expect(run(DOWN)).resolves.toBeFalsy();
    expect(said.join("\n")).toContain("The email may not have gone, so");
    smtp.hangUp(false);
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: acme (server)",
      "PopOS: problem: acme (server)",
    ]);
  });

  it("an email that a mail server refuses run after run goes as soon as it takes it", async () => {
    await settle();
    await run(DOWN);
    smtp.refuse("451 later");
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(run(DOWN)).resolves.toBeFalsy();
      expect(said.at(-1)).toContain("The email did not go, so");
    }
    smtp.refuse(undefined);
    await expect(run(DOWN)).resolves.toBeTruthy();
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it("a mail server that never says that it took an email isn't given it at every run", async () => {
    await settle();
    await run(DOWN);
    smtp.hangUp(true);
    const minutes: number[] = [];
    for (let i = 0; i < 14; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(run(DOWN)).resolves.toBeFalsy();
      minutes.push(...mails().map(() => i * 5));
    }
    expect(minutes).toStrictEqual([0, 5, 65]);
    smtp.hangUp(false);
    for (let i = 0; i < 24; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(DOWN);
    }
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it.each([
    ["falls", BOTH, "problem: acme (server), globex (server)"],
    ["is gone", { acme: DOWN.acme }, "problem: acme (server); gone: globex"],
  ])(
    "an installation that %s after the answers of three runs were lost is told within 10 minutes",
    async (_what, host, subject) => {
      await run(DOWN);
      smtp.hangUp(true);
      await run(DOWN);
      await run(DOWN);
      await run(DOWN);
      expect(mails()).toHaveLength(3);
      smtp.hangUp(false);
      await expect(run(host)).resolves.toBeFalsy();
      expect(mails()).toStrictEqual([]);
      await expect(run(host)).resolves.toBeTruthy();
      expect(subjects()).toStrictEqual([`PopOS: ${subject}`]);
      for (let i = 0; i < 14; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await expect(run(host)).resolves.toBeTruthy();
      }
      expect(mails()).toStrictEqual([]);
    }
  );

  // What each run finds, in order and over again.
  it.each<[string, Host[], number[]]>([
    [
      "a new problem once, also when it comes and goes",
      [DOWN, DOWN, DOWN, BOTH, BOTH, BOTH],
      [0, 5, 20, 65, 130],
    ],
    ["nothing of what only stumbles", [DOWN, BOTH, DOWN], [0, 5, 65, 130]],
    [
      "the only problem as often, when it comes and goes",
      [DOWN, WELL],
      [0, 130],
    ],
    [
      "the same of one that is away longer",
      [DOWN, DOWN, WELL, WELL],
      [0, 5, 65],
    ],
  ])(
    "a mail server that never answers is given about one email an hour, and %s",
    async (_what, hosts, expected) => {
      await settle();
      await run(DOWN);
      smtp.hangUp(true);
      const minutes: number[] = [];
      for (let i = 0; i < 28; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await run(hosts[i % hosts.length] ?? WELL);
        minutes.push(...mails().map(() => i * 5));
      }
      expect(minutes).toStrictEqual(expected);
    }
  );

  it("a problem that comes back after the answer to its end was lost is told again", async () => {
    await settle();
    await run(DOWN);
    await run(DOWN);
    await run(WELL);
    smtp.hangUp(true);
    await run(WELL);
    smtp.hangUp(false);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: acme (server)",
      "PopOS: over: acme (server)",
    ]);
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    await run(WELL);
    await run(WELL);
    expect(subjects()).toStrictEqual(["PopOS: over: acme (server)"]);
  });

  it("an email that was going when the run was killed doesn't wait when its problem comes back", async () => {
    await settle();
    await run(DOWN);
    await kill(DOWN);
    await run(WELL);
    expect(mails()).toStrictEqual([]);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it.each([
    ["one run was killed", 1, [5, 65]],
    // Any of them may have sent it.
    ["two runs were killed one after the other", 2, [60]],
  ])(
    "a new problem that was going when %s doesn't go at every run, nor wait after the first",
    async (_what, killed, expected) => {
      await settle();
      await run(DOWN);
      smtp.hangUp(true);
      await run(DOWN);
      await run(DOWN);
      await run(BOTH);
      mails();
      for (let i = 0; i < killed; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await kill(BOTH);
      }
      const minutes: number[] = [];
      for (let after = 5; after <= 70; after += 5) {
        // eslint-disable-next-line no-await-in-loop
        await expect(run(BOTH)).resolves.toBeFalsy();
        minutes.push(...mails().map(() => after));
      }
      expect(minutes).toStrictEqual(expected);
    }
  );

  it("a problem that the disk kept as new, before it took nothing more, doesn't go at every run", async () => {
    await settle();
    await run(DOWN);
    storage.code = "ENOSPC";
    const minutes: number[] = [];
    for (let after = 5; after <= 70; after += 5) {
      // eslint-disable-next-line no-await-in-loop
      await expect(run(DOWN)).resolves.toBeFalsy();
      minutes.push(...mails().map(() => after));
    }
    expect(minutes).toStrictEqual([5, 65]);
  });

  it.each([
    [5, "the disk", "acme (server)"],
    [12, "the disk", "acme (server)"],
    [20, "the disk", "acme (server)"],
    // By then the disk that keeps nothing is told too.
    [12, "memory", "acme (server), this host (alerts)"],
    [20, "memory", "acme (server), this host (alerts)"],
  ])(
    "an email that was going when the run was killed goes with the first run, %d minutes later, from %s",
    async (after, where, problems) => {
      const more = where === "memory" ? { runtime: memory } : {};
      await settle();
      await run(DOWN);
      const stop = new AbortController();
      storage.code = "ENOSPC";
      storage.refuses = (what) => {
        if (what === "write") {
          stop.abort(new Error("Killed"));
        }
        return where === "memory" && what === "write";
      };
      await expect(
        run(DOWN, 5 * MINUTE, { ...more, signal: stop.signal })
      ).rejects.toThrow("Killed");
      storage.refuses = (what) => where === "memory" && what === "write";
      await run(DOWN, after * MINUTE, more);
      expect(subjects()).toStrictEqual([`PopOS: problem: ${problems}`]);
      await run(DOWN, 5 * MINUTE, more);
      expect(mails()).toStrictEqual([]);
    }
  );

  it("an email that was going when the run was killed doesn't go at every run once nothing can be kept", async () => {
    await settle();
    await run(DOWN);
    const stop = new AbortController();
    storage.code = "ENOSPC";
    storage.refuses = (what) => {
      if (what === "write") {
        stop.abort(new Error("Killed"));
      }
      return false;
    };
    await expect(
      run(DOWN, 5 * MINUTE, { signal: stop.signal })
    ).rejects.toThrow("Killed");
    storage.refuses = () => true;
    const minutes: number[] = [];
    for (let after = 5; after <= 70; after += 5) {
      // eslint-disable-next-line no-await-in-loop
      await expect(run(DOWN)).resolves.toBeFalsy();
      minutes.push(...mails().map(() => after));
    }
    expect(minutes).toStrictEqual([5, 65]);
  });

  it("a run that is stopped forgets nothing and leaves the turn to the next", async () => {
    await run(DOWN);
    now += 5 * MINUTE;
    const stop = new AbortController();
    const stopped = alertOf(
      async () => {
        stop.abort(new Error("Interrupted"));
        return await Promise.resolve(hostOf(DOWN));
      },
      { signal: stop.signal }
    );
    await expect(stopped).rejects.toThrow("Interrupted");
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it("two runs at once send one email", async () => {
    await run(DOWN);
    now += 5 * MINUTE;
    const look = async (): Promise<HostStatus> =>
      await Promise.resolve(hostOf(DOWN));
    const both = await Promise.allSettled([alertOf(look), alertOf(look)]);
    expect(both.map(({ status }) => status)).toStrictEqual([
      "fulfilled",
      "rejected",
    ]);
    await expect(alertOf(look)).resolves.toBeTruthy();
    expect(mails()).toHaveLength(1);
    expect(readdirSync(folder()).toSorted()).toStrictEqual([
      "email.env",
      "state.json",
    ]);
  });

  it.each([
    ["cut", '{"entries": ['],
    ["of another version", '{"entries": [], "format": 2}'],
    ["not one of ours", '{"entries": [{"at": "now"}], "format": 1}'],
    ["with no names", '{"entries": [], "format": 1, "slugs": [1]}'],
    ["kept at no time", '{"at": "now", "entries": [], "format": 1}'],
    ["told at no time", '{"entries": [], "format": 1, "telling": -1}'],
    ["with a time that is none", '{"entries": [{"at": -9e15}], "format": 1}'],
  ])(
    "when what was told is %s, it says so and tells what is still wrong",
    async (_what, text) => {
      await run(DOWN);
      await run(DOWN);
      mails();
      writeFileSync(state(), text);
      await expect(run(DOWN)).resolves.toBeTruthy();
      expect(said.at(-1)).toBe(
        `${state()} can't be read, so what is still wrong is told again`
      );
      await run(DOWN);
      await run(DOWN);
      expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    }
  );

  it("a clock that was ahead holds nothing back", async () => {
    await run(DOWN, 400 * 24 * 60 * MINUTE);
    now = START;
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it.each(["EDQUOT", "ENOSPC", "EROFS"])(
    "a disk that takes nothing more (%s), with half a file left on it, silences nobody",
    async (code) => {
      await run(WELL);
      const half = path.join(folder(), ".state.json.0123456789ab");
      writeFileSync(half, "{");
      storage.code = code;
      await expect(run(DOWN)).resolves.toBeFalsy();
      expect(subjects()).toStrictEqual([
        "PopOS: problem: acme (server), this host (alerts)",
      ]);
      // Without the turn, it can be what another run is writing now.
      storage.refuses = (what) => what !== "drop half";
      await run(DOWN);
      expect(existsSync(half)).toBeTruthy();
    }
  );

  it.each(["drop half", "end turn"])(
    "a disk that stops taking anything during a run (%s) doesn't hide how it ended",
    async (from) => {
      storage.refuses = (what) => what === from;
      storage.code = "EROFS";
      await expect(run(DOWN)).resolves.toBeTruthy();
    }
  );

  it("any other trouble with its folder is an error", async () => {
    storage.code = "EACCES";
    await expect(run(DOWN)).rejects.toThrow("EACCES");
    expect(mails()).toStrictEqual([]);
  });

  it("what the disk doesn't keep is kept in memory, and told once", async () => {
    await serve(DOWN);
    storage.code = "ENOSPC";
    await expect(serve(DOWN)).resolves.toBeTruthy();
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    await expect(serve(DOWN)).resolves.toBeTruthy();
    const [full, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(full?.subject).toBe("PopOS: problem: this host (alerts)");
    expect(full?.text).toContain(
      "- this host: alerts: what was told is kept only in memory, until this host restarts: ENOSPC (since 2026-12-24 12:10 UTC)\n"
    );
    await serve(DOWN);
    await serve(DOWN);
    await serve({ globex: {} });
    await serve({ globex: {} });
    await serve({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: gone: acme"]);
    const [spare = "", ...others] = readdirSync(memory);
    expect(others).toStrictEqual([]);
    expect(modeOf(path.join(memory, spare))).toBe("600");
    // The disk takes it again.
    storage.code = "";
    await serve({ globex: {} });
    await serve({ globex: {} });
    await serve({ globex: {} });
    expect(subjects()).toStrictEqual(["PopOS: over: this host (alerts)"]);
    expect(readdirSync(memory)).toStrictEqual([]);
    expect(keptIn()).toMatchObject({ entries: [], slugs: ["globex"] });
  });

  it("a folder in memory that stops taking it ends with an error", async () => {
    await serve(WELL);
    storage.code = "EROFS";
    await serve(WELL);
    await expect(serve(WELL)).resolves.toBeTruthy();
    expect(subjects()).toStrictEqual(["PopOS: problem: this host (alerts)"]);
    storage.refuses = () => true;
    await expect(serve(WELL)).resolves.toBeFalsy();
    expect(mails()).toStrictEqual([]);
  });

  it("a disk that is well again is known without Docker", async () => {
    await serve(WELL);
    storage.code = "EROFS";
    await serve(WELL);
    await serve(WELL);
    mails();
    storage.code = "";
    const error = new UnmeasuredError(
      "docker",
      ["acme", "globex"],
      "Docker is away"
    );
    await fail(error, { runtime: memory });
    await fail(error, { runtime: memory });
    expect(subjects()).toStrictEqual([
      "PopOS: problem: this host (docker); over: this host (alerts)",
    ]);
  });

  it("an email that went holds no other back", async () => {
    const problems: Problems = {};
    for (const kind of ["server", "database", "site", "backup", "version"]) {
      problems[kind] = `${kind}: wrong`;
      // eslint-disable-next-line no-await-in-loop
      await run({ acme: { ...problems } }, 30 * MINUTE);
    }
    expect(subjects()).toStrictEqual([
      "PopOS: problem: acme (server)",
      "PopOS: problem: acme (database)",
      "PopOS: problem: acme (site)",
      "PopOS: problem: acme (backup)",
    ]);
  });

  it("an old one that stays in memory tells nothing", async () => {
    await serve(DOWN);
    storage.code = "EROFS";
    await serve(DOWN);
    await serve(DOWN);
    const [spare = ""] = readdirSync(memory);
    const old = readFileSync(path.join(memory, spare), "utf-8");
    storage.code = "";
    await serve(WELL);
    await serve(WELL);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: acme (server)",
      "PopOS: problem: this host (alerts)",
      "PopOS: over: acme (server), this host (alerts)",
    ]);
    writeFileSync(path.join(memory, spare), old);
    await serve(WELL);
    await serve(WELL);
    expect(mails()).toStrictEqual([]);
  });

  it("what is in memory counts also when the clock went back", async () => {
    await serve(WELL, 400 * 24 * 60 * MINUTE);
    now = START;
    storage.code = "EROFS";
    for (let i = 0; i < 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await serve(DOWN);
    }
    expect(subjects()).toStrictEqual([
      "PopOS: problem: acme (server), this host (alerts)",
    ]);
  });

  it("an email whose end the disk doesn't keep isn't sent again", async () => {
    let writes = 0;
    storage.refuses = (what) => {
      writes += what === "write" ? 1 : 0;
      return what === "write" && writes % 2 === 0;
    };
    await serve(DOWN);
    storage.code = "ENOSPC";
    writes = 0;
    await expect(serve(DOWN)).resolves.toBeTruthy();
    storage.code = "";
    await serve(DOWN);
    await serve(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it("the services of two roots don't mix what they keep in memory", async () => {
    const one = root;
    const two = realpathSync(mkdtempSync(path.join(tmpdir(), "alerts-")));
    onTestFinished(() => {
      rmSync(two, { force: true, recursive: true });
    });
    mkdirSync(path.join(two, "_alerts"), { mode: 0o700 });
    writeFileSync(
      path.join(two, "_alerts", "email.env"),
      readFileSync(settings())
    );
    storage.code = "EROFS";
    for (let i = 0; i < 4; i += 1) {
      root = one;
      // eslint-disable-next-line no-await-in-loop
      await serve({ acme: {} });
      root = two;
      // eslint-disable-next-line no-await-in-loop
      await serve({ globex: {} }, 0);
    }
    root = one;
    expect(subjects()).toStrictEqual([
      "PopOS: problem: this host (alerts)",
      "PopOS: problem: this host (alerts)",
    ]);
  });

  it.each([
    ["open to its group", "."],
    ["a link", "link"],
    ["a file", "file"],
    ["not there", "nothing"],
    ["someone else's", "."],
  ])("keeps nothing in a folder that is %s", async (what, name) => {
    symlinkSync(memory, path.join(memory, "link"));
    writeFileSync(path.join(memory, "file"), "", { mode: 0o700 });
    if (what === "open to its group") {
      chmodSync(memory, 0o710);
    }
    if (what === "someone else's") {
      const uid = statSync(memory).uid + 1;
      vi.spyOn(process, "getuid").mockReturnValue(uid);
    }
    const runtime = path.join(memory, name);
    storage.code = "EROFS";
    await expect(run(DOWN, 0, { runtime })).resolves.toBeFalsy();
    expect(said).toContain(
      `${runtime} is not a folder that only this user can open, so nothing is kept there`
    );
    expect(readdirSync(memory).toSorted()).toStrictEqual(["file", "link"]);
  });

  // Of the repository's timer, which takes from 5 to 7 minutes, and others that
  // people write.
  it.each([1, 5, 5.3, 6, 6.5, 10, 12, 15, 25, 30, 60])(
    "with nowhere to keep what was told, a run every %d minutes tells at once and then about once an hour",
    async (every) => {
      await settle([every, every, every, every]);
      storage.code = "ENOSPC";
      const at: number[] = [];
      for (let after = every; after <= 6 * 60; after += every) {
        // eslint-disable-next-line no-await-in-loop
        await expect(run(DOWN, every * MINUTE)).resolves.toBeFalsy();
        if (mails().length > 0) {
          at.push(after);
        }
      }
      const waits = at.map((minute, i) => minute - (at[i - 1] ?? 0));
      expect(waits[0]).toBe(every);
      expect(Math.max(...waits)).toBeLessThanOrEqual(60 + every);
      expect(at.length).toBeLessThanOrEqual(9);
      expect(said.at(-1)).toMatch(/^(?:Told |No email goes now)/u);
    }
  );

  it.each([
    [[60, 60, 60, 60, 30]],
    [[60, 60, 60, 60, 24, 3, 1, 2]],
    // The first ones, before the timer.
    [[2, 1, 2]],
  ])(
    "runs by hand at other minutes don't silence a timer of once an hour: %j",
    async (gaps) => {
      await settle(gaps);
      storage.code = "EROFS";
      for (let i = 0; i < 24; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await run(DOWN, (i === 0 ? 30 : 60) * MINUTE);
        expect(mails()).toHaveLength(1);
      }
    }
  );

  // The most that it can wait, for a timer that became slower meanwhile.
  it("a timer that is slower than it seemed isn't silenced", async () => {
    await settle();
    storage.code = "EROFS";
    const hours: number[] = [];
    for (let hour = 0; hour < 48; hour += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(DOWN, (hour === 0 ? 30 : 60) * MINUTE);
      hours.push(...mails().map(() => hour));
    }
    const waits = hours.map((hour, i) => hour - (hours[i - 1] ?? 0));
    expect(hours.length).toBeGreaterThan(2);
    expect(Math.max(...waits)).toBeLessThanOrEqual(13);
  });

  it("a host that was off for a night isn't one whose timer is slow", async () => {
    await settle([5, 5, 5, 5, 9 * 60]);
    storage.code = "EROFS";
    for (let i = 0; i < 13; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(DOWN);
    }
    expect(mails()).toHaveLength(2);
  });

  it.each([
    ["can't be read", "{"],
    ["was never there", undefined],
    ["is of the first version", JSON.stringify({ entries: [], format: 1 })],
  ])(
    "with nowhere to keep it and a record that %s, no run holds its email",
    async (_what, kept) => {
      if (kept !== undefined) {
        writeFileSync(state(), kept);
      }
      storage.code = "EROFS";
      // On the hour, and then at 17 minutes past it.
      for (const minutes of [60, 60, 17, 60, 60]) {
        // eslint-disable-next-line no-await-in-loop
        await expect(run(DOWN, minutes * MINUTE)).resolves.toBeFalsy();
        expect(mails()).toHaveLength(1);
      }
    }
  );

  it("an email of a run that keeps nothing doesn't say that what ended is still wrong", async () => {
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    storage.code = "ENOSPC";
    await run(WELL);
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: problem: this host (alerts)");
    expect(mail?.text).not.toContain("server: missing");
    // And its end is told once the disk takes it.
    storage.code = "";
    await run(WELL);
    await run(WELL);
    expect(subjects()).toStrictEqual(["PopOS: over: acme (server)"]);
  });

  it("says in that email why it comes again", async () => {
    await run(WELL);
    storage.code = "ENOSPC";
    await run(DOWN);
    const [mail] = mails();
    expect(mail?.text).toContain(
      "- this host: alerts: what was told can't be kept, so until that is repaired an email like this one comes about once an hour, with all that is wrong by then: ENOSPC (since"
    );
    // Once the disk takes it, all is as before.
    storage.code = "";
    await run(DOWN);
    await run(DOWN);
    await run(DOWN);
    await run(DOWN);
    expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
  });

  it("with nowhere to write how an email ended, it doesn't go at every run either", async () => {
    await settle();
    await run(DOWN);
    let writes = 0;
    storage.refuses = (what) => {
      writes += what === "write" ? 1 : 0;
      return what === "write" && writes % 2 === 0;
    };
    storage.code = "ENOSPC";
    const minutes: number[] = [];
    for (let i = 0; i < 14; i += 1) {
      writes = 0;
      // eslint-disable-next-line no-await-in-loop
      await expect(run(DOWN)).resolves.toBeFalsy();
      minutes.push(...mails().map(() => i * 5));
    }
    // Maybe the first run was killed before its email went, so one more goes.
    expect(minutes).toStrictEqual([0, 5, 65]);
    expect(said).toContain(
      "How this email ended can't be kept, so it may come again"
    );
    // Its end goes with the next of those, about an hour after the last.
    storage.code = "";
    const later: string[] = [];
    for (let i = 14; i <= 27; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(i < 16 ? DOWN : WELL);
      later.push(...mails().map(({ subject }) => `${i * 5}: ${subject}`));
    }
    expect(later).toStrictEqual(["130: PopOS: over: acme (server)"]);
  });

  it("keeps its folder and what it told from the other users of the host", async () => {
    // The usual mode of a folder made by hand.
    expect(modeOf(folder())).toBe("755");
    await run(DOWN);
    expect(modeOf(folder())).toBe("700");
    expect(modeOf(state())).toBe("600");
    // What a run that was killed left behind.
    const half = path.join(folder(), ".state.json.0123456789ab");
    writeFileSync(half, "{");
    await run(DOWN);
    expect(existsSync(half)).toBeFalsy();
    expect(readFileSync(state(), "utf-8")).not.toContain(PASSWORD);
  });

  it("nothing in what it shows breaks a line or the subject", async () => {
    const strange = {
      "acme\r\nBcc: ana@example.com": {
        site: "site: one\n  two\u001B[2J\r\n.\r\nQUIT",
      },
    };
    await run(strange);
    await run(strange);
    const [mail, ...more] = mails();
    expect(more).toStrictEqual([]);
    expect(mail?.subject).toBe(
      "PopOS: problem: acme??Bcc: ana@example.com (site)"
    );
    expect(mail?.text).toContain(
      "- acmeBcc: ana@example.com: site: one two[2J . QUIT (since"
    );
  });

  it.each([
    ["POPOS_ALERTS_TO", /: POPOS_ALERTS_TO must be the address/u],
    ["TUCANO_SMTP_HOST", /: TUCANO_SMTP_HOST is missing/u],
    ["TUCANO_SMTP_FROM", /: TUCANO_SMTP_FROM must be/u],
    ["TUCANO_SMTP_USER", /: TUCANO_SMTP_USER is missing/u],
    ["TUCANO_SMTP_PASSWORD", /: TUCANO_SMTP_PASSWORD is missing/u],
  ])(
    "without %s it is an error, before anything is measured",
    async (name, why) => {
      configure(...lines().filter((line) => !line.startsWith(`${name}=`)));
      let looked = false;
      const running = alertOf(async () => {
        looked = true;
        return await Promise.resolve(hostOf(WELL));
      });
      await expect(running).rejects.toThrow(why);
      await expect(running).rejects.not.toThrow(PASSWORD);
      expect(looked).toBeFalsy();
    }
  );

  it("settings that are missing, empty or can't be read are an error", async () => {
    configure("POPOS_ALERTS_TO=ops@example.com");
    await expect(run(WELL)).rejects.toThrow(/TUCANO_SMTP_HOST is missing/u);
    configure(...lines(), `export TUCANO_SMTP_PASSWORD=${PASSWORD}`);
    await expect(run(WELL)).rejects.toThrow(/email\.env: line 8/u);
    await expect(run(WELL)).rejects.not.toThrow(PASSWORD);
    rmSync(folder(), { recursive: true });
    await expect(run(WELL)).rejects.toThrow(
      /email\.env is missing, so nobody/u
    );
    expect(existsSync(folder())).toBeFalsy();
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, folder());
    configure(...lines());
    await expect(run(WELL)).rejects.toThrow(/is a link/u);
  });

  it("a test goes at once and is no problem", async () => {
    const d = {
      now: () => now,
      say: (line: string) => {
        said.push(line);
      },
      signal: new AbortController().signal,
    };
    await alertTest(root, d);
    expect(subjects()).toStrictEqual(["PopOS: a test of the alerts"]);
    expect(said).toStrictEqual(["Sent a test to ops@example.com"]);
    expect(existsSync(state())).toBeFalsy();
    smtp.refuse("535 no");
    await expect(alertTest(root, d)).rejects.toThrow(/signing in/u);
    smtp.refuse(undefined);
    smtp.hangUp(true);
    await expect(alertTest(root, d)).rejects.toThrow(
      /^Could not confirm that the test went, .*ops@example\.com/u
    );
  });
});

// Without these lines the alerts have nowhere else to keep what they told.
test("the service gives the alerts a folder in memory that stays between runs", () => {
  const service = readFileSync(
    path.join(
      import.meta.dirname,
      "../deploy/systemd/popos-installations.service"
    ),
    "utf-8"
  );
  expect(service.split("\n")).toStrictEqual(
    expect.arrayContaining([
      "RuntimeDirectory=popos-installations",
      "RuntimeDirectoryMode=0700",
      "RuntimeDirectoryPreserve=yes",
    ])
  );
});
