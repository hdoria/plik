// What a server tells the panel (ops/panel.ts, docs/installations-panel.md):
// only what is on the list leaves it, and nothing that the panel does, or
// whatever answers in its place, gets in the way.
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import { createServer as createServerWithTls } from "node:https";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import { UnmeasuredError } from "../ops/installations";
import type { HostStatus, InstallationStatus } from "../ops/installations";
import { summaryFrom, summaryOfFailure, tellPanel } from "../ops/panel";
import type { Deps } from "../ops/panel";
import type { Logged } from "../src/server/panel/door";
import { obey, startPanel } from "../src/server/panel/start";
import type { Running } from "../src/server/panel/start";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2027, 0, 1, 12);
const CERTIFICATE = path.join(import.meta.dirname, "fixtures", "test-root.crt");

let base = "";
let said: string[] = [];
let logged: Logged[] = [];

const versionOf = (image: string): string => image.replace("popos:", "");
const statusOf = (
  slug: string,
  at: number,
  more: Partial<InstallationStatus> = {}
): InstallationStatus => ({
  backupAt: at - 5 * HOUR,
  database: "healthy",
  databaseBytes: 8_000_000,
  image: "popos:0.9.0-3f73d7094a",
  kinds: [],
  problems: [],
  replies: { oldestMs: 0, running: 1, waiting: 2 },
  server: "healthy",
  slug,
  unchecked: [],
  url: `https://chat.${slug}.example`,
  ...more,
});
const hostOf = (
  installations: InstallationStatus[],
  at: number,
  more: Partial<HostStatus> = {}
): HostStatus => ({
  checkedAt: at,
  disk: { freeBytes: 50_000_000_000, totalBytes: 100_000_000_000 },
  installations,
  kinds: [],
  problems: [],
  unchecked: [],
  ...more,
});

// The folder of a server's installations, which holds where the panel is.
const serverWith = (name: string, settings?: string): string => {
  const root = path.join(base, name);
  mkdirSync(path.join(root, "_alerts"), { recursive: true });
  if (settings !== undefined) {
    writeFileSync(path.join(root, "_alerts", "panel.env"), settings);
  }
  return root;
};
const KEY = "k".repeat(43);
const settingsFor = (url: string, key = KEY): string =>
  `PLIK_PANEL_URL=${url}\nPLIK_PANEL_KEY=${key}\n`;
const deps = (more: Partial<Deps> = {}): Deps => ({
  say: (line) => {
    said.push(line);
  },
  signal: new AbortController().signal,
  ...more,
});
const portOf = async (server: Server): Promise<number> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const at = server.address();
  return typeof at === "object" ? (at?.port ?? 0) : 0;
};
const tellAll = async (
  root: string,
  host: HostStatus,
  more: Partial<Deps> = {}
): Promise<boolean> =>
  await tellPanel(root, summaryFrom(host, { root, versionOf }), deps(more));
// What is said of a try that something else answers.
const answeredBy = async (
  answer: RequestListener,
  more: Partial<Deps> = {}
): Promise<string | undefined> => {
  const port = await portOf(createServer(answer));
  const root = serverWith("north", settingsFor(`http://127.0.0.1:${port}`));
  await expect(
    tellAll(root, hostOf([statusOf("acme", START)], START), more)
  ).resolves.toBeFalsy();
  return said.pop();
};

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "panel-tell-"));
  said = [];
  logged = [];
});
afterEach(() => {
  rmSync(base, { force: true, recursive: true });
});

describe("what leaves the server", () => {
  it("is each field of this list and no other, also when it knows more", () => {
    const acme = {
      ...statusOf("acme", START, {
        kinds: ["backup"],
        problems: [
          `backup: /srv/installations/acme and ${homedir()}/copies can't be read`,
        ],
      }),
      conversations: ["what someone wrote"],
      people: ["Ana Souza"],
      replies: { lastText: "hello", oldestMs: 0, running: 1, waiting: 2 },
    };
    const host = {
      ...hostOf([acme], START, {
        kinds: ["disk"],
        problems: ["disk: 2% free"],
        unchecked: ["proxy"],
      }),
      hostname: "north.internal",
    };
    expect(
      summaryFrom(host, { root: "/srv/installations", versionOf })
    ).toStrictEqual({
      checkedAt: START,
      disk: { freeBytes: 50_000_000_000, totalBytes: 100_000_000_000 },
      format: 1,
      installations: [
        {
          backupAt: START - 5 * HOUR,
          database: "healthy",
          databaseBytes: 8_000_000,
          problems: [
            {
              kind: "backup",
              text: "backup: <root>/acme and ~/copies can't be read",
            },
          ],
          replies: { oldestMs: 0, running: 1, waiting: 2 },
          server: "healthy",
          slug: "acme",
          unchecked: [],
          url: "https://chat.acme.example",
          version: "0.9.0-3f73d7094a",
        },
      ],
      problems: [{ kind: "disk", text: "disk: 2% free" }],
      unchecked: ["proxy"],
    });
  });

  it("says no folder of this server, also when it was given a link to it", () => {
    const real = path.join(realpathSync(base), "ana", "installations");
    mkdirSync(real, { recursive: true });
    const root = path.join(base, "link");
    symlinkSync(real, root, "junction");
    const text = `There is no installation in ${real}`;
    const found = { kinds: ["backup"], problems: [`${real}/acme`] };
    expect(
      summaryFrom(hostOf([], START, found), { root, versionOf })
    ).toMatchObject({ problems: [{ text: "<root>/acme" }] });
    expect(
      summaryOfFailure(new UnmeasuredError("empty", [], text), {
        now: START,
        root,
      })
    ).toMatchObject({
      unmeasured: { text: "There is no installation in <root>" },
    });
  });

  it("says that nothing could be measured, and nothing of another error", () => {
    const at = { now: START, root: "/srv/installations" };
    expect(
      summaryOfFailure(
        new UnmeasuredError(
          "docker",
          ["acme"],
          "Docker: /srv/installations can't be read"
        ),
        at
      )
    ).toStrictEqual({
      checkedAt: START,
      format: 1,
      slugs: ["acme"],
      unmeasured: { kind: "docker", text: "Docker: <root> can't be read" },
    });
    expect(summaryOfFailure(new Error("a password"), at)).toBeUndefined();
  });
});

describe("two servers and one panel", () => {
  let now = START;
  let panel: Running;
  let folder = "";
  const origin = "https://panel.example.com";
  const command = (...args: string[]): string =>
    obey(args, { folder, origin }, now) ?? "";
  // One that was given its key, as whoever runs the panel does it.
  const added = (name: string): string => {
    const key = /^PLIK_PANEL_KEY=(?<key>.+)$/mu.exec(
      command("server", "add", name)
    )?.groups?.key;
    return serverWith(name, settingsFor(`http://127.0.0.1:${panel.port}`, key));
  };
  const letIn = async (): Promise<string> => {
    const code = /#(?<code>\S+)/u.exec(command("person", "link", "Ana"))?.groups
      ?.code;
    const came = await fetch(`http://127.0.0.1:${panel.port}/enter`, {
      body: `code=${code}`,
      headers: { origin },
      method: "POST",
      redirect: "manual",
    });
    return came.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
  };
  const seen = async (cookie: string, at = "/"): Promise<string> => {
    const answer = await fetch(`http://127.0.0.1:${panel.port}${at}`, {
      headers: { "accept-language": "en", cookie },
    });
    const text = await answer.text();
    return text
      .replaceAll(/<style>.*?<\/style>|<script>.*?<\/script>/gsu, "")
      .replaceAll(/<[^>]+>/gu, " ")
      .replaceAll(/\s+/gu, " ");
  };

  beforeEach(async () => {
    now = START;
    folder = path.join(base, "panel");
    panel = await startPanel(
      { folder, host: "127.0.0.1", origin, port: 0, timeZone: "UTC" },
      (line) => {
        logged.push(line);
      },
      () => now
    );
  });
  afterEach(async () => {
    await panel.close();
  });

  it("one with a problem, one that goes quiet, and neither in the other's place", async () => {
    const north = added("north-host");
    const south = added("south-host");
    const cookie = await letIn();
    const wrongOf = (): HostStatus =>
      hostOf(
        [
          statusOf("acme", now, {
            backupAt: now - 30 * HOUR,
            kinds: ["backup"],
            problems: ["backup: the newest copy is from 30 hours ago"],
          }),
        ],
        now,
        {
          disk: { freeBytes: 2_000_000_000, totalBytes: 100_000_000_000 },
          kinds: ["disk"],
          problems: ["disk: 2% free"],
        }
      );
    // Both call one of theirs acme.
    await expect(tellAll(north, wrongOf())).resolves.toBeTruthy();
    await expect(
      tellAll(south, hostOf([statusOf("acme", now)], now))
    ).resolves.toBeTruthy();
    expect(said).toStrictEqual(
      Array.from(
        { length: 2 },
        () => `Told the panel http://127.0.0.1:${panel.port}`
      )
    );

    const first = await seen(cookie);
    expect(first).toMatch(
      /north-host Problem .*disk: 2% free.* acme Problem .*30 hours ago/u
    );
    expect(first).toMatch(/south-host Well .* acme Well .*0\.9\.0-3f73d7094a/u);

    // From here on only the one with a problem tells.
    now += 21 * MINUTE;
    await expect(tellAll(north, wrongOf())).resolves.toBeTruthy();
    const second = await seen(cookie);
    expect(second).toMatch(/north-host Problem/u);
    expect(second).toMatch(/south-host No news/u);
    expect(second).not.toMatch(/south-host Well/u);

    // And what it goes back to telling ends it, in its own history alone.
    await expect(
      tellAll(south, hostOf([statusOf("acme", now)], now))
    ).resolves.toBeTruthy();
    await expect(seen(cookie)).resolves.toMatch(/south-host Well/u);
    const ofSouth = await seen(cookie, "/servers/south-host");
    expect(ofSouth).not.toContain("disk: 2% free");
    await expect(seen(cookie, "/servers/north-host")).resolves.toContain(
      "disk: 2% free"
    );
  });

  it("the key of one that was replaced is said, without the key", async () => {
    const north = added("north-host");
    command("server", "key", "north-host");
    await expect(
      tellAll(north, hostOf([statusOf("acme", now)], now))
    ).resolves.toBeFalsy();
    expect(said).toStrictEqual([
      "The panel was not told: it refused the key. Another one may have taken its place",
    ]);
  });

  it("one that is late is said", async () => {
    const north = added("north-host");
    await tellAll(north, hostOf([statusOf("acme", now)], now));
    await expect(
      tellAll(north, hostOf([statusOf("acme", now)], now - 1))
    ).resolves.toBeFalsy();
    expect(said.at(-1)).toContain("it already has a newer one");
    expect(logged.map(({ what }) => what)).toStrictEqual([
      "no email is set, so nobody is told when a server goes quiet",
    ]);
  });
});

describe("what the panel can't do to a server", () => {
  it("one that is off, or never answers, holds it only so long", async () => {
    const port = await portOf(createServer());
    const free = createServer();
    const gone = await portOf(free);
    free.close();
    const off = serverWith("off", settingsFor(`http://127.0.0.1:${gone}`));
    const host = hostOf([statusOf("acme", START)], START);
    await expect(tellAll(off, host)).resolves.toBeFalsy();
    const mute = serverWith("mute", settingsFor(`http://127.0.0.1:${port}`));
    await expect(tellAll(mute, host, { limitMs: 200 })).resolves.toBeFalsy();
    expect(said).toStrictEqual([
      "The panel was not told: ECONNREFUSED",
      "The panel was not told: no answer in 0.2 seconds",
    ]);
  });

  it("the key goes to no other address, and nothing that is answered is repeated", async () => {
    let others = 0;
    const other = await portOf(
      createServer((_request, response) => {
        others += 1;
        response.writeHead(204).end();
      })
    );
    await expect(
      answeredBy((_request, response) => {
        response
          .writeHead(307, { location: `http://127.0.0.1:${other}/report` })
          .end();
      })
    ).resolves.toBe("The panel was not told: it answered 307");
    expect(others).toBe(0);
    await expect(
      answeredBy((request, response) => {
        response.writeHead(500, KEY).end(String(request.headers.authorization));
      })
    ).resolves.toBe("The panel was not told: it answered 500");
    await expect(
      answeredBy((_request, response) => {
        response.writeHead(200).end("ok");
      })
    ).resolves.toBe("The panel was not told: it answered 200");
  });

  it("an address whose certificate isn't good gets no key", async () => {
    let asked = 0;
    const port = await portOf(
      createServerWithTls(
        {
          cert: readFileSync(CERTIFICATE),
          key: readFileSync(CERTIFICATE.replace(/crt$/u, "key")),
        },
        (_request, response) => {
          asked += 1;
          response.writeHead(204).end();
        }
      )
    );
    const host = hostOf([statusOf("acme", START)], START);
    const root = serverWith("north", settingsFor(`https://localhost:${port}`));
    await expect(tellAll(root, host)).resolves.toBeFalsy();
    expect(said.pop()).toMatch(/^The panel was not told: [A-Z_]+$/u);
    expect(asked).toBe(0);
    const ca = readFileSync(CERTIFICATE, "utf-8");
    await expect(tellAll(root, host, { ca })).resolves.toBeTruthy();
    expect(asked).toBe(1);
  });

  it("says what is wrong in panel.env, without what is in it", async () => {
    const host = hostOf([statusOf("acme", START)], START);
    await expect(tellAll(serverWith("none"), host)).resolves.toBeFalsy();
    expect(said.pop()).toMatch(/panel\.env is missing/u);
    for (const settings of [
      settingsFor("http://panel.example.com"),
      settingsFor("https://panel.example.com/report"),
      settingsFor("https://ana:secret@panel.example.com"),
      settingsFor("panel.example.com"),
      `PLIK_PANEL_KEY=${KEY}\n`,
      settingsFor("https://panel.example.com", "short"),
      settingsFor("https://panel.example.com", ""),
      "nothing like settings secret\n",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one at a time reads better when it fails
      await expect(
        tellAll(serverWith("wrong", settings), host)
      ).resolves.toBeFalsy();
      const why = said.pop();
      expect(why).toContain("panel.env");
      expect(why).not.toMatch(/secret|short|kkkk/u);
    }
  });

  it.skipIf(process.platform === "win32")(
    "closes the folder with the key to everyone else",
    async () => {
      const root = serverWith("north", settingsFor("http://127.0.0.1:1"));
      const folder = path.join(root, "_alerts");
      chmodSync(folder, 0o755);
      await tellPanel(root, undefined, deps());
      expect(statSync(folder).mode % 0o1000).toBe(0o700);
    }
  );

  it("nothing to tell is said too", async () => {
    const root = serverWith("north", settingsFor("http://127.0.0.1:1"));
    await expect(tellPanel(root, undefined, deps())).resolves.toBeFalsy();
    expect(said).toStrictEqual([
      "The panel was not told: nothing could be measured",
    ]);
  });
});
