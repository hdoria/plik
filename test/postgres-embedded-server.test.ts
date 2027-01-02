// The built server (out/main/server.js, after `npm run build`) on one person's computer: with a folder for a database
// and nothing installed (src/server/embedded-mode.ts, docs/adr/0028). It needs no Docker, and runs with
// POSTGRES_PROOF=1 because that is where the build is.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { embeddedSettings } from "../src/server/embedded-mode";
import { FIRST_ANSWER } from "../src/shared/first-answer";
import { freePort } from "./helpers/postgres-proof";

const BUILT = path.join(import.meta.dirname, "..", "out", "main", "server.js");
// In CI the proof job builds first: there a missing build fails rather than skips.
const RUNS =
  process.env.POSTGRES_PROOF === "1" &&
  (process.env.GITHUB_ACTIONS === "true" || existsSync(BUILT));

describe("the settings of an embedded database", () => {
  const settings = {
    TUCANO_DATABASE_DIR: "/srv/me/database",
    TUCANO_INSTALLATION_ID: "me",
  };

  it("are a folder and the installation's id", () => {
    expect(embeddedSettings(settings)).toStrictEqual({
      folder: "/srv/me/database",
      installation: { id: "me", name: "me" },
    });
  });

  it("are not there without a folder, so the installation is in a PostgreSQL server", () => {
    expect(
      embeddedSettings({ ...settings, TUCANO_DATABASE_DIR: "" })
    ).toBeUndefined();
  });

  it.each([
    ["TUCANO_DATABASE_URL", "postgres://a:s3cret@localhost/chat"],
    ["TUCANO_DATABASE_MIGRATION_URL", "postgres://a:s3cret@localhost/chat"],
    ["TUCANO_TOKEN", "s3cret"],
  ])("are refused together with %s, without repeating it", (name, value) => {
    const both = { ...settings, [name]: value };
    expect(() => embeddedSettings(both)).toThrow(
      `TUCANO_DATABASE_DIR set with ${name}`
    );
    expect(() => embeddedSettings(both)).not.toThrow("s3cret");
  });

  it("are refused without an id for the installation", () => {
    expect(() =>
      embeddedSettings({ ...settings, TUCANO_INSTALLATION_ID: undefined })
    ).toThrow("TUCANO_INSTALLATION_ID");
  });
});

interface Running {
  child: ChildProcess;
  exited: Promise<unknown[]>;
  port: number;
  said: () => string;
}

// What a browser does with the link `pair` prints: it gets a cookie for the code.
async function enter(port: number, said: string): Promise<string> {
  const origin = `http://127.0.0.1:${port}`;
  const code = /\?code=(?<code>\S+)/u.exec(said)?.groups?.code ?? "";
  const paired = await fetch(`${origin}/pair`, {
    body: new URLSearchParams({ code }),
    headers: { origin },
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  return paired.headers.get("set-cookie")?.split(";")[0] ?? "";
}

// And is told who it is signed in as.
async function signIn(port: number, said: string): Promise<string> {
  const cookie = await enter(port, said);
  const session = await fetch(`http://127.0.0.1:${port}/session`, {
    headers: { cookie },
    signal: AbortSignal.timeout(20_000),
  });
  return await session.text();
}

describe.skipIf(!RUNS)("the built server on an embedded database", () => {
  let dir = "";
  let running: Running[] = [];

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "embedded-server-"));
    running = [];
  });
  afterEach(async () => {
    for (const { child } of running) {
      child.kill("SIGKILL");
    }
    await Promise.all(running.map(async ({ exited }) => await exited));
    rmSync(dir, { force: true, recursive: true });
  });

  async function run(...command: string[]): Promise<Running> {
    const own = Object.entries(process.env).filter(
      ([name]) => !/^TUCANO_|^BRAND_DIR$|OPENAI/u.test(name)
    );
    const port = await freePort();
    const child = spawn(process.execPath, [BUILT, ...command], {
      env: {
        ...Object.fromEntries(own),
        HOME: dir,
        TUCANO_DATA: path.join(dir, "data"),
        TUCANO_DATABASE_DIR: path.join(dir, "database"),
        TUCANO_INSTALLATION_ID: "me",
        TUCANO_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const texts: string[] = [];
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf-8").on("data", (more: string) => {
        texts.push(more);
      });
    }
    const one = {
      child,
      exited: once(child, "close"),
      port,
      said: () => texts.join(""),
    };
    running.push(one);
    return one;
  }

  // A command that ends by itself: its code, and what it said.
  async function done(
    ...command: string[]
  ): Promise<{ code: unknown; said: string }> {
    const { exited, said } = await run(...command);
    const [code] = await exited;
    return { code, said: said() };
  }

  async function listening(): Promise<Running> {
    const server = await run();
    await expect
      .poll(server.said, { timeout: 30_000 })
      .toContain("Tucano server: http");
    return server;
  }

  it("starts with nothing installed, keeps its people through a crash, and stops when asked", async () => {
    await expect(done("owner", "Ana")).resolves.toMatchObject({
      code: 0,
      said: expect.stringContaining(
        "Ana is the owner of installation me"
      ) as unknown,
    });
    const first = await listening();
    first.child.kill("SIGKILL");
    await first.exited;

    // Another owner is refused only by a database that remembers the first.
    await expect(done("owner", "Bia")).resolves.toMatchObject({ code: 1 });
    const pair = await done("pair");
    expect(pair.code).toBe(0);
    expect(pair.said).toContain("Ana, the owner");
    const second = await listening();
    await expect(signIn(second.port, "?code=wrong")).resolves.not.toContain(
      "Ana"
    );
    await expect(signIn(second.port, pair.said)).resolves.toContain("Ana");

    second.child.kill("SIGTERM");
    await expect(second.exited).resolves.toStrictEqual([0, null]);
    expect(second.said()).not.toContain("failed");
  }, 90_000);

  // It does one thing at a time: a first answer would only hold up the state.
  it("sends a page that asks for a first answer its state alone", async () => {
    await done("owner", "Ana");
    const pair = await done("pair");
    const { port } = await listening();
    const origin = `http://127.0.0.1:${port}`;
    const headers = { cookie: await enter(port, pair.said), origin };
    const gone = new AbortController();
    const line = await fetch(`${origin}/events?first=`, {
      headers,
      signal: gone.signal,
    });
    const reader = line.body?.pipeThrough(new TextDecoderStream()).getReader();
    let heard = "";
    const until = async (what: RegExp): Promise<string> => {
      while (!what.test(heard)) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- a line comes a piece at a time
        const part = await reader?.read();
        if (part?.value === undefined) {
          throw new Error(`The line ended after: ${heard}`);
        }
        heard += part.value;
      }
      return what.exec(heard)?.groups?.what ?? "";
    };
    const id = await until(/^event: hello\ndata: (?<what>.+)\n/mu);
    await fetch(`${origin}/rpc?c=${id}`, {
      body: JSON.stringify({ id: 1, method: "snapshot", params: {} }),
      headers: { ...headers, "content-type": "application/json" },
      method: "POST",
    });
    await expect(
      until(/^data: \{"id":1,(?<what>"result"|"error").*\n/mu)
    ).resolves.toBe('"result"');
    expect(heard).not.toContain(FIRST_ANSWER);
    gone.abort();
  }, 90_000);

  // SIGHUP is what a Terminal's window sends as it is closed.
  it.each(["SIGHUP", "SIGINT", "SIGTERM"] as const)(
    "puts everything away before it ends on %s",
    async (signal) => {
      await done("owner", "Ana");
      const { child, exited } = await listening();
      child.kill(signal);
      await expect(exited).resolves.toStrictEqual([0, null]);
    },
    90_000
  );

  it("is the only one in its folder", async () => {
    const { child, exited } = await listening();
    for (const command of [[], ["pair"], ["owner", "Ana"]]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(done(...command)).resolves.toMatchObject({
        code: 1,
        said: expect.stringContaining(
          "already open in another process"
        ) as unknown,
      });
    }
    child.kill("SIGTERM");
    await exited;
    await expect(done("owner", "Ana")).resolves.toMatchObject({ code: 0 });
  }, 90_000);

  it("is not restored as a server of a company is", async () => {
    const { code, said } = await done("reconcile");
    expect(code).toBe(1);
    expect(said).toContain("an embedded database is not restored that way");
    expect(existsSync(path.join(dir, "database"))).toBeFalsy();
  }, 30_000);
});
