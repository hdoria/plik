// The installed server with no provider connected, a browser and Android's
// own link and snapshot decoder. WIKI_SHOTS keeps the reader's view.
import { randomBytes } from "node:crypto";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneLink } from "./helpers/phone-app";

const ENABLE = "Ativar propostas automáticas para a wiki";
const NOTICE = "A IA lê as mensagens deste canal para propor mudanças na wiki.";

describe.skipIf(!builtServerReady)(
  "the wiki notice on the installed server",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let link: PhoneLink;
    const pageFor = async (key: string): Promise<Page> => {
      const context = await browser.newContext({
        locale: "pt-BR",
        serviceWorkers: "block",
        viewport: { height: 800, width: 1280 },
      });
      await context.addCookies([
        { httpOnly: true, name: "tucano", url: server.url, value: key },
      ]);
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      await firstNavigation(page, server.url);
      await page.locator(".composer__field textarea").waitFor();
      return page;
    };
    const keyFor = async (role: string): Promise<string> => {
      const key = `p_${randomBytes(32).toString("base64url")}`;
      await server.admin.query(
        "INSERT INTO person_keys (hash, person_id, created_at) SELECT $1, id, $2 FROM people WHERE role = $3",
        [hashSecret(key), Date.now(), role]
      );
      return key;
    };
    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Prado");
      await server.start({});
      await withoutFirstSetup(server.admin);
      await server.admin.query(
        `INSERT INTO people (id,name,role,prefs,created_at) VALUES ('reader','Bia Alves','member','{"seenVersion":"99.0.0"}',1)`
      );
      browser = await chromium.launch({ headless: true });
    }, 300_000);

    afterAll(async () => {
      link?.stop();
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("requires confirmation, informs other pages live and survives reopening on a phone", async () => {
      const admin = await pageFor(await keyFor("owner"));
      const key = await keyFor("member");
      const member = await pageFor(key);
      await expect(member.getByText(ENABLE).count()).resolves.toBe(0);
      const enable = admin.getByRole("button", { name: ENABLE, exact: true });
      await enable.click();
      const dialog = admin.getByRole("dialog");
      await dialog.getByRole("button", { name: "Cancelar" }).click();
      await dialog.waitFor({ state: "detached" });
      await expect(member.getByText(NOTICE).count()).resolves.toBe(0);
      await enable.click();
      const shots = process.env.WIKI_SHOTS;
      if (shots !== undefined) {
        await dialog.waitFor();
        await admin.screenshot({
          animations: "disabled",
          path: path.join(shots, "wiki-capture-confirm.png"),
        });
      }
      await admin
        .getByRole("dialog")
        .getByRole("button", { name: ENABLE, exact: true })
        .click();
      await member.getByText(NOTICE).waitFor();
      if (shots !== undefined) {
        await member.screenshot({
          animations: "disabled",
          path: path.join(shots, "wiki-capture.png"),
        });
      }
      const phone = await phoneApp();
      link = new phone.Link(server.url, key, null, undefined, phone.fetchHttp);
      link.incoming(() => {});
      const seen = async () => {
        const state = await link.call("snapshot", {}, phone.Snapshot);
        return state.conversations.filter((c) => c.isChannel);
      };
      await expect(seen()).resolves.toContainEqual(
        expect.objectContaining({ wikiCapture: true })
      );
      await admin
        .getByRole("button", { name: "Desativar propostas automáticas" })
        .click();
      await member.getByText(NOTICE).waitFor({ state: "detached" });
      await expect(seen()).resolves.not.toContainEqual(
        expect.objectContaining({ wikiCapture: true })
      );
    }, 120_000);
  }
);
