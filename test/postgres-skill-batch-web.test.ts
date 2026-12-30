import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { pageErrors } from "./helpers/page-errors";
import { openPage } from "./helpers/postgres-page";

async function openSkills(view: Page): Promise<void> {
  await view
    .locator(".sidebar .rail__item", { hasText: "Conhecimento" })
    .click();
  await view.locator("[data-tab=skills]").click();
  await view.getByRole("tabpanel", { name: "Skills" }).waitFor();
}

// Lose just the first successful response at the page bridge, after the
// server has committed. The receipt lookup still goes through the real RPC.
async function loseAck(view: Page, generic = false): Promise<void> {
  await view.evaluate((failed) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      MessagePort.prototype,
      "postMessage"
    );
    const post: unknown = descriptor?.value;
    if (typeof post !== "function") {
      throw new TypeError("Missing message port");
    }
    let next: number | undefined;
    MessagePort.prototype.postMessage = function postMessage(
      this: MessagePort,
      message: unknown,
      options?: StructuredSerializeOptions | Transferable[]
    ) {
      if (
        typeof message === "object" &&
        message !== null &&
        "id" in message &&
        typeof message.id === "number"
      ) {
        if ("method" in message && message.method === "importSkills") {
          next = message.id;
        } else if (next !== undefined && message.id === next) {
          Object.defineProperty(MessagePort.prototype, "postMessage", {
            value: post,
          });
          Reflect.apply(post, this, [
            failed
              ? { id: next, code: "failed", error: "Unavailable" }
              : { id: next, transport: 0 },
          ]);
          return;
        }
      }
      Reflect.apply(post, this, [message, options]);
    };
  }, generic);
}

describe.skipIf(!builtServerReady)(
  "skill uploads on the built PostgreSQL server",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let page: Page;
    let errors: () => string[];

    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Prado");
      await server.start({});
      await withoutFirstSetup(server.admin);
      const key = `p_${randomBytes(32).toString("base64url")}`;
      await server.admin.query(
        "INSERT INTO person_keys (hash, person_id, created_at) SELECT $1, id, $2 FROM people WHERE role = 'owner'",
        [hashSecret(key), Date.now()]
      );
      await server.admin
        .query(`INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES
      ('iris', 'Iris', 'iris', 1, 1), ('lima', 'Lima', 'lima', 1, 1)`);
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({
        locale: "pt-BR",
        serviceWorkers: "block",
        viewport: { height: 800, width: 1280 },
      });
      await context.addCookies([
        { httpOnly: true, name: "tucano", url: server.url, value: key },
      ]);
      page = await context.newPage();
      page.setDefaultTimeout(20_000);
      errors = pageErrors(page);
      await firstNavigation(page, server.url);
      await openSkills(page);
    }, 300_000);

    afterAll(async () => {
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("refuses direct imports and receipt lookups by a member", async () => {
      const key = `p_${randomBytes(32).toString("base64url")}`;
      await server.admin.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ('reader', 'Marta', 'member', 1)"
      );
      await server.admin.query(
        "INSERT INTO person_keys (hash, person_id, created_at) VALUES ($1, 'reader', $2)",
        [hashSecret(key), Date.now()]
      );
      const member = await openPage(server.url, { cookie: `tucano=${key}` });
      try {
        const data = Buffer.from(
          "---\nname: secret\ndescription: Revisão\n---\nRevisar."
        ).toString("base64");
        const batch = {
          agents: [],
          clientId: "direct",
          files: [{ name: "SKILL.md", data }],
        };
        await expect(
          member.call("importSkills", { ...batch, check: false })
        ).rejects.toThrow(/permissão/u);
        await expect(
          member.call("importSkills", { ...batch, check: true })
        ).rejects.toThrow(/permissão/u);
        const stored = await server.admin.query(
          "SELECT id FROM skills WHERE name = 'secret'"
        );
        expect(stored.rows).toStrictEqual([]);
      } finally {
        member.close();
      }
    }, 60_000);

    it("reviews a folder, assigns two recipes together and recovers a lost answer", async () => {
      const folder = mkdtempSync(path.join(tmpdir(), "private-batch"));
      for (const [dir, name] of [
        ["a", "Plano"],
        ["b", "Resumo"],
        ["c", "Pláno"],
        ["d", ""],
      ] as const) {
        mkdirSync(path.join(folder, dir), { recursive: true });
        writeFileSync(
          path.join(folder, dir, "SKILL.md"),
          `---\nname: ${name}\ndescription: Ao concluir\n---\nRevisar.`
        );
      }
      const references = path.join(folder, "a", "references");
      mkdirSync(references);
      for (let i = 0; i < 72; i += 1) {
        writeFileSync(path.join(references, `note-${i}.md`), "Local only");
      }
      writeFileSync(
        path.join(references, "sample.dat"),
        Buffer.alloc(5 * 1024 * 1024)
      );
      const requests: boolean[] = [];
      let sentPath = false;
      page.on("request", (request) => {
        if (
          new URL(request.url()).pathname === "/rpc" &&
          request.postData()?.includes('"importSkills"') === true
        ) {
          const payload = request.postData() ?? "";
          requests.push(payload.includes('"check":true'));
          sentPath ||= payload.includes("private-batch");
        }
      });
      await page.locator("input[webkitdirectory]").setInputFiles(folder);
      const modal = page.getByRole("dialog");
      await modal
        .getByText("Arquivos ignorados por não se chamarem SKILL.md (73)")
        .waitFor();
      await modal.locator(".skill-add__item").first().waitFor();
      await modal.getByText("Dê um nome pra skill.").waitFor();
      await modal.getByText("Já existe uma skill chamada plano.").waitFor();
      await expect(modal.locator(".skill-add__item").count()).resolves.toBe(4);
      await modal.getByText("Marcar as 2", { exact: true }).click();
      const confirm = modal.getByText("Importar e ativar (2)", { exact: true });
      await expect(confirm.isDisabled()).resolves.toBeTruthy();
      await modal.getByText("Só alguns", { exact: true }).click();
      await modal.getByRole("button", { name: "Lima" }).click();
      expect(requests).toStrictEqual([]);
      // Drop the acknowledgement after the real commit. The page reads the receipt.
      await loseAck(page);
      await confirm.click();
      await modal.getByText("Importada", { exact: true }).nth(1).waitFor();
      expect(requests).toStrictEqual([false, true]);
      expect(sentPath).toBeFalsy();
      const saved = await server.admin.query(
        "SELECT name, agents FROM skills WHERE state = 'active' ORDER BY name"
      );
      expect(saved.rows).toStrictEqual([
        { name: "plano", agents: ["iris"] },
        { name: "resumo", agents: ["iris"] },
      ]);

      expect(errors()).toStrictEqual([]);
      const context = page.context();
      await page.close();
      await server.stop();
      await server.start({});
      const reopened = await context.newPage();
      await firstNavigation(reopened, server.url);
      await openSkills(reopened);
      await reopened.locator(".skill-line", { hasText: "plano" }).waitFor();
      await reopened.locator(".skill-line", { hasText: "resumo" }).waitFor();

      const files = ["plano", "teste", "extra"].map((name) => ({
        buffer: Buffer.from(
          `---\nname: ${name}\ndescription: Revisão\n---\nConferir.`
        ),
        mimeType: "text/markdown",
        name: "SKILL.md",
      }));
      await reopened
        .locator('input[type="file"][multiple]:not([webkitdirectory])')
        .setInputFiles(files);
      const review = reopened.getByRole("dialog");
      await review.getByText("Já existe uma skill chamada plano.").waitFor();
      await review.getByRole("searchbox").fill("teste");
      await review.getByRole("checkbox", { name: /teste/u }).check();
      await review.getByRole("searchbox").fill("");
      await review.getByText("Todos os agentes", { exact: true }).click();
      await loseAck(reopened, true);
      await review.getByText("Importar e ativar (1)", { exact: true }).click();
      await review.getByText("Importada", { exact: true }).waitFor();
      const added = await server.admin.query(
        "SELECT name, agents FROM skills WHERE name IN ('extra','teste')"
      );
      expect(added.rows).toStrictEqual([{ name: "teste", agents: [] }]);
    }, 180_000);
  }
);
