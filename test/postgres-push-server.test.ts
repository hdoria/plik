// Notices with the app closed, on the built server (docs/postgres-push.md):
// that src/server/index.ts gives what makes a notice the way to send it. The
// other tests put those together themselves, so none of them sees it there.
// The AI and the push service answer inside the server's process, and nothing
// leaves this machine. Needs `npm run build` and Docker: runs only with
// POSTGRES_PROOF=1.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import type { Inbox, WikiSource } from "../src/shared/types";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { openPage, waitFor } from "./helpers/postgres-page";
import { pushBrowser } from "./helpers/push-browser";

const HELPERS = path.join(import.meta.dirname, "helpers");
const FAKES = ["fake-openai.mjs", "fake-push-service.ts"].map(
  (name) => `--import=${pathToFileURL(path.join(HELPERS, name)).href}`
);

describe.skipIf(!builtServerReady)(
  "told while the app is closed, by a server",
  () => {
    let server: BuiltServer;
    let pushes = "";
    let keys = { admin: "", owner: "" };

    beforeAll(async () => {
      pushes = path.join(
        mkdtempSync(path.join(tmpdir(), "pg-push-server-")),
        "pushes"
      );
      writeFileSync(pushes, "");
      server = await builtServer("Pomar");
      server.command("owner", "Ana Prado");
      const people = new PostgresPeople(server.admin);
      const { rows } = await server.admin.query<{ id: string }>(
        "SELECT id FROM people WHERE role = 'owner'"
      );
      const owner = { id: rows[0]?.id ?? "" };
      const mine = await people.deviceKey(owner.id, "computer");
      const { code } = await people.createInvite(owner, { role: "admin" });
      const joined = await people.join(code, "Bia");
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      keys = { admin: joined.key, owner: mine?.key ?? "" };
      await server.start({
        NODE_OPTIONS: [process.env.NODE_OPTIONS ?? "", ...FAKES].join(" "),
        PUSHES_FILE: pushes,
        TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
      });
    }, 300_000);

    afterAll(async () => {
      await server?.clean();
    }, 120_000);

    it("tells who else decides it of a change proposed from a source of the wiki", async () => {
      const asks = await openPage(server.url, {
        cookie: `tucano=${keys.owner}`,
      });
      const decides = await openPage(server.url, {
        cookie: `tucano=${keys.admin}`,
      });
      const phone = pushBrowser();
      const endpoint = "https://fcm.googleapis.com/fcm/send/fixture";
      const sent = (): unknown[] =>
        readFileSync(pushes, "utf-8")
          .split("\n")
          .slice(0, -1)
          .map((line) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as fake-push-service.ts writes it
            const one = JSON.parse(line) as { body: string; endpoint: string };
            const words = phone.read(Buffer.from(one.body, "base64"));
            const note: unknown = JSON.parse(words);
            return { endpoint: one.endpoint, note };
          });
      try {
        await decides.call("setWebPush", {
          ...phone.keys,
          endpoint,
          lang: "pt",
          level: "mine",
        });
        // The words fake-openai.mjs writes a page from.
        const { id } = await asks.call<WikiSource>("wikiAddNote", {
          text: "Encontro fictício na quinta",
          title: "Reunião",
        });
        await asks.call("wikiIngestAgain", { id });
        // It waits for a decision, whoever is told of it.
        const { wiki } = await decides.call<Inbox>("inbox");
        expect(wiki?.total).toBe(1);

        await waitFor("the notice of the proposal", () => sent().length > 0);
        expect(sent()).toStrictEqual([
          {
            endpoint,
            note: {
              again: false,
              body: "Uma mudança na wiki espera a sua decisão.",
              changeId: wiki?.newest[0]?.id,
              tag: "wiki",
              title: "Pomar",
            },
          },
        ]);
      } finally {
        asks.close();
        decides.close();
      }
    }, 60_000);
  }
);
