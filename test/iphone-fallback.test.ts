import { readFileSync } from "node:fs";

import { expect, test, vi } from "vitest";
import { parse } from "yaml";

import { fallback } from "../scripts/iphone-fallback.ts";

const app = "a".repeat(24);
const team = "b".repeat(24);
const sha = "c".repeat(40);
const build = "d".repeat(24);
const repo = "hdoria/popos";
const git = `https://api.github.com/repos/${repo}`;
const cm = "https://codemagic.io/api/v3";
const label = `iphone-${sha}`;
const query = `/teams/${team}/builds?app_id=${app}&workflow_id=iphone-core&label=${label}`;
const capacity = {
  annotation_level: "failure",
  message:
    "The job was not acquired by Runner of type hosted even after multiple attempts",
};
const android = { name: "Android", conclusion: "success" };
const iphone = {
  name: "iPhone (Core)",
  conclusion: "cancelled",
  steps: [],
  check_run_url: `${git}/check-runs/22`,
};
const run = {
  id: 7,
  name: "Mobile",
  path: ".github/workflows/mobile.yml",
  run_attempt: 2,
  event: "pull_request",
  head_repository: { full_name: repo },
  head_sha: sha,
  head_branch: "fix/mobile",
  conclusion: "failure",
  pull_requests: [{ number: 8 }],
};

const openPulls = "/pulls?state=open&head=hdoria%3Afix%2Fmobile&per_page=100";
const currentPull = {
  number: 8,
  state: "open",
  head: { sha, ref: run.head_branch, repo: { full_name: repo } },
};

function setup() {
  const replies = new Map<string, unknown>([
    [
      "/actions/runs/7/attempts/1/jobs?per_page=100",
      { jobs: [android, { ...iphone, check_run_url: `${git}/check-runs/11` }] },
    ],
    ["/actions/runs/7/attempts/2/jobs?per_page=100", { jobs: [iphone] }],
    ["/check-runs/11/annotations", [capacity]],
    ["/check-runs/22/annotations", [capacity]],
    [openPulls, [currentPull]],
    ["/contents/codemagic.yaml?ref=main", { sha: "e".repeat(40) }],
    [`/contents/codemagic.yaml?ref=${sha}`, { sha: "e".repeat(40) }],
    ["/branches/main", { commit: { sha } }],
    [
      `/apps/${app}`,
      {
        data: {
          team_id: team,
          repository: { provider: "github", url: `https://github.com/${repo}` },
        },
      },
    ],
    [query, { data: [] }],
    [`/apps/${app}/builds`, { data: { id: build } }],
  ]);
  const requests: unknown[] = [];
  const request = vi.fn<
    (url: string, options: RequestInit) => Promise<Response>
  >(async (url: string, options: RequestInit) => {
    const github = url.startsWith(git);
    const path = url.slice((github ? git : cm).length);
    expect(options.headers).toStrictEqual(
      github
        ? { Authorization: "Bearer github" }
        : { "x-auth-token": "codemagic", "Content-Type": "application/json" }
    );
    expect(options.signal).toBeInstanceOf(AbortSignal);
    if (options.method === "POST") {
      if (typeof options.body !== "string") {
        throw new TypeError("Missing request body");
      }
      requests.push(JSON.parse(options.body));
    }
    const reply = replies.get(path);
    if (reply instanceof Error) {
      replies.set(query, { data: [{ id: build }] });
      throw reply;
    }
    if (reply instanceof Response) {
      return reply;
    }
    if (reply === undefined) {
      throw new Error("Unexpected request");
    }
    return Response.json(reply);
  });
  const start = async (event: unknown = run, token = "codemagic") =>
    await fallback(event, { app, repo, token, github: "github" }, request);
  return { replies, requests, request, start };
}

test("only two confirmed Mac shortages start one pinned iPhone build", async () => {
  const { start, requests } = setup();
  await expect(start()).resolves.toBe("handled");
  expect(requests).toStrictEqual([
    {
      workflow_id: "iphone-core",
      branch: run.head_branch,
      labels: [label],
      inputs: { sha },
    },
  ]);
});

test("a current push to main can use the same fallback", async () => {
  const { start, requests } = setup();
  await expect(
    start({
      ...run,
      event: "push",
      head_branch: "main",
      pull_requests: [],
    })
  ).resolves.toBe("handled");
  expect(requests).toHaveLength(1);
});

test.each([
  { run_attempt: 1 },
  { run_attempt: 3 },
  { name: "CI" },
  { path: "another.yml" },
  { conclusion: "cancelled" },
  { event: "push" },
  { head_repository: { full_name: "fork/popos" } },
  { head_sha: "bad" },
  { pull_requests: [] },
])("no Codemagic request outside eligible Mobile runs %j", async (change) => {
  const { start, request } = setup();
  await expect(start({ ...run, ...change })).resolves.toBe("rerun");
  expect(request).not.toHaveBeenCalled();
});

test("without credentials leave the GitHub retry in place", async () => {
  const { start, request } = setup();
  await expect(start(run, "")).resolves.toBe("rerun");
  expect(request).not.toHaveBeenCalled();
});

test.each([
  ["/check-runs/11/annotations", []],
  [
    "/check-runs/22/annotations",
    [{ ...capacity, message: "Cancelled by user" }],
  ],
  [
    "/actions/runs/7/attempts/1/jobs?per_page=100",
    { jobs: [{ ...android, conclusion: "failure" }, iphone] },
  ],
  [
    "/actions/runs/7/attempts/2/jobs?per_page=100",
    { jobs: [{ ...iphone, steps: [{}] }] },
  ],
  [
    "/actions/runs/7/attempts/2/jobs?per_page=100",
    { jobs: [{ ...iphone, conclusion: "failure" }] },
  ],
  [
    "/actions/runs/7/attempts/2/jobs?per_page=100",
    { jobs: [{ ...iphone, name: "Android" }] },
  ],
  ["/actions/runs/7/attempts/2/jobs?per_page=100", { jobs: [android] }],
] as const)(
  "no build for an unconfirmed shortage at %s",
  async (path, reply) => {
    const { start, replies, requests } = setup();
    replies.set(path, reply);
    await expect(start()).resolves.toBe("rerun");
    expect(requests).toStrictEqual([]);
  }
);

test.each([{ state: "closed" }, { state: "open", head: { sha: "outdated" } }])(
  "skip stale PR %j",
  async (pr) => {
    const { start, replies, requests } = setup();
    replies.set(openPulls, [{ ...currentPull, ...pr }]);
    await expect(start()).resolves.toBe("handled");
    expect(requests).toStrictEqual([]);
  }
);

test("a duplicate delivery finds the previous build", async () => {
  const { start, replies, requests } = setup();
  replies.set(query, { data: [{ id: build }] });
  await expect(start()).resolves.toBe("handled");
  expect(requests).toStrictEqual([]);
});

test("a lost response is reconciled by label without a second POST", async () => {
  const { start, replies, requests } = setup();
  replies.set(`/apps/${app}/builds`, new Error("private response"));
  await expect(start()).resolves.toBe("handled");
  expect(requests).toHaveLength(1);
});

test.each([
  [402, "refused (HTTP 402)"],
  [403, "refused"],
  [503, "confirm"],
] as const)("a %i is reported without service text", async (code, message) => {
  const { start, replies, requests } = setup();
  replies.set(
    `/apps/${app}/builds`,
    new Response("private response", { status: code })
  );
  await expect(start()).rejects.toThrow(message);
  expect(requests).toHaveLength(1);
});

test.each([
  [
    `/apps/${app}`,
    {
      data: {
        team_id: team,
        repository: {
          provider: "github",
          url: "https://github.com/another/repo",
        },
      },
    },
  ],
  [query, { data: null }],
] as const)(
  "do not start a build with bad metadata at %s",
  async (path, reply) => {
    const { start, replies, requests } = setup();
    replies.set(path, reply);
    await expect(start()).rejects.toThrow(/Codemagic app|read builds/u);
    expect(requests).toStrictEqual([]);
  }
);

test("the API-only M2 job checks the requested commit before both Mobile commands", () => {
  const file = readFileSync("codemagic.yaml", "utf-8");
  const config: unknown = parse(file);
  expect(config).toMatchObject({
    workflows: {
      "iphone-core": { instance_type: "mac_mini_m2", max_build_duration: 20 },
    },
  });
  expect(file).not.toContain("triggering:");
  expect(file).toMatch(
    /git rev-parse HEAD[\s\S]*cd mobile\/ios\/Core[\s\S]*swift test[\s\S]*\.\.\/scripts\/typecheck\.sh/u
  );
});

test("GitHub can return null steps for a job it never placed", async () => {
  const { start, replies, requests } = setup();
  replies.set("/actions/runs/7/attempts/2/jobs?per_page=100", {
    jobs: [{ id: 22, name: iphone.name, conclusion: "cancelled", steps: null }],
  });
  await expect(start()).resolves.toBe("handled");
  expect(requests).toHaveLength(1);
});

test("a branch with a different Codemagic workflow keeps the GitHub retry", async () => {
  const { start, replies, requests } = setup();
  replies.set(`/contents/codemagic.yaml?ref=${sha}`, { sha: "f".repeat(40) });
  await expect(start()).resolves.toBe("rerun");
  expect(requests).toStrictEqual([]);
});

test("a stale first association cannot hide the open PR for this head", async () => {
  const { start, replies, requests } = setup();
  replies.set(openPulls, [
    { ...currentPull, number: 7, state: "closed" },
    currentPull,
  ]);
  await expect(
    start({ ...run, pull_requests: [{ number: 7 }, { number: 8 }] })
  ).resolves.toBe("handled");
  expect(requests).toHaveLength(1);
});

test("only setup failures can fall through to the GitHub retry", () => {
  const workflow: unknown = parse(
    readFileSync(".github/workflows/ci-rerun.yml", "utf-8")
  );
  expect(workflow).toMatchObject({
    jobs: {
      rerun: {
        steps: [
          { id: "retry" },
          { id: "trusted", "continue-on-error": true },
          {
            id: "node",
            if: "steps.trusted.outcome == 'success'",
            "continue-on-error": true,
          },
          { id: "mac", if: "steps.node.outcome == 'success'" },
          {
            name: "Retry on GitHub",
            if: "steps.retry.outputs.needed == 'true' && (steps.mac.outcome == 'skipped' || steps.mac.outputs.decision == 'rerun')",
          },
        ],
      },
    },
  });
});

test.each([
  { number: 9 },
  { head: { ...currentPull.head, ref: "other" } },
  { head: { ...currentPull.head, repo: { full_name: "fork/popos" } } },
])("ignore unrelated open PRs for the same commit %j", async (change) => {
  const { start, replies, requests } = setup();
  replies.set(openPulls, [{ ...currentPull, ...change }]);
  await expect(start()).resolves.toBe("handled");
  expect(requests).toStrictEqual([]);
});

test("an incomplete GitHub response cannot confirm the PR is stale", async () => {
  const { start, replies, requests } = setup();
  replies.set(
    openPulls,
    Array.from({ length: 100 }, (_, i) => ({ ...currentPull, number: 100 + i }))
  );
  await expect(start()).rejects.toThrow("Incomplete pull request list");
  expect(requests).toStrictEqual([]);
});
