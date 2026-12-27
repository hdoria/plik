// A field sent as null is the field left out (withoutNulls, src/shared/rpc-shapes.ts), as signed-in pages call a server
// on PostgreSQL. test/null-fields-core.test.ts asks the same of the core on SQLite. Real PostgreSQL in Docker: only
// with POSTGRES_PROOF=1. The people and names are made up.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { channelEditError } from "../src/core/people-rules";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { servePeople } from "../src/server/postgres-people";
import { serveWiki } from "../src/server/postgres-wiki";
import type { Snapshot } from "../src/shared/rpc";
import type {
  Conversation,
  MessageHit,
  Person,
  WikiPage,
} from "../src/shared/types";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";

const owner: Person = {
  about: "",
  id: FIXTURE.owner,
  name: "Ana",
  role: "owner",
};
const member: Person = {
  about: "",
  id: FIXTURE.member,
  name: "Bia",
  role: "member",
};
const PEOPLE = new Map([owner, member].map((p) => [p.id, p]));

// What a page was told of this channel, in the order it came.
const told = (page: Page, id: string): Conversation[] =>
  page
    .events()
    .flatMap((e) =>
      e.type === "conversation" && e.conversation.id === id
        ? [e.conversation]
        : []
    );

const invitesIn = async (pool: Pool): Promise<number> => {
  const { rows } = await pool.query("SELECT 1 FROM invites");
  return rows.length;
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a field sent as null, on PostgreSQL",
  () => {
    let root = "";
    let pool: Pool;
    let pages: PostgresChatPages;
    let http: Server;
    let boss: Page;
    let other: Page;

    const channel = async (id: string): Promise<Conversation | undefined> => {
      const { conversations } = await boss.call<Snapshot>("snapshot");
      return conversations.find((c) => c.id === id);
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-nulls-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveChannels(pages, pool);
      servePeople(pages, pool);
      serveWiki(pages, pool);
      await pages.start();
      // The server's sign-in, in short: whom the header names.
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      const { port } = http.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      boss = await openPage(base, { "x-person": owner.id });
      other = await openPage(base, { "x-person": member.id });
    }, 300_000);

    afterAll(async () => {
      boss?.close();
      other?.close();
      await pages?.stop();
      http?.closeAllConnections();
      http?.close();
      await pool?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("leaves a channel's label, topic and threads as they are", async () => {
      const id = await boss.call<string>("createChannel", {
        label: "Our deals",
        name: "deals",
        threads: true,
        topic: "Plans",
      });
      const before = await channel(id);
      expect(before).toMatchObject({
        label: "Our deals",
        threads: true,
        topic: "Plans",
      });
      await waitFor("the new channel", () => told(other, id).length > 0);
      const heard = told(other, id).length;
      for (const change of [
        { label: null },
        { topic: null },
        { threads: null },
        { label: null, name: null, threads: null, topic: null },
      ]) {
        await boss.call("renameChannel", { ...change, id });
        await expect(channel(id)).resolves.toStrictEqual(before);
      }

      // Beside what is asked, only that changes, and it is the first the others hear of.
      await boss.call("renameChannel", {
        id,
        label: null,
        threads: null,
        topic: "This week",
      });
      await expect(channel(id)).resolves.toStrictEqual({
        ...before,
        topic: "This week",
      });
      await waitFor("the new topic", () => told(other, id).length > heard);
      expect(told(other, id).slice(heard)).toMatchObject([
        { label: "Our deals", threads: true, topic: "This week" },
      ]);
      // Empty still clears, and false still turns off.
      await boss.call("renameChannel", { id, label: "", threads: false });
      const cleared = await channel(id);
      expect(cleared?.label).toBeUndefined();
      expect(cleared?.threads ?? false).toBeFalsy();
      expect(cleared?.topic).toBe("This week");
    }, 60_000);

    it("still refuses whoever may not edit the channel first", async () => {
      const id = await boss.call<string>("createChannel", {
        label: "Prices",
        name: "prices",
      });
      const before = await channel(id);
      for (const change of [
        { label: null },
        { topic: null },
        { threads: null },
      ]) {
        await expect(
          other.call("renameChannel", { ...change, id })
        ).rejects.toThrow(channelEditError());
      }
      await expect(channel(id)).resolves.toStrictEqual(before);
    }, 60_000);

    it("writes, finds and saves what comes with other fields null", async () => {
      const id = await boss.call<string>("createChannel", { name: "harvest" });
      await boss.call("sendMessage", {
        conversationId: id,
        files: null,
        images: null,
        text: "The plums are ripe",
        threadId: null,
      });
      // Looked for in every conversation, as with none said.
      const found = await boss.call<MessageHit[]>("searchMessages", {
        conversationId: null,
        q: "plums",
      });
      expect(found.map((hit) => hit.conversationId)).toStrictEqual([id]);
      await boss.call("wikiSave", {
        body: "Plums.",
        kind: null,
        rename: null,
        title: "Harvest",
      });
      const page = await boss.call<WikiPage>("wikiPage", { title: "Harvest" });
      expect(page.body.trim()).toBe("Plums.");
    }, 60_000);

    it("refuses it where it would open an invite to anyone, ask for no approval or delete a page unread", async () => {
      const made = await invitesIn(pool);
      await expect(
        boss.call("invitePerson", { access: null, role: "member" })
      ).rejects.toThrow("(access)");
      await expect(
        boss.call("createSharedInvite", { access: null })
      ).rejects.toThrow("(access)");
      await expect(
        boss.call("invitePerson", { email: null, role: "member" })
      ).rejects.toThrow("(email)");
      await expect(invitesIn(pool)).resolves.toBe(made);

      const folder = { name: "Contracts", parentId: null, rule: "" };
      await expect(
        boss.call("docFolderSave", { ...folder, needsApproval: null })
      ).rejects.toThrow("(needsApproval)");

      await boss.call("wikiSave", { body: "Pears.", title: "Orchard" });
      for (const call of [
        { method: "wikiRemove", more: {} },
        { method: "wikiSave", more: { body: "Nothing." } },
      ]) {
        await expect(
          boss.call(call.method, {
            ...call.more,
            expectedHash: null,
            title: "Orchard",
          })
        ).rejects.toThrow("(expectedHash)");
      }
      const page = await boss.call<WikiPage>("wikiPage", { title: "Orchard" });
      expect(page.body.trim()).toBe("Pears.");
    }, 60_000);
  }
);
