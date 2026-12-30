// A real directory, SMTP sink and two independently built installations. The
// two sites use different host names so Chromium cannot share device cookies.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { waitFor } from "./helpers/postgres-page";
import { freePort } from "./helpers/postgres-proof";

const BUILT = path.join(import.meta.dirname, "../out/main/cloud.js");
const READY = builtServerReady && existsSync(chromium.executablePath());
const ADDRESS = "mara@example.com";
const SINGLE = "fernando@example.com";
const CHAT = ".composer__field textarea";
const companies: BuiltServer[] = [];
let portal: ChildProcess | undefined;
let folder: string;
let site: string;
let smtp: FakeSmtp;
let browser: Browser;
let north: string;
let south: string;
let printed = "";
const keep = (text: string): void => {
  printed += text;
};

async function company(id: string, name: string, other: boolean) {
  const server = await builtServer(`${id}-internal`);
  companies.push(server);
  const origin = other
    ? server.url.replace("127.0.0.1", "localhost")
    : server.url;
  const secret = randomBytes(32).toString("base64url");
  server.command("owner", "Mara");
  await server.start({
    PLIK_CLOUD_SECRET: secret,
    PLIK_CLOUD_URL: site,
    TUCANO_URL: origin,
    TUCANO_WORKSPACE_NAME: name,
  });
  await withoutFirstSetup(server.admin);
  await server.admin.query(
    "INSERT INTO person_emails (person_id, email, confirmed_at) SELECT id, $1, 1 FROM people WHERE role='owner'",
    [ADDRESS]
  );
  if (!other) {
    await server.admin.query(
      "INSERT INTO people (id, name, role, created_at) VALUES ('single','Fernando','member',1)"
    );
    await server.admin.query(
      "INSERT INTO person_emails (person_id, email, confirmed_at) VALUES ('single',$1,1)",
      [SINGLE]
    );
  }
  return { name, id, origin, secret };
}

async function login(page: Page, email: string): Promise<void> {
  const before = smtp.mails.length;
  await firstNavigation(page, site);
  await page.locator("#email").fill(email);
  await page.keyboard.press("Enter");
  await page.locator("#code").waitFor();
  await waitFor("email from the directory", () => smtp.mails.length > before);
  const mail = smtp.mails.at(-1);
  if (mail?.to !== email || mail.code === undefined) {
    throw new Error("No code");
  }
  await page.locator("#code").fill(mail.code);
  await page.keyboard.press("Enter");
}

async function currentKey(page: Page, origin: string) {
  const cookies = await page.context().cookies(origin);
  const account = cookies.find((c) => c.name === "tucano");
  if (!account) {
    throw new Error("Missing browser session");
  }
  const session = await page.request.get(`${origin}/session`, {
    timeout: 5000,
  });
  const value: unknown = await session.json();
  expect(value).toMatchObject({ person: { role: "owner", name: "Mara" } });
  return account.value;
}

async function open(page: Page, origin: string) {
  await page.waitForURL(`${origin}/`);
  await page.locator(CHAT).waitFor();
  expect(new URL(page.url()).origin).toBe(origin);
}

describe.skipIf(!READY)(
  "one address on separate PostgreSQL installations",
  () => {
    beforeAll(async () => {
      const port = await freePort();
      site = `http://127.0.0.1:${port}`;
      smtp = await fakeSmtp();
      const a = await company("north", "Norte", false);
      const b = await company("south", "Sul", true);
      north = a.origin;
      south = b.origin;
      folder = mkdtempSync(path.join(tmpdir(), "cloud-web-"));
      const file = path.join(folder, "spaces.json");
      writeFileSync(file, JSON.stringify({ origin: site, spaces: [a, b] }), {
        mode: 0o600,
      });
      portal = spawn(process.execPath, [BUILT], {
        env: {
          PLIK_CLOUD_FILE: file,
          TUCANO_PORT: String(port),
          TUCANO_LOCALE: "pt",
          TUCANO_SMTP_FROM: "chat@example.com",
          TUCANO_SMTP_HOST: "127.0.0.1",
          TUCANO_SMTP_PORT: String(smtp.port),
          TUCANO_SMTP_USER: "mail",
          TUCANO_SMTP_PASSWORD: "test",
          TUCANO_SMTP_SECURITY: "none",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const stream of [portal.stdout, portal.stderr]) {
        stream?.setEncoding("utf-8").on("data", keep);
      }
      await waitFor("portal", async () => {
        if (portal?.exitCode !== null) {
          throw new Error("Portal stopped");
        }
        return await fetch(`${site}/readyz`, {
          method: "HEAD",
          signal: AbortSignal.timeout(1000),
        })
          .then((r) => r.status === 204)
          .catch(() => false);
      });
      browser = await chromium.launch({ headless: true });
    }, 300_000);

    afterAll(async () => {
      await browser?.close();
      if (portal?.exitCode === null) {
        const exit = once(portal, "exit", {
          signal: AbortSignal.timeout(10_000),
        });
        portal.kill("SIGTERM");
        await exit;
      }
      await smtp?.close();
      await Promise.all(
        companies.map(async (s) => {
          await s.clean();
        })
      );
      if (folder) {
        rmSync(folder, { force: true, recursive: true });
      }
    }, 120_000);

    it("enters both spaces with one mail, switches back with the original session and keeps secrets off the URLs", async () => {
      const page = await browser.newPage({ locale: "pt-BR" });
      page.setDefaultTimeout(15_000);
      const visited: string[] = [];
      page.on("request", (request) => {
        visited.push(request.url());
      });
      const before = smtp.mails.length;
      await login(page, ADDRESS);
      await page.getByRole("button", { name: /Norte/u }).click();
      await open(page, north);
      await expect(
        page.locator(".workspace-picker__button").first().getAttribute("title")
      ).resolves.toBe("Norte");
      const account = await currentKey(page, north);
      await page.locator(".workspace-picker__button").first().click();
      await page.getByRole("menuitem", { name: "Trocar de espaço" }).click();
      await page.getByRole("button", { name: /Sul/u }).click();
      await open(page, south);
      await expect(currentKey(page, south)).resolves.not.toBe(account);
      await page.goto(`${site}/spaces`);
      await page.getByRole("button", { name: /Norte/u }).click();
      await open(page, north);
      await expect(currentKey(page, north)).resolves.toBe(account);
      expect(smtp.mails).toHaveLength(before + 1);
      expect(visited.join(" ")).not.toMatch(
        /(?:ticket|selection|flow|code|email|token)=/u
      );
      expect(printed).not.toContain(ADDRESS);
      expect(printed).not.toMatch(/[\w-]{43}/u);
      await page.close();
    }, 90_000);

    it("skips the picker for an address with just one membership", async () => {
      const page = await browser.newPage({ locale: "pt-BR" });
      page.setDefaultTimeout(15_000);
      await login(page, SINGLE);
      await open(page, north);
      await expect(page.context().cookies(south)).resolves.toHaveLength(0);
      await page.close();
    }, 45_000);
  }
);
