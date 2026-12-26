// Who gets into a folder of Documentos, as one save changes it (docFolderSave, accessChange): only the rows its person
// touched, laid over what the folder says when the server gets to it. Two people changing different rows both get what
// they asked, whoever was taken out meanwhile stays out, and on the same row the last one counts. The sheets use the
// same rules to show what will be saved. Pure functions, no I/O.
import { cleanFolderAccess } from "./doc-access";
import type { AgentLevel, DocLevel, FolderAccess } from "./docs";
import { L } from "./lang";

export interface FolderAccessChange {
  // A row left out stays as it is; null takes away what the folder says for it.
  agents?: Record<string, AgentLevel | null>;
  allAgents?: AgentLevel | null;
  everyone?: DocLevel | null;
  // true: what the folder says of its own goes, and the rows change what the one above says. false: it stops following
  // the one above, even when no row changes. Left out, a folder that follows the one above does until a row changes.
  follows?: boolean;
  people?: Record<string, DocLevel | null>;
  sectors?: Record<string, AgentLevel | null>;
}

const levelAfter = <T>(now: T | undefined, to: T | null | undefined) =>
  to === undefined ? now : (to ?? undefined);

const rowsAfter = <T>(
  now: Record<string, T>,
  change: Record<string, T | null> = {}
): Record<string, T> => {
  const next = new Map(Object.entries(now));
  for (const [id, level] of Object.entries(change)) {
    if (level === null) {
      next.delete(id);
    } else {
      next.set(id, level);
    }
  }
  return Object.fromEntries(next);
};

const sameRows = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([id, level]) => b[id] === level);

// The same access, however its rows were written.
export const sameAccess = (
  a: FolderAccess | null,
  b: FolderAccess | null
): boolean => {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.everyone === b.everyone &&
    a.allAgents === b.allAgents &&
    sameRows(a.people, b.people) &&
    sameRows(a.sectors, b.sectors) &&
    sameRows(a.agents, b.agents)
  );
};

// What a folder says after `change`. `own` is what it says now (null: it follows the one above) and `above` what holds
// in the one above now. A folder that starts to say its own keeps what the one above says at this moment, never what
// it said when someone opened a page.
export const accessAfter = (
  own: FolderAccess | null,
  above: FolderAccess,
  change: FolderAccessChange
): FolderAccess | null => {
  const from = change.follows === true ? null : own;
  const now = from ?? above;
  const everyone = levelAfter(now.everyone, change.everyone);
  const allAgents = levelAfter(now.allAgents, change.allAgents);
  const next: FolderAccess = {
    ...(everyone && { everyone }),
    ...(allAgents && { allAgents }),
    agents: rowsAfter(now.agents, change.agents),
    people: rowsAfter(now.people, change.people),
    sectors: rowsAfter(now.sectors, change.sectors),
  };
  const follows =
    from === null && change.follows !== false && sameAccess(next, above);
  return follows ? null : next;
};

const changedRows = <T>(
  from: Record<string, T>,
  to: Record<string, T>
): Record<string, T | null> | undefined => {
  const rows = [...Object.keys(from), ...Object.keys(to)].flatMap(
    (id): [string, T | null][] =>
      from[id] === to[id] ? [] : [[id, to[id] ?? null]]
  );
  return rows.length > 0 ? Object.fromEntries(rows) : undefined;
};

// The rows that make `from` into `to`, or nothing when they say the same.
export const changeBetween = (
  from: FolderAccess,
  to: FolderAccess
): FolderAccessChange | undefined => {
  if (sameAccess(from, to)) {
    return undefined;
  }
  const agents = changedRows(from.agents, to.agents);
  const people = changedRows(from.people, to.people);
  const sectors = changedRows(from.sectors, to.sectors);
  return {
    ...(agents && { agents }),
    ...(from.allAgents !== to.allAgents && { allAgents: to.allAgents ?? null }),
    ...(from.everyone !== to.everyone && { everyone: to.everyone ?? null }),
    ...(people && { people }),
    ...(sectors && { sectors }),
  };
};

const goneRows = (rows: object = {}): Record<string, null> =>
  Object.fromEntries(
    Object.entries(rows).flatMap(([id, level]) =>
      level === null ? [[id, null]] : []
    )
  );

// A change with what means something: rows of whoever is here, at levels there are, or taken away.
export const cleanFolderChange = (
  change: FolderAccessChange,
  personIds: string[],
  agentIds: string[]
): FolderAccessChange => {
  const set = cleanFolderAccess(change, personIds, agentIds);
  const allAgents = change.allAgents === null ? null : set.allAgents;
  const everyone = change.everyone === null ? null : set.everyone;
  return {
    agents: { ...set.agents, ...goneRows(change.agents) },
    ...(allAgents !== undefined && { allAgents }),
    ...(everyone !== undefined && { everyone }),
    ...(change.follows !== undefined && { follows: change.follows }),
    people: { ...set.people, ...goneRows(change.people) },
    sectors: { ...set.sectors, ...goneRows(change.sectors) },
  };
};

// Why a docFolderSave can't go on, whatever the shape of each field says. A new folder brings where it is, its name and
// what it is for. One that exists takes who gets in row by row: the whole list comes only from a page opened before
// that, and would let in again whoever someone else took out since.
export const folderSaveError = (
  { access, accessChange, id, name, parentId, rule }: Record<string, unknown>,
  invalid: (field: string) => string
): string | undefined => {
  if (typeof id === "string") {
    return access === undefined
      ? undefined
      : L("shared.rpcShapes.reloadToChangeWhoGetsIn");
  }
  if (parentId === undefined) {
    return invalid("parentId");
  }
  if (typeof name !== "string") {
    return invalid("name");
  }
  if (typeof rule !== "string") {
    return invalid("rule");
  }
  return typeof accessChange === "object" && accessChange !== null
    ? invalid("accessChange")
    : undefined;
};
