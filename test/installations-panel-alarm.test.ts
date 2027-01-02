// The emails of the panel (src/server/panel/alarm.ts): one when a server goes
// quiet and one when it is back, against an SMTP server on this machine. Every
// server here is made up, and the clock is the test's.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  vi,
} from "vitest";

import { accessIn, addServer, removeServer } from "../src/server/panel/access";
import { alarmOf } from "../src/server/panel/alarm";
import type { Alarm } from "../src/server/panel/alarm";
import type { Logged } from "../src/server/panel/door";
import { keepRecord } from "../src/server/panel/records";
import { main, settingsOf, startPanel } from "../src/server/panel/start";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { DOWN, telling, wellOne } from "./helpers/panel-servers";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2027, 0, 1, 12);
const PASSWORD = "hush-hush";

let folder = "";
let now = START;
let smtp: FakeSmtp;
let logged: Logged[] = [];
let alarm: Alarm;

const log = (line: Logged): void => {
  logged.push(line);
};
const mail = () => ({
  from: "popos@example.com",
  host: "127.0.0.1",
  password: PASSWORD,
  port: smtp.port,
  security: "none" as const,
  user: "popos",
});
// The panel's own process, as it is when it starts.
const started = (): Alarm =>
  alarmOf({
    folder,
    log,
    mail: mail(),
    now: () => now,
    origin: "https://panel.example.com",
    stepMs: 2000,
    timeZone: "America/Sao_Paulo",
    to: "ops@example.com",
  });
const heard = (name: string, more: Parameters<typeof wellOne>[2] = {}) => {
  const id = accessIn(folder).servers.find((one) => one.name === name)?.id;
  keepRecord(folder, id ?? "", {
    last: { at: now, summary: telling(now, [wellOne("acme", now, more)]) },
    open: [],
    past: [],
  });
};
// Takes the right to read a good file away, and gives it back.
const closed = (...at: string[]): (() => void) => {
  const file = path.join(folder, ...at);
  chmodSync(file, 0o000);
  return () => {
    chmodSync(file, 0o600);
  };
};
// Neither holds on Windows, and root reads everything.
const CANT_CLOSE = process.platform === "win32" || process.getuid?.() === 0;
const add = (...names: string[]): void => {
  for (const name of names) {
    addServer(folder, name, now);
  }
};
// Minute by minute, while these go on telling every 5.
const pass = async (minutes: number, ...names: string[]): Promise<void> => {
  for (let i = 1; i <= minutes; i += 1) {
    now += MINUTE;
    if (i % 5 === 0) {
      for (const name of names) {
        heard(name);
      }
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- one minute after the other
    await alarm.check();
  }
};
// The same by the panel's own timer, when the test has it.
const minutes = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) {
    now += MINUTE;
    // oxlint-disable-next-line eslint/no-await-in-loop -- one minute after the other
    await vi.advanceTimersByTimeAsync(MINUTE);
  }
};
// As deploy/panel.yaml gives it.
const env = (): Record<string, string> => ({
  PLIK_PANEL_ALERTS_TO: "ops@example.com",
  PLIK_PANEL_DATA: folder,
  PLIK_PANEL_URL: "https://panel.example.com",
  TUCANO_SMTP_FROM: "popos@example.com",
  TUCANO_SMTP_HOST: "127.0.0.1",
  TUCANO_SMTP_PASSWORD: PASSWORD,
  TUCANO_SMTP_PORT: String(smtp.port),
  TUCANO_SMTP_SECURITY: "none",
  TUCANO_SMTP_USER: "popos",
});
const subjects = (): string[] => smtp.mails.map(({ subject }) => subject);
const said = (): string => logged.map(({ what }) => what).join("\n");

beforeEach(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "panel-alarm-"));
  now = START;
  logged = [];
  smtp = await fakeSmtp();
  alarm = started();
});
afterEach(async () => {
  await alarm.close();
  await smtp.close();
  rmSync(folder, { force: true, recursive: true });
});

describe("a server that goes quiet", () => {
  it("is one email, and another when it is back, however long it lasts", async () => {
    add("north-host", "south-host");
    heard("north-host");
    heard("south-host");
    await pass(20, "south-host");
    expect(subjects()).toStrictEqual([]);
    await pass(1, "south-host");
    expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
    heard("south-host");
    await pass(300, "south-host");
    expect(smtp.mails).toHaveLength(1);
    heard("north-host");
    await pass(1);
    expect(subjects().slice(1)).toStrictEqual(["PopOS: back: north-host"]);
    await pass(60, "north-host", "south-host");
    expect(smtp.mails).toHaveLength(2);
    const [first, second] = smtp.mails;
    expect(first).toMatchObject({
      from: "popos@example.com",
      to: "ops@example.com",
    });
    expect(first?.text).toContain(
      "NO NEWS\n- north-host: since 2027-01-01 09:00\n"
    );
    expect(first?.text).toContain("https://panel.example.com");
    expect(first?.text).not.toContain("can't keep");
    expect(second?.text).toContain(
      "BACK\n- north-host: no news from 2027-01-01 09:00 to 2027-01-01 14:21\n"
    );
  });

  it("goes in one email with the others that stop, and that are back, with it", async () => {
    add("a-host", "b-host", "c-host");
    for (const name of ["a-host", "b-host", "c-host"]) {
      heard(name);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each at its own minute
      await pass(2);
    }
    await pass(40);
    expect(subjects()).toStrictEqual([
      "PopOS: no news: a-host, b-host, c-host",
    ]);
    for (const name of ["a-host", "b-host", "c-host"]) {
      heard(name);
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await pass(2);
    }
    expect(subjects().slice(1)).toStrictEqual([
      "PopOS: back: a-host, b-host, c-host",
    ]);
  });

  it("isn't held for long by one that stays away, and says that it does", async () => {
    add("a-host", "b-host");
    heard("a-host");
    heard("b-host");
    await pass(30);
    expect(smtp.mails).toHaveLength(1);
    heard("a-host");
    await pass(5, "a-host");
    expect(smtp.mails).toHaveLength(1);
    await pass(3, "a-host");
    expect(subjects().slice(1)).toStrictEqual(["PopOS: back: a-host"]);
    expect(smtp.mails[1]?.text).toContain(
      "STILL WITHOUT NEWS\n- b-host: since 2027-01-01 09:00\n"
    );
  });

  it("is a number when there are too many for a subject", async () => {
    const names = Array.from({ length: 12 }, (_, n) => `a-long-name-${n}`);
    add(...names);
    for (const name of names) {
      heard(name);
    }
    await pass(21);
    expect(subjects()).toStrictEqual(["PopOS: no news: 12 servers"]);
    expect(smtp.mails[0]?.text).toContain("- a-long-name-11: since ");
  });
});

describe("what isn't a server that went quiet", () => {
  it("one that told nothing yet, or has a problem and says so", async () => {
    add("new-host", "north-host");
    for (let i = 0; i < 12; i += 1) {
      heard("north-host", DOWN);
      // oxlint-disable-next-line eslint/no-await-in-loop -- as time goes
      await pass(5);
    }
    expect(smtp.mails).toStrictEqual([]);
  });

  it("one that was removed, before or after its email", async () => {
    add("north-host", "south-host");
    heard("north-host");
    heard("south-host");
    smtp.refuse("451 later");
    await pass(25, "south-host");
    expect(said()).toContain("an email did not go");
    removeServer(folder, "north-host");
    smtp.refuse(undefined);
    heard("south-host");
    await pass(30, "south-host");
    expect(smtp.mails).toStrictEqual([]);
    await pass(30);
    expect(subjects()).toStrictEqual(["PopOS: no news: south-host"]);
    removeServer(folder, "south-host");
    add("south-host");
    await pass(60);
    expect(smtp.mails).toHaveLength(1);
  });

  it("all of them, when it is the panel that was off, asleep or with a wrong clock", async () => {
    add("north-host", "south-host");
    const back = [
      // Off, and on again.
      () => {
        now += 3 * DAY;
        alarm = started();
      },
      // The machine slept.
      () => {
        now += 3 * DAY;
      },
      // Its clock went back.
      () => {
        now -= DAY;
      },
    ];
    for (const how of back) {
      heard("north-host");
      heard("south-host");
      how();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await pass(20);
      expect(smtp.mails).toStrictEqual([]);
    }
    heard("north-host");
    await pass(4, "north-host");
    expect(subjects()).toStrictEqual(["PopOS: no news: south-host"]);
  });
});

describe("what was told", () => {
  it("isn't told again after the panel starts again, nor forgotten", async () => {
    add("north-host");
    heard("north-host");
    await pass(21);
    expect(smtp.mails).toHaveLength(1);
    alarm = started();
    await pass(60);
    expect(smtp.mails).toHaveLength(1);
    alarm = started();
    heard("north-host");
    await pass(1);
    expect(subjects().slice(1)).toStrictEqual(["PopOS: back: north-host"]);
  });

  it("an email that didn't go is sent later, also by the panel that starts again", async () => {
    add("north-host");
    heard("north-host");
    smtp.refuse(`535 5.7.8 ${PASSWORD} is wrong`);
    await pass(31);
    // At 21, 26 and 31 minutes, and not every minute.
    expect(smtp.heard.filter((line) => line.startsWith("AUTH"))).toHaveLength(
      3
    );
    expect(said()).toContain(
      `an email did not go, so it is sent again later: 127.0.0.1:${smtp.port}, signing in: it answered 535 5.7.8`
    );
    const kept = readFileSync(path.join(folder, "silences.json"), "utf-8");
    for (const secret of [
      PASSWORD,
      Buffer.from(PASSWORD).toString("base64"),
      Buffer.from(`\0popos\0${PASSWORD}`).toString("base64"),
    ]) {
      expect(JSON.stringify(logged)).not.toContain(secret);
      expect(kept).not.toContain(secret);
    }
    smtp.refuse(undefined);
    alarm = started();
    await pass(1);
    expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
  });

  it("one that is back before its email could go is told once, with both times", async () => {
    add("north-host");
    heard("north-host");
    smtp.refuse("451 later");
    await pass(25);
    heard("north-host");
    await pass(1, "north-host");
    smtp.refuse(undefined);
    await pass(10, "north-host");
    expect(subjects()).toStrictEqual(["PopOS: back: north-host"]);
    expect(smtp.mails[0]?.text).toContain(
      "no news from 2027-01-01 09:00 to 2027-01-01 09:25"
    );
  });

  it("an email that may have gone waits an hour, and something new doesn't", async () => {
    add("north-host", "south-host");
    heard("north-host");
    heard("south-host");
    smtp.hangUp(true);
    await pass(50, "south-host");
    expect(said()).toContain("an email may not have gone");
    expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
    await pass(25);
    expect(subjects().slice(1)).toStrictEqual([
      "PopOS: no news: north-host, south-host",
    ]);
    smtp.hangUp(false);
    await pass(55);
    expect(smtp.mails).toHaveLength(2);
    await pass(10);
    expect(smtp.mails).toHaveLength(3);
    await pass(120);
    expect(smtp.mails).toHaveLength(3);
  });

  it("is one email while it goes, whatever happens meanwhile", async () => {
    add("north-host");
    heard("north-host");
    await pass(20);
    now += MINUTE;
    const both = [alarm.check(), alarm.check()];
    heard("north-host");
    await Promise.all(both);
    expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
    await pass(1);
    expect(subjects().slice(1)).toStrictEqual(["PopOS: back: north-host"]);
  });

  it("isn't repeated by a disk that keeps nothing, which it says", async () => {
    add("north-host");
    heard("north-host");
    mkdirSync(path.join(folder, "silences.json", "full"), { recursive: true });
    await pass(60);
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0]?.text).toMatch(
      /can't keep what it is told \(E[A-Z]+\), so these servers may be well/u
    );
    expect(said().match(/can't be kept: E[A-Z]+/gu)).toHaveLength(1);
  });

  it("with what it kept damaged, tells again who is still quiet", async () => {
    add("north-host");
    heard("north-host");
    const file = path.join(folder, "silences.json");
    for (const damage of ["{", '{"format":1,"silences":[{}]}', "[]"]) {
      writeFileSync(file, damage);
      alarm = started();
      expect(logged.at(-1)?.what).toContain("silences.json was damaged");
      expect(existsSync(`${file}.damaged`)).toBeTruthy();
    }
    await pass(21);
    expect(smtp.mails).toHaveLength(1);
  });

  it.skipIf(CANT_CLOSE)(
    "a record that can't be read for a moment stays, and who is down is still told",
    async () => {
      add("north-host");
      heard("north-host");
      const [name = ""] = readdirSync(path.join(folder, "servers"));
      add("south-host");
      heard("south-host");
      const files = readdirSync(path.join(folder, "servers"));
      const good = readFileSync(path.join(folder, "servers", name), "utf-8");
      const open = closed("servers", name);
      // The other one is down meanwhile, and isn't kept waiting.
      await pass(21);
      expect(subjects()).toStrictEqual(["PopOS: no news: south-host"]);
      expect(readdirSync(path.join(folder, "servers"))).toStrictEqual(files);
      open();
      expect(readFileSync(path.join(folder, "servers", name), "utf-8")).toBe(
        good
      );
      expect(logged.map(({ what }) => what)).toStrictEqual([
        `could not look for news of north-host: ${name} can't be read`,
        "told by email: PopOS: no news: south-host",
      ]);
      // It couldn't be heard meanwhile, so it has all of its time again.
      await pass(20);
      expect(subjects()).toHaveLength(1);
      await pass(1);
      expect(subjects().slice(1)).toStrictEqual(["PopOS: no news: north-host"]);
      // What was told of it isn't told again.
      const openAgain = closed("servers", name);
      await pass(2);
      openAgain();
      await pass(30);
      expect(subjects()).toHaveLength(2);
      // Nor is it blamed for the time when the panel itself was off.
      heard("north-host");
      heard("south-host");
      await pass(7);
      expect(subjects().slice(2)).toStrictEqual([
        "PopOS: back: north-host, south-host",
      ]);
      now += 3 * DAY;
      await pass(20);
      expect(subjects()).toHaveLength(3);
    }
  );

  it.skipIf(CANT_CLOSE)(
    "with what it kept out of reach as it starts, waits for it and repeats nothing",
    async () => {
      add("north-host");
      heard("north-host");
      await pass(21);
      expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
      const open = closed("silences.json");
      logged = [];
      alarm = started();
      await pass(3);
      expect(
        existsSync(path.join(folder, "silences.json.damaged"))
      ).toBeFalsy();
      expect(logged.map(({ what }) => what)).toStrictEqual([
        "could not look for servers without news: silences.json can't be read",
      ]);
      open();
      await pass(30);
      expect(subjects()).toHaveLength(1);
      heard("north-host");
      await pass(1);
      expect(subjects().slice(1)).toStrictEqual(["PopOS: back: north-host"]);
    }
  );

  it("with who may tell damaged, says so once, and blames nobody after it", async () => {
    add("north-host");
    heard("north-host");
    const file = path.join(folder, "access.json");
    const good = readFileSync(file, "utf-8");
    writeFileSync(file, "{");
    await pass(30);
    expect(logged.map(({ what }) => what)).toStrictEqual([
      "could not look for servers without news: access.json is damaged",
    ]);
    // The door refused all of them meanwhile.
    writeFileSync(file, good);
    await pass(20);
    expect(smtp.mails).toStrictEqual([]);
    await pass(1);
    expect(smtp.mails).toHaveLength(1);
  });
});

describe("turning it on", () => {
  it("the panel looks by itself every minute, and only with an email set", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const settings = { ...settingsOf(env()), port: 0 };
    add("north-host");
    heard("north-host");
    const panel = await startPanel(settings, log, () => now);
    await minutes(21);
    await panel.close();
    expect(subjects()).toStrictEqual(["PopOS: no news: north-host"]);
    expect(said()).not.toContain("no email is set");

    const { alerts: _, ...without } = settings;
    const other = await startPanel(without, log, () => now);
    await minutes(60);
    await other.close();
    expect(smtp.mails).toHaveLength(1);
    expect(said()).toContain(
      "no email is set, so nobody is told when a server goes quiet"
    );
    // What nobody followed since then isn't told when it is on again.
    heard("north-host");
    const again = await startPanel(settings, log, () => now);
    await minutes(5);
    await again.close();
    expect(smtp.mails).toHaveLength(1);
  });

  it("needs all of it, and says what is missing without what was given", () => {
    expect(settingsOf(env()).alerts).toStrictEqual({
      mail: mail(),
      to: "ops@example.com",
    });
    const wrong: [Record<string, string>, string][] = [
      [{ PLIK_PANEL_ALERTS_TO: "" }, "PLIK_PANEL_ALERTS_TO"],
      [{ PLIK_PANEL_ALERTS_TO: `${PASSWORD}@` }, "PLIK_PANEL_ALERTS_TO"],
      [{ TUCANO_SMTP_HOST: "" }, "TUCANO_SMTP_HOST"],
      [{ TUCANO_SMTP_USER: "" }, "TUCANO_SMTP_USER"],
      [{ TUCANO_SMTP_HOST: "mail.example.com" }, "TUCANO_SMTP_SECURITY"],
    ];
    for (const [more, name] of wrong) {
      const given = () => settingsOf({ ...env(), ...more });
      expect(given).toThrow(name);
      expect(given).not.toThrow(PASSWORD);
    }
    const none = Object.fromEntries(
      Object.keys(env())
        .filter((name) => /SMTP|ALERTS/u.test(name))
        .map((name) => [name, ""])
    );
    expect(settingsOf({ ...env(), ...none })).not.toHaveProperty("alerts");
    expect(() =>
      settingsOf({
        ...env(),
        ...none,
        PLIK_PANEL_ALERTS_TO: "ops@example.com",
      })
    ).toThrow("TUCANO_SMTP_HOST is missing");
  });

  it("sends a test, or says why it didn't go", async () => {
    let out = "";
    const hear = (text: unknown): boolean => {
      out += String(text);
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(hear);
    vi.spyOn(process.stderr, "write").mockImplementation(hear);
    const before = process.exitCode;
    onTestFinished(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      process.exitCode = before;
    });
    for (const [name, value] of Object.entries(env())) {
      vi.stubEnv(name, value);
    }
    await main(["email", "test"]);
    expect(out).toBe("Sent a test to ops@example.com\n");
    expect(subjects()).toStrictEqual(["PopOS: a test of the panel's alerts"]);
    smtp.refuse(`535 5.7.8 ${PASSWORD}`);
    out = "";
    await main(["email", "test"]);
    expect(out).toBe(
      `127.0.0.1:${smtp.port}, signing in: it answered 535 5.7.8\n`
    );
    expect(process.exitCode).toBe(1);
    for (const name of Object.keys(env())) {
      if (/SMTP|ALERTS/u.test(name)) {
        vi.stubEnv(name, "");
      }
    }
    out = "";
    await main(["email", "test"]);
    expect(out).toContain("No email is set");
  });
});
