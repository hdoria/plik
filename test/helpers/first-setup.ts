// The first setup is over the app for the owner of a new installation
// (src/renderer/src/components/FirstSetup.tsx). A test about something else
// puts it off, as a person does.
import type { Pool } from "pg";
import type { Page } from "playwright";
import { expect } from "vitest";

import type { FirstSetupMark } from "../../src/shared/first-setup";

export const skipFirstSetup = async (page: Page): Promise<void> => {
  const setup = page.locator(".first-setup");
  await setup.getByRole("button", { name: "Pular" }).click();
  await setup.waitFor({ state: "detached" });
};

// An installation that had an AI once isn't new: nothing of the setup shows.
export const withoutFirstSetup = async (admin: Pool): Promise<void> => {
  await admin.query(
    "INSERT INTO activity (id, at, person_id, kind) SELECT 'not-new', 1, id, 'ai.removed' FROM people WHERE role = 'owner'"
  );
};

// The app moves on before the server has what the owner chose (putOffFirstSetup,
// in src/renderer/src/store.ts), and the server answers that it took the request
// before it keeps it. Another page of theirs, or this one loaded again, opens by
// what was kept: a test that goes there waits for this first.
export const keptFirstSetup = async (
  admin: Pool,
  chosen: FirstSetupMark
): Promise<void> => {
  await expect
    .poll(
      async () => {
        const { rows } = await admin.query<{ mark: string | null }>(
          "SELECT prefs->>'firstSetup' AS mark FROM people WHERE role = 'owner'"
        );
        return rows.map(({ mark }) => mark);
      },
      { message: "what the server kept of the owner's choice" }
    )
    .toStrictEqual([chosen]);
};
