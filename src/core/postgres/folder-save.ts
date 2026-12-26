// What docFolderSave asks of a folder on PostgreSQL (documents.ts), read before anything is locked, and one person's
// change of who gets in laid over what the database says once their save has its turn. Nothing here reads or writes.
import { effectiveAccess } from "../../shared/doc-access";
import { noAccess } from "../../shared/docs";
import type { AgentLevel, DocLevel, FolderAccess } from "../../shared/docs";
import { accessAfter } from "../../shared/folder-change";
import type { FolderAccessChange } from "../../shared/folder-change";
import { L } from "../../shared/lang";
import { reachesAgent, showsGrantOf } from "./document-access";
import type { World } from "./document-access";
import {
  cleanName,
  cleanText,
  folderGone,
  idOf,
  invalid,
  refuse,
  unsupportedHere,
} from "./documents-rules";

// Undefined: left out, so it stays as it is. Only a folder that exists may leave one out.
export interface FolderFields {
  id: string | undefined;
  name: string | undefined;
  parentId: string | null | undefined;
  rule: string | undefined;
}

const textOf = (v: unknown): string | undefined =>
  v === undefined || typeof v === "string" ? v : invalid();

export const fieldsAsked = (
  p: Record<string, unknown>,
  maxRule: number
): FolderFields => {
  const id = p.id === undefined ? undefined : (idOf(p.id) ?? folderGone());
  const [name, rule] = [textOf(p.name), textOf(p.rule)];
  const parent = p.parentId === null ? null : textOf(p.parentId);
  const whole =
    name !== undefined && rule !== undefined && parent !== undefined;
  if (id === undefined && !whole) {
    invalid();
  }
  return {
    id,
    name: name === undefined ? undefined : cleanName(name),
    parentId:
      typeof parent === "string" ? (idOf(parent) ?? folderGone()) : parent,
    rule: rule === undefined ? undefined : cleanText(rule, maxRule),
  };
};

const tooMany = (): never => refuse(L("core.postgresTasks.tooMany"));

const recordOf = (v: unknown): [string, unknown][] =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? Object.entries(v)
    : invalid();

const personLevel = (v: unknown): DocLevel | null =>
  v === null || v === "view" || v === "edit" ? v : invalid();

// Agents only read here. One that writes is refused: keeping it would pretend it holds.
const agentLevel = (v: unknown): AgentLevel | null => {
  if (v === "write") {
    return unsupportedHere();
  }
  return v === null || v === "read" ? v : invalid();
};

const rowsOf = <T>(
  v: unknown,
  level: (v: unknown) => T,
  maxNamed: number
): Record<string, T> => {
  const rows = v === undefined ? [] : recordOf(v);
  if (rows.length > maxNamed) {
    tooMany();
  }
  return Object.fromEntries(
    rows.map(([id, to]) => [idOf(id) ?? invalid(), level(to)])
  );
};

// The rows one person changed: a level, or null to take away what the folder says for that row.
export const changeAsked = (
  v: unknown,
  maxNamed: number
): FolderAccessChange | undefined => {
  if (v === undefined || v === null) {
    return undefined;
  }
  const asked: Record<string, unknown> = Object.fromEntries(recordOf(v));
  const { agents, allAgents, everyone, follows, people, sectors } = asked;
  if (follows !== undefined && typeof follows !== "boolean") {
    invalid();
  }
  if (sectors !== undefined && recordOf(sectors).length > 0) {
    unsupportedHere();
  }
  return {
    agents: rowsOf(agents, agentLevel, maxNamed),
    ...(allAgents !== undefined && { allAgents: agentLevel(allAgents) }),
    ...(everyone !== undefined && { everyone: personLevel(everyone) }),
    ...(typeof follows === "boolean" && { follows }),
    people: rowsOf(people, personLevel, maxNamed),
  };
};

const only = <T>(
  rows: Record<string, T> | undefined,
  counts: (id: string) => boolean
): Record<string, T> =>
  Object.fromEntries(Object.entries(rows ?? {}).filter(([id]) => counts(id)));

const named = ({ agents, people }: FolderAccess): number =>
  Math.max(Object.keys(agents).length, Object.keys(people).length);

// What a folder says of its own after `change` (null: it follows the one above): over what it says now (`stored`), or
// over what holds now in the one above (`parentId`). A row counts only for someone still here, or an agent, that the
// actor is shown.
export const changedAccess = (
  w: World,
  folder: { parentId: string | null; stored: FolderAccess | null },
  change: FolderAccessChange,
  maxNamed: number
): FolderAccess | null => {
  const { parentId, stored } = folder;
  const above =
    parentId === null
      ? noAccess()
      : effectiveAccess(w.folders, parentId).access;
  const next = accessAfter(stored, above, {
    ...change,
    agents: only(change.agents, (id) => reachesAgent(w, id)),
    people: only(
      change.people,
      (id) => w.people.has(id) && showsGrantOf(w, id)
    ),
  });
  // Each of two people may name few: what counts is how many the folder names then.
  const grows = next !== null && named(next) > named(stored ?? above);
  return grows && named(next) > maxNamed ? tooMany() : next;
};
