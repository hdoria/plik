// A Cloud operator chooses both ends. No host, key or name comes from a
// visitor. A standalone installation never talks to the directory.
import { displayNameProblem } from "../shared/product";
import { safeOrigin } from "../shared/server-address";

export interface Space {
  id: string;
  name: string;
  origin: string;
  secret: string;
}

export interface DirectoryConfig {
  origin: string;
  spaces: Space[];
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
export const CLOUD_TOKEN = /^[\w-]{43}$/u;
const invalid = (): never => {
  throw new Error("Invalid Plik Cloud configuration");
};

export function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...value }
    : {};
}

function address(s: unknown): string {
  if (typeof s !== "string" || safeOrigin(s) !== s) {
    return invalid();
  }
  return s;
}

function validSecret(key: unknown): string {
  return typeof key === "string" && CLOUD_TOKEN.test(key) ? key : invalid();
}

function siteFor(cloud: string, id: string, configured: unknown): string {
  if (!SLUG.test(id)) {
    return invalid();
  }
  if (cloud.startsWith("http:")) {
    const local = address(configured);
    return local.startsWith("http:") && local !== cloud ? local : invalid();
  }
  const site = `https://${id}.${new URL(cloud).host}`;
  if (configured !== undefined && configured !== site) {
    return invalid();
  }
  return address(site);
}

function spaceOf(cloud: string, item: unknown): Space {
  const { id, name, origin, secret } = objectOf(item);
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    displayNameProblem(name, "name", 40) !== undefined
  ) {
    return invalid();
  }
  return {
    id,
    name,
    origin: siteFor(cloud, id, origin),
    secret: validSecret(secret),
  };
}

// One process for a small group of companies. A bounded number of independent
// lookups, including for an address nobody knows.
export function cloudConfig(input: unknown): DirectoryConfig {
  const record = objectOf(input);
  const origin = address(record.origin);
  const list = record.spaces;
  if (!Array.isArray(list) || list.length < 1 || list.length > 32) {
    return invalid();
  }
  const spaces = list.map((value: unknown) => spaceOf(origin, value));
  for (const key of ["id", "origin", "secret"] as const) {
    if (new Set(spaces.map((space) => space[key])).size !== spaces.length) {
      return invalid();
    }
  }
  return { origin, spaces };
}

export function memberConfig(
  env: NodeJS.ProcessEnv,
  site: string
): { cloud: string; origin: string; secret: string } | undefined {
  const { PLIK_CLOUD_URL: portal, PLIK_CLOUD_SECRET: key } = env;
  if (portal === undefined && key === undefined) {
    return undefined;
  }
  const cloud = address(portal);
  const origin = address(site);
  const slug = new URL(origin).hostname.split(".")[0] ?? "";
  if (siteFor(cloud, slug, origin) !== origin) {
    return invalid();
  }
  return { cloud, origin, secret: validSecret(key) };
}
