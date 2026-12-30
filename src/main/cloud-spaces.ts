// Only this directory can send the desktop to a different origin. Never
// normalize a proposed destination: even a port or a trailing slash is invalid.
import { displayNameProblem } from "../shared/product";

export const CLOUD_ORIGIN = "https://plik.chat";
const ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const TOKEN = /^[\w-]{43}$/u;

export interface CloudSpace {
  id: string;
  name: string;
  origin: string;
}

export interface Selection {
  selection: string;
  spaces: CloudSpace[];
}

export const validToken = (value: unknown): value is string =>
  typeof value === "string" && TOKEN.test(value);

export const spaceOrigin = (id: string): string | undefined =>
  ID.test(id) ? `https://${id}.plik.chat` : undefined;

function spaceOf(raw: unknown): CloudSpace | undefined {
  if (raw === null || typeof raw !== "object") {
    return undefined;
  }
  const { id, name, origin, role }: Partial<Record<string, unknown>> = {
    ...raw,
  };
  if (
    typeof id !== "string" ||
    typeof origin !== "string" ||
    origin !== spaceOrigin(id) ||
    typeof name !== "string" ||
    displayNameProblem(name, "name", 40) !== undefined ||
    (role !== "member" && role !== "admin" && role !== "owner")
  ) {
    return undefined;
  }
  return { id, name, origin };
}

export function selectionOf(
  selection: unknown,
  raw: unknown
): Selection | undefined {
  if (!validToken(selection) || !Array.isArray(raw)) {
    return undefined;
  }
  const spaces: CloudSpace[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const space = spaceOf(item);
    if (!space || ids.has(space.id)) {
      return undefined;
    }
    ids.add(space.id);
    spaces.push(space);
  }
  return { selection, spaces };
}
