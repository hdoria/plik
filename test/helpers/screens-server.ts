// The server whose invites the phone apps are compared on (mobile/screens/): the built one, on a PostgreSQL of its
// own, with invented people. Everything on the compared part of the screen is fixed, and so is what decides a color.
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { PostgresPeople } from "../../src/core/postgres/people";
import { builtServer } from "./built-server";
import { withoutFirstSetup } from "./first-setup";

const DAY = 86_400_000;
// The middle of the day in UTC, for the same date in every time zone from -12 to +11.
const MADE = Date.UTC(2026, 0, 10, 12);
const LATE = Date.UTC(2026, 0, 17, 12);
// The list shows no year.
const OPEN = Date.UTC(2099, 0, 17, 12);

const LONG = "maria.fernanda.albuquerque@comercial.example.com";

// Whose phone it is. Administrators' invites are the owner's to renew and cancel, so an administrator sees them
// without buttons, and all of them fit on one screen. A face takes its color from the id.
const ADMIN = { id: "screens-admin", name: "Davi Melo" };

/** From the top of the list down: a short and a long title, without a mark and with one. */
const INVITES = [
  { emailed: null, expiresAt: OPEN, name: "Bia Lima" },
  { emailed: null, expiresAt: OPEN, name: LONG },
  // Marked "Vencido".
  { emailed: null, expiresAt: LATE, name: "Caio Reis" },
  // Marked "Envio não confirmado".
  { emailed: false, expiresAt: OPEN, name: LONG },
] as const;

const fill = async (db: Pool): Promise<void> => {
  await db.query(
    `INSERT INTO people (id, name, role, prefs, created_at) VALUES ($1, $2, 'admin', '{"language":"pt"}', $3)`,
    [ADMIN.id, ADMIN.name, MADE]
  );
  await Promise.all(
    INVITES.map(
      async ({ emailed, expiresAt, name }, place) =>
        await db.query(
          `INSERT INTO invites (hash, role, name, needs_code, emailed, created_by, created_at, expires_at)
         SELECT $1, 'admin', $2, false, $3, id, $4, $5 FROM people WHERE role = 'owner'`,
          [randomUUID(), name, emailed, MADE - place * DAY, expiresAt]
        )
    )
  );
};

export interface ScreensServer {
  clean: () => Promise<void>;
  /** What a phone opens to connect, with a key of its own. */
  link: () => Promise<string>;
  port: string;
}

export const screensServer = async (): Promise<ScreensServer> => {
  const server = await builtServer("Pomar");
  try {
    server.command("owner", "Ana");
    await withoutFirstSetup(server.admin);
    await fill(server.admin);
    // Nothing is ever sent: with an SMTP server set, the page has no notice about email under the list.
    await server.start({
      TUCANO_SMTP_FROM: "popos@example.com",
      TUCANO_SMTP_HOST: "127.0.0.1",
      TUCANO_SMTP_PORT: "9",
      TUCANO_SMTP_SECURITY: "none",
      TUCANO_URL: "https://popos.example.com/",
    });
  } catch (error) {
    await server.clean();
    throw error;
  }
  const people = new PostgresPeople(server.admin);
  return {
    clean: server.clean,
    link: async () => {
      const made = await people.deviceKey(ADMIN.id, "screens");
      if (made === undefined) {
        throw new Error("The test server gave no key to the phone");
      }
      const asked = new URLSearchParams({ token: made.key, url: server.url });
      return `tucano://connect?${asked.toString()}`;
    },
    port: new URL(server.url).port,
  };
};
