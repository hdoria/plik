// How every installation of this host is, in one table (docs/new-client.md,
// "See how they all are"). It changes nothing, and reads only states, sizes,
// counts and ages: never a message, a name or a document. It runs on the host,
// as whoever controls Docker, so no installation can ask about another.
//   npm run installations
//   npm run installations -- --json
//   npm run installations -- --alert
//   npm run installations -- --panel
import { existsSync, readdirSync, realpathSync, statfsSync } from "node:fs";
import { parseArgs } from "node:util";

import { alert, alertTest } from "./alerts";
import { command, copiesOf, NOT_SENT } from "./backup";
import {
  checkBrand,
  checkRoot,
  DATABASE,
  isSlug,
  layoutOf,
  proxyAt,
  readEnv,
  slugsIn,
} from "./installation";
import type { Env, Layout } from "./installation";
import {
  askHttps,
  defaultRoot,
  dockerUntil,
  lines,
  REPO,
  rootFlag,
  UsageError,
} from "./new-client";
import type { Docker } from "./new-client";
import { summaryFrom, summaryOfFailure, tellPanel } from "./panel";

export const USAGE = `Usage: npm run installations -- [options]

Shows how every installation of this host is: its version, server, database, waiting replies, backup and site, and the
disk they share. Ends with 1 when something is wrong, so a monitor can run it. It changes nothing and reads no content.

  --json               the same, for a program
  --max-hours <n>      how old the newest backup may be (24)
  --min-free <n>       how much of the disk must be free, in percent (10)
  --alert              the same, for a timer: also sends one email when something goes wrong and one when it is over. It
                       ends with 1 only when it could not do that
  --alert-test         sends an email that only says it is a test
  --panel              also tells the team's panel (docs/installations-panel.md), and ends with 1 when it could not.
                       With --alert, the panel changes nothing of how it ends
  --root <folder>      where installations keep their files (~/.config/popos/installations)`;

const HOUR = 3_600_000;
const MINUTE = 60_000;
// One that doesn't answer must not hold the others.
const LIMIT = 30_000;
// An agent's reply starts within seconds. One waiting this long is stuck.
const STUCK = 10 * MINUTE;

// The text of a problem has ages, counts and sizes, which change at every run.
// Its kind is what it is about, and stays the same.
interface Problem {
  kind: string;
  text: string;
}

interface Found {
  problems: string[];
  // The kind of each problem, in the same order.
  kinds: string[];
  // The kinds that this run could not look at, which doesn't make them well.
  unchecked: string[];
}

// `null` is what wasn't measured, and a problem says why.
export interface InstallationStatus extends Found {
  slug: string;
  url: string | null;
  // The image its server runs, which a failed change can leave behind the one
  // in the settings. `null` when it has no server.
  image: string | null;
  // "healthy", or what Docker says of the container.
  server: string;
  database: string;
  databaseBytes: number | null;
  replies: { waiting: number; running: number; oldestMs: number } | null;
  // The newest good copy, or why there is none.
  backupAt: number | "never" | "damaged" | null;
}

// Its own problems are those of the host, not of one installation.
export interface HostStatus extends Found {
  checkedAt: number;
  disk: { freeBytes: number; totalBytes: number } | null;
  installations: InstallationStatus[];
}

// Nothing could be measured. `kind` is as a problem's.
export class UnmeasuredError extends Error {
  readonly kind: string;
  override name = "UnmeasuredError";
  readonly slugs: string[];

  constructor(
    kind: string,
    slugs: string[],
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.kind = kind;
    this.slugs = slugs;
  }
}

export interface Deps {
  docker: (signal: AbortSignal) => Docker;
  now: () => number;
  signal: AbortSignal;
  // How long the host, and then each installation, may take: 30 seconds unless
  // a test says less.
  limitMs?: number;
  // Why a site doesn't answer with its own brand, if it doesn't.
  site: typeof askHttps;
}

export interface Limits {
  maxHours: number;
  minFree: number;
}

interface Container {
  id: string;
  project: string;
  service: string;
  image: string;
  said: string;
}

const HEALTHY = "healthy";
const saying = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replaceAll(
    /\s*\n\s*/gu,
    " "
  );

// What ran out of its time was not interrupted by anyone.
const whyNot = (error: unknown, time: AbortSignal, limit: number): string =>
  time.aborted ? `no answer in ${limit / 1000} seconds` : saying(error);

// "Up 3 hours (healthy)" says it all in one word. Anything else is shown as is.
const health = (status: string): string =>
  /^Up .*\(healthy\)$/u.test(status) ? HEALTHY : status;

const label = (name: string): string =>
  `{{.Label "com.docker.compose.${name}"}}`;

async function containersOn(run: Docker): Promise<Container[]> {
  const listed = await run([
    "ps",
    "--all",
    "--no-trunc",
    "--filter",
    "label=com.docker.compose.oneoff=False",
    "--format",
    `{{.ID}}\t${label("project")}\t${label("service")}\t{{.Image}}\t{{.Status}}`,
  ]);
  return lines(listed).map((line) => {
    const [id = "", project = "", service = "", image = "", status = ""] =
      line.split("\t");
    return { id, image, project, said: health(status), service };
  });
}

// A replacement that was cut short leaves two: the one that works counts.
function pick(
  containers: Container[],
  project: string,
  service: string
): Container | undefined {
  const all = containers.filter(
    (c) => c.project === project && c.service === service
  );
  return all.find((c) => c.said === HEALTHY) ?? all[0];
}

// The disk with Docker's volumes. On a Mac it is inside Docker's own machine,
// where only a container sees it. Never another project's: it isn't ours to
// enter.
async function diskOf(
  run: Docker,
  containers: Container[],
  slugs: string[]
): Promise<HostStatus["disk"]> {
  const folder = await run(["info", "--format", "{{.DockerRootDir}}"]);
  if (existsSync(folder)) {
    const { bavail, blocks, bsize } = statfsSync(folder);
    return { freeBytes: bavail * bsize, totalBytes: blocks * bsize };
  }
  const inside = containers.find(
    (c) =>
      c.service === "database" &&
      c.said === HEALTHY &&
      slugs.some((slug) => c.project === `popos-${slug}`)
  );
  if (!inside) {
    return null;
  }
  const said = await run([
    "exec",
    inside.id,
    "df",
    "-Pk",
    "/var/lib/postgresql",
  ]);
  const [, total, , free] = (lines(said).at(-1) ?? "").split(/\s+/u);
  const kilobytes = [Number(free), Number(total)];
  return kilobytes.every((n) => Number.isFinite(n) && n >= 0)
    ? { freeBytes: Number(free) * 1024, totalBytes: Number(total) * 1024 }
    : null;
}

export const gigabytes = (bytes: number): string =>
  `${(bytes / 1e9).toFixed(1)} GB`;

function diskLine(disk: { freeBytes: number; totalBytes: number }): string {
  const percent = Math.floor((disk.freeBytes / disk.totalBytes) * 100);
  return `${gigabytes(disk.freeBytes)} free of ${gigabytes(disk.totalBytes)} (${percent}%)`;
}

// Sizes, counts and an age, and nothing anyone wrote.
export const COUNTS = `SELECT pg_database_size(current_database()),
  count(*) FILTER (WHERE status = 'pending'),
  count(*) FILTER (WHERE status = 'running'),
  greatest(0, extract(epoch FROM now()) * 1000 - min(created_at) FILTER (WHERE status = 'pending'))::bigint
  FROM agent_replies WHERE status IN ('pending', 'running')`;

async function countsOf(
  run: Docker,
  database: string
): Promise<{
  bytes: number;
  replies: NonNullable<InstallationStatus["replies"]>;
}> {
  const said = await run([
    "exec",
    "--env",
    "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10000",
    database,
    "psql",
    "-X",
    "-A",
    "-t",
    "-q",
    "-U",
    "postgres",
    "-d",
    DATABASE,
    "-c",
    COUNTS,
  ]);
  const [bytes, waiting, running, oldestMs] = said
    .split("|")
    .map((n) => (/^\d+$/u.test(n) ? Number(n) : undefined));
  if (
    bytes === undefined ||
    waiting === undefined ||
    running === undefined ||
    oldestMs === undefined
  ) {
    throw new Error("it gave no counts");
  }
  return { bytes, replies: { oldestMs, running, waiting } };
}

async function siteProblem(
  run: Docker,
  d: Deps,
  o: {
    containers: Container[];
    layout: Layout;
    settings: Env;
    signal: AbortSignal;
  }
): Promise<string | undefined> {
  const proxy = proxyAt(readEnv(o.layout.proxySettings));
  const domain = o.settings.POPOS_DOMAIN ?? "";
  const { name } = checkBrand(o.settings.POPOS_BRAND_DIR ?? "", REPO);
  const caddy = pick(o.containers, proxy.name, "caddy");
  // Its own authority signs for a private network and behind a tunnel.
  const own = proxy.tunnel || o.settings.POPOS_TLS === "internal";
  const ca =
    own && caddy
      ? await run([
          "exec",
          caddy.id,
          "cat",
          "/data/caddy/pki/authorities/local/root.crt",
        ])
      : undefined;
  const why = await d.site({
    ...proxy.https,
    ca,
    domain,
    name,
    signal: o.signal,
  });
  // One that answers a byte at a time must not hold what the others need told.
  o.signal.throwIfAborted();
  return why;
}

// What one look can find, for when it can't be made.
const OF_DATABASE = ["database-unchecked", "replies"];
const OF_SITE = ["site-unchecked", "site"];
const OF_BRAND = ["backup-lacks", "backup-brand"];
const OFF_HOST = ["backup-off-the-host", "registry-off-the-host"];
const OF_BACKUP = [
  "backup-unchecked",
  "backup",
  "registry-copy",
  "who-may-do-what",
  "backup-destination",
  ...OFF_HOST,
  ...OF_BRAND,
];

const split = (
  found: Problem[],
  unchecked: string[]
): Pick<Found, "kinds" | "problems" | "unchecked"> => ({
  kinds: found.map(({ kind }) => kind),
  problems: found.map(({ text }) => text),
  unchecked,
});

const hours = (ms: number): string => `${(ms / HOUR).toFixed(1)} h`;

function backupProblems(
  slug: string,
  root: string,
  o: { maxHours: number; now: number }
): {
  at: number | "never" | "damaged";
  problems: Problem[];
  unchecked: string[];
} {
  const { rows, sends } = copiesOf(slug, root, o);
  const problems: Problem[] = rows
    // Without a destination nothing is off the host, which is said once.
    .filter((row) => !row.ok && (sends || !row.what.endsWith("off the host")))
    .map(({ at, damaged, what }) => {
      const kind = what.replaceAll(" ", "-");
      if (damaged) {
        return {
          kind,
          text: `${what}: ${damaged.dir}, the newest one, is damaged: ${damaged.problem}`,
        };
      }
      return {
        kind,
        text:
          at === undefined
            ? `${what}: never made`
            : `${what}: the newest good copy is ${hours(o.now - at)} old`,
      };
    });
  for (const { brandRefused, lacks, what } of rows) {
    if (lacks) {
      problems.push({
        kind: "backup-lacks",
        text: `${what}: the newest one lacks ${lacks.join(", ")}, which its brand.json names`,
      });
    }
    if (brandRefused) {
      problems.push({
        kind: "backup-brand",
        text: `${what}: the version that made the newest one refuses the brand in it. This says why and makes another: npm run backup -- run ${slug}${rootFlag(root)}`,
      });
    }
  }
  if (!sends) {
    problems.push({ kind: "backup-destination", text: NOT_SENT });
  }
  return {
    at: rows[0]?.at ?? (rows[0]?.damaged ? "damaged" : "never"),
    problems,
    unchecked: [
      ...(sends ? [] : OFF_HOST),
      // Only a whole copy says what it lacks.
      ...(rows[0]?.at === undefined ? OF_BRAND : []),
    ],
  };
}

// The tag says the version and the commit. The rest of the name is the same.
export const version = (image: string | null): string =>
  /:(?<tag>[\w.-]+)(?:@|$)/u.exec(image ?? "")?.groups?.tag ?? image ?? "-";

async function look(
  slug: string,
  root: string,
  containers: Container[],
  limits: Limits,
  d: Deps
): Promise<InstallationStatus> {
  const limit = d.limitMs ?? LIMIT;
  const time = AbortSignal.timeout(limit);
  const signal = AbortSignal.any([d.signal, time]);
  const run = d.docker(signal);
  const layout = layoutOf(root, slug);
  // An update that stopped halfway is ended by its own command, and new-client
  // refuses it.
  const updating = existsSync(layout.update);
  const again = `Run: npm run ${updating ? "update" : "new-client"} -- ${slug}${rootFlag(root)}`;
  const server = pick(containers, `popos-${slug}`, "server");
  const database = pick(containers, `popos-${slug}`, "database");
  const unchecked: string[] = [];
  const status: Omit<InstallationStatus, keyof Found> = {
    backupAt: null,
    database: database?.said ?? "missing",
    databaseBytes: null,
    image: server?.image ?? null,
    replies: null,
    server: server?.said ?? "missing",
    slug,
    url: null,
  };
  // What can't be read is a problem of this one, and the rest is still shown.
  const check = async (
    what: string,
    fn: () => Promise<Problem[]> | Problem[],
    [kind = what, ...others]: string[] = []
  ): Promise<Problem[]> => {
    try {
      return await fn();
    } catch (error) {
      d.signal.throwIfAborted();
      unchecked.push(...others);
      return [{ kind, text: `${what}: ${whyNot(error, time, limit)}` }];
    }
  };

  const seen: Problem[] = (["server", "database"] as const)
    .filter((what) => status[what] !== HEALTHY)
    .map((what) => ({ kind: what, text: `${what}: ${status[what]}` }));
  if (updating) {
    seen.unshift({
      kind: "update",
      text: `update: under way, or one that did not finish. If it is not running: npm run update -- ${slug}${rootFlag(root)}`,
    });
  }
  let settings: Env = {};
  const unset = await check("settings", () => {
    if (!existsSync(layout.settings)) {
      return [
        {
          kind: "settings",
          text: `settings: ${layout.settings} is missing or can't be reached`,
        },
      ];
    }
    settings = readEnv(layout.settings);
    return settings.POPOS_INSTALLED === "yes"
      ? []
      : [{ kind: "unfinished", text: `never finished. ${again}` }];
  });
  status.url = settings.POPOS_URL ?? null;
  if (unset.length > 0) {
    unchecked.push("version", ...OF_DATABASE, ...OF_SITE, ...OF_BACKUP);
    if (unset.some(({ kind }) => kind === "settings")) {
      unchecked.push("unfinished");
    }
    return { ...status, ...split([...unset, ...seen], unchecked) };
  }

  const asked = settings.POPOS_IMAGE;
  if (!server || asked === undefined) {
    unchecked.push("version");
  } else if (server.image !== asked) {
    seen.push({
      kind: "version",
      text: `version: runs ${version(server.image)}, and its settings say ${version(asked)}. ${again}`,
    });
  }
  const found = await Promise.all([
    check(
      "database",
      async () => {
        if (database?.said !== HEALTHY) {
          unchecked.push(...OF_DATABASE);
          return [];
        }
        const { bytes, replies } = await countsOf(run, database.id);
        Object.assign(status, { databaseBytes: bytes, replies });
        return replies.oldestMs > STUCK
          ? [
              {
                kind: "replies",
                text: `replies: one has waited ${Math.round(replies.oldestMs / MINUTE)} minutes for its agent`,
              },
            ]
          : [];
      },
      OF_DATABASE
    ),
    check(
      "site",
      async () => {
        const why = await siteProblem(run, d, {
          containers,
          layout,
          settings,
          signal,
        });
        return why === undefined
          ? []
          : [{ kind: "site", text: `site: ${status.url ?? "-"}: ${why}` }];
      },
      OF_SITE
    ),
    check(
      "backup",
      () => {
        const backup = backupProblems(slug, root, {
          maxHours: limits.maxHours,
          now: d.now(),
        });
        status.backupAt = backup.at;
        unchecked.push(...backup.unchecked);
        return backup.problems;
      },
      OF_BACKUP
    ),
  ]);
  return { ...status, ...split([...seen, ...found.flat()], unchecked) };
}

// Every folder with an installation's name counts, or one that lost its
// settings would leave the report without a word.
function foldersIn(root: string): string[] {
  const installed = slugsIn(root);
  return (existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [])
    .filter(
      (entry) =>
        installed.includes(entry.name) ||
        (isSlug(entry.name) && !entry.isFile())
    )
    .map(({ name }) => name);
}

export async function hostStatus(
  given: string,
  limits: Limits,
  d: Deps
): Promise<HostStatus> {
  const root = checkRoot(given);
  const slugs = foldersIn(root);
  if (slugs.length === 0) {
    // A monitor pointed at the wrong folder must not say that all is well.
    throw new UnmeasuredError(
      "empty",
      slugs,
      `There is no installation in ${root}`
    );
  }
  const limit = d.limitMs ?? LIMIT;
  const time = AbortSignal.timeout(limit);
  const run = d.docker(AbortSignal.any([d.signal, time]));
  let containers: Container[];
  try {
    containers = await containersOn(run);
  } catch (error) {
    d.signal.throwIfAborted();
    const why = error instanceof Error ? error.message : String(error);
    throw new UnmeasuredError(
      "docker",
      slugs,
      time.aborted ? `Docker: ${whyNot(error, time, limit)}` : why,
      { cause: error }
    );
  }
  const flag = rootFlag(root);
  const problems: Problem[] = readdirSync(root)
    .filter((name) => name.startsWith("_restoring-"))
    .map((name) => name.slice("_restoring-".length))
    .map((slug) => ({
      kind: `restore:${slug}`,
      text: `a restore of ${slug} did not finish. Run npm run restore again${flag && `, with${flag}`}`,
    }));
  let disk: HostStatus["disk"] = null;
  try {
    disk = await diskOf(run, containers, slugs);
    if (!disk) {
      problems.push({ kind: "disk-unchecked", text: "disk: not measured" });
    }
  } catch (error) {
    d.signal.throwIfAborted();
    problems.push({
      kind: "disk-unchecked",
      text: `disk: ${whyNot(error, time, limit)}`,
    });
  }
  if (disk && disk.freeBytes * 100 < disk.totalBytes * limits.minFree) {
    problems.push({ kind: "disk", text: `disk: ${diskLine(disk)}` });
  }
  const installations = await Promise.all(
    slugs.map(async (slug) => await look(slug, root, containers, limits, d))
  );
  return {
    checkedAt: d.now(),
    disk,
    installations,
    ...split(problems, disk ? [] : ["disk"]),
  };
}

function table(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0))
  );
  return rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd()
  );
}

export const wellIs = (host: HostStatus): boolean =>
  host.problems.length === 0 &&
  host.installations.every((one) => one.problems.length === 0);

function backupAge(at: InstallationStatus["backupAt"], now: number): string {
  if (at === null) {
    return "unknown";
  }
  return typeof at === "string" ? at : `${hours(now - at)} ago`;
}

export function report(host: HostStatus): string[] {
  const rows = host.installations.map((one) => [
    one.slug,
    version(one.image),
    one.server,
    one.databaseBytes === null
      ? one.database
      : `${one.database}, ${gigabytes(one.databaseBytes)}`,
    one.replies
      ? `${one.replies.waiting} waiting, ${one.replies.running} running`
      : "unknown",
    backupAge(one.backupAt, host.checkedAt),
    one.url ?? "unknown",
  ]);
  const wrong = [
    ...host.problems.map((what) => `PROBLEM ${what}`),
    ...host.installations.flatMap(({ problems, slug }) =>
      problems.map((what) => `PROBLEM ${slug}: ${what}`)
    ),
  ];
  return [
    ...table([
      [
        "INSTALLATION",
        "VERSION",
        "SERVER",
        "DATABASE",
        "REPLIES",
        "BACKUP",
        "ADDRESS",
      ],
      ...rows,
    ]),
    `Disk: ${host.disk ? diskLine(host.disk) : "not measured"}`,
    ...(wrong.length > 0 ? wrong : ["Nothing is wrong"]),
  ];
}

export function parseOptions(args: string[]): Limits & {
  alert: boolean;
  alertTest: boolean;
  json: boolean;
  panel: boolean;
  root: string;
} {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        alert: { type: "boolean" },
        "alert-test": { type: "boolean" },
        json: { type: "boolean" },
        "max-hours": { type: "string" },
        "min-free": { type: "string" },
        panel: { type: "boolean" },
        root: { type: "string" },
      },
    }));
  } catch (error) {
    throw new UsageError(saying(error), { cause: error });
  }
  if (values.alert === true && values["alert-test"] === true) {
    throw new UsageError("Give --alert or --alert-test, not both");
  }
  const maxHours = Number(values["max-hours"] ?? 24);
  if (!(maxHours > 0)) {
    throw new UsageError("--max-hours must be a number of hours");
  }
  const minFree = Number(values["min-free"] ?? 10);
  if (!(minFree >= 0 && minFree < 100)) {
    throw new UsageError("--min-free must be a percentage below 100");
  }
  return {
    alert: values.alert === true,
    alertTest: values["alert-test"] === true,
    json: values.json === true,
    maxHours,
    minFree,
    panel: values.panel === true,
    root: values.root ?? defaultRoot(),
  };
}

async function main(signal: AbortSignal): Promise<boolean> {
  const options = parseOptions(process.argv.slice(2));
  const d = {
    now: Date.now,
    runtime: process.env.RUNTIME_DIRECTORY,
    say: console.error,
    signal,
  };
  if (options.alertTest) {
    await alertTest(options.root, d);
    return true;
  }
  // What is on its way to the panel, which nothing else waits for.
  const telling: Promise<boolean>[] = [];
  const tell = (summary: ReturnType<typeof summaryOfFailure>): void => {
    if (options.panel) {
      telling.push(tellPanel(options.root, summary, d));
    }
  };
  const measure = async (): Promise<HostStatus> => {
    let host: HostStatus;
    try {
      host = await hostStatus(options.root, options, {
        docker: dockerUntil,
        now: Date.now,
        signal,
        site: askHttps,
      });
    } catch (error) {
      signal.throwIfAborted();
      tell(summaryOfFailure(error, { now: Date.now(), root: options.root }));
      throw error;
    }
    tell(summaryFrom(host, { root: options.root, versionOf: version }));
    console.log(
      options.json ? JSON.stringify(host, null, 2) : report(host).join("\n")
    );
    return host;
  };
  // What the panel has is told, also that nothing could be measured.
  const measureForPanel = async (): Promise<void> => {
    try {
      await measure();
    } catch (error) {
      signal.throwIfAborted();
      d.say(saying(error));
    }
  };
  try {
    if (options.alert) {
      try {
        return await alert(options.root, measure, d);
      } catch (error) {
        signal.throwIfAborted();
        // An email that isn't set up right ends it before anything is measured,
        // and the panel would take this server for one that went quiet.
        if (options.panel && telling.length === 0) {
          await measureForPanel();
        }
        throw error;
      }
    }
    if (!options.panel) {
      return wellIs(await measure());
    }
    await measureForPanel();
    const isTold = await Promise.all(telling);
    return isTold.every(Boolean);
  } finally {
    await Promise.all(telling);
  }
}

if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === import.meta.filename
) {
  await command(USAGE, main);
}
