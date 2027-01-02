// Who may look at the panel and which servers may tell it something
// (docs/installations-panel.md). Only the commands of whoever runs the panel
// write this, and the panel reads it at every request, so what is taken away
// stops at once. It has no key and no link, only what proves one.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import path from "node:path";

import { kept, keep, KeptError } from "./kept";

const HOUR = 3_600_000;
// How long a link waits for whoever it was made for.
export const LINK_HOURS = 1;
const MOST = 200;

export interface Server {
  at: number;
  id: string;
  // What its key proves to be.
  key: string;
  name: string;
}

export interface Person {
  id: string;
  // For one entry, until then.
  link?: { code: string; until: number };
  name: string;
}

export interface Access {
  format: 1;
  people: Person[];
  servers: Server[];
}

// Said to whoever ran the command, as it is.
export class AccessError extends Error {
  override name = "AccessError";
}

// A secret of 256 bits can't be guessed, so its digest needs no salt.
export const digest = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");
export const newSecret = (): string => randomBytes(32).toString("base64url");
// The same time whether they differ at the start or at the end.
export const isOf = (secret: string, digested: string): boolean => {
  const [one, other] = [digest(secret), digested].map((text) =>
    Buffer.from(text)
  );
  return (
    one !== undefined &&
    other !== undefined &&
    one.length === other.length &&
    timingSafeEqual(one, other)
  );
};

const fileIn = (folder: string): string => path.join(folder, "access.json");

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isHash = (v: unknown): boolean =>
  typeof v === "string" && /^[0-9a-f]{64}$/u.test(v);
type Fields = Partial<Record<string, unknown>>;
const fieldsOf = (v: unknown): Fields =>
  typeof v === "object" && v !== null ? { ...v } : {};

const isServer = (v: unknown): v is Server => {
  const one = fieldsOf(v);
  return (
    isText(one.id) &&
    isText(one.name) &&
    isHash(one.key) &&
    Number.isSafeInteger(one.at)
  );
};
const isPerson = (v: unknown): v is Person => {
  const one = fieldsOf(v);
  const link = fieldsOf(one.link);
  return (
    isText(one.id) &&
    isText(one.name) &&
    (one.link === undefined ||
      (isHash(link.code) && Number.isSafeInteger(link.until)))
  );
};

// With nothing written yet, nobody comes in and no server is heard. With
// something that can't be understood, the same: it throws.
export function accessIn(folder: string): Access {
  const file = fileIn(folder);
  const found = kept(file);
  if (found === undefined) {
    return { format: 1, people: [], servers: [] };
  }
  const { format, people, servers } = fieldsOf(found);
  if (
    format !== 1 ||
    !Array.isArray(people) ||
    !Array.isArray(servers) ||
    !people.every(isPerson) ||
    !servers.every(isServer)
  ) {
    throw new KeptError("access.json is damaged", true);
  }
  return { format, people, servers };
}

// One command at a time: of two that read the same, the second to write would
// bring back a key that the first took away.
function change<T>(folder: string, how: (access: Access) => T): T {
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const turn = `${fileIn(folder)}.changing`;
  try {
    closeSync(openSync(turn, "wx", 0o600));
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "EEXIST"
    )) {
      throw error;
    }
    throw new AccessError(
      `Another command is changing who may come in. Run this again in a moment. If there is no other, delete ${turn}`
    );
  }
  try {
    const access = accessIn(folder);
    const done = how(access);
    keep(fileIn(folder), access);
    return done;
  } finally {
    rmSync(turn, { force: true });
  }
}

const isNamed =
  (name: string) =>
  (one: { name: string }): boolean =>
    one.name.toLowerCase() === name.toLowerCase();

const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/u;
function serverName(name: string): string {
  if (!SERVER_NAME.test(name)) {
    throw new AccessError(
      "A server's name has up to 40 small letters, digits and hyphens, such as acme-host"
    );
  }
  return name;
}

const PERSON_NAME = /^[^\p{C}\p{Z}](?:[^\p{C}]{0,58}[^\p{C}\p{Z}])?$/u;
function personName(name: string): string {
  if (!PERSON_NAME.test(name)) {
    throw new AccessError("A person's name has up to 60 characters");
  }
  return name;
}

const newId = (): string => randomBytes(8).toString("hex");

function roomFor(list: unknown[], what: string): void {
  if (list.length >= MOST) {
    throw new AccessError(`There can be up to ${MOST} ${what}`);
  }
}

// The key, which is said this once.
export function addServer(folder: string, given: string, now: number): string {
  const name = serverName(given);
  const key = newSecret();
  change(folder, ({ servers }) => {
    if (servers.some(isNamed(name))) {
      throw new AccessError(
        `There is already a server ${name}. For another key: server key ${name}`
      );
    }
    roomFor(servers, "servers");
    servers.push({ at: now, id: newId(), key: digest(key), name });
  });
  return key;
}

const found = <T extends { name: string }>(
  list: T[],
  name: string,
  what: string
): T => {
  const one = list.find(isNamed(name));
  if (!one) {
    throw new AccessError(`There is no ${what} ${name}`);
  }
  return one;
};

// Another key for the same server. The one before stops with it.
export function newKey(folder: string, name: string): string {
  const key = newSecret();
  change(folder, ({ servers }) => {
    found(servers, name, "server").key = digest(key);
  });
  return key;
}

export function removeServer(folder: string, name: string): void {
  change(folder, ({ servers }) => {
    servers.splice(servers.indexOf(found(servers, name, "server")), 1);
  });
}

// A code for one entry. The one before, if nobody used it, stops with it.
export function linkFor(folder: string, given: string, now: number): string {
  const name = personName(given);
  const code = newSecret();
  change(folder, ({ people }) => {
    let person = people.find(isNamed(name));
    if (!person) {
      roomFor(people, "people");
      person = { id: newId(), name };
      people.push(person);
    }
    person.link = { code: digest(code), until: now + LINK_HOURS * HOUR };
  });
  return code;
}

export function removePerson(folder: string, name: string): void {
  change(folder, ({ people }) => {
    people.splice(people.indexOf(found(people, name, "person")), 1);
  });
}
