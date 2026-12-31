// What a failed browser test of the PostgreSQL proof prints about the requests
// its pages lost (test/helpers/lost-requests.ts). CI's log is public.
import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { lostRequest, shownOn } from "./helpers/lost-requests";

const line = (url: string, errorText?: string, body?: string): string =>
  lostRequest({
    failure: () => (errorText === undefined ? null : { errorText }),
    method: () => (body === undefined ? "GET" : "POST"),
    postData: () => body ?? null,
    url: () => url,
  });

describe("a request a page lost", () => {
  it("says the method, the path and why", () => {
    expect(
      line("http://127.0.0.1:4000/assets/a.css", "net::ERR_NETWORK_CHANGED")
    ).toBe("GET /assets/a.css: net::ERR_NETWORK_CHANGED");
    expect(line("http://127.0.0.1:4000/")).toBe("GET /: no reason given");
  });

  it("leaves out what could let someone in", () => {
    const secret = "fixture-secret-0123456789abcdef";
    const id = "00000000-0000-4000-8000-000000000000";
    for (const url of [
      `http://127.0.0.1:4000/?code=${secret}`,
      `http://127.0.0.1:4000/?invite=${secret}#${secret}`,
      `http://ana:${secret}@127.0.0.1:4000/#/c/${secret}`,
      `http://127.0.0.1:4000/gatilho/${secret}`,
      `http://127.0.0.1:4000/pasta/gatilho/${secret}`,
      `http://127.0.0.1:4000/doc/${id}/${secret}.pdf`,
      `http://127.0.0.1:4000/artifact/${id}/${secret}.html`,
      `http://127.0.0.1:4000/assets/${secret}/a.css`,
      `http://127.0.0.1:4000/${secret}`,
      `https://relay.example/api/gatilho/${secret}`,
      `https://${secret}.example/`,
      `http://[${secret}`,
      `data:text/plain,${secret}`,
      `blob:http://127.0.0.1:4000/${secret}`,
    ]) {
      expect(line(url, "net::ERR_FAILED")).not.toContain(secret);
    }
  });

  it("still says what kind of address it was", () => {
    expect(
      [
        "http://localhost:4000/rpc?x=1",
        "http://127.0.0.1:4000/doc/1/nota.pdf",
        "http://127.0.0.1:4000/new-door/1",
        "https://example.com/a?b=c",
        "data:text/plain,a",
        "not an address",
      ].map((url) => line(url, "net::ERR_FAILED"))
    ).toStrictEqual([
      "GET /rpc: net::ERR_FAILED",
      "GET /doc/…: net::ERR_FAILED",
      "GET /…: net::ERR_FAILED",
      "GET another site: net::ERR_FAILED",
      "GET data:…: net::ERR_FAILED",
      "GET an address that can't be read: net::ERR_FAILED",
    ]);
  });

  it("says which call of the app it was, and nothing of what went with it", () => {
    const rpc = "http://127.0.0.1:4000/rpc?c=1";
    const lost = (body: string): string => line(rpc, "net::ERR_FAILED", body);
    expect(
      lost('{"id":1,"method":"openInvites","params":{"code":"fixture-secret"}}')
    ).toBe("POST /rpc openInvites: net::ERR_FAILED");
    for (const body of [
      '{"method":"fixture-secret-0123"}',
      '{"method":["fixture"]}',
      "null",
      "fixture-secret",
    ]) {
      expect(lost(body)).toBe("POST /rpc: net::ERR_FAILED");
    }
    expect(
      line("http://127.0.0.1:4000/pair", "net::ERR_FAILED", '{"method":"a"}')
    ).toBe("POST /pair: net::ERR_FAILED");
  });
});

describe("what a page shows when its test fails", () => {
  const url = "http://127.0.0.1:4000/?code=fixture-secret#/people";
  const NO_ANSWER =
    "O servidor não confirmou a mudança. Confira se ela foi feita antes de tentar de novo.";
  const shown = (...texts: string[]): string =>
    shownOn({ opening: false, texts, url });

  it("tells an app that never started from one with nothing to say", () => {
    expect(shownOn({ opening: true, texts: [], url })).toBe(
      "/: the opening screen"
    );
    expect(shown()).toBe("/: no heading and no notice");
  });

  it("has the app's own words, and only those", () => {
    expect(
      shown("Quem saiu", NO_ANSWER, "Ana Ficticia", " Atividade\n", "a-secret")
    ).toBe(`/: Quem saiu | ${NO_ANSWER} | … | Atividade | …`);
  });

  it("takes the app's sentence out of a notice that says more", () => {
    expect(shown(`Ana Ficticia: ${NO_ANSWER}`)).toBe(`/: … ${NO_ANSWER}`);
    // With the button inside it, as the history of People and roles says it.
    expect(shown("Não deu pra carregar agora. Tentar de novo")).toBe(
      "/: … Não deu pra carregar agora."
    );
  });
});

// Files whose setups fail on purpose, in a Vitest of their own: which hook runs
// first is the runner's to say.
const RUN_MS = 45_000;
const run = (file: string): { said: string; tests: unknown } => {
  const root = path.join(import.meta.dirname, "..");
  const { stderr, stdout } = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config=test/fixtures/lost-requests/config.ts",
      "--reporter=json",
      file,
    ],
    { cwd: root, encoding: "utf-8", timeout: RUN_MS }
  );
  if (stdout === "") {
    throw new Error(`Vitest ended without its report: ${stderr}`);
  }
  return {
    // From the setup's own start: nothing in these files waits.
    said: stderr.replaceAll(/^\d\.\d s/gmu, "0.0 s"),
    tests: JSON.parse(stdout),
  };
};

describe("a group of tests whose setup fails", { timeout: 60_000 }, () => {
  it("says what its pages lost and showed, and one that passes says nothing", () => {
    const { said, tests } = run("in-groups.ts");
    expect(said).toBe(
      [
        "Requests the pages lost in beforeAll: 1",
        "0.0 s  page 2  GET /session: net::ERR_NETWORK_CHANGED",
        "What its pages showed:",
        "page 1  /: Atividade | …",
        "page 2  /session: Conectores | …",
        "Requests the pages lost in beforeAll: 1",
        "0.0 s  page 1  GET /: net::ERR_NETWORK_CHANGED",
        "What its pages showed:",
        "page 1  /: Quem saiu | …",
        "",
      ].join("\n")
    );
    expect(tests).toMatchObject({ numPassedTests: 1, numPendingTests: 3 });
  });

  it("does the same when the setup is the whole file's", () => {
    const { said, tests } = run("in-file.ts");
    expect(said).toBe(
      [
        "Requests the pages lost in beforeAll: 1",
        "0.0 s  page 1  GET /: net::ERR_NETWORK_CHANGED",
        "What its pages showed:",
        "page 1  /: Canais | …",
        "",
      ].join("\n")
    );
    expect(tests).toMatchObject({ numPassedTests: 0, numPendingTests: 1 });
  });
});
