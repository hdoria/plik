// The link for several people on the built server (docs/adr/0020), from outside:
// the owner makes it and turns it off in Chromium, and people come in by it on a
// phone, as the desktop app does, and as an app from before it. An SMTP server
// on 127.0.0.1 takes the codes. Needs `npm run build`, Chromium (Playwright) and
// Docker: runs only with POSTGRES_PROOF=1. EMAIL_SHOTS=<folder> keeps pictures.
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ServerDoor } from "../src/main/server-door";
import { parsePairing } from "../src/shared/servers";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { openPage, waitFor } from "./helpers/postgres-page";

const LATE = 120_000;
const SHOTS = process.env.EMAIL_SHOTS ?? "";
const SITE = "https://popos.example.com";
const STOPPED = "Este convite não vale mais";

let server: BuiltServer;
let smtp: FakeSmtp;
let browser: Browser;
let desk: Page;
// The code of each link the owner made.
const codes: string[] = [];

async function newPage(width: number, dark = false): Promise<Page> {
  const context = await browser.newContext({
    colorScheme: dark ? "dark" : "light",
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 860, width },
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

// The same page as the owner sees it on a computer and on a phone, in the light
// and in the dark.
async function shootAll(name: string, what?: Locator): Promise<void> {
  for (const width of [1280, 360]) {
    for (const colorScheme of ["light", "dark"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await desk.setViewportSize({ height: 860, width });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await desk.emulateMedia({ colorScheme });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await desk.waitForTimeout(300);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await what?.scrollIntoViewIfNeeded();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await shoot(desk, `${name}-${width}-${colorScheme}`);
    }
  }
  await desk.setViewportSize({ height: 860, width: 1280 });
  await desk.emulateMedia({ colorScheme: "light" });
}

async function codeTo(email: string): Promise<string> {
  const last = (): string | undefined =>
    smtp.mails.findLast(({ to }) => to === email)?.code;
  await waitFor(`a code to ${email}`, () => last() !== undefined);
  return last() ?? "";
}

const people = async (): Promise<{ name: string; role: string }[]> => {
  const { rows } = await server.admin.query<{ name: string; role: string }>(
    "SELECT name, role FROM people WHERE active ORDER BY created_at, name"
  );
  return rows;
};
const joined = async (): Promise<number | undefined> => {
  const { rows } = await server.admin.query<{ joined: number }>(
    "SELECT joined FROM shared_invites WHERE closed_at IS NULL"
  );
  return rows[0]?.joined;
};
const card = () => desk.locator('[data-testid="shared-invite"]');

// The window that makes a link is on the screen: makes it, and keeps its code.
async function make(shot?: string): Promise<string> {
  await desk.getByRole("button", { name: "Criar link" }).click();
  const field = desk.locator("input[readonly]");
  await field.waitFor();
  if (shot !== undefined) {
    await shootAll(shot);
  }
  const link = await field.inputValue();
  expect(link.startsWith(`${server.url}/?invite=`)).toBeTruthy();
  const code = new URL(link).searchParams.get("invite") ?? "";
  expect(code).toMatch(/^[\w-]{16,}$/u);
  codes.push(code);
  await desk.getByRole("button", { name: "Pronto" }).click();
  await card().waitFor();
  return code;
}

const at = (code: string): string => `${server.url}/?invite=${code}`;

// As an app reads the invite.
const statusFor = async (code: string): Promise<number> => {
  const answer = await fetch(at(code), {
    headers: { accept: "application/json" },
  });
  return answer.status;
};

// Someone on the link's page up to their name.
async function toName(page: Page, code: string, email: string): Promise<void> {
  await firstNavigation(page, at(code));
  await page.locator("#email").fill(email);
  await page.keyboard.press("Enter");
  await page.locator("#code").fill(await codeTo(email));
  await page.keyboard.press("Enter");
  await page.locator("#name").waitFor();
}

describe.skipIf(!builtServerReady)("the link for several people", () => {
  beforeAll(async () => {
    smtp = await fakeSmtp();
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({
      TUCANO_SMTP_FROM: "popos@example.com",
      TUCANO_SMTP_HOST: "127.0.0.1",
      TUCANO_SMTP_PORT: String(smtp.port),
      TUCANO_SMTP_SECURITY: "none",
      TUCANO_URL: `${SITE}/`,
    });
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch();
    desk = await newPage(1280);
    const pair = /\S+pair\S*|^http\S+$/mu.exec(server.command("pair"))?.[0];
    await firstNavigation(desk, (pair ?? "").replace(SITE, server.url));
    await desk.locator("form button").first().click();
    await desk.getByRole("button", { name: "Pessoas e papéis" }).click();
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await server?.clean();
    await smtp?.close();
  }, LATE);

  it(
    "is made in the window that invites, with the keyboard, and shown once",
    async () => {
      await desk.getByRole("button", { name: "Convidar" }).focus();
      await desk.keyboard.press("Enter");
      const many = desk.getByRole("radio", {
        name: "Link para várias pessoas",
      });
      await desk.getByRole("radio", { name: "Uma pessoa" }).focus();
      await desk.keyboard.press("ArrowDown");
      await expect(many.getAttribute("aria-checked")).resolves.toBe("true");
      await desk.getByText("Quem tiver este link entra no servidor.").waitFor();
      await shootAll("invite-many");
      const code = await make("link-ready");
      await expect(desk.content()).resolves.not.toContain(code);
      await expect(card().textContent()).resolves.toContain(
        "0 de 100 entraram"
      );
      await shootAll("card", card());
    },
    LATE
  );

  it(
    "lets two people in, on a phone and on the desktop app, as members",
    async () => {
      const [code = ""] = codes;
      const phone = await newPage(360);
      await firstNavigation(phone, at(code));
      await phone.getByText("Ana Prado te chamou").waitFor();
      const app = await phone
        .getByRole("link", { name: "Abrir no app" })
        .getAttribute("href");
      expect(parsePairing(app ?? "")).toMatchObject({
        invite: code,
        origin: SITE,
      });
      await shoot(phone, "phone-start");
      await toName(phone, code, "bia@example.com");
      await shoot(phone, "phone-name");
      // What the page sends says no role, and one that is made up is nothing.
      await phone.evaluate(() => {
        for (const [name, value] of [
          ["role", "admin"],
          ["access", "all"],
        ] as const) {
          const field = document.createElement("input");
          field.type = "hidden";
          field.name = name;
          field.value = value;
          document.querySelector("#name")?.closest("form")?.append(field);
        }
      });
      await phone.locator("#name").fill("Bia Lima");
      await phone.keyboard.press("Enter");
      // They see nothing yet: nothing was picked for this link.
      await phone.waitForURL(`${server.url}/`);
      await waitFor("the one who joined", async () => (await joined()) === 1);
      const here = await people();
      expect(here.at(-1)).toStrictEqual({ name: "Bia Lima", role: "member" });

      const door = new ServerDoor(server.url, {
        name: "Mac",
        platform: "macos",
      });
      await expect(door.invite(code, "pt")).resolves.toMatchObject({
        by: "Ana Prado",
        shared: true,
      });
      const email = "caio@example.com";
      const asked = await door.ask(email, "pt", { link: code });
      const flow = asked.status === "sent" ? (asked.flow ?? "") : "";
      const used = await door.use(flow, await codeTo(email), "pt");
      expect(used.status).toBe("join");
      const done = await door.join(
        used.status === "join" ? used.flow : "",
        "Caio Reis",
        "",
        "pt"
      );
      expect(done.status).toBe("in");
      await expect(people()).resolves.toStrictEqual([
        { name: "Ana Prado", role: "owner" },
        { name: "Bia Lima", role: "member" },
        { name: "Caio Reis", role: "member" },
      ]);
      // The owner's page follows, without being opened again.
      await card().getByText("2 de 100 entraram").waitFor();
    },
    LATE
  );

  it(
    "is said in words to an app from before it, and spends nothing",
    async () => {
      const [code = ""] = codes;
      const before = await people();
      const old = await fetch(`${server.url}/join`, {
        body: JSON.stringify({ code, lang: "pt", name: "Davi Melo" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(old.status).toBe(400);
      await expect(old.json()).resolves.toStrictEqual({
        error:
          "Este link confirma seu e-mail antes de você entrar. Abra-o no navegador.",
      });
      const form = await fetch(`${server.url}/join`, {
        body: new URLSearchParams({ code, name: "Davi Melo" }),
        headers: { origin: server.url },
        method: "POST",
        redirect: "manual",
      });
      expect(form.status).toBe(303);
      expect(form.headers.get("location")).toContain("./?invite=");
      await expect(people()).resolves.toStrictEqual(before);
      await expect(joined()).resolves.toBe(2);
    },
    LATE
  );

  it(
    "answers the same for an address with an account and for one without",
    async () => {
      const [invite = ""] = codes;
      const answers = await Promise.all(
        ["bia@example.com", "ninguem@example.com"].map(async (email) => {
          const answer = await fetch(`${server.url}/sign-in`, {
            body: JSON.stringify({ do: "email", email, invite, lang: "pt" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          });
          const said: unknown = await answer.json();
          return {
            headers: [...answer.headers.keys()],
            keys: Object.keys(said ?? {}),
            status: answer.status,
          };
        })
      );
      expect(answers[0]).toStrictEqual(answers[1]);
      expect(answers[0]?.status).toBe(200);
    },
    LATE
  );

  it(
    "stops for whoever had the page open once the owner turns it off",
    async () => {
      const [code = ""] = codes;
      const before = await people();
      const late = await newPage(360, true);
      await toName(late, code, "duda@example.com");
      await card().getByRole("button", { name: "Desligar link" }).click();
      await desk
        .getByRole("dialog")
        .getByRole("button", { name: "Desligar link" })
        .click();
      await card().waitFor({ state: "detached" });
      await late.locator("#name").fill("Duda Reis");
      await late.keyboard.press("Enter");
      await late.getByText(STOPPED).waitFor();
      await shoot(late, "phone-late");
      const opened = await late.goto(at(code));
      expect(opened?.status()).toBe(410);
      await late.getByText(STOPPED).waitFor();
      await expect(late.locator("#email").count()).resolves.toBe(0);
      await shoot(late, "phone-stopped");
      await expect(people()).resolves.toStrictEqual(before);
    },
    LATE
  );

  it(
    "is no wrong guess once it stopped, however many open it",
    async () => {
      const [code = ""] = codes;
      for (let time = 0; time < 25; time += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await expect(statusFor(code)).resolves.toBe(200);
      }
      // The desktop app says which kind of link it was.
      const door = new ServerDoor(server.url, {
        name: "Mac",
        platform: "macos",
      });
      const [stopped, unknown] = [
        await door.invite(code, "pt"),
        await door.invite("x".repeat(43), "pt"),
      ];
      expect([stopped, unknown]).toStrictEqual(["closed", false]);
    },
    LATE
  );

  it(
    "falls when someone is removed, and the page says why",
    async () => {
      await desk.getByRole("button", { name: "Convidar" }).click();
      await desk
        .getByRole("radio", { name: "Link para várias pessoas" })
        .click();
      const code = await make();
      const { rows } = await server.admin.query<{ id: string }>(
        "SELECT id FROM people WHERE name = 'Caio Reis'"
      );
      const cookies = await desk.context().cookies();
      const cookie = cookies
        .map(({ name, value }) => `${name}=${value}`)
        .join("; ");
      const owner = await openPage(server.url, { cookie });
      await owner.call("removePerson", { id: rows[0]?.id });
      owner.close();
      const why = desk.getByText(
        "O link para várias pessoas foi desligado porque alguém"
      );
      await why.waitFor();
      await shootAll("card-ended", why);
      const gone = await fetch(at(code), { headers: { accept: "text/html" } });
      expect(gone.status).toBe(410);
    },
    LATE
  );

  it("left no code in what the server printed or in the database", async () => {
    expect(codes).toHaveLength(2);
    const { rows } = await server.admin.query<{ detail: string | null }>(
      "SELECT concat(target, detail::text) AS detail FROM activity"
    );
    const kept = rows.map(({ detail }) => detail ?? "").join("\n");
    for (const code of codes) {
      expect(server.log()).not.toContain(code);
      expect(kept).not.toContain(code);
    }
  });
});
