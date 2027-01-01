// The address of the database of reports, as its owner wrote it.
import type { PoolConfig } from "pg";

export class AddressError extends Error {
  override name = "AddressError";
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return "";
  }
};

// Every part has to be in the address: pg fills a missing one in from PGHOST,
// PGUSER and the like, which may be another program's. None is repeated in
// what is said of it.
export function addressOf(text: string, ca?: string): PoolConfig {
  const url = URL.parse(text.trim());
  const parts = {
    database: decoded(url?.pathname.slice(1) ?? ""),
    host: url?.hostname.replaceAll(/^\[|\]$/gu, "") ?? "",
    password: decoded(url?.password ?? ""),
    user: decoded(url?.username ?? ""),
  };
  if (
    url === null ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    Object.values(parts).includes("")
  ) {
    throw new AddressError(
      "must be written as postgres://user:password@host:5432/database, with every part"
    );
  }
  const { sslmode = "verify-full", ...others } = Object.fromEntries(
    url.searchParams
  );
  if (
    Object.keys(others).length > 0 ||
    !["disable", "verify-full"].includes(sslmode)
  ) {
    throw new AddressError(
      "takes only sslmode after the database, and it is verify-full or disable"
    );
  }
  return {
    ...parts,
    port: url.port === "" ? 5432 : Number(url.port),
    ssl:
      sslmode === "disable"
        ? false
        : { rejectUnauthorized: true, ...(ca === undefined ? {} : { ca }) },
  };
}
