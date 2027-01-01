// Starts the report service (docs/report-database.md) from one private folder:
// what it may answer, the database's address and the token of whoever asks.
// Everything is checked before the door opens, and what is wrong is said
// without a secret, an address or the database's words.
import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { ACCOUNT_PROBLEMS } from "./account";
import { AddressError, addressOf } from "./address";
import { catalogOf, CatalogError } from "./catalog";
import type { Catalog } from "./catalog";
import { ReportDatabase } from "./database";
import { reportsDoor } from "./door";
import type { Logged } from "./door";
import { ReadError } from "./read-error";

// Said to whoever starts it, as it is.
export class StartError extends Error {
  override name = "StartError";
}

// The chat server's own settings. Whoever gives this service that environment
// gives it the key to the installation too.
const NOT_OURS = [
  "TUCANO_DATABASE_DIR",
  "TUCANO_DATABASE_MIGRATION_URL",
  "TUCANO_DATABASE_URL",
  "TUCANO_INSTALLATION_ID",
];
// Takes out of an environment what pg reads by itself (PGOPTIONS, PGHOST): it
// would be another program's.
export function forgetOthers(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (name.startsWith("PG")) {
      Reflect.deleteProperty(env, name);
    }
  }
}

const LARGEST = 256_000;
const FILE_MS = 3000;
// Besides a reading's own time, before what is still open is cut.
const LAST_MS = 1500;
const TOKEN = /^[\u0021-\u007E]{32,512}$/u;

async function fileOf(folder: string, name: string): Promise<string> {
  const at = path.join(folder, name);
  try {
    const info = await stat(at);
    if (info.isFile() && info.size <= LARGEST) {
      return await readFile(at, {
        encoding: "utf-8",
        signal: AbortSignal.timeout(FILE_MS),
      });
    }
  } catch {
    throw new StartError(`${name} can't be read in PLIK_REPORTS_DIR`);
  }
  throw new StartError(`${name} is not a file, or is too large`);
}

async function optional(
  folder: string,
  name: string
): Promise<string | undefined> {
  try {
    await stat(path.join(folder, name));
  } catch {
    return undefined;
  }
  return await fileOf(folder, name);
}

function catalogIn(text: string): Catalog {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new StartError("reports.json is not JSON");
  }
  try {
    return catalogOf(input);
  } catch (error) {
    throw error instanceof CatalogError
      ? new StartError(`reports.json: ${error.message}`)
      : error;
  }
}

function databaseFor(
  address: string,
  ca: string | undefined,
  catalog: Catalog
): ReportDatabase {
  try {
    return new ReportDatabase(addressOf(address, ca), catalog);
  } catch (error) {
    throw error instanceof AddressError
      ? new StartError(`database-url ${error.message}`)
      : error;
  }
}

async function checked(
  database: ReportDatabase,
  { reports }: Catalog
): Promise<void> {
  const { problem, which } = await database.account();
  if (problem !== undefined) {
    const named =
      problem === "reads" || problem === "writes"
        ? `: ${JSON.stringify(which).slice(0, 400)}`
        : "";
    throw new StartError(
      `The account in database-url ${ACCOUNT_PROBLEMS[problem]}${named}. Give it an account of its own that only reads the views in reports.json (docs/report-database.md)`
    );
  }
  for (const report of reports) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one at a time: it is somebody's database
    const taken = await database.takes(report);
    if (!taken) {
      throw new StartError(
        `The database doesn't take the report ${report.name}: check that its view and columns exist, that the account may read them and that each filter's type is its column's own`
      );
    }
  }
}

// Where it listens. An empty setting is one that isn't there: taken as it is,
// it would open the door on every address.
export function placeOf(env: NodeJS.ProcessEnv): {
  host: string;
  port: number;
} {
  const set = (name: string, unset: string): string => {
    const value = env[name] ?? "";
    return value === "" ? unset : value;
  };
  const port = Number(set("PLIK_REPORTS_PORT", "7337"));
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new StartError("PLIK_REPORTS_PORT must be a port");
  }
  return { host: set("PLIK_REPORTS_HOST", "127.0.0.1"), port };
}

export interface Running {
  close: () => Promise<void>;
  port: number;
}

export async function startReports(
  env: NodeJS.ProcessEnv,
  log: (line: Logged) => void
): Promise<Running> {
  const theirs = NOT_OURS.filter((name) => (env[name] ?? "") !== "");
  if (theirs.length > 0) {
    throw new StartError(
      `${theirs.join(", ")} set: this is a Plik server's environment. Start the report service with its own, and never on the installation's database`
    );
  }
  const folder = env.PLIK_REPORTS_DIR ?? "";
  if (!path.isAbsolute(folder)) {
    throw new StartError("PLIK_REPORTS_DIR must be a folder's whole path");
  }
  const at = placeOf(env);
  const catalog = catalogIn(await fileOf(folder, "reports.json"));
  const written = await fileOf(folder, "token");
  const token = written.trim();
  if (!TOKEN.test(token)) {
    throw new StartError(
      "token must have 32 to 512 letters, digits or signs, with no space"
    );
  }
  const database = databaseFor(
    await fileOf(folder, "database-url"),
    await optional(folder, "ca.pem"),
    catalog
  );
  try {
    await checked(database, catalog);
    const door = reportsDoor({ catalog, database, log, token });
    door.listen(at.port, at.host);
    await once(door, "listening");
    const bound = door.address();
    return {
      async close() {
        const closed = once(door, "close");
        door.close();
        door.closeIdleConnections();
        // A reading on its way has its time to end. Someone who only keeps a
        // connection open doesn't hold the rest.
        const last = setTimeout(
          () => {
            door.closeAllConnections();
          },
          catalog.seconds * 1000 + LAST_MS
        );
        await closed;
        clearTimeout(last);
        await database.close();
      },
      port: typeof bound === "object" && bound !== null ? bound.port : at.port,
    };
  } catch (error) {
    await database.close();
    if (error instanceof ReadError) {
      throw new StartError(
        error.problem === "too_slow"
          ? "The database took too long to answer"
          : `The database doesn't answer with what is in database-url${error.code === undefined ? "" : ` (PostgreSQL says ${error.code})`}`
      );
    }
    throw error;
  }
}
