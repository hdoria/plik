// An agent using a connected service in the app's real page on the built server
// (out/), on PostgreSQL, in Chromium: it answers from what it read, asks before
// it changes anything with the exact arguments on screen, and the card says how
// each decision ended, in Portuguese, English and Turkish, wide and on a
// phone. The service is the test's own (test/helpers/fake-remote-mcp.ts) and so
// is the AI (test/helpers/fake-ai-with-service.ts). Needs `npm run build`,
// Chromium (Playwright) and Docker: runs only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one page, one step after the other */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Pool } from "pg";
import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fakeRemote, text } from "./helpers/fake-remote-mcp";
import type { FakeRemote } from "./helpers/fake-remote-mcp";
import { firstNavigation, reloadToPrepare } from "./helpers/first-navigation";
import { makeAgent } from "./helpers/make-agent";
import { pageErrors } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";
import {
  cleanProof,
  connection,
  discardRevocations,
  ensureRoot,
  ensureServer,
  freePort,
  proofInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

declare global {
  interface Window {
    // The test's own ear in the page.
    heard: (text: string) => Promise<void>;
  }
}

const PROOF = process.env.POSTGRES_PROOF === "1";
const REPO = path.join(import.meta.dirname, "..");
const FAKE_AI = path.join(
  import.meta.dirname,
  "helpers",
  "fake-ai-with-service.ts"
);
const BUILT = path.join(REPO, "out", "main", "server.js");
const ready =
  PROOF &&
  (process.env.GITHUB_ACTIONS === "true" ||
    (existsSync(BUILT) && existsSync(chromium.executablePath())));
const FIELD = ".composer__field textarea";
// Where the pictures of the screens go, when asked; nothing is written
// otherwise.
const SHOTS = process.env.CONNECTORS_UI_SHOTS ?? "";
// A fixture: no service ever gave it.
const TOKEN = "fixture-service-token-GG77";
const TOOLS = [
  {
    annotations: { readOnlyHint: true },
    description: "Procura tarefas por texto, responsável ou estado.",
    name: "search_issues",
  },
  {
    description: "Cria uma tarefa num projeto.",
    inputSchema: {
      properties: { titulo: { type: "string" } },
      required: ["titulo"],
      type: "object",
    },
    name: "create_issue",
  },
];

const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== "") {
    await page.screenshot({
      animations: "disabled",
      path: path.join(SHOTS, `${name}.png`),
    });
  }
};
const fits = async (page: Page): Promise<void> => {
  await expect(
    pastTheEdge(page, { parts: "[data-proposal], [data-proposal] *" })
  ).resolves.toStrictEqual([]);
};
// How much taller than its place the one card on a phone is, over the field, once the wheel over it, as a person turns
// it, brought Approve, Edit and Refuse whole into that place with nothing on them.
const PHONES = [
  { height: 844, width: 390 },
  { height: 640, width: 320 },
];
const overOnPhone = async (
  page: Page,
  phone: { height: number; width: number }
): Promise<number> => {
  await page.setViewportSize(phone);
  await fits(page);
  const place = page.locator(".tool-proposals--stack");
  await expect(place.locator("[data-proposal]").count()).resolves.toBe(1);
  const over = await place.evaluate((e) => {
    e.scrollTop = 0;
    return e.scrollHeight - e.clientHeight;
  });
  await place.locator(".approval__title").hover();
  await page.mouse.wheel(0, 3000);
  await expect
    .poll(
      async () =>
        await place.evaluate((e, field) => {
          const { bottom, top } = e.getBoundingClientRect();
          const under = document.querySelector(field)?.getBoundingClientRect();
          const whole = [
            ...e.querySelectorAll(".approval__actions button"),
          ].map((button) => {
            const at = button.getBoundingClientRect();
            const middle = at.left + at.width / 2;
            return (
              at.top >= top &&
              at.bottom <= bottom &&
              [at.top + 3, at.bottom - 3].every((y) =>
                button.contains(document.elementFromPoint(middle, y))
              )
            );
          });
          return {
            field:
              under !== undefined &&
              bottom <= under.top &&
              under.bottom <= window.innerHeight,
            whole,
          };
        }, FIELD)
    )
    .toStrictEqual({ field: true, whole: [true, true, true] });
  return over;
};
const card = (page: Page): Locator =>
  page.locator(".card").filter({
    has: page.getByRole("heading", { exact: true, name: "Conectores" }),
  });
const openPeople = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Pessoas e papéis" }).click();
  await page.getByRole("heading", { name: "Seu acesso" }).waitFor();
};
const row = (page: Page, name: string): Locator =>
  page.locator("[data-connection]", { hasText: name });
const manage = async (page: Page, name: string): Promise<void> => {
  await row(page, name).getByRole("button", { name: "Gerenciar" }).click();
  await page.getByRole("dialog").waitFor();
};

describe.skipIf(!ready)("an agent using a service in the browser", () => {
  let root = "";
  let db: ProofInstallation;
  let admin: Pool;
  let browser: Browser;
  let server: ChildProcess | undefined;
  let service: FakeRemote;
  let data = "";
  let revocations = "";
  let port = 0;
  // Everything the server wrote, and everything it sent to any page.
  let output = "";
  let sent = "";
  const errors: (() => string[])[] = [];
  const url = (): string => `http://127.0.0.1:${port}`;

  const env = (): NodeJS.ProcessEnv => {
    const c = connection(db, "admin");
    const kept = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !(name.startsWith("TUCANO_") || name.endsWith("_API_KEY"))
      )
    );
    return {
      ...kept,
      // The operator names the one address inside the network agents may reach.
      TUCANO_CONNECTOR_INTERNAL_ORIGINS: service.origin,
      TUCANO_DATA: data,
      TUCANO_DATABASE_URL: `postgres://${c.user}:${db.secrets.adminPassword}@${c.host}:${String(c.port)}/${c.database}`,
      TUCANO_HOST: "127.0.0.1",
      TUCANO_INSTALLATION_ID: db.identity.id,
      TUCANO_LOCALE: "pt",
      TUCANO_OPENAI_API_KEY: "fixture-only-not-a-key",
      TUCANO_PORT: String(port),
      TUCANO_REVOCATIONS: revocations,
    };
  };
  const cli = (...args: string[]): string =>
    execFileSync(process.execPath, [BUILT, ...args], {
      encoding: "utf-8",
      env: env(),
      timeout: 60_000,
    });
  const start = async (): Promise<void> => {
    const from = output.length;
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(FAKE_AI).href, BUILT],
      {
        env: env(),
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    server = child;
    const keep = (d: Buffer): void => {
      output += d.toString();
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    await expect
      .poll(
        () => {
          if (child.exitCode !== null) {
            throw new Error(`The server did not start:\n${output}`);
          }
          return output.slice(from);
        },
        { timeout: 60_000 }
      )
      .toContain("Tucano server: http");
  };
  const stop = async (): Promise<void> => {
    if (server === undefined || server.exitCode !== null) {
      return;
    }
    const child = server;
    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
    });
    child.kill("SIGTERM");
    await exited;
  };

  const open = async (width: number): Promise<Page> => {
    const context = await browser.newContext({
      locale: "pt-BR",
      serviceWorkers: "block",
      viewport: { height: 860, width },
    });
    await context.route("**/*", async (route) => {
      const { origin } = new URL(route.request().url());
      const known = origin === url() || origin === service.origin;
      await (known ? route.continue() : route.abort());
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    errors.push(pageErrors(page));
    // Every answer and event come down one stream: all of it is kept.
    await page.exposeFunction("heard", (heard: string) => {
      sent += heard;
    });
    await page.addInitScript(() => {
      const Stream = window.EventSource;
      window.EventSource = class extends Stream {
        constructor(address: string | URL) {
          super(address);
          this.addEventListener("message", (e: MessageEvent<string>) => {
            window.heard(e.data).catch(() => {});
          });
        }
      };
    });
    return page;
  };
  beforeAll(async () => {
    service = await fakeRemote({ auth: { token: TOKEN }, tools: TOOLS });
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-use-ui-")), "proof");
    mkdirSync(root);
    const ground = ensureRoot(root);
    db = proofInstallation(
      ground.path,
      ground.id,
      "empty",
      { id: randomUUID(), port: await freePort() },
      {
        adminPassword: randomBytes(24).toString("hex"),
        appPassword: "",
        serverKey: randomBytes(32).toString("base64"),
      }
    );
    await ensureServer(db);
    admin = new Pool(connection(db, "admin"));
    admin.on("error", () => {});
    data = mkdtempSync(path.join(tmpdir(), "pg-use-ui-data-"));
    revocations = mkdtempSync(path.join(tmpdir(), "pg-use-ui-registry-"));
    writeFileSync(path.join(data, "server.key"), db.secrets.serverKey, {
      mode: 0o600,
    });
    port = await freePort();
    browser = await chromium.launch({ headless: true });
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await stop();
    await admin?.end();
    await service?.close();
    if (root !== "" && existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    if (revocations !== "") {
      discardRevocations(revocations);
    }
  }, 120_000);

  it("reads, asks with the exact arguments, and says how each decision ended", async () => {
    cli("owner", "Ana Ficticia");
    await start();
    const page = await open(1280);
    const code =
      /\?code=(?<code>[\w-]+)/u.exec(cli("pair"))?.groups?.code ?? "";
    await firstNavigation(page, `${url()}/?code=${code}`);
    await Promise.all([
      page.waitForURL(`${url()}/`),
      page.locator('form[action="./pair"] button').click(),
    ]);
    await page.locator(FIELD).waitFor();
    await makeAgent(page, "Lia");

    await openPeople(page);
    const dialog = page.getByRole("dialog");
    await card(page).getByRole("button", { name: "Conectar serviço" }).click();
    await dialog
      .getByRole("button", { name: "Conectar pelo endereço" })
      .click();
    await dialog.getByLabel("Endereço do servidor MCP").fill(service.url);
    await dialog.getByLabel("Nome aqui").fill("Tarefas");
    await dialog.locator("select").selectOption("token");
    await dialog.getByLabel("Token", { exact: true }).fill(TOKEN);
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await manage(page, "Tarefas");
    await dialog.getByLabel("Lia").selectOption("write");
    await row(page, "Tarefas").getByText("1 agente").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    const wide = async (): Promise<void> => {
      await page.setViewportSize({ height: 860, width: 1280 });
    };
    const openDm = async (): Promise<void> => {
      await page
        .locator(".agent-row", { hasText: "Lia" })
        .locator(".nav-item")
        .first()
        .click();
      await page.waitForFunction(() => location.hash.startsWith("#/c/"));
    };
    const say = async (words: string): Promise<void> => {
      const field = page.locator(FIELD).first();
      await field.fill(words);
      await field.press("Enter");
    };
    const pending = page.locator(".approval--pending");
    const last = page.locator("[data-proposal]").last();
    const wrote = (): number =>
      service.calls.filter((c) => c.name === "create_issue").length;

    // A reading is part of the answer: nothing to approve.
    service.answers.search_issues = () =>
      text("Tarefa 7: revisar o contrato de exemplo, sem responsável.");
    await openDm();
    await say("O que está aberto sobre o contrato?");
    await page
      .getByText("Encontrei: Tarefa 7: revisar o contrato")
      .first()
      .waitFor();
    await expect(page.locator("[data-proposal]").count()).resolves.toBe(0);
    await shot(page, "use-read-1280");

    // A change waits, with what would be sent on screen.
    await say("Crie uma tarefa para o Bruno");
    await pending.waitFor();
    const shown = (await pending.textContent()) ?? "";
    for (const part of [
      "Tarefas",
      "create_issue",
      '"titulo": "Revisar o contrato de exemplo"',
      '"responsavel": "bruno@example.com"',
    ]) {
      expect(shown).toContain(part);
    }
    expect(wrote()).toBe(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ height: 860, width });
      await fits(page);
      await shot(page, `use-approval-${width}`);
    }
    for (const phone of PHONES) {
      const over = await overOnPhone(page, phone);
      await shot(page, `use-approval-end-${phone.width}`);
      // The small one never had room for it, or the wheel would prove nothing.
      expect(over > 0 || phone.width > 320).toBeTruthy();
    }
    await wide();

    // Still there after a reload; approved, it runs while the page says so.
    await reloadToPrepare(page);
    const told = new EventTarget();
    service.answers.create_issue = async () => {
      await once(told, "made");
      return text("Criada: palavras do serviço");
    };
    await pending.getByRole("button", { name: "Aprovar" }).click();
    await last.getByText("Executando no serviço agora.").waitFor();
    await shot(page, "use-running-1280");
    await expect.poll(wrote).toBe(1);
    told.dispatchEvent(new Event("made"));
    await last.getByText("O serviço confirmou.").waitFor();
    await shot(page, "use-done-1280");
    expect(service.calls.at(-1)).toStrictEqual({
      args: {
        prazo: "2030-03-14",
        projeto: "Contratos",
        responsavel: "bruno@example.com",
        titulo: "Revisar o contrato de exemplo",
      },
      name: "create_issue",
    });

    await say("Crie outra tarefa igual");
    await pending.getByRole("button", { name: "Recusar" }).click();
    await last.getByText("Você recusou. Nada foi enviado.").waitFor();
    expect(wrote()).toBe(1);

    // The connection drops with the call: nobody knows, and it says so.
    service.answers.create_issue = (_, res) => {
      res.destroy();
    };
    await say("Crie mais uma tarefa");
    await pending.getByRole("button", { name: "Aprovar" }).click();
    await last.getByText("O resultado é desconhecido").waitFor();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ height: 860, width });
      await fits(page);
      await shot(page, `use-unknown-${width}`);
    }
    await wide();
    expect(wrote()).toBe(2);

    // What a routine asks for says so, which makes its card taller: decided on the smallest phone all the same.
    await page.locator(".sidebar [data-hub=operations]").click();
    await page.getByRole("radio", { exact: true, name: "Lista" }).click();
    await page
      .getByRole("button", { exact: true, name: "Nova rotina" })
      .click();
    const form = page.locator(".routine-form");
    await form
      .getByRole("textbox", { exact: true, name: "Nome" })
      .fill("Contratos parados");
    await form
      .getByRole("textbox", { name: "O que fazer" })
      .fill("Crie uma tarefa para o contrato parado");
    // Stay clear of an automatic run.
    await form
      .locator("input[type=time]")
      .fill(new Date().getUTCHours() < 12 ? "15:30" : "09:30");
    await form.getByRole("button", { name: "Criar rotina" }).click();
    await form.waitFor({ state: "detached" });
    const routine = page.locator(".rt-row", { hasText: "Contratos parados" });
    await routine.hover();
    await routine.getByRole("button", { name: "Rodar agora" }).click();
    await openDm();
    await pending.waitFor();
    // The one they decided before it goes on saying how it ended, also after a reload, until they close it.
    const unknown = page.locator(".tool-proposals__item", {
      hasText: "O resultado é desconhecido",
    });
    await page.reload();
    await unknown
      .getByRole("button", { exact: true, name: "Dispensar" })
      .click();
    await unknown.waitFor({ state: "detached" });
    // Only the one that waits, and none decided before it.
    await reloadToPrepare(page);
    await pending
      .getByText("Este pedido veio da rotina “Contratos parados”.")
      .waitFor();
    for (const phone of PHONES) {
      const over = await overOnPhone(page, phone);
      await shot(page, `use-routine-end-${phone.width}`);
      expect(over > 0 || phone.width > 320).toBeTruthy();
    }
    await pending.getByRole("button", { name: "Recusar" }).click();
    await last.getByText("Você recusou. Nada foi enviado.").waitFor();
    await wide();
    expect(wrote()).toBe(2);

    // The team's history: who, the agent, the service, the tool and the end.
    await openPeople(page);
    const unsure = page.getByText("com resultado desconhecido").first();
    await unsure.scrollIntoViewIfNeeded();
    await shot(page, "use-history-1280");
    const said = await page.content();
    expect(said).toContain("pediu a Lia, que leu Tarefas com search_issues");
    expect(said).not.toContain("bruno@example.com");

    await openDm();
    await say("Crie a última tarefa");
    await pending.waitFor();
    for (const [language, name, title, approve, people] of [
      ["en", "English", "Connectors", "Approve", "Pessoas e papéis"],
      ["tr", "Türkçe", "Bağlayıcılar", "Onayla", "People and roles"],
    ] as const) {
      await page.getByRole("button", { name: people }).click();
      await page
        .getByRole("radiogroup", { name: "Idioma · Language" })
        .getByRole("radio", { exact: true, name })
        .click();
      await page.getByRole("heading", { exact: true, name: title }).waitFor();
      await openDm();
      await pending.getByRole("button", { name: approve }).waitFor();
      await fits(page);
      await shot(page, `use-approval-${language}-1280`);
    }

    const pages = await page.content();
    for (const where of [sent, output, pages]) {
      expect(where).not.toContain(TOKEN);
      expect(where).not.toContain("palavras do serviço");
    }
    expect(errors.flatMap((ofPage) => ofPage())).toStrictEqual([]);
  }, 180_000);
});
