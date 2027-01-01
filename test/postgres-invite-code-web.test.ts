// One person's invite on the built server (docs/adr/0013), from outside: whoever
// opens it proves the address it was made for, on a page, on the desktop app and
// on an app from before it. An SMTP server on 127.0.0.1 takes the codes. Needs
// `npm run build`, Chromium (Playwright) and Docker: runs only with
// POSTGRES_PROOF=1. EMAIL_SHOTS=<folder> keeps pictures.
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { Door } from "../src/main/door";
import { ServerDoor } from "../src/main/server-door";
import { MAX_FAILS } from "../src/server/guard";
import { langOf, setLang } from "../src/shared/lang";
import { parsePairing } from "../src/shared/servers";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { pastTheEdge } from "./helpers/past-the-edge";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page as Owner } from "./helpers/postgres-page";

const LATE = 120_000;
const SHOTS = process.env.EMAIL_SHOTS ?? "";
const SITE = "https://popos.example.com";
const STOPPED = "Este convite não vale mais";
const NOT_YOURS =
  "Se esse endereço não for o seu, peça outro convite a quem te chamou.";
const WAITS = "Este convite não pode ser aceito agora";
// What the page says of each wrong code, down to the one that ends its tries.
const ANSWERS = [
  "Restam 4 tentativas.",
  "Restam 3 tentativas.",
  "Restam 2 tentativas.",
  "Resta uma tentativa.",
  "não dá mais para tentar com ele",
];
// What Chromium says when the machine's network changes on the way.
const CUT = "net::ERR_NETWORK_CHANGED";
const OLDER_APP =
  "Este link confirma seu e-mail antes de você entrar. Abra-o no navegador.";

let server: BuiltServer;
let smtp: FakeSmtp;
let browser: Browser;
let owner: Owner;
let count = 0;
// What must never be in the log: the invites' codes, and who they were for.
const secrets: string[] = [];

interface Made {
  code: string;
  email: string;
  id: string;
}

const settings = () => ({
  TUCANO_SMTP_FROM: "popos@example.com",
  TUCANO_SMTP_HOST: "127.0.0.1",
  TUCANO_SMTP_PORT: String(smtp.port),
  TUCANO_SMTP_SECURITY: "none",
  TUCANO_URL: `${SITE}/`,
});

// A browser with the owner in it.
async function signedIn(): Promise<Page> {
  const link = /\S+pair\S*|^http\S+$/mu.exec(server.command("pair"))?.[0] ?? "";
  const context = await browser.newContext({
    locale: "pt-BR",
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await firstNavigation(page, link.replace(SITE, server.url));
  await page.locator("form button").first().click();
  await page.waitForURL(`${server.url}/`);
  return page;
}

// On the page with the invites.
async function deskOf(): Promise<Page> {
  const page = await signedIn();
  await page.getByRole("button", { name: "Pessoas e papéis" }).click();
  return page;
}

async function enter(): Promise<void> {
  const page = await signedIn();
  const context = page.context();
  const cookies = await context.cookies(server.url);
  await context.close();
  owner = await openPage(server.url, {
    cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
  });
}

async function invited(name?: string): Promise<Made> {
  count += 1;
  const email = `pessoa.${count}@example.com`;
  const made = await owner.call<{ code: string; id: string }>("invitePerson", {
    email,
    role: "member",
    ...(name === undefined ? {} : { name }),
  });
  secrets.push(made.code, email);
  return { ...made, email };
}

const at = (code: string): string => `${server.url}/?invite=${code}`;

const codesTo = (email: string): string[] =>
  smtp.mails.flatMap(({ code, to }) =>
    to === email && code !== undefined ? [code] : []
  );
async function codeTo(email: string, had = 0): Promise<string> {
  await waitFor(`a code to ${email}`, () => codesTo(email).length > had);
  return codesTo(email).at(-1) ?? "";
}

async function newPage(width = 360, script = true): Promise<Page> {
  const context = await browser.newContext({
    javaScriptEnabled: script,
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 860, width },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
}

async function shoot(page: Page, name: string): Promise<void> {
  const past = await pastTheEdge(page);
  expect({ name, past }).toStrictEqual({ name, past: [] });
  if (SHOTS !== "") {
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
}

// On a computer and on a phone, in the light and in the dark.
async function shootAll(
  page: Page,
  name: string,
  ready: () => Promise<void>
): Promise<void> {
  for (const width of [1280, 390]) {
    for (const colorScheme of ["light", "dark"] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await page.setViewportSize({ height: 860, width });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await page.emulateMedia({ colorScheme });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await ready();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await page.waitForTimeout(300);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await shoot(page, `${name}-${width}-${colorScheme}`);
    }
  }
}

const askOn = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Receber código" }).click();
  await page.locator("#code").waitFor();
};

// A form of these pages is a navigation: when the network cuts it, Chromium stays
// on its error page, and only the server knows whether it took what was sent. So a
// case that counts what it sends starts over, with an invite and a browser of its
// own: once, and for no other reason.
async function startOverIfCut(
  steps: (page: Page) => Promise<void>
): Promise<void> {
  const page = await newPage();
  const cuts: string[] = [];
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    if (request.isNavigationRequest() && reason === CUT) {
      cuts.push(reason);
      // Whatever waits for its answer stops here.
      void page.close();
    }
  });
  try {
    await steps(page);
  } catch (error) {
    if (cuts.length === 0) {
      throw error;
    }
    await steps(await newPage());
  }
}

// On the invite's page, up to their name.
async function toName(page: Page, { code, email }: Made): Promise<void> {
  await firstNavigation(page, at(code));
  await askOn(page);
  await page.locator("#code").fill(await codeTo(email));
  await page.keyboard.press("Enter");
  await page.locator("#name").waitFor();
}

const post = async (
  what: string,
  body: Record<string, unknown>
): Promise<{ said: unknown; status: number }> => {
  const answer = await fetch(`${server.url}/${what}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return { said: await answer.json(), status: answer.status };
};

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
    (SELECT count(*) FROM invites WHERE used_at IS NOT NULL)::int AS used`);
const hereAs = async (name: string) =>
  await rowsOf(
    "SELECT email, role FROM people JOIN person_emails ON person_id = id WHERE name = $1",
    name
  );

describe.skipIf(!builtServerReady)("one person's invite", () => {
  beforeAll(async () => {
    setLang(langOf("pt-BR"));
    smtp = await fakeSmtp();
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start(settings());
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch();
    await enter();
  }, 300_000);

  // Also when a case fails while it refuses: the ones after it need their codes.
  afterEach(() => {
    smtp.refuse(undefined);
  });

  afterAll(async () => {
    owner?.close();
    await browser?.close();
    await server?.clean();
    await smtp?.close();
  }, LATE);

  it(
    "asks on its page for the code sent to its address, then for the name",
    async () => {
      const made = await invited("Duda");
      const page = await newPage(360, false);
      const opened = await firstNavigation(page, at(made.code));
      expect(opened?.status()).toBe(200);
      await page.getByText("Ana Prado te chamou").waitFor();
      const main = page.locator("main");
      await expect(main.textContent()).resolves.toContain("p•••@example.com");
      await expect(main.textContent()).resolves.toContain(NOT_YOURS);
      await expect(page.locator("#email").count()).resolves.toBe(0);
      const app = await page
        .getByRole("link", { name: "Abrir no app" })
        .getAttribute("href");
      expect(parsePairing(app ?? "")).toMatchObject({ invite: made.code });
      // On a phone too: "este aparelho", and never "este computador".
      await expect(main.textContent()).resolves.toContain("neste aparelho?");
      // Opening it asked for nothing.
      expect(codesTo(made.email)).toHaveLength(0);
      await shoot(page, "invite-start");
      await askOn(page);
      await expect(main.textContent()).resolves.toContain("p•••@example.com");
      await expect(main.textContent()).resolves.toContain(NOT_YOURS);
      await expect(
        page.getByRole("button", { name: "Usar outro e-mail" }).count()
      ).resolves.toBe(0);
      await shoot(page, "invite-code");
      const code = await codeTo(made.email);
      await page.locator("#code").fill(code === "111111" ? "222222" : "111111");
      await page.keyboard.press("Enter");
      await page.getByRole("alert").waitFor();
      await shoot(page, "invite-wrong-code");
      // At no step does the page say more of the address, wherever it is opened.
      await expect(page.content()).resolves.not.toContain(made.email);
      const front = await page.context().newPage();
      await firstNavigation(front, `${server.url}/`);
      await front.locator("#email").waitFor();
      await expect(front.content()).resolves.not.toContain("p•••");
      await page.goto(at(made.code));
      await page.locator("#code").fill(code);
      await page.keyboard.press("Enter");
      await page.locator("#name").waitFor();
      await expect(page.locator("#name").inputValue()).resolves.toBe("Duda");
      await expect(page.content()).resolves.not.toContain(made.email);
      await shoot(page, "invite-name");
      await page.locator("#name").fill("Duda Reis");
      await page.locator("#about").fill("Cuido do financeiro");
      await page.keyboard.press("Enter");
      await page.waitForURL(`${server.url}/`);
      await expect(hereAs("Duda Reis")).resolves.toStrictEqual([
        { email: made.email, role: "member" },
      ]);
    },
    LATE
  );

  it(
    "keeps the address to itself when the tries end, and takes another code",
    async () => {
      await startOverIfCut(async (page) => {
        const made = await invited();
        await firstNavigation(page, at(made.code));
        await askOn(page);
        const code = await codeTo(made.email);
        const wrong = code === "111111" ? "222222" : "111111";
        for (const said of ANSWERS) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one try at a time
          await page.locator("#code").fill(wrong);
          // oxlint-disable-next-line eslint/no-await-in-loop -- one try at a time
          await page.keyboard.press("Enter");
          // Of this very try: a load, or a notice, may be the page before's.
          // oxlint-disable-next-line eslint/no-await-in-loop -- one try at a time
          await page.getByRole("alert").filter({ hasText: said }).waitFor();
        }
        // All of the page, and not only its notice.
        await page.waitForLoadState();
        await expect(page.locator("#code").count()).resolves.toBe(0);
        await expect(page.content()).resolves.not.toContain(made.email);
        await shoot(page, "invite-no-tries");
        await askOn(page);
        await page.locator("#code").fill(await codeTo(made.email, 1));
        await page.keyboard.press("Enter");
        await page.locator("#name").waitFor();
      });
    },
    LATE
  );

  it(
    "brings in on the desktop app, by the address it was made for",
    async () => {
      const made = await invited("Caio");
      const kept: string[] = [];
      const door = new Door({
        canKeep: () => true,
        changed: () => {},
        door: (origin) =>
          new ServerDoor(origin, { name: "Mac", platform: "macos" }),
        keep: async (_origin, key) => {
          await Promise.resolve();
          kept.push(key);
        },
        lang: () => "pt",
        server: () => {},
      });
      await door.openInvite(server.url, made.code);
      expect(door.view()).toMatchObject({ fields: [], go: { do: "email" } });
      expect(door.view().text).toContain("p•••@example.com");
      await door.act({ do: "email" });
      expect(door.view()).toMatchObject({ go: { do: "code" } });
      await door.act({ code: await codeTo(made.email), do: "code" });
      expect(door.view()).toMatchObject({ go: { do: "join" } });
      expect(JSON.stringify(door.view())).not.toContain(made.email);
      // Two quick clicks are one person.
      await Promise.all([
        door.act({ do: "join", person: "Caio Reis" }),
        door.act({ do: "join", person: "Caio Reis" }),
      ]);
      expect(kept.length).toBeGreaterThan(0);
      await expect(hereAs("Caio Reis")).resolves.toStrictEqual([
        { email: made.email, role: "member" },
      ]);
    },
    LATE
  );

  it(
    "tells a program what it asks for, and never the whole address",
    async () => {
      const made = await invited("Bia");
      const answer = await fetch(`${at(made.code)}&lang=pt`, {
        headers: { accept: "application/json" },
      });
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toMatchObject({
        by: "Ana Prado",
        codeTo: "p•••@example.com",
        joinsAs: "Você entra como Membro e vê todos os agentes e canais.",
        name: "Bia",
        owner: "Ana Prado",
        role: "member",
      });
      // An address typed all the same changes nothing: the code goes to its own.
      const asked = await post("sign-in", {
        do: "email",
        email: "outra@example.com",
        invite: made.code,
        lang: "pt",
      });
      expect(asked).toMatchObject({
        said: { email: "p•••@example.com" },
        status: 200,
      });
      await codeTo(made.email);
      expect(codesTo("outra@example.com")).toHaveLength(0);
    },
    LATE
  );

  it(
    "says when to ask again once an invite asked for too many codes",
    async () => {
      const made = await invited();
      const ask = async () =>
        await post("sign-in", { do: "email", invite: made.code, lang: "pt" });
      for (let n = 0; n < 5; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await expect(ask()).resolves.toMatchObject({ status: 200 });
      }
      const refused = await ask();
      expect(refused.status).toBe(429);
      expect(refused.said).toMatchObject({ error: "limited" });
      const { retryIn } = z.object({ retryIn: z.number() }).parse(refused.said);
      expect(Math.ceil(retryIn / 60)).toBe(60);
      const page = await newPage();
      await firstNavigation(page, at(made.code));
      await page.getByRole("button", { name: "Receber código" }).click();
      await page.getByRole("alert").waitFor();
      await expect(page.locator("#code").count()).resolves.toBe(0);
      await expect(page.content()).resolves.not.toContain(made.email);
      await shoot(page, "invite-limited");
    },
    LATE
  );

  it(
    "tells an app from before the code where to open it, and counts nothing",
    async () => {
      const made = await invited();
      const before = await written();
      // More than the wrong tries a network has (MAX_FAILS in guard.ts).
      for (let n = 0; n <= MAX_FAILS + 1; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const said = await post("join", {
          code: made.code,
          lang: "pt",
          name: n === 0 ? "" : "Davi Melo",
        });
        expect(said).toStrictEqual({ said: { error: OLDER_APP }, status: 400 });
      }
      // The form of a page opened before the server changed.
      const form = await fetch(`${server.url}/join`, {
        body: new URLSearchParams({ code: made.code, name: "Davi Melo" }),
        headers: { origin: server.url },
        method: "POST",
        redirect: "manual",
      });
      expect(form.status).toBe(303);
      expect(form.headers.get("location")).toContain(`?invite=${made.code}`);
      await expect(written()).resolves.toStrictEqual(before);
      const page = await newPage();
      await toName(page, made);
    },
    LATE
  );

  it.each([
    ["cancelled", "revokeInvite"],
    ["renewed", "renewInvite"],
  ])(
    "%s while someone says their name, creates nobody and says so",
    async (_what, method) => {
      const made = await invited();
      const page = await newPage();
      await toName(page, made);
      await owner.call(method, { id: made.id });
      const before = await written();
      await page.locator("#name").fill("Eva Lima");
      await page.keyboard.press("Enter");
      await page.getByText(STOPPED).waitFor();
      await expect(page.content()).resolves.not.toContain(made.email);
      await expect(written()).resolves.toStrictEqual(before);
      const opened = await page.goto(at(made.code));
      expect(opened?.status()).toBe(410);
      await page.getByText(STOPPED).waitFor();
      await shoot(page, `invite-${method}`);
      await expect(
        post("sign-in", { do: "email", invite: made.code, lang: "pt" })
      ).resolves.toMatchObject({ status: 410 });
    },
    LATE
  );

  it(
    "makes one person of the same form sent twice",
    async () => {
      const made = await invited();
      const page = await newPage();
      await toName(page, made);
      const before = await written();
      const cookies = await page.context().cookies(server.url);
      const shown = await page.locator("[name=shown]").inputValue();
      const send = async () =>
        await fetch(`${server.url}/sign-in`, {
          body: new URLSearchParams({
            do: "join",
            invite: made.code,
            lang: "pt",
            name: "Gil Reis",
            shown,
          }),
          headers: {
            cookie: cookies
              .map(({ name, value }) => `${name}=${value}`)
              .join("; "),
            origin: server.url,
          },
          method: "POST",
          redirect: "manual",
        });
      const answers = await Promise.all([send(), send()]);
      expect(answers.map(({ status }) => status)).toStrictEqual([303, 303]);
      const [had] = before;
      const [has] = await written();
      expect(Number(has?.people) - Number(had?.people)).toBe(1);
      await expect(hereAs("Gil Reis")).resolves.toHaveLength(1);
    },
    LATE
  );

  it(
    "keeps the invite when its code can't be sent, and sends it once it can",
    async () => {
      const made = await invited();
      const page = await newPage();
      await firstNavigation(page, at(made.code));
      const heard = smtp.heard.length;
      smtp.refuse("451 later");
      await askOn(page);
      await waitFor("a try", () => smtp.heard.length > heard);
      await page.goto(at(made.code));
      await page.locator("#code").waitFor();
      smtp.refuse(undefined);
      await page.locator("#code").fill(await codeTo(made.email));
      await page.keyboard.press("Enter");
      await page.locator("#name").waitFor();
      expect(codesTo(made.email)).toHaveLength(1);
    },
    LATE
  );

  it("left no code and no address in what the server printed", () => {
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(server.log()).not.toContain(secret);
    }
  });

  it("waits while the server sends no email, and comes back with it", async () => {
    const made = await invited("Iris");
    const over = await invited();
    await owner.call("revokeInvite", { id: over.id });
    const many = await owner.call<{ code: string }>("createSharedInvite", {});
    secrets.push(many.code);
    const before = await written();
    owner.close();
    await server.stop();
    await server.start({ TUCANO_URL: `${SITE}/` });

    // The page says so, with nothing of who made it or whom it is for.
    const page = await newPage(390);
    for (const [n, code] of [made.code, many.code].entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      const opened = await (n === 0
        ? firstNavigation(page, at(code))
        : page.goto(at(code)));
      expect(opened?.status()).toBe(200);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await page.getByRole("heading", { name: WAITS }).waitFor();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      const said = await page.locator("main").textContent();
      expect(said).toContain("Peça outro convite a quem te chamou.");
      expect(said).not.toMatch(/Iris|Ana Prado|@/u);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      await expect(page.locator("form").count()).resolves.toBe(0);
    }
    await shootAll(page, "no-code-page", async () => {
      await page.goto(at(made.code));
    });
    // One that is over reads as one that never was.
    const texts: (string | null)[] = [];
    for (const code of [over.code, "x".repeat(43)]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      const opened = await page.goto(at(code));
      expect(opened?.status()).toBe(410);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one page
      texts.push(await page.locator("main").textContent());
    }
    expect(texts[0]).toBe(texts[1]);

    // Whatever asks to come in by it.
    const door = new Door({
      canKeep: () => true,
      changed: () => {},
      door: (origin) =>
        new ServerDoor(origin, { name: "Mac", platform: "macos" }),
      keep: async () => {
        await Promise.reject(new Error("nobody came in"));
      },
      lang: () => "pt",
      server: () => {},
    });
    await door.openInvite(server.url, made.code);
    expect(door.view()).toMatchObject({ fields: [], title: WAITS });
    expect(door.view()).not.toHaveProperty("go");
    const read = await fetch(`${at(made.code)}&lang=pt`, {
      headers: { accept: "application/json" },
    });
    await expect(read.json()).resolves.toMatchObject({
      codeTo: "p•••@example.com",
      noCode: true,
    });
    await expect(
      post("sign-in", { do: "email", invite: made.code, lang: "pt" })
    ).resolves.toStrictEqual({ said: { error: "no-email" }, status: 503 });
    const joined = await post("join", {
      code: made.code,
      lang: "pt",
      name: "Iris Lima",
    });
    expect(joined.status).toBe(400);
    expect(JSON.stringify(joined.said)).toContain(WAITS);
    for (const what of ["join", "sign-in"]) {
      // The form of a page opened before.
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
      const form = await fetch(`${server.url}/${what}`, {
        body: new URLSearchParams({
          code: made.code,
          do: "email",
          invite: made.code,
          lang: "pt",
          name: "Iris Lima",
        }),
        headers: { origin: server.url },
        method: "POST",
        redirect: "manual",
      });
      expect(form.status).toBe(303);
      expect(form.headers.get("location")).toContain(`?invite=${made.code}`);
    }
    await expect(written()).resolves.toStrictEqual(before);

    // The list of whoever invites says which need another link, and one made
    // now asks for the name alone.
    const desk = await deskOf();
    const row = desk.locator(".people-roles__invite", {
      hasText: made.email,
    });
    await row.getByText("Precisa de outro link").waitFor();
    await desk
      .locator('[data-testid="shared-invite"]')
      .getByText("Este servidor não está enviando e-mail")
      .waitFor();
    await shootAll(desk, "list", async () => {
      await row.scrollIntoViewIfNeeded();
    });
    await enter();
    const other = await invited("Lia");
    await page.goto(at(other.code));
    await page.locator("#name").fill("Lia Lima");
    await page.keyboard.press("Enter");
    await page.waitForURL(`${server.url}/`);
    await expect(
      rowsOf("SELECT role FROM people WHERE name = 'Lia Lima'")
    ).resolves.toStrictEqual([{ role: "member" }]);

    // The link for several people, once it is late, reads as any that stopped.
    await rowsOf("UPDATE shared_invites SET created_at = 0, expires_at = 1");
    const late = await page.goto(at(many.code));
    expect(late?.status()).toBe(410);
    await expect(page.getByText(WAITS).count()).resolves.toBe(0);

    // Email is back: so is the same invite.
    owner.close();
    await desk.context().close();
    await server.stop();
    await server.start(settings());
    const back = await newPage(390);
    await toName(back, made);
    await back.locator("#name").fill("Iris Lima");
    await back.keyboard.press("Enter");
    await back.waitForURL(`${server.url}/`);
    await expect(hereAs("Iris Lima")).resolves.toStrictEqual([
      { email: made.email, role: "member" },
    ]);
  }, 300_000);
});

describe.skipIf(!builtServerReady)("where email was never sent", () => {
  beforeAll(async () => {
    server = await builtServer("Horta");
    server.command("owner", "Ana Prado");
    await server.start({ TUCANO_URL: `${SITE}/` });
    await withoutFirstSetup(server.admin);
    browser = await chromium.launch();
    await enter();
  }, 300_000);

  afterAll(async () => {
    owner?.close();
    await browser?.close();
    await server?.clean();
  }, LATE);

  it(
    "an invite from before the update still asks for the name alone",
    async () => {
      const made = await invited("Noa");
      await rowsOf("UPDATE invites SET needs_code = NULL");
      owner.close();
      await server.stop();
      await server.start({ TUCANO_URL: `${SITE}/` });
      const page = await newPage();
      await firstNavigation(page, at(made.code));
      await page.locator("#name").fill("Noa Lima");
      await page.keyboard.press("Enter");
      await page.waitForURL(`${server.url}/`);
      await expect(
        rowsOf("SELECT role FROM people WHERE name = 'Noa Lima'")
      ).resolves.toStrictEqual([{ role: "member" }]);
    },
    LATE
  );
});
