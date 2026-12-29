// `npm run installations -- --alert` (ops/alerts.ts): one email when something
// goes wrong and one when it is over, against an SMTP server on this machine.
import {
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { alert, alertTest } from "../ops/alerts";
import { hostStatus, UnmeasuredError } from "../ops/installations";
import type { HostStatus } from "../ops/installations";
import { rootFlag } from "../ops/new-client";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";

// What a write in the folder of the alerts answers, when it doesn't work.
const folderOf = vi.hoisted(() => ({ refuses: "" }));
const refuse = vi.hoisted(() => (): void => {
  const code = folderOf.refuses;
  if (code !== "") {
    throw Object.assign(new Error(code), { code });
  }
});
vi.mock(import("../ops/installation"), async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    privateDir: (folder) => {
      refuse();
      real.privateDir(folder);
    },
    takeTurn: (folder) => {
      refuse();
      return real.takeTurn(folder);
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
let smtp: FakeSmtp;
let now = START;
let said: string[] = [];

const folder = (): string => path.join(root, "_alerts");
const settings = (): string => path.join(folder(), "email.env");
const state = (): string => path.join(folder(), "state.json");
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
const run = async (host: Host, after = 5 * MINUTE): Promise<boolean> => {
  now += after;
  return await alertOf(async () => await Promise.resolve(hostOf(host)));
};
const fail = async (thrown: Error): Promise<boolean> => {
  now += 5 * MINUTE;
  return await alertOf(async () => await Promise.reject(thrown));
};
// The emails since the last time this was asked.
const mails = (): FakeSmtp["mails"] => smtp.mails.splice(0);
const subjects = (): string[] => mails().map(({ subject }) => subject);

const DOWN = { acme: { server: "server: missing" }, globex: {} };
const WELL = { acme: {}, globex: {} };

// The commands are for Linux and macOS.
describe.skipIf(process.platform === "win32")("the alerts of a host", () => {
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "alerts-")));
    smtp = await fakeSmtp();
    now = START;
    said = [];
    folderOf.refuses = "";
    mkdirSync(folder(), { mode: 0o755 });
    configure(...lines());
  });
  afterEach(async () => {
    await smtp.close();
    rmSync(root, { force: true, recursive: true });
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
    expect(JSON.parse(readFileSync(state(), "utf-8"))).toStrictEqual({
      entries: [],
      format: 1,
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
    const error = new UnmeasuredError("docker", ["acme"], "Docker is away");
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

  it("the last installation that left takes its problems along too", async () => {
    await run(DOWN);
    await run(DOWN);
    mails();
    const error = new UnmeasuredError("empty", [], "There is no installation");
    await fail(error);
    await fail(error);
    expect(subjects()).toStrictEqual([
      "PopOS: problem: this host (empty); over: acme (server)",
    ]);
  });

  it("an installation that left the host takes its problems along, and the email says so", async () => {
    await run(DOWN);
    await run(DOWN);
    mails();
    await run({ globex: {} });
    await run({ globex: {} });
    const [mail] = mails();
    expect(mail?.subject).toBe("PopOS: over: acme (server)");
    expect(mail?.text).toContain(`, and it is not in ${root} any more)`);
    expect(mail?.text).toContain("This host has: globex\n");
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
      `The email did not go, so the next run sends it again. 127.0.0.1:${smtp.port}, signing in: it answered 535 5.7.8`,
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

  it("when what was told can't be kept, it tells at once and at every run", async () => {
    // As a full disk would, this refuses the new file.
    mkdirSync(state());
    await expect(run(DOWN)).resolves.toBeFalsy();
    await expect(run(DOWN)).resolves.toBeFalsy();
    const [first, second] = mails();
    expect(first?.subject).toBe("PopOS: problem: acme (server)");
    expect(first?.text).toContain(
      "What was told can't be kept, so every run tells it again: "
    );
    expect(second?.subject).toBe(first?.subject);
    await expect(run(WELL)).resolves.toBeFalsy();
    expect(mails()).toStrictEqual([]);
  });

  it.each(["ENOSPC", "EROFS"])(
    "a disk that takes nothing more (%s) silences nobody",
    async (code) => {
      folderOf.refuses = code;
      mkdirSync(state());
      await expect(run(DOWN)).resolves.toBeFalsy();
      expect(subjects()).toStrictEqual(["PopOS: problem: acme (server)"]);
    }
  );

  it("any other trouble with its folder is an error", async () => {
    folderOf.refuses = "EACCES";
    await expect(run(DOWN)).rejects.toThrow("EACCES");
    expect(mails()).toStrictEqual([]);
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
