// workflow_run has privileges. Run only this script from the default branch, with
// no dependencies from the pull request. The Mac receives a SHA, never a token.
import { appendFileSync, readFileSync } from "node:fs";

interface Settings {
  app: string;
  github: string;
  repo: string;
  token: string;
}

type Request = (url: string, options: RequestInit) => Promise<Response>;
type Get = (path: string) => Promise<unknown>;

const workflow = "iphone-core";
const id = /^[0-9a-f]{24}$/u;
const gitSha = /^[0-9a-f]{40}$/u;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function candidate(event: unknown, repo: string) {
  const run = object(event);
  const { head_sha: sha, head_branch: branch } = run;
  if (
    run.name !== "Mobile" ||
    run.path !== ".github/workflows/mobile.yml" ||
    run.run_attempt !== 2 ||
    run.conclusion !== "failure" ||
    object(run.head_repository).full_name !== repo ||
    typeof sha !== "string" ||
    !gitSha.test(sha) ||
    typeof branch !== "string" ||
    !branch ||
    !positive(run.id)
  ) {
    return null;
  }
  if (run.event === "pull_request" && Array.isArray(run.pull_requests)) {
    const pulls = new Set(
      run.pull_requests.map((pr: unknown) => object(pr).number).filter(positive)
    );
    if (pulls.size > 0) {
      return { sha, branch, run: run.id, pulls };
    }
  }
  if (run.event === "push" && branch === "main") {
    return { sha, branch, run: run.id, pulls: undefined };
  }
  return null;
}

async function noMac(get: Get, run: number, attempt: number) {
  const { jobs } = object(
    await get(`/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`)
  );
  if (!Array.isArray(jobs) || jobs.length >= 100) {
    return false;
  }
  const pending = jobs
    .map(object)
    .filter((job) => job.conclusion !== "success");
  const [job] = pending;
  if (
    pending.length !== 1 ||
    job?.name !== "iPhone (Core)" ||
    job.conclusion !== "cancelled" ||
    (job.steps !== null &&
      job.steps !== undefined &&
      (!Array.isArray(job.steps) || job.steps.length !== 0))
  ) {
    return false;
  }
  const check =
    typeof job.check_run_url === "string"
      ? /\/check-runs\/(?<id>\d+)$/u.exec(job.check_run_url)?.groups?.id
      : job.id;

  if (typeof check !== "string" && !positive(check)) {
    return false;
  }
  const notes = await get(`/check-runs/${check}/annotations`);
  return (
    Array.isArray(notes) &&
    notes
      .map(object)
      .some(
        (note) =>
          note.annotation_level === "failure" &&
          typeof note.message === "string" &&
          note.message.startsWith(
            "The job was not acquired by Runner of type hosted"
          )
      )
  );
}

async function current(
  get: Get,
  target: NonNullable<ReturnType<typeof candidate>>,
  repo: string
) {
  if (target.pulls === undefined) {
    return (
      object(object(await get("/branches/main")).commit).sha === target.sha
    );
  }
  // A run can be associated with several PRs. Query the live branch once
  // and intersect the open PRs with the event, regardless of their order.
  const { pulls } = target;
  const query = new URLSearchParams({
    state: "open",
    head: `${repo.split("/")[0]}:${target.branch}`,
    per_page: "100",
  });
  const open = await get(`/pulls?${query.toString()}`);
  if (!Array.isArray(open)) {
    throw new TypeError("Could not read open pull requests.");
  }
  const matched = open.map(object).some((pr) => {
    const head = object(pr.head);
    return (
      positive(pr.number) &&
      pulls.has(pr.number) &&
      pr.state === "open" &&
      head.sha === target.sha &&
      head.ref === target.branch &&
      object(head.repo).full_name === repo
    );
  });
  if (!matched && open.length >= 100) {
    throw new RangeError("Incomplete pull request list.");
  }
  return matched;
}

class FallbackError extends Error {
  override name = "FallbackError";
  readonly refused: boolean;

  constructor(status: number | null, cause?: unknown) {
    super(
      status === null
        ? "Could not confirm the Codemagic build."
        : `Request refused (HTTP ${status}).`,
      { cause }
    );
    this.refused = status !== null;
  }
}

function client(
  request: Request,
  base: string,
  headers: Record<string, string>
) {
  return async (path: string, body?: Record<string, unknown>) => {
    const response = await request(base + path, {
      method: body ? "POST" : "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408
      ) {
        throw new FallbackError(response.status);
      }
      throw new Error("Service unavailable.");
    }
    const value: unknown = await response.json();
    return value;
  };
}

function buildId(value: unknown) {
  const result = object(value).id;
  if (typeof result !== "string" || !id.test(result)) {
    throw new Error("Missing build ID.");
  }
  return result;
}

async function findBuild(get: Get, settings: Settings, sha: string) {
  const { app, repo } = settings;
  const data = object(object(await get(`/apps/${app}`)).data);
  const repository = object(data.repository);
  const team = data.team_id;
  if (
    repository.provider !== "github" ||
    repository.url !== `https://github.com/${repo}` ||
    typeof team !== "string" ||
    !id.test(team)
  ) {
    throw new Error("Check the Codemagic app and repository.");
  }
  const path = `/teams/${team}/builds?app_id=${app}&workflow_id=${workflow}&label=iphone-${sha}`;
  return async () => {
    const builds = object(await get(path)).data;
    if (!Array.isArray(builds)) {
      throw new TypeError("Could not read builds.");
    }
    if (builds.length === 0) {
      return null;
    }
    return buildId(builds[0]);
  };
}

export async function fallback(
  event: unknown,
  settings: Settings,
  request: Request = fetch
) {
  const { repo, github, token, app } = settings;
  const target = candidate(event, repo);
  if (!target || !token || !id.test(app) || !github) {
    return "rerun";
  }
  const get = client(request, `https://api.github.com/repos/${repo}`, {
    Authorization: `Bearer ${github}`,
  });
  if (
    !(await noMac(get, target.run, 1)) ||
    !(await noMac(get, target.run, 2))
  ) {
    return "rerun";
  }
  if (!(await current(get, target, repo))) {
    return "handled";
  }
  // Branch builds load their own YAML. Older branches or changes to the
  // paid workflow itself must use GitHub until they match main.
  const config = "/contents/codemagic.yaml?ref=";
  const trusted = object(await get(`${config}main`)).sha;
  if (
    typeof trusted !== "string" ||
    !gitSha.test(trusted) ||
    object(await get(config + target.sha)).sha !== trusted
  ) {
    return "rerun";
  }
  const cm = client(request, "https://codemagic.io/api/v3", {
    "x-auth-token": token,
    "Content-Type": "application/json",
  });
  const { branch, sha } = target;
  const lookup = await findBuild(cm, settings, sha);
  let build = await lookup();
  if (build === null) {
    try {
      const started = await cm(`/apps/${app}/builds`, {
        workflow_id: workflow,
        branch,
        labels: [`iphone-${sha}`],
        inputs: { sha },
      });
      build = buildId(object(started).data);
    } catch (error) {
      if (error instanceof FallbackError) {
        throw error;
      }
      // A timed-out POST may already have reserved a paid Mac.
      build = await lookup().catch(() => null);
      if (build === null) {
        throw new FallbackError(null, error);
      }
    }
  }
  console.log(`iPhone checks: https://codemagic.io/app/${app}/build/${build}`);
  return "handled";
}

if (import.meta.main) {
  const { env } = process;
  let decision = "rerun";
  try {
    const payload: unknown = JSON.parse(
      readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf-8")
    );
    decision = await fallback(object(payload).workflow_run, {
      app: env.CODEMAGIC_APP_ID ?? "",
      token: env.CODEMAGIC_API_TOKEN ?? "",
      github: env.GH_TOKEN ?? "",
      repo: env.GITHUB_REPOSITORY ?? "",
    });
  } catch (error) {
    if (error instanceof FallbackError && !error.refused) {
      console.error(error.message);
      process.exitCode = 1;
    } else {
      const reason =
        error instanceof FallbackError
          ? error.message
          : "Fallback unavailable.";
      console.warn(`::warning::${reason} Retrying on GitHub.`);
    }
  }
  if (process.exitCode === undefined) {
    appendFileSync(env.GITHUB_OUTPUT ?? "", `decision=${decision}\n`);
  }
}
