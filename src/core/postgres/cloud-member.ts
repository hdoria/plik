// The Cloud directory knows an address, but sends this installation only its
// keyed lookup. A choice is for the same local account and confirmation the
// directory saw. Only the device receives the key, after one last check here.
import { createHmac, randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import type { Role } from "../../shared/types";
import { hashSecret, newKey } from "../people-rules";
import { shareAdministration } from "./administration";
import { keepKey } from "./device-keys";
import { drizzleOn } from "./drizzle";
import { sameText } from "./email-secrets";
import { people, personEmails, personKeys } from "./schema";
import { transaction } from "./transaction";

const MAX_ACCOUNTS = 10_000;
const MAX_TICKETS = 512;
const LIFETIME = 60_000;

interface Account {
  confirmedAt: number;
  email: string;
  personId: string;
  reopening: number;
  role: Role;
}

interface Ticket {
  expires: number;
  personId: string;
  stamp: string;
  timer: NodeJS.Timeout;
}

const accounts = (c: PoolClient) =>
  drizzleOn(c)
    .select({
      confirmedAt: personEmails.confirmedAt,
      email: personEmails.email,
      personId: people.id,
      reopening: people.reopening,
      role: people.role,
    })
    .from(personEmails)
    .innerJoin(people, eq(people.id, personEmails.personId));

const active = eq(people.active, true);

export class CloudMembers {
  readonly #pool: Pool;
  readonly #secret: string;
  readonly #pending = new Map<string, Ticket>();

  constructor(pool: Pool, secret: string) {
    this.#pool = pool;
    this.#secret = secret;
  }

  private mark(text: string): string {
    return createHmac("sha256", this.#secret).update(text).digest("base64url");
  }

  private stamp(row: Account): string {
    const { personId, reopening, email, confirmedAt, role } = row;
    return this.mark(
      JSON.stringify([
        "membership",
        personId,
        reopening,
        email,
        confirmedAt,
        role,
      ])
    );
  }

  // For small installations. Refuse a partial reading rather than report that
  // someone beyond the limit does not belong here.
  private async find(lookup: string): Promise<Account | undefined> {
    const rows = await transaction(this.#pool, async (c) => {
      await c.query("SET LOCAL statement_timeout = '5s'");
      return await accounts(c)
        .where(active)
        .limit(MAX_ACCOUNTS + 1);
    });
    if (rows.length > MAX_ACCOUNTS) {
      throw new Error("Cloud membership lookup limit reached");
    }
    return rows.find(({ email }) =>
      sameText(lookup, this.mark(`member:${email}`))
    );
  }

  async member(lookup: string): Promise<{ role: Role; stamp: string } | null> {
    const row = await this.find(lookup);
    return row ? { role: row.role, stamp: this.stamp(row) } : null;
  }

  async issue(
    lookup: string,
    stamp: string
  ): Promise<{ ticket: string } | undefined> {
    const row = await this.find(lookup);
    if (!row || !sameText(stamp, this.stamp(row))) {
      return undefined;
    }
    if (this.#pending.size >= MAX_TICKETS) {
      throw new Error("Too many pending Cloud tickets");
    }
    const ticket = randomBytes(32).toString("base64url");
    const hash = hashSecret(ticket);
    const timer = setTimeout(() => {
      this.#pending.delete(hash);
    }, LIFETIME).unref();
    this.#pending.set(hash, {
      expires: performance.now() + LIFETIME,
      personId: row.personId,
      stamp,
      timer,
    });
    return { ticket };
  }

  // A return to the space relies on an existing browser key. Another
  // account in the same browser must not silently stand in for this one.
  async resume(key: string, proof: string): Promise<boolean> {
    return await transaction(this.#pool, async (c) => {
      await c.query("SET LOCAL statement_timeout = '5s'");
      const [row] = await accounts(c)
        .innerJoin(personKeys, eq(personKeys.personId, people.id))
        .where(and(active, eq(personKeys.hash, hashSecret(key))));
      return (
        row !== undefined &&
        sameText(hashSecret(`resume:${this.stamp(row)}`), proof)
      );
    });
  }

  async enter(
    ticket: string,
    label: string
  ): Promise<{ key: string } | undefined> {
    const hash = hashSecret(ticket);
    const held = this.#pending.get(hash);
    if (!held) {
      return undefined;
    }
    // Consume before yielding, even on a lost connection or a failed write.
    this.#pending.delete(hash);
    clearTimeout(held.timer);
    if (performance.now() >= held.expires) {
      return undefined;
    }
    return await transaction(
      this.#pool,
      async (c): Promise<{ key: string } | undefined> => {
        await c.query("SET LOCAL statement_timeout = '5s'");
        await shareAdministration(c);
        const [row] = await accounts(c)
          .where(and(active, eq(people.id, held.personId)))
          .for("share");
        if (
          !row ||
          !sameText(held.stamp, this.stamp(row)) ||
          performance.now() >= held.expires
        ) {
          return undefined;
        }
        const key = newKey();
        await keepKey(c, key, {
          label,
          now: Date.now(),
          personId: row.personId,
        });
        return { key };
      }
    );
  }
}
