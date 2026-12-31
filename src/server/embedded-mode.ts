// An installation whose database is inside the server's own process, in a folder: one person's computer, with nothing to
// install (docs/adr/0028). Everything after the database is open is as with a PostgreSQL server (postgres-mode.ts).
import { EmbeddedDatabase } from "../core/postgres/embedded/database";
import { installationOf } from "./postgres-mode";
import type { PostgresDatabase } from "./postgres-mode";

const FOLDER_SETTING = "TUCANO_DATABASE_DIR";
// Each of these says that the installation is somewhere else, or opens nothing.
const NOT_WITH_A_FOLDER = [
  "TUCANO_DATABASE_URL",
  "TUCANO_DATABASE_MIGRATION_URL",
  "TUCANO_TOKEN",
];

export interface EmbeddedSettings {
  folder: string;
  installation: PostgresDatabase["installation"];
}

export interface OpenDatabase extends PostgresDatabase {
  embedded?: EmbeddedDatabase;
}

const isSet = (value: string | undefined): value is string =>
  value !== undefined && value !== "";

// Undefined when the settings name no folder: then the installation is in a PostgreSQL server.
export function embeddedSettings(
  env: NodeJS.ProcessEnv
): EmbeddedSettings | undefined {
  const folder = env[FOLDER_SETTING];
  if (!isSet(folder)) {
    return undefined;
  }
  const other = NOT_WITH_A_FOLDER.find((name) => isSet(env[name]));
  if (other !== undefined) {
    throw new Error(
      `${FOLDER_SETTING} set with ${other}: the installation is in that folder, and its owner signs in with a key of their own. Unset one of the two`
    );
  }
  return { folder, installation: installationOf(env) };
}

// An embedded database is this process's alone from here until it is closed.
export async function openDatabase(
  settings: PostgresDatabase | EmbeddedSettings
): Promise<OpenDatabase> {
  if (!("folder" in settings)) {
    return settings;
  }
  const { folder, installation } = settings;
  const embedded = await EmbeddedDatabase.open(folder);
  const { connection } = embedded;
  return {
    connection,
    embedded,
    installation,
    migrationConnection: connection,
  };
}
