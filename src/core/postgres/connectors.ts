// The outside services an installation on PostgreSQL connects for its agents
// (docs/postgres-connectors.md, docs/adr/0011): remote MCP servers, reached
// over the guarded fetch of ../remote-mcp.
//
// Only the owner and administrators see or change any of it, read again from
// the database under the administration lock. A service is asked for its tools
// before it is kept, never inside a transaction. Its address and what signs in
// to it are sealed under the server's own key (sealing.ts) and leave this
// module only to the service itself.
import { randomUUID } from "node:crypto";

import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { AdministrationRefusal } from "../../shared/administration";
import type { AuditKind } from "../../shared/administration";
import {
  CONNECTION_LIMITS,
  isConnectionAuth,
  isConnectionLevel,
} from "../../shared/connections";
import type {
  ConnectionApp,
  ConnectionAuth,
  ConnectionLevel,
  ConnectionTool,
  ConnectionView,
  ConnectionsView,
  ConnectOutcome,
} from "../../shared/connections";
import { CATALOG, catalogInput } from "../../shared/connector-catalog";
import type { CatalogEntry } from "../../shared/connector-catalog";
import { ANY_DESTINATION, mayReach, placeOf } from "../../shared/destinations";
import type { DestinationRules } from "../../shared/destinations";
import { L } from "../../shared/lang";
import { canonical } from "../policy";
import { isAdmin } from "../policy-people";
import { cleaner } from "../remote-mcp/clean";
import { fingerprintOf } from "../remote-mcp/fingerprint";
import {
  beginSignIn,
  due,
  finishSignIn,
  renewGrant,
  sameAuthority,
} from "../remote-mcp/oauth";
import type { Grant, OAuthOptions, PendingSignIn } from "../remote-mcp/oauth";
import { RemoteError, remoteProblem } from "../remote-mcp/problem";
import type { RemoteProblem } from "../remote-mcp/problem";
import { INTERNAL_ENV, reachFrom } from "../remote-mcp/reach";
import type { RemoteFetch } from "../remote-mcp/reach";
import { withRemote } from "../remote-mcp/session";
import type { RemoteSession, RemoteTools } from "../remote-mcp/session";
import { actorOf, audit, lockAdministration, refuse } from "./administration";
import { presentPerson } from "./agents";
import {
  catalogValues,
  connectionApp,
  connectionEdit,
  connectionName,
  credential,
} from "./connector-request";
import {
  blockedPlace,
  blockedRefusal,
  destinationRules,
  saveDestinations,
  tellBlocked,
} from "./destinations";
import { keepsDevice } from "./devices";
import { drizzleOn } from "./drizzle";
import type { Tx } from "./drizzle";
import {
  alreadyMade,
  askedBy,
  madeBefore,
  recordMade,
  wasMade,
} from "./made-once";
import type { Asked } from "./made-once";
import { isClientId } from "./message-receipts";
import { reopeningsNow } from "./person-suspension";
import { Refusal } from "./refusal";
import { SaidRefusal } from "./said-refusal";
import {
  agents,
  connectorAccess,
  connectors,
  connectorTools,
  toolApprovals,
} from "./schema";
import type { Sealer } from "./sealing";
import { transaction } from "./transaction";

const SERVICE_MS = 20_000;
const SIGN_IN_MS = 10 * 60_000;
// A sign-in replaced while its tools were read: they are read again.
const CHECK_TRIES = 2;
const MAX_SIGN_INS = 100;
const SNAPSHOT = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

type Row = typeof connectors.$inferSelect;
export type ConnectorRow = Row;

// What the seal of a connector holds.
type Secret = { url: string; requiresRevision?: true } & (
  | { auth: "none" }
  | { auth: "token"; token: string }
  // app: the company's own, to sign in with it again.
  | { app?: ConnectionApp; auth: "oauth"; grant: Grant }
);

// A connector with what its seal holds.
interface Held {
  row: Row;
  secret: Secret;
}

// What is done in one conversation with a service. used: the row it runs with,
// whose seal a renewal changes. clean: takes what signs in to the service out of
// its words, should it say them back.
type Work<T> = (
  session: RemoteSession,
  used: Row,
  clean: (text: string) => string
) => Promise<T>;

// Where a service is and how it is signed in to, as asked for.
interface Wanted {
  url: string;
  auth: ConnectionAuth;
  name: string;
  entry?: CatalogEntry;
}

interface Replacement {
  device?: string;
  id: string;
  revision: number;
  edit?: Asked;
}

// A person sent to a service's page, until they come back from it. Kept in
// memory only: a restart means starting again.
interface SignIn {
  // What its window knows it by. The state stays with the service's page.
  id: string;
  personId: string;
  askedAt: number;
  // How many reactivations there had been then: see presentPerson.
  reopenings: number;
  wanted: Wanted;
  app?: ConnectionApp;
  // Set when replacing the sign-in of a connector that already exists.
  replacement?: Replacement;
  pending: PendingSignIn;
}

export interface ConnectorsOptions {
  sealer: Sealer;
  fetch: RemoteFetch;
  // Origins the operator allows inside the server's network.
  internal: readonly string[];
  // The address a service sends the person back to.
  callback: string;
  // What this server calls itself to a service.
  name: string;
  // Told when a connector changed with nobody asking: its sign-in ended, or one
  // under way was refused.
  changed?: () => void;
}

const PROBLEMS: Record<Exclude<RemoteProblem, "blocked">, () => string> = {
  failed: () => L("core.remote.notMcp"),
  forbidden: () => L("core.remote.forbidden"),
  inside: () => L("core.remote.inside", { variable: INTERNAL_ENV }),
  insecure: () => L("core.remote.insecure"),
  protocol: () => L("core.remote.notMcp"),
  rejected: () => L("core.remote.notMcp"),
  stranger: () => L("core.remote.stranger"),
  timeout: () => L("core.remote.timeout"),
  "too-large": () => L("core.remote.tooLarge"),
  unauthorized: () => L("core.remote.unauthorized"),
  unreachable: () => L("core.remote.unreachable"),
};

// The kind of failure in the person's words; anything else is ours to log.
const said = (error: unknown): Refusal => {
  if (error instanceof Refusal) {
    return error;
  }
  if (error instanceof RemoteError && error.problem === "blocked") {
    return blockedRefusal(error.place);
  }
  const problem = remoteProblem(error);
  return new SaidRefusal(PROBLEMS[problem === "blocked" ? "failed" : problem]);
};

const isSecret = (v: unknown): v is Secret =>
  typeof v === "object" &&
  v !== null &&
  "url" in v &&
  typeof v.url === "string" &&
  "auth" in v &&
  isConnectionAuth(v.auth);

const tokenOf = (secret: Secret): { token?: string } => {
  if (secret.auth === "none") {
    return {};
  }
  return {
    token: secret.auth === "token" ? secret.token : secret.grant.tokens.access,
  };
};

// Everywhere this server goes for a connector: the service, and whoever renews
// its sign-in, often somewhere else.
const reachedBy = (origin: string, secret: Secret | undefined): string[] =>
  secret?.auth === "oauth"
    ? [origin, secret.grant.authority.token_endpoint]
    : [origin];

const cleanerOf = (secret: Secret): ((text: string) => string) =>
  cleaner({ ...tokenOf(secret), url: secret.url });

// Its interface and who may call it are no part of what a person approved
// (fingerprint.ts), but the list kept follows them too.
const shapes = (tools: RemoteTools["tools"]): string =>
  tools
    .map((t) => `${fingerprintOf(t)} ${t.audience} ${t.screen ?? ""}`)
    .toSorted()
    .join("\n");

// How a service is asked: what its catalog entry says of it, and whether its
// interfaces may open.
type Ways = Pick<Row, "catalog"> & { screens: boolean };
const waysOf = ({ catalog, screensAt }: Row): Ways => ({
  catalog,
  screens: screensAt !== null,
});

const typedToken = (p: Record<string, unknown>): string =>
  credential(p.token ?? catalogValues(p.values).token) ??
  refuse("invalid", L("core.remote.tokenInvalid"));

const missingToken = (): never => {
  throw new SaidRefusal(() => L("core.remote.tokenInvalid"));
};

const entryNamed = (id: unknown): CatalogEntry | undefined =>
  CATALOG.find((e) => e.id === id && e.local === undefined);

// `reopenings`: see presentPerson.
async function administrator(
  c: PoolClient,
  actorId: string,
  reopenings?: number,
  device?: string
): Promise<void> {
  const here = await presentPerson(c, actorId, reopenings);
  if (
    here === undefined ||
    !isAdmin(await actorOf(c, actorId)) ||
    (device !== undefined && !(await keepsDevice(c, actorId, device)))
  ) {
    refuse("not-allowed");
  }
}

// Not signed in again, renewed or removed since `row` was read.
const sameSeal = (row: Pick<Row, "id" | "sealed">) =>
  and(eq(connectors.id, row.id), eq(connectors.sealed, row.sealed));

async function rowOf(db: Tx, id: unknown): Promise<Row> {
  const [row] =
    typeof id === "string"
      ? await db.select().from(connectors).where(eq(connectors.id, id))
      : [];
  return row ?? refuse("not-found", L("core.remote.gone"));
}

async function replacementRow(db: Tx, next: Replacement): Promise<Row> {
  const row = await rowOf(db, next.id);
  if (row.signedInAt !== next.revision) {
    throw new SaidRefusal(() => L("core.remote.configurationChanged"));
  }
  return row;
}

function checkReconnectRevision(
  asked: unknown,
  current: number,
  kept: Secret | undefined
): void {
  if (
    (asked !== undefined || kept?.requiresRevision === true) &&
    asked !== current
  ) {
    throw new SaidRefusal(() => L("core.remote.configurationChanged"));
  }
}

// The one the same request connected before, whatever its name or its sign-in
// is now. Removed, it isn't connected again: with `not-found`, asking again on
// purpose is another request.
async function connectedThen(db: Tx, made: string[]): Promise<string> {
  const [row] = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(inArray(connectors.id, made));
  if (row === undefined) {
    throw new Refusal(L("core.remote.gone"), "not-found");
  }
  return row.id;
}

const named = async (
  db: Tx,
  name: string,
  except?: string
): Promise<boolean> => {
  const same = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(
      and(
        // The database's own lower(), on both sides: JavaScript's differs from
        // it in some letters (İ).
        sql`lower(${connectors.name}) = lower(${name})`,
        except === undefined ? undefined : ne(connectors.id, except)
      )
    );
  return same.length > 0;
};

// "GitHub", "GitHub 2"...
async function freeName(db: Tx, wanted: string): Promise<string> {
  const numbered = Array.from(
    { length: CONNECTION_LIMITS.connections },
    (_, i) => {
      const end = i === 0 ? "" : ` ${i + 1}`;
      // Cut in the middle of an emoji, the half left is no text to keep.
      const start = wanted
        .slice(0, CONNECTION_LIMITS.name - end.length)
        .replaceAll(/\p{Surrogate}/gu, "");
      return start + end;
    }
  );
  const { rows } = await db.execute<{ name: string }>(sql`
    SELECT wanted.name
    FROM jsonb_array_elements_text(${JSON.stringify(numbered)}::jsonb)
      WITH ORDINALITY AS wanted (name, place)
    WHERE NOT EXISTS (
      SELECT FROM ${connectors}
      WHERE lower(${connectors.name}) = lower(wanted.name)
    )
    ORDER BY wanted.place
    LIMIT 1
  `);
  return rows[0]?.name ?? randomUUID();
}

async function putTools(
  db: Tx,
  connectorId: string,
  found: RemoteTools
): Promise<void> {
  await db
    .delete(connectorTools)
    .where(eq(connectorTools.connectorId, connectorId));
  if (found.tools.length > 0) {
    await db
      .insert(connectorTools)
      .values(found.tools.map((tool) => ({ ...tool, connectorId })));
  }
}

const note = async (
  c: PoolClient,
  e: {
    actor: string;
    at: number;
    kind: AuditKind;
    target: string;
    detail: Record<string, string>;
  }
): Promise<void> => {
  await audit(c, e);
};

export class PostgresConnectors {
  private readonly pool: Pool;
  private readonly o: ConnectorsOptions;
  private readonly signIns = new Map<string, SignIn>();
  // Those that ended in a connector, by their id: for the window waiting on
  // each, and for a way back given again.
  private readonly landed = new Map<
    string,
    {
      at: number;
      device?: string;
      name: string;
      personId: string;
      reopenings: number;
      state: string;
    }
  >();
  // Those that ended with a no, by their id: for the window waiting on each.
  private readonly refused = new Map<
    string,
    { at: number; personId: string }
  >();
  // Those whose code is being traded now, by their state.
  private readonly trading = new Map<
    string,
    { done: Promise<{ name: string }>; personId: string }
  >();
  // Those being connected now that have an id of their own, by it.
  private readonly connecting = new Map<string, Promise<string>>();
  // One renewal of a sign-in at a time: a refresh token works once.
  private readonly renewing = new Map<string, Promise<Held>>();
  // Told whose request ended, and where, with nobody deciding it (agentChat).
  requestEnded?: (personId: string, conversationId: string) => void;

  constructor(pool: Pool, o: ConnectorsOptions) {
    this.pool = pool;
    this.o = o;
  }

  // ---------- the seal ----------

  private seal(id: string, secret: Secret): string {
    return this.o.sealer.seal([id], JSON.stringify(secret));
  }

  private unseal(row: Pick<Row, "id" | "sealed">): Secret | undefined {
    const text = this.o.sealer.open([row.id], row.sealed);
    const secret: unknown = text === undefined ? undefined : JSON.parse(text);
    return isSecret(secret) ? secret : undefined;
  }

  // ---------- the service ----------

  // `work` over the guarded fetch, and to nowhere the team left out: asked
  // before each request, so before its name is even looked up. What stopped it
  // is told as it was, since the protocol's own steps would call it something
  // else.
  private async reaching<T>(
    url: string,
    work: (o: OAuthOptions) => Promise<T>,
    signal = AbortSignal.timeout(SERVICE_MS)
  ): Promise<T> {
    const { fetch, internal } = reachFrom(url, this.o);
    let blocked: RemoteError | undefined;
    const allowed: RemoteFetch = async (at, init) => {
      try {
        const place = await transaction(
          this.pool,
          async (c) => ({ blocked: await blockedPlace(c, at) }),
          SNAPSHOT
        );
        if (place.blocked !== undefined) {
          throw new RemoteError("blocked", place.blocked);
        }
        return await fetch(at, init);
      } catch (error) {
        if (error instanceof RemoteError && error.problem === "blocked") {
          blocked ??= error;
        }
        throw error;
      }
    };
    try {
      return await work({
        fetch: allowed,
        internal,
        name: this.o.name,
        signal,
      });
    } catch (error) {
      throw blocked ?? error;
    }
  }

  // What stopped a person who manages connectors, in their words, and in the
  // history when it was the team's own list.
  private async stopped(
    error: unknown,
    by: { actor: string; name: string; target: string }
  ): Promise<Refusal> {
    if (error instanceof RemoteError && error.problem === "blocked") {
      const { place } = error;
      await transaction(this.pool, async (c) => {
        await tellBlocked(drizzleOn(c), { ...by, at: Date.now(), place });
      });
    }
    return said(error);
  }

  private async ask<T>(
    secret: Secret,
    { catalog, screens }: Ways,
    work: (session: RemoteSession) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const readTools = entryNamed(catalog)?.readTools;
    const target = {
      ...tokenOf(secret),
      screens,
      url: secret.url,
      ...(readTools === undefined ? {} : { readTools }),
    };
    return await this.reaching(
      secret.url,
      async (o) => await withRemote(target, o, work),
      signal
    );
  }

  // `work` with a kept connector, its sign-in renewed when it is about to end
  // or the service says it did. Renewing starts `work` again: a service that
  // answers 401 did nothing.
  async withService<T>(
    row: Row,
    work: Work<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const secret = this.unseal(row);
    if (secret === undefined) {
      throw new SaidRefusal(() => L("core.remote.unreadable"));
    }
    if (secret.auth !== "oauth") {
      return await this.lastTry({ row, secret }, work, signal);
    }
    if (!due(secret.grant, Date.now())) {
      try {
        return await this.ask(
          secret,
          waysOf(row),
          async (session) => await work(session, row, cleanerOf(secret)),
          signal
        );
      } catch (error) {
        if (remoteProblem(error) !== "unauthorized") {
          throw error;
        }
      }
    }
    const held = await this.renewed(row, secret);
    // Whoever renewed it may have asked in another way.
    const same = { ...held.row, screensAt: row.screensAt };
    return await this.lastTry({ ...held, row: same }, work, signal);
  }

  // Refused with the best this server has: only a new sign-in helps.
  private async lastTry<T>(
    { row, secret }: Held,
    work: Work<T>,
    signal?: AbortSignal
  ): Promise<T> {
    try {
      return await this.ask(
        secret,
        waysOf(row),
        async (session) => await work(session, row, cleanerOf(secret)),
        signal
      );
    } catch (error) {
      if (remoteProblem(error) === "unauthorized") {
        await this.signedOut(row);
      }
      throw error;
    }
  }

  private async renewed(
    row: Row,
    kept: Secret & { auth: "oauth" }
  ): Promise<Held> {
    const key = `${row.id}:${row.signedInAt}`;
    const under = this.renewing.get(key);
    if (under !== undefined) {
      return await under;
    }
    const renewal = this.renew(row, kept);
    this.renewing.set(key, renewal);
    try {
      return await renewal;
    } finally {
      this.renewing.delete(key);
    }
  }

  private async renew(
    row: Row,
    kept: Secret & { auth: "oauth" }
  ): Promise<Held> {
    // Renewed, signed in again or removed since `row` was read.
    const now = await transaction(this.pool, async (c) => {
      const [found] = await drizzleOn(c)
        .select()
        .from(connectors)
        .where(eq(connectors.id, row.id));
      return found ?? null;
    });
    if (now === null) {
      throw new SaidRefusal(() => L("core.remote.gone"));
    }
    if (now.signedInAt !== row.signedInAt) {
      throw new RemoteError("unauthorized");
    }
    if (now.sealed !== row.sealed) {
      const newer = this.unseal(now);
      if (newer !== undefined && newer.url === kept.url) {
        return { row: now, secret: newer };
      }
      throw new RemoteError("unauthorized");
    }
    try {
      const grant = await this.reaching(
        kept.url,
        async (o) => await renewGrant(kept.grant, o)
      );
      const secret: Secret = { ...kept, grant };
      const sealed = this.seal(row.id, secret);
      await transaction(this.pool, async (c) => {
        await drizzleOn(c)
          .update(connectors)
          .set({ sealed })
          .where(sameSeal(row));
      });
      return { row: { ...now, sealed }, secret };
    } catch (error) {
      if (remoteProblem(error) === "unauthorized") {
        await this.signedOut(row);
      }
      throw error;
    }
  }

  // What a service was found to offer while it was being used, when that is not
  // what is kept: the tools an agent is told of are the ones there now.
  async learn(row: Row, found: RemoteTools): Promise<void> {
    const learned = await transaction(this.pool, async (c) => {
      const db = drizzleOn(c);
      const [now] = await db
        .select({ id: connectors.id, screensAt: connectors.screensAt })
        .from(connectors)
        .where(sameSeal(row))
        .for("update");
      // A service whose interfaces were let open or closed since was asked in
      // another way.
      if (now?.screensAt !== row.screensAt) {
        return false;
      }
      const kept = await db
        .select()
        .from(connectorTools)
        .where(eq(connectorTools.connectorId, row.id));
      if (shapes(kept) === shapes(found.tools)) {
        return false;
      }
      await db
        .update(connectors)
        .set({ checkedAt: Date.now(), leftOut: found.leftOut })
        .where(eq(connectors.id, row.id));
      await putTools(db, row.id, found);
      return true;
    });
    if (learned) {
      this.o.changed?.();
    }
  }

  // The service no longer takes what `row` signs in with.
  private async signedOut(row: Row): Promise<void> {
    await transaction(this.pool, async (c) => {
      await drizzleOn(c)
        .update(connectors)
        .set({ status: "signin" })
        .where(sameSeal(row));
    });
    this.o.changed?.();
  }

  // ---------- reading ----------

  async list(actorId: string): Promise<ConnectionsView> {
    return await transaction(
      this.pool,
      async (c) => {
        await administrator(c, actorId);
        const db = drizzleOn(c);
        const rows = await db
          .select()
          .from(connectors)
          .orderBy(asc(sql`lower(${connectors.name})`));
        const tools = await db
          .select({
            id: connectorTools.connectorId,
            n: count(),
            reads: connectorTools.reads,
          })
          .from(connectorTools)
          .groupBy(connectorTools.connectorId, connectorTools.reads);
        const screens = await db
          .select({ id: connectorTools.connectorId, n: count() })
          .from(connectorTools)
          .where(isNotNull(connectorTools.screen))
          .groupBy(connectorTools.connectorId);
        const access = await db.select().from(connectorAccess);
        const destinations = await destinationRules(db);
        const counted = (id: string, reads: boolean): number =>
          tools.find((t) => t.id === id && t.reads === reads)?.n ?? 0;
        const connections = rows.map((row): ConnectionView => {
          const secret = this.unseal(row);
          const blocked = reachedBy(row.origin, secret)
            .map((at) => new URL(at))
            .filter((at) => !mayReach(destinations, at))
            .map(placeOf);
          return {
            access: access
              .filter((a) => a.connectorId === row.id)
              .map(({ agentId, level }) => ({ agentId, level })),
            auth: row.auth,
            checkedAt: row.checkedAt,
            id: row.id,
            leftOut: row.leftOut,
            name: row.name,
            origin: row.origin,
            reads: counted(row.id, true),
            revision: row.signedInAt,
            state: secret === undefined ? "unreadable" : row.status,
            writes: counted(row.id, false),
            ...(row.screensAt === null
              ? {}
              : { screens: screens.find((t) => t.id === row.id)?.n ?? 0 }),
            ...(row.catalog === null ? {} : { catalog: row.catalog }),
            ...(blocked.length === 0 ? {} : { blocked: [...new Set(blocked)] }),
          };
        });
        const signedIn = [...this.landed].flatMap(([id, { personId }]) =>
          personId === actorId ? [id] : []
        );
        const now = Date.now();
        const refused = [...this.refused].flatMap(([id, { at, personId }]) =>
          personId === actorId && now - at <= SIGN_IN_MS ? [id] : []
        );
        return {
          callback: this.o.callback,
          connections,
          destinations,
          refused,
          signedIn,
        };
      },
      SNAPSHOT
    );
  }

  async tools(actorId: string, id: unknown): Promise<ConnectionTool[]> {
    return await transaction(
      this.pool,
      async (c) => {
        await administrator(c, actorId);
        const db = drizzleOn(c);
        const row = await rowOf(db, id);
        return await db
          .select({
            description: connectorTools.description,
            name: connectorTools.name,
            reads: connectorTools.reads,
          })
          .from(connectorTools)
          .where(eq(connectorTools.connectorId, row.id))
          .orderBy(asc(connectorTools.name));
      },
      SNAPSHOT
    );
  }

  // ---------- connecting ----------

  // From the catalog or by its address. A service that signs people in answers
  // with its page; the rest is kept once it listed its tools.
  async connect(
    actorId: string,
    p: Record<string, unknown>
  ): Promise<ConnectOutcome> {
    const askedAt = Date.now();
    const reopenings = await transaction(this.pool, async (c) => {
      const before = await reopeningsNow(c);
      await administrator(c, actorId);
      return before;
    });
    const wanted = this.wanted(p);
    const app = connectionApp(p.app);
    if (app === undefined) {
      throw new SaidRefusal(() => L("core.remote.appInvalid"));
    }
    if (wanted.auth === "oauth") {
      return await this.sendToSignIn({
        askedAt,
        personId: actorId,
        reopenings,
        wanted,
        ...(app === null ? {} : { app }),
      });
    }
    const secret: Secret =
      wanted.auth === "token"
        ? { auth: "token", token: typedToken(p), url: wanted.url }
        : { auth: "none", url: wanted.url };
    const asked = this.asked(actorId, p.clientId, wanted, secret);
    return {
      id: await (asked === undefined
        ? this.keep(actorId, reopenings, wanted, secret)
        : this.keepOnce(actorId, reopenings, wanted, secret, asked)),
    };
  }

  // A key is part of what was asked: another one is another request. So the
  // receipt holds a mark that only this server can make.
  private asked(
    actorId: string,
    clientId: unknown,
    wanted: Wanted,
    secret: Secret
  ): Asked | undefined {
    if (typeof clientId !== "string") {
      return undefined;
    }
    const content = this.o.sealer.mark(
      [actorId, clientId],
      canonical([wanted.entry?.id ?? null, wanted.name, secret])
    );
    return askedBy(actorId, "connectService", clientId, content);
  }

  // Asked for again after its answer was lost, it is the one connected then,
  // and the service isn't asked again. One still on its way is waited for, and
  // when that one ends in a no, this one tries by itself.
  private async keepOnce(
    actorId: string,
    reopenings: number,
    wanted: Wanted,
    secret: Secret,
    asked: Asked
  ): Promise<string> {
    const { clientId } = asked.request;
    const key = JSON.stringify([actorId, clientId]);
    const under = this.connecting.get(key);
    if (under !== undefined) {
      await Promise.allSettled([under]);
      return await this.keepOnce(actorId, reopenings, wanted, secret, asked);
    }
    const first = async (): Promise<string> =>
      (await this.connectedBefore(actorId, reopenings, asked)) ??
      (await this.keep(actorId, reopenings, wanted, secret, asked));
    const connecting = first();
    this.connecting.set(key, connecting);
    try {
      return await connecting;
    } finally {
      this.connecting.delete(key);
    }
  }

  private async connectedBefore(
    actorId: string,
    reopenings: number,
    { content, request }: Asked
  ): Promise<string | undefined> {
    return await transaction(
      this.pool,
      async (c) => {
        await administrator(c, actorId, reopenings);
        const made = await alreadyMade(c, request, content);
        return made && (await connectedThen(drizzleOn(c), made));
      },
      SNAPSHOT
    );
  }

  private wanted(p: Record<string, unknown>): Wanted {
    if (p.catalog !== undefined) {
      const entry = entryNamed(p.catalog) ?? refuse("invalid");
      let url: string | undefined;
      try {
        ({ url } = catalogInput(entry, catalogValues(p.values)));
      } catch (error) {
        // One of its questions left empty, said in the person's language.
        throw new Refusal(error instanceof Error ? error.message : "");
      }
      return {
        auth: entry.auth,
        entry,
        name: entry.name,
        url: this.address(url),
      };
    }
    const url = this.address(p.url);
    const name =
      p.name === undefined || p.name === ""
        ? new URL(url).hostname.slice(0, CONNECTION_LIMITS.name)
        : connectionName(p.name);
    if (name === undefined) {
      throw new SaidRefusal(() =>
        L("core.remote.nameInvalid", { max: CONNECTION_LIMITS.name })
      );
    }
    return {
      auth: isConnectionAuth(p.auth) ? p.auth : refuse("invalid"),
      name,
      url,
    };
  }

  private address(typed: unknown): string {
    const text = typeof typed === "string" ? typed.trim() : "";
    if (text.length > CONNECTION_LIMITS.url || !URL.canParse(text)) {
      throw new SaidRefusal(() => L("core.remote.addressInvalid"));
    }
    const url = new URL(text);
    const plain = url.username === "" && url.password === "";
    if (
      !plain ||
      (url.protocol !== "https:" && !this.o.internal.includes(url.origin))
    ) {
      throw new SaidRefusal(PROBLEMS.insecure);
    }
    url.hash = "";
    return url.href;
  }

  // `keptApp`: what the app, taken from the seal and not typed now, was last
  // used with. It goes nowhere else, or a service could name another place to
  // sign in at and be handed the company's secret.
  private async sendToSignIn(
    from: Omit<SignIn, "id" | "pending">,
    keptApp?: Grant
  ): Promise<ConnectOutcome> {
    const { app, wanted } = from;
    const own = wanted.entry?.app;
    if (own !== undefined && app === undefined) {
      return { needsApp: true };
    }
    const request = {
      // Before the person signs in for nothing.
      mayTrade: async (url: string) => {
        await this.mayTrade(url);
      },
      redirectUrl: this.o.callback,
      url: wanted.url,
      ...(app === undefined ? {} : { app }),
      ...(own === undefined ? {} : { scope: own.scopes.join(" ") }),
      ...(own?.provider === "google"
        ? { extra: { access_type: "offline", prompt: "consent" } }
        : {}),
    };
    const begun = await this.reaching(
      wanted.url,
      async (o) => await beginSignIn(request, o)
    ).catch(async (error: unknown) => {
      throw await this.stopped(error, {
        actor: from.personId,
        name: wanted.name,
        target: from.replacement?.id ?? "connectors",
      });
    });
    if (
      begun === "no-registration" ||
      (keptApp !== undefined && !sameAuthority(keptApp, begun.pending))
    ) {
      return { needsApp: true };
    }
    this.forgetOld();
    const id = randomUUID();
    this.signIns.set(begun.pending.state, {
      ...from,
      id,
      pending: begun.pending,
    });
    return { page: begun.page, signIn: id };
  }

  private async mayTrade(url: string): Promise<void> {
    const { place } = await transaction(this.pool, async (c) => ({
      place: await blockedPlace(c, url),
    }));
    if (place !== undefined) {
      throw new RemoteError("blocked", place);
    }
  }

  private forgetOld(): void {
    const now = Date.now();
    for (const [state, { askedAt }] of this.signIns) {
      if (now - askedAt > SIGN_IN_MS || this.signIns.size >= MAX_SIGN_INS) {
        this.signIns.delete(state);
      }
    }
    for (const [id, { at }] of this.landed) {
      if (now - at > SIGN_IN_MS) {
        this.landed.delete(id);
      }
    }
  }

  // The service said no in a browser where nobody is signed in to this server.
  // Whoever has the state may end its sign-in, and nothing else: it finishes
  // none without the person who started it.
  turnedDown(state: string): void {
    const signIn = this.signIns.get(state);
    if (signIn !== undefined) {
      this.signIns.delete(state);
      this.keepRefused(signIn);
    }
  }

  // Which one, and nothing of what the service wrote. Whoever waits for it is
  // told to look again.
  private keepRefused({ askedAt, id, personId }: SignIn): void {
    const now = Date.now();
    if (now - askedAt > SIGN_IN_MS) {
      return;
    }
    for (const [old, { at }] of this.refused) {
      if (now - at > SIGN_IN_MS || this.refused.size >= MAX_SIGN_INS) {
        this.refused.delete(old);
      }
    }
    this.refused.set(id, { at: now, personId });
    this.o.changed?.();
  }

  // The person came back from the service's page. The state works once, for
  // whoever started, and someone else trying it does not spend it. The same
  // person given the way back twice, or asking again because the answer was
  // lost, hears how it ended.
  async finish(
    personId: string,
    back: { state: string; code: string | null; iss: string | null }
  ): Promise<{ name: string }> {
    const { state } = back;
    const under = this.trading.get(state);
    if (under?.personId === personId) {
      return await under.done;
    }
    const landed = [...this.landed.values()].find(
      (l) =>
        l.state === state &&
        l.personId === personId &&
        Date.now() - l.at <= SIGN_IN_MS
    );
    if (landed !== undefined) {
      await transaction(this.pool, async (c) => {
        await administrator(c, personId, landed.reopenings, landed.device);
      });
      return { name: landed.name };
    }
    const signIn = this.signIns.get(state);
    if (signIn === undefined || signIn.personId !== personId) {
      throw new SaidRefusal(() => L("core.remote.signInUnknown"));
    }
    this.signIns.delete(state);
    const done = this.trade(signIn, back);
    this.trading.set(state, { done, personId });
    try {
      return await done;
    } catch (error) {
      // Anything else is ours, and says nothing of how the sign-in ended.
      if (error instanceof Refusal || error instanceof AdministrationRefusal) {
        this.keepRefused(signIn);
      }
      throw error;
    } finally {
      this.trading.delete(state);
    }
  }

  private async trade(
    signIn: SignIn,
    back: { state: string; code: string | null; iss: string | null }
  ): Promise<{ name: string }> {
    const { app, askedAt, pending, personId, reopenings, replacement, wanted } =
      signIn;
    if (Date.now() - askedAt > SIGN_IN_MS) {
      throw new SaidRefusal(() => L("core.remote.signInUnknown"));
    }
    const { code, iss } = back;
    if (code === null || code === "") {
      throw new SaidRefusal(() => L("core.remote.signInDenied"));
    }
    await transaction(this.pool, async (c) => {
      await administrator(c, personId, reopenings, replacement?.device);
      if (replacement !== undefined) {
        await replacementRow(drizzleOn(c), replacement);
      }
    });
    const by = {
      actor: personId,
      name: wanted.name,
      target: replacement?.id ?? "connectors",
    };
    const grant = await this.reaching(
      wanted.url,
      async (o) =>
        await finishSignIn(pending, iss === null ? { code } : { code, iss }, o)
    ).catch(async (error: unknown) => {
      throw await this.stopped(error, by);
    });
    const secret: Secret = {
      auth: "oauth",
      grant,
      url: wanted.url,
      ...(app === undefined ? {} : { app }),
    };
    await (replacement === undefined
      ? this.keep(personId, reopenings, wanted, secret)
      : this.replace(personId, reopenings, replacement, secret));
    const { name } = wanted;
    const { state } = back;
    const device = replacement?.device;
    this.landed.set(signIn.id, {
      ...(device === undefined ? {} : { device }),
      at: Date.now(),
      name,
      personId,
      reopenings,
      state,
    });
    return { name };
  }

  // Lists the service's tools, and only then keeps it. `asked`: one with an id
  // of its own, which leaves its receipt with the connector.
  private async keep(
    actorId: string,
    reopenings: number,
    wanted: Wanted,
    secret: Secret,
    asked?: Asked
  ): Promise<string> {
    const catalog = wanted.entry?.id ?? null;
    const found = await this.inspect(
      secret,
      { catalog, screens: false },
      { actor: actorId, name: wanted.name, target: "connectors" }
    );
    let id: string = randomUUID();
    await this.change(
      actorId,
      async (c, db, now) => {
        const before =
          asked && (await madeBefore(c, asked.request, asked.content, now));
        if (before !== undefined) {
          id = await connectedThen(db, before);
          return;
        }
        const [{ n } = { n: 0 }] = await db
          .select({ n: count() })
          .from(connectors);
        if (n >= CONNECTION_LIMITS.connections) {
          throw new SaidRefusal(() =>
            L("core.remote.tooMany", {
              max: CONNECTION_LIMITS.connections,
            })
          );
        }
        const name = await freeName(db, wanted.name);
        await db.insert(connectors).values({
          auth: secret.auth,
          catalog,
          checkedAt: now,
          createdAt: now,
          id,
          leftOut: found.leftOut,
          name,
          origin: new URL(secret.url).origin,
          sealed: this.seal(id, secret),
          signedInAt: now,
        });
        await putTools(db, id, found);
        await note(c, {
          actor: actorId,
          at: now,
          detail: { name },
          kind: "connector.connected",
          target: id,
        });
        if (asked !== undefined) {
          await recordMade(c, asked.request, [id]);
        }
      },
      reopenings
    );
    return id;
  }

  private async inspect(
    secret: Secret,
    ways: Ways,
    by: { actor: string; name: string; target: string }
  ): Promise<RemoteTools> {
    try {
      return await this.ask(secret, ways, async (s) => await s.tools());
    } catch (error) {
      throw await this.stopped(error, by);
    }
  }

  // ---------- changing ----------

  async edit(
    actorId: string,
    p: Record<string, unknown>,
    device?: string
  ): Promise<ConnectOutcome> {
    const { app, auth, clientId, confirmedOrigin, id, revision, token, url } =
      connectionEdit(p);
    const askedAt = Date.now();
    const reopenings = await reopeningsNow(this.pool);
    const content = this.o.sealer.mark(
      [actorId, clientId],
      canonical([id, revision, url, auth, token, app, confirmedOrigin])
    );
    const edit: Asked = {
      content,
      request: { clientId, method: "editConnection", personId: actorId },
    };
    const next = {
      ...(device === undefined ? {} : { device }),
      edit,
      id,
      revision,
    };
    const row = await transaction(this.pool, async (c) => {
      await administrator(c, actorId, reopenings, device);
      if (await alreadyMade(c, edit.request, content)) {
        return null;
      }
      return await replacementRow(drizzleOn(c), next);
    });
    if (row === null) {
      return { id };
    }
    if (row.catalog !== null) {
      throw new SaidRefusal(() => L("core.remote.manualOnly"));
    }
    const kept = this.unseal(row);
    const address = url === undefined ? kept?.url : this.address(url);
    if (address === undefined) {
      throw new SaidRefusal(() => L("core.remote.unreadable"));
    }
    const { origin } = new URL(address);
    const moved = row.origin !== origin;
    const confirmed =
      confirmedOrigin !== undefined && URL.canParse(confirmedOrigin)
        ? new URL(confirmedOrigin).href
        : undefined;
    if (moved && confirmed !== `${origin}/`) {
      throw new SaidRefusal(() => L("core.remote.confirmOrigin"));
    }
    if (auth === "oauth") {
      return await this.sendToSignIn({
        ...(app === null ? {} : { app }),
        askedAt,
        personId: actorId,
        reopenings,
        replacement: next,
        wanted: { auth, name: row.name, url: address },
      });
    }
    const secret: Secret =
      auth === "none"
        ? { auth, url: address }
        : {
            auth,
            token:
              token ??
              (!moved && kept?.auth === "token" ? kept.token : missingToken()),
            url: address,
          };
    await this.replace(actorId, reopenings, next, secret);
    return { id };
  }

  async editDone(actorId: string, clientId: unknown): Promise<boolean> {
    if (!isClientId(clientId)) {
      refuse("invalid");
    }
    return await transaction(this.pool, async (c) => {
      await administrator(c, actorId);
      return await wasMade(c, {
        clientId,
        method: "editConnection",
        personId: actorId,
      });
    });
  }

  // A new token, or a new sign-in, for a connector there already. Which agents
  // use it stays.
  async reconnect(
    actorId: string,
    p: Record<string, unknown>,
    device?: string
  ): Promise<ConnectOutcome> {
    const askedAt = Date.now();
    const reopenings = await reopeningsNow(this.pool);
    const row = await this.read(actorId, p.id, device);
    const replacement = {
      ...(device === undefined ? {} : { device }),
      id: row.id,
      revision: row.signedInAt,
    };
    const kept = this.unseal(row);
    checkReconnectRevision(p.revision, row.signedInAt, kept);
    const entry = entryNamed(row.catalog);
    // Sealed under another key, the address is gone too, unless it is the
    // catalog's own, with nothing of the person's in it.
    const fixed = entry?.url.includes("{") === false ? entry.url : undefined;
    const url = kept?.url ?? fixed;
    if (url === undefined) {
      throw new SaidRefusal(() => L("core.remote.unreadable"));
    }
    if (row.auth !== "oauth") {
      const secret: Secret =
        row.auth === "token"
          ? { auth: "token", token: typedToken(p), url }
          : { auth: "none", url };
      await this.replace(actorId, reopenings, replacement, secret);
      return { id: row.id };
    }
    const typed = connectionApp(p.app);
    if (typed === undefined) {
      throw new SaidRefusal(() => L("core.remote.appInvalid"));
    }
    const before = kept?.auth === "oauth" ? kept : undefined;
    const app = typed ?? before?.app;
    return await this.sendToSignIn(
      {
        askedAt,
        personId: actorId,
        reopenings,
        replacement,
        wanted: {
          auth: "oauth",
          name: row.name,
          url,
          ...(entry === undefined ? {} : { entry }),
        },
        ...(app === undefined ? {} : { app }),
      },
      typed === null && app !== undefined ? before?.grant : undefined
    );
  }

  private async replace(
    actorId: string,
    reopenings: number,
    next: Replacement,
    secret: Secret
  ): Promise<void> {
    const { id, edit } = next;
    let ended: { conversationId: string; personId: string }[] = [];
    const before = await transaction(this.pool, async (c) => {
      await administrator(c, actorId, reopenings, next.device);
      if (
        edit !== undefined &&
        (await alreadyMade(c, edit.request, edit.content))
      ) {
        return null;
      }
      return await replacementRow(drizzleOn(c), next);
    });
    if (before === null) {
      return;
    }
    // What an administrator let open was what comes from there. Somewhere else
    // is let open again, or not.
    const { origin } = new URL(secret.url);
    const screensAt = before.origin === origin ? before.screensAt : null;
    const found = await this.inspect(secret, waysOf({ ...before, screensAt }), {
      actor: actorId,
      name: before.name,
      target: id,
    });
    // Older clients did not send the revision they displayed. Once changed
    // in place, their saved form must never send a credential to this address.
    const requiresRevision =
      edit !== undefined || this.unseal(before)?.requiresRevision === true;
    const saved = this.seal(
      id,
      requiresRevision ? { ...secret, requiresRevision: true } : secret
    );
    await this.change(
      actorId,
      async (c, db, now) => {
        if (
          edit !== undefined &&
          (await madeBefore(c, edit.request, edit.content, now))
        ) {
          return;
        }
        const {
          name,
          screensAt: openAt,
          signedInAt,
        } = await replacementRow(db, next);
        if (edit !== undefined) {
          const rules = await destinationRules(db);
          const blocked = reachedBy(origin, secret)
            .map((at) => new URL(at))
            .find((at) => !mayReach(rules, at));
          if (blocked !== undefined) {
            throw blockedRefusal(placeOf(blocked));
          }
        }
        await db
          .update(connectors)
          .set({
            auth: secret.auth,
            checkedAt: now,
            leftOut: found.leftOut,
            // The catalog's address may have moved since it was connected.
            origin,
            // Closed meanwhile, they stay closed.
            screensAt: openAt === screensAt ? screensAt : null,
            sealed: saved,
            signedInAt: Math.max(now, signedInAt + 1),
            status: "ready",
          })
          .where(eq(connectors.id, id));
        await putTools(db, id, found);
        await note(c, {
          actor: actorId,
          at: now,
          detail: { name },
          kind:
            edit === undefined ? "connector.reconnected" : "connector.updated",
          target: id,
        });
        // It may be another account now: what waits was asked of the one before.
        ended = await db
          .update(toolApprovals)
          .set({ decidedAt: now, status: "reconnected" })
          .where(
            and(
              eq(toolApprovals.status, "pending"),
              gt(toolApprovals.expiresAt, now),
              sql`${toolApprovals.args}->>'connectorId' = ${id}`
            )
          )
          .returning({
            conversationId: toolApprovals.conversationId,
            personId: toolApprovals.requestedBy,
          });
        if (edit !== undefined) {
          await recordMade(c, edit.request, [id]);
        }
      },
      reopenings,
      next.device
    );
    for (const { conversationId, personId } of ended) {
      this.requestEnded?.(personId, conversationId);
    }
  }

  // Asks the service for its tools again. After a restore, this is what lets
  // agents use it.
  async check(actorId: string, id: unknown): Promise<void> {
    const reopenings = await reopeningsNow(this.pool);
    for (let tries = 0; tries < CHECK_TRIES; tries += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- tried again only after the one before it lost
      if (await this.checked(actorId, id, reopenings)) {
        return;
      }
    }
    throw new SaidRefusal(() => L("core.remote.changed"));
  }

  // False, and nothing kept: the connector was signed in again meanwhile, so
  // these are the tools of a sign-in it no longer has.
  private async checked(
    actorId: string,
    id: unknown,
    reopenings: number
  ): Promise<boolean> {
    const row = await this.read(actorId, id);
    const { found, used } = await this.withService(
      row,
      async (session, held) => ({ found: await session.tools(), used: held })
    ).catch(async (error: unknown) => {
      throw await this.stopped(error, {
        actor: actorId,
        name: row.name,
        target: row.id,
      });
    });
    let kept = false;
    await this.change(
      actorId,
      async (c, db, now) => {
        const { name } = await rowOf(db, row.id);
        const same = await db
          .update(connectors)
          .set({ checkedAt: now, leftOut: found.leftOut, status: "ready" })
          .where(sameSeal(used))
          .returning({ id: connectors.id });
        if (same.length === 0) {
          return;
        }
        kept = true;
        await putTools(db, row.id, found);
        await note(c, {
          actor: actorId,
          at: now,
          detail: { name },
          kind: "connector.checked",
          target: row.id,
        });
      },
      reopenings
    );
    return kept;
  }

  async rename(actorId: string, id: unknown, typed: unknown): Promise<void> {
    const name = connectionName(typed);
    if (name === undefined) {
      throw new SaidRefusal(() =>
        L("core.remote.nameInvalid", { max: CONNECTION_LIMITS.name })
      );
    }
    await this.change(actorId, async (c, db, now) => {
      const row = await rowOf(db, id);
      if (row.name === name) {
        return;
      }
      if (await named(db, name, row.id)) {
        throw new SaidRefusal(() => L("core.remote.nameTaken"));
      }
      await db
        .update(connectors)
        .set({ name })
        .where(eq(connectors.id, row.id));
      await note(c, {
        actor: actorId,
        at: now,
        detail: { name, was: row.name },
        kind: "connector.renamed",
        target: row.id,
      });
    });
  }

  async remove(actorId: string, id: unknown): Promise<void> {
    await this.change(actorId, async (c, db, now) => {
      const { id: target, name } = await rowOf(db, id);
      await db.delete(connectors).where(eq(connectors.id, target));
      await note(c, {
        actor: actorId,
        at: now,
        detail: { name },
        kind: "connector.removed",
        target,
      });
    });
  }

  // What an agent may do with a connector.
  async setAccess(
    actorId: string,
    p: { id: unknown; agentId: unknown; level: unknown }
  ): Promise<void> {
    const level: ConnectionLevel = isConnectionLevel(p.level)
      ? p.level
      : refuse("invalid");
    await this.change(actorId, async (c, db, now) => {
      const { id: connectorId, name } = await rowOf(db, p.id);
      const [agent] =
        typeof p.agentId === "string"
          ? await db
              .select({ id: agents.id, name: agents.name })
              .from(agents)
              .where(and(eq(agents.id, p.agentId), isNull(agents.archivedAt)))
          : [];
      if (agent === undefined) {
        throw new SaidRefusal(() => L("core.remote.agentGone"));
      }
      const mine = and(
        eq(connectorAccess.connectorId, connectorId),
        eq(connectorAccess.agentId, agent.id)
      );
      const [was] = await db.select().from(connectorAccess).where(mine);
      if ((was?.level ?? "none") === level) {
        return;
      }
      await db.delete(connectorAccess).where(mine);
      if (level !== "none") {
        await db
          .insert(connectorAccess)
          .values({ agentId: agent.id, connectorId, grantedAt: now, level });
      }
      await note(c, {
        actor: actorId,
        at: now,
        detail: { agent: agent.name, level, name },
        kind: "connector.access",
        target: connectorId,
      });
    });
  }

  // Whether the interfaces its tools come with may open in a conversation
  // (connector-screens.ts). On, the service is told so and asked again what it
  // offers, since many offer none until then. `origin`: where the administrator
  // saw that they come from. Every card of before closes either way.
  async setScreens(
    actorId: string,
    p: { id: unknown; on: boolean; origin: unknown }
  ): Promise<void> {
    const reopenings = await reopeningsNow(this.pool);
    const row = await this.read(actorId, p.id);
    if (row.origin !== p.origin) {
      throw new SaidRefusal(() => L("core.remote.configurationChanged"));
    }
    if ((row.screensAt !== null) === p.on) {
      return;
    }
    const screensAt = p.on ? Date.now() : null;
    const asked = p.on
      ? await this.withService(
          { ...row, screensAt },
          async (session, used) => ({ found: await session.tools(), used })
        ).catch(async (error: unknown) => {
          throw await this.stopped(error, {
            actor: actorId,
            name: row.name,
            target: row.id,
          });
        })
      : undefined;
    await this.change(
      actorId,
      async (c, db, now) => {
        const { name, origin } = await rowOf(db, row.id);
        const same = await db
          .update(connectors)
          .set({
            screensAt,
            ...(asked === undefined
              ? {}
              : { checkedAt: now, leftOut: asked.found.leftOut }),
          })
          .where(
            asked === undefined
              ? and(
                  eq(connectors.id, row.id),
                  eq(connectors.origin, row.origin)
                )
              : sameSeal(asked.used)
          )
          .returning({ id: connectors.id });
        if (same.length === 0) {
          throw new SaidRefusal(() => L("core.remote.configurationChanged"));
        }
        await (asked === undefined
          ? db
              .update(connectorTools)
              .set({ audience: "both", screen: null })
              .where(eq(connectorTools.connectorId, row.id))
          : putTools(db, row.id, asked.found));
        await note(c, {
          actor: actorId,
          at: now,
          detail: { name, on: p.on ? "yes" : "no", origin },
          kind: "connector.screens",
          target: row.id,
        });
      },
      reopenings
    );
  }

  // Where agents may reach (destinations.ts).
  async setDestinations(
    actorId: string,
    p: { domains?: unknown; restricted?: unknown; revision?: unknown }
  ): Promise<DestinationRules> {
    let saved = ANY_DESTINATION;
    await this.change(actorId, async (c, _db, now) => {
      saved = await saveDestinations(c, actorId, p, now);
    });
    return saved;
  }

  private async read(
    actorId: string,
    id: unknown,
    device?: string
  ): Promise<Row> {
    return await transaction(this.pool, async (c) => {
      await administrator(c, actorId, undefined, device);
      return await rowOf(drizzleOn(c), id);
    });
  }

  // Under the lock every dispatch shares, so a change waits for what is being
  // decided with what was there before, and the next decision reads this one.
  private async change(
    actorId: string,
    apply: (c: PoolClient, db: Tx, now: number) => Promise<void>,
    reopenings?: number,
    device?: string
  ): Promise<void> {
    await transaction(this.pool, async (c) => {
      await lockAdministration(c);
      await administrator(c, actorId, reopenings, device);
      await apply(c, drizzleOn(c), Date.now());
    });
  }
}
