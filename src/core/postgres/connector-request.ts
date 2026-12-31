// What the page asked for about a connector, checked before anything uses it
// (docs/adr/0011). Everything here comes in as unknown.
import { CONNECTION_LIMITS, isConnectionAuth } from "../../shared/connections";
import type { ConnectionApp, ConnectionAuth } from "../../shared/connections";
import { L } from "../../shared/lang";
import { cleanName } from "../people-rules";
import { refuse } from "./administration";
import { isClientId } from "./message-receipts";
import { SaidRefusal } from "./said-refusal";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const TOKEN = /^[\u0021-\u007E]+$/u;

// A credential as typed: one line of printable text. Undefined: not one.
export function credential(
  v: unknown,
  max: number = CONNECTION_LIMITS.secret
): string | undefined {
  const text = typeof v === "string" ? v.trim() : "";
  return TOKEN.test(text) && text.length <= max ? text : undefined;
}

// Null: no app was given. Undefined: what was given is not one.
export function connectionApp(v: unknown): ConnectionApp | null | undefined {
  if (v === undefined || v === null) {
    return null;
  }
  if (!isRecord(v)) {
    return undefined;
  }
  const clientId = credential(v.clientId, CONNECTION_LIMITS.appId);
  const given = v.clientSecret !== undefined && v.clientSecret !== "";
  const clientSecret = given ? credential(v.clientSecret) : undefined;
  if (clientId === undefined || (given && clientSecret === undefined)) {
    return undefined;
  }
  return { clientId, ...(clientSecret === undefined ? {} : { clientSecret }) };
}

export function connectionEdit(p: Record<string, unknown>): {
  app: ConnectionApp | null;
  auth: ConnectionAuth;
  clientId: string;
  confirmedOrigin: string | undefined;
  id: string;
  revision: number;
  token: string | undefined;
  url: string | undefined;
} {
  const { app, auth, clientId, confirmedOrigin, id, revision, token, url } = p;
  if (
    typeof id !== "string" ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !isConnectionAuth(auth) ||
    !isClientId(clientId) ||
    (url !== undefined && typeof url !== "string") ||
    (confirmedOrigin !== undefined && typeof confirmedOrigin !== "string") ||
    (auth !== "oauth" && app !== undefined) ||
    (auth !== "token" && token !== undefined)
  ) {
    refuse("invalid");
  }
  const own = connectionApp(app);
  if (own === undefined) {
    throw new SaidRefusal(() => L("core.remote.appInvalid"));
  }
  const supplied = token === undefined ? undefined : credential(token);
  if (token !== undefined && supplied === undefined) {
    throw new SaidRefusal(() => L("core.remote.tokenInvalid"));
  }
  return {
    app: own,
    auth,
    clientId,
    confirmedOrigin,
    id,
    revision,
    token: supplied,
    url,
  };
}

export function connectionName(v: unknown): string | undefined {
  const name = typeof v === "string" ? cleanName(v) : "";
  return name !== "" && name.length <= CONNECTION_LIMITS.name
    ? name
    : undefined;
}

// The answers to a catalog entry's questions, as text and nothing else.
export function catalogValues(v: unknown): Record<string, string> {
  if (!isRecord(v)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(v).flatMap(([key, value]) =>
      typeof value === "string" &&
      value.length <= CONNECTION_LIMITS.secret &&
      /^[a-z]{1,40}$/u.test(key)
        ? [[key, value] as const]
        : []
    )
  );
}
