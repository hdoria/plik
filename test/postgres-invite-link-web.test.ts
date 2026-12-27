// The link in an invite's email on the built server (docs/adr/0013), from the
// message to being in: what it opens, what opening it leaves alone, and what it
// says once the invite is over. An SMTP server on 127.0.0.1 takes the messages.
// Needs `npm run build`, Chromium (Playwright) and Docker: runs only with
// POSTGRES_PROOF=1. EMAIL_SHOTS=<folder> keeps pictures.
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MAX_FAILS } from "../src/server/guard";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page as Owner } from "./helpers/postgres-page";

const LATE = 120_000;
const SHOTS = process.env.EMAIL_SHOTS ?? "";
const SITE = "https://popos.example.test";
const STOPPED = "Este convite não vale mais";

let server: BuiltServer;
let smtp: FakeSmtp;
let browser: Browser;
let owner: Owner;
let count = 0;
// What must never be in the log: the links' codes, and who they were for.
const secrets: string[] = [];

interface Made {
  code: string;
  email: string;
  id: string;
}

async function newPage(): Promise<Page> {
  const context = await browser.newContext({
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 860, width: 360 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
}

async function shoot(page: Page, name: string): Promise<void> {
  const fits = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1
  );
  expect({ fits, name }).toStrictEqual({ fits: true, name });
  if (SHOTS !== "") {
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
}

async function enter(): Promise<void> {
  const link = /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? "";
  const page = await newPage();
  await firstNavigation(page, link.replace(SITE, server.url));
  await page.locator("form button").first().click();
  await page.waitForURL(`${server.url}/`);
  const cookies = await page.context().cookies(server.url);
  await page.context().close();
  owner = await openPage(server.url, {
    cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
  });
}

async function invited(): Promise<Made> {
  count += 1;
  const email = `pessoa.${count}@pomar.example.test`;
  const made = await owner.call<{ code: string; id: string }>("invitePerson", {
    email,
    role: "member",
  });
  secrets.push(made.code, email);
  return { ...made, email };
}

// The links in the messages this address got, in order, as they were written.
const linksTo = (email: string): string[] =>
  smtp.mails.flatMap(({ text, to }) =>
    to === email ? (text.match(/^https?:\S+$/gmu) ?? []) : []
  );
async function linkTo(email: string, had = 0): Promise<string> {
  await waitFor(`a link to ${email}`, () => linksTo(email).length > had);
  const link = linksTo(email).at(-1) ?? "";
  expect(link.startsWith(`${SITE}/?invite=`)).toBeTruthy();
  return link.replace(SITE, server.url);
}

const codesTo = (email: string): string[] =>
  smtp.mails.flatMap(({ code, to }) =>
    to === email && code !== undefined ? [code] : []
  );
async function codeTo(email: string, had = 0): Promise<string> {
  await waitFor(`a code to ${email}`, () => codesTo(email).length > had);
  return codesTo(email).at(-1) ?? "";
}

const askOn = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Receber código" }).click();
  await page.locator("#code").waitFor();
};

// From the message to being in. At no step is there an address to type.
async function comeIn(page: Page, email: string, name: string): Promise<void> {
  await firstNavigation(page, await linkTo(email));
  await page.getByText("Ana Prado te chamou").waitFor();
  const body = page.locator("main");
  await expect(body.textContent()).resolves.toContain("Você entra como Membro");
  await expect(body.textContent()).resolves.toContain(
    "p•••@pomar.example.test"
  );
  await expect(page.locator("#email").count()).resolves.toBe(0);
  await shoot(page, "link-start");
  await askOn(page);
  await expect(page.locator("#email").count()).resolves.toBe(0);
  await page.locator("#code").fill(await codeTo(email));
  await page.keyboard.press("Enter");
  await page.locator("#name").waitFor();
  await expect(page.locator("#email").count()).resolves.toBe(0);
  await page.locator("#name").fill(name);
  await page.keyboard.press("Enter");
  await page.waitForURL(`${server.url}/`);
}

const rowsOf = async (sql: string, ...values: unknown[]) => {
  const { rows } = await server.admin.query<Record<string, unknown>>(
    sql,
    values
  );
  return rows;
};
const written = async () =>
  await rowsOf(`SELECT (SELECT count(*) FROM people)::int AS people,
    (SELECT count(*) FROM person_keys)::int AS keys,
    (SELECT count(*) FROM email_codes)::int AS codes,
    (SELECT count(*) FROM invites WHERE used_at IS NOT NULL)::int AS used`);

const post = async (what: string, body: Record<string, unknown>) => {
  const answer = await fetch(`${server.url}/${what}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return { said: await answer.text(), status: answer.status };
};

const settings = () => ({
  TUCANO_SMTP_FROM: "popos@pomar.example.test",
  TUCANO_SMTP_HOST: "127.0.0.1",
  TUCANO_SMTP_PORT: String(smtp.port),
  TUCANO_SMTP_SECURITY: "none",
  TUCANO_URL: `${SITE}/`,
});

describe.skipIf(!builtServerReady)("the link in an invite's email", () => {
  beforeAll(async () => {
    smtp = await fakeSmtp();
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start(settings());
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch();
    await enter();
  }, 300_000);

  afterAll(async () => {
    owner?.close();
    await browser?.close();
    await server?.clean();
    await smtp?.close();
  }, LATE);

  it(
    "brings in with the code sent to them whoever opens it, and they never type their email",
    async () => {
      const { code, email } = await invited();
      const link = await linkTo(email);
      // The very invite the page gave whoever made it to copy.
      expect(new URL(link).searchParams.get("invite")).toBe(code);
      const page = await newPage();
      await comeIn(page, email, "Duda Reis");
      await expect(
        rowsOf(
          "SELECT email, role FROM people JOIN person_emails ON person_id = id WHERE name = 'Duda Reis'"
        )
      ).resolves.toStrictEqual([{ email, role: "member" }]);
      expect(linksTo(email)).toHaveLength(1);
    },
    LATE
  );

  it(
    "spends nothing and sends no code when it is only opened, as mail scanners do",
    async () => {
      const { email, id } = await invited();
      const link = await linkTo(email);
      const before = await written();
      for (let n = 0; n <= MAX_FAILS; n += 1) {
        for (const method of ["GET", "HEAD"]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
          await fetch(link, { headers: { accept: "text/html" }, method });
        }
      }
      await expect(written()).resolves.toStrictEqual(before);
      await expect(
        rowsOf("SELECT 1 FROM email_outbox WHERE email = $1", email)
      ).resolves.toHaveLength(0);
      expect(codesTo(email)).toHaveLength(0);
      await expect(
        rowsOf("SELECT used_at, revoked_at FROM invites WHERE hash = $1", id)
      ).resolves.toStrictEqual([{ revoked_at: null, used_at: null }]);
      await comeIn(await newPage(), email, "Caio Reis");
    },
    LATE
  );

  it(
    "lets in nobody who has it and not the code",
    async () => {
      const { code, email } = await invited();
      const page = await newPage();
      await firstNavigation(page, await linkTo(email));
      await expect(page.content()).resolves.not.toContain(email);
      const before = await written();
      const tries = [
        await post("join", { code, lang: "pt", name: "Eva Lima" }),
        await post("sign-in", { do: "join", invite: code, person: "Eva Lima" }),
        await post("sign-in", { code: "000000", do: "code", invite: code }),
      ];
      expect(tries.map(({ status }) => status)).toStrictEqual([400, 400, 410]);
      expect(tries.some(({ said }) => said.includes('"key"'))).toBeFalsy();
      await expect(written()).resolves.toStrictEqual(before);
      // Asked for from here, the code still goes to that inbox alone.
      await askOn(page);
      const sent = await codeTo(email);
      await page.locator("#code").fill(sent === "111111" ? "222222" : "111111");
      await page.keyboard.press("Enter");
      await page.getByRole("alert").waitFor();
      await expect(page.locator("#name").count()).resolves.toBe(0);
      await expect(page.content()).resolves.not.toContain(email);
      const [had] = before;
      await expect(written()).resolves.toMatchObject([
        { keys: had?.keys, people: had?.people, used: had?.used },
      ]);
    },
    LATE
  );

  it(
    "says the same once it was used, cancelled, renewed or late, with the way in for whoever used it",
    async () => {
      const used = await invited();
      const theirs = await newPage();
      await comeIn(theirs, used.email, "Gil Reis");
      const cancelled = await invited();
      const renewed = await invited();
      const late = await invited();
      for (const { email } of [cancelled, renewed, late]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await linkTo(email);
      }
      await owner.call("revokeInvite", { id: cancelled.id });
      const next = await owner.call<{ code: string }>("renewInvite", {
        id: renewed.id,
      });
      secrets.push(next.code);
      await server.admin.query(
        "UPDATE invites SET expires_at = 2 WHERE hash = $1",
        [late.id]
      );
      // As one that was never an invite here does.
      const bodies = await Promise.all(
        [used.code, cancelled.code, renewed.code, late.code, "nunca-foi"].map(
          async (code) => {
            const answer = await fetch(`${server.url}/?invite=${code}&lang=pt`);
            expect(answer.status).toBe(410);
            const html = await answer.text();
            return html.replaceAll(code, "");
          }
        )
      );
      expect(new Set(bodies).size).toBe(1);
      expect(bodies[0]).toContain(STOPPED);
      expect(bodies[0]).toContain("Ele já foi usado");
      expect(bodies[0]).not.toMatch(/Ana Prado|Gil Reis|pomar\.example/u);

      // The message of the renewed one has another link, which works.
      const again = await linkTo(renewed.email, 1);
      expect(new URL(again).searchParams.get("invite")).toBe(next.code);
      const anew = await fetch(again);
      expect(anew.status).toBe(200);

      // Still in on that browser, the button opens the app.
      const link = await linkTo(used.email);
      await theirs.goto(link);
      await theirs.getByRole("link", { name: "Entrar com meu e-mail" }).click();
      await theirs.waitForURL(`${server.url}/?lang=pt`);
      await expect(theirs.locator("#email").count()).resolves.toBe(0);

      // On another one, it asks for the email and lets them back in.
      const page = await newPage();
      await firstNavigation(page, link);
      await page.getByText(STOPPED).waitFor();
      await shoot(page, "link-used");
      await page.getByRole("link", { name: "Entrar com meu e-mail" }).click();
      await page.locator("#email").fill(used.email);
      await page.keyboard.press("Enter");
      await page.locator("#code").fill(await codeTo(used.email, 1));
      await page.keyboard.press("Enter");
      await page.waitForURL(`${server.url}/`);
    },
    LATE
  );

  it(
    "keeps the door open for a network where many open a message already used",
    async () => {
      const over = await invited();
      const link = await linkTo(over.email);
      await owner.call("revokeInvite", { id: over.id });
      const statuses = new Set<number>();
      for (let n = 0; n <= MAX_FAILS + 1; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const { status } = await fetch(link);
        statuses.add(status);
      }
      expect([...statuses]).toStrictEqual([410]);
      const { email } = await invited();
      const good = await fetch(await linkTo(email));
      expect(good.status).toBe(200);
      // A made-up one is still a guess.
      for (let n = 0; n <= MAX_FAILS; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const { status } = await fetch(`${server.url}/?invite=palpite-${n}`);
        statuses.add(status);
      }
      expect(statuses).toContain(429);
    },
    LATE
  );

  it("left no code and no address in what the server printed", () => {
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(server.log()).not.toContain(secret);
    }
  });
});
