// The team that came with an installation, in the app's real page on the built
// server (out/), on PostgreSQL, in Chromium: whoever installs leaves the file with
// `server.js agents`, and the owner finds it on their first entry, sees all of it,
// puts it off, takes it up on another device, turns one down, confirms another and
// ends in the conversation of its first agent. The AI provider is answered inside
// the server process by test/helpers/fake-ai-providers.ts, which refuses anything
// leaving the machine. Needs `npm run build`, Chromium (Playwright) and Docker:
// runs only with POSTGRES_PROOF=1. READY_TEAM_SHOTS=<folder> keeps pictures of the
// screens.

/* oxlint-disable no-await-in-loop -- one page, one size and theme after the other */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Pool } from "pg";
import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { READY_TEAM_FILE } from "../src/server/ready-team-file";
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

const REPO = path.join(import.meta.dirname, "..");
const BUILT = path.join(REPO, "out", "main", "server.js");
const FAKE = path.join(REPO, "test", "helpers", "fake-ai-providers.ts");
const ready =
  process.env.POSTGRES_PROOF === "1" &&
  (process.env.GITHUB_ACTIONS === "true" ||
    (existsSync(BUILT) && existsSync(chromium.executablePath())));
const SHOTS = process.env.READY_TEAM_SHOTS ?? "";
// A fixture: no provider ever gave it.
const KEY = "fixture-anthropic-one-AA11";
const FIELD = ".composer__field textarea";
const DESKTOP = { height: 860, width: 1280 };
const PHONE = { height: 780, width: 360 };

const agentIn = (name: string, role: string) => ({
  effort: "medium",
  handle: name.toLowerCase(),
  instructions: `Trabalhe como ${name}.`,
  look: { color: "teal" },
  name,
  role,
});
const TEAM = JSON.stringify({
  agents: [agentIn("Zoe", "Pedidos"), agentIn("Lia", "Atendimento")],
  channels: [
    { agents: ["zoe"], label: "", name: "pedidos", threads: false, topic: "" },
  ],
  format: "popos-agents",
  routines: [
    {
      agent: "zoe",
      name: "Manhã",
      prompt: "Resuma os pedidos.",
      schedule: { days: [1], time: "09:00" },
      shared: false,
    },
  ],
  skills: [
    {
      agents: ["zoe"],
      body: "1. Leia os números.",
      description: "Quando pedirem a semana.",
      name: "semana",
    },
  ],
  version: 2,
});
const OTHER = JSON.stringify({
  agents: [agentIn("Max", "Projetos")],
  format: "popos-agents",
  skills: [],
  version: 1,
});

const setup = (page: Page): Locator => page.locator(".first-setup");
const title = (page: Page, name: string): Locator =>
  page.getByRole("heading", { exact: true, level: 1, name });
const press = async (page: Page, name: string): Promise<void> => {
  await setup(page).getByRole("button", { name }).click();
};
const notice = (page: Page, text: string): Locator =>
  page.locator(".email-banner", { hasText: text });
const WAITS = "Oi, Ana. Um time de agentes veio com esta instalação.";
const CAME = "Um time de agentes veio com esta instalação.";
const JOB = "Oi, Ana. O que o primeiro agente vai fazer?";
const AI = "Quem vai falar com Zoe?";

// Nothing goes past the side of the window, and no button leaves its bottom while
// what the team brings scrolls.
const fits = async (page: Page): Promise<void> => {
  await expect(
    page.evaluate(() =>
      [...document.querySelectorAll(".first-setup .btn, .modal .btn")]
        .map((b) => b.getBoundingClientRect())
        .filter(
          (r) =>
            r.width > 0 &&
            (r.left < 8 ||
              r.right > window.innerWidth - 8 ||
              r.bottom > window.innerHeight)
        )
    )
  ).resolves.toStrictEqual([]);
  await expect(
    page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1
    )
  ).resolves.toBeTruthy();
};
const shots = async (page: Page, name: string): Promise<void> => {
  const size = page.viewportSize() ?? DESKTOP;
  for (const viewport of [DESKTOP, PHONE]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await fits(page);
      if (SHOTS !== "") {
        await page.screenshot({
          animations: "disabled",
          path: path.join(
            SHOTS,
            `${name}-${String(viewport.width)}-${colorScheme}.png`
          ),
        });
      }
    }
  }
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: "light" });
};

describe.skipIf(!ready)("the team that came with it, in the browser", () => {
  let root = "";
  let db: ProofInstallation;
  let admin: Pool;
  let browser: Browser;
  let server: ChildProcess | undefined;
  let data = "";
  let revocations = "";
  let port = 0;
  let output = "";
  const errors: string[] = [];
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
      TUCANO_DATA: data,
      TUCANO_DATABASE_URL: `postgres://${c.user}:${db.secrets.adminPassword}@${c.host}:${String(c.port)}/${c.database}`,
      TUCANO_HOST: "127.0.0.1",
      TUCANO_INSTALLATION_ID: db.identity.id,
      TUCANO_LOCALE: "pt",
      TUCANO_PORT: String(port),
      TUCANO_REVOCATIONS: revocations,
    };
  };
  const cli = (args: string[], input = ""): string =>
    execFileSync(process.execPath, [BUILT, ...args], {
      encoding: "utf-8",
      env: env(),
      input,
      timeout: 60_000,
    });
  // As new-client leaves it: beside the server that answers, in standard input.
  const leave = (text: string): string => cli(["agents"], text);
  const waits = (): boolean => existsSync(path.join(data, READY_TEAM_FILE));
  const start = async (): Promise<void> => {
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(FAKE).href, BUILT],
      { env: env(), stdio: ["ignore", "pipe", "pipe"] }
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
          return output;
        },
        { timeout: 60_000 }
      )
      .toContain("Tucano server: http");
    expect(output).toContain("[test] simulated AI providers");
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
  // The one-time link the server prints, opened on a device.
  const signIn = async (viewport: typeof PHONE): Promise<Page> => {
    const context = await browser.newContext({
      locale: "pt-BR",
      reducedMotion: "reduce",
      serviceWorkers: "block",
      viewport,
    });
    await context.route("**/*", async (route) => {
      const ours = new URL(route.request().url()).origin === url();
      await (ours ? route.continue() : route.abort());
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (e) => errors.push(e.message));
    const code =
      /\?code=(?<code>[\w-]+)/u.exec(cli(["pair"]))?.groups?.code ?? "";
    await page.goto(`${url()}/?code=${code}`);
    await Promise.all([
      page.waitForURL(`${url()}/`),
      page.locator('form[action="./pair"] button').click(),
    ]);
    return page;
  };
  // Everything a team brings, by what the owner has to turn on.
  const brought = async (): Promise<unknown> => {
    const { rows } = await admin.query<{ all: unknown }>(
      `SELECT json_build_object(
        'agents', (SELECT coalesce(json_agg(name || ':' || testing ORDER BY created_at), '[]') FROM agents),
        'routines', (SELECT coalesce(json_agg(name || ':' || enabled), '[]') FROM routines),
        'skills', (SELECT coalesce(json_agg(name), '[]') FROM skills),
        'channels', (SELECT coalesce(json_agg(name || ':' || closed), '[]') FROM conversations WHERE name = 'pedidos')
      ) AS all`
    );
    return rows[0]?.all;
  };
  const NOTHING = { agents: [], channels: [], routines: [], skills: [] };

  beforeAll(async () => {
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-ready-ui-")), "proof");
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
    data = mkdtempSync(path.join(tmpdir(), "pg-ready-ui-data-"));
    revocations = mkdtempSync(path.join(tmpdir(), "pg-ready-ui-registry-"));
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
    if (root !== "" && existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    if (revocations !== "") {
      discardRevocations(revocations);
    }
  }, 120_000);

  it("takes the owner from the file to a conversation with its first agent", async () => {
    await start();
    // More than a pipe holds at once. The next one takes its place.
    const long = agentIn("Nina", "Textos");
    long.instructions = "ç".repeat(45_000);
    const large = { ...long, handle: "caio", name: "Caio" };
    expect(
      leave(
        JSON.stringify({
          agents: [long, large],
          format: "popos-agents",
          skills: [],
          version: 1,
        })
      )
    ).toContain("waits for the owner: 2 agents");
    const said = leave(OTHER);
    expect(said).toContain("waits for the owner: 1 agent, 0 skills");
    expect(said).not.toContain("Trabalhe como");
    const { mode } = statSync(path.join(data, READY_TEAM_FILE));
    expect((mode % 0o1000).toString(8)).toBe("600");
    cli(["owner", "Ana Ficticia"]);

    // All of it is there to read before anything comes in.
    const owner = await signIn(DESKTOP);
    await title(owner, WAITS).waitFor();
    await setup(owner).getByText("Max", { exact: true }).first().waitFor();
    await expect(
      setup(owner).getByText("Trabalhe como Max.").count()
    ).resolves.toBe(1);

    // Turned down, after it says what that does: the jobs are back, on both
    // devices, and the same file isn't taken again.
    const phone = await signIn(PHONE);
    await title(phone, WAITS).waitFor();
    await press(owner, "Não quero este time");
    const sure = owner.getByRole("dialog", {
      name: "Deixar este time de fora?",
    });
    await sure.waitFor();
    await sure.getByRole("button", { name: "Deixar de fora" }).click();
    await title(owner, JOB).waitFor();
    await title(phone, JOB).waitFor();
    expect(waits()).toBeFalsy();
    await expect(brought()).resolves.toStrictEqual(NOTHING);
    expect(leave(OTHER)).toContain("turned this same file down");

    // Another file is another team. Put off, it is still there on the other device.
    expect(leave(TEAM)).toContain("2 agents, 1 skill, 1 channel, 1 routine");
    await owner.reload();
    await title(owner, WAITS).waitFor();
    for (const text of ["Zoe", "Lia", "semana", "#pedidos", "Manhã"]) {
      await setup(owner).getByText(text, { exact: true }).first().waitFor();
    }
    await shots(owner, "1-team");
    await press(owner, "Pular");
    await owner.locator(FIELD).waitFor();
    await owner.reload();
    await owner.locator(FIELD).waitFor();
    await expect(setup(owner).count()).resolves.toBe(0);
    await notice(owner, CAME)
      .getByRole("button", { name: "Continuar" })
      .click();
    await title(owner, WAITS).waitFor();
    await phone.reload();
    await phone.locator(FIELD).waitFor();
    await notice(phone, CAME)
      .getByRole("button", { name: "Continuar" })
      .click();
    await title(phone, WAITS).waitFor();
    await expect(brought()).resolves.toStrictEqual(NOTHING);

    // Confirmed on one, both go on with its first agent. It is in test, and the
    // question of who talks to it says so.
    await press(phone, "Importar 2 agentes");
    await title(phone, AI).waitFor();
    await title(owner, AI).waitFor();
    await expect(brought()).resolves.toStrictEqual({
      agents: ["Zoe:true", "Lia:true"],
      channels: ["pedidos:true"],
      routines: ["Manhã:false"],
      skills: ["semana"],
    });
    expect(waits()).toBeFalsy();
    await setup(owner).getByText("Zoe está em teste").waitFor();
    await shots(owner, "2-ai");

    // A key, and the conversation with that agent opens by itself.
    await owner.getByRole("radio", { name: "A equipe" }).check();
    await press(owner, "Continuar");
    const dialog = owner.getByRole("dialog");
    await dialog.locator("select").selectOption("anthropic");
    await dialog.getByLabel("Chave de API").fill(KEY);
    await dialog.getByLabel("Chave de API").press("Enter");
    await owner
      .getByRole("region", { name: "Comece por uma destas ou escreva a sua." })
      .waitFor();
    await expect(setup(owner).count()).resolves.toBe(0);
    await setup(phone).waitFor({ state: "detached" });
    const { rows } = await admin.query<{ id: string }>(
      "SELECT c.id FROM conversations c JOIN agents a ON a.id = c.name WHERE c.kind = 'dm' AND a.name = 'Zoe'"
    );
    expect(rows.map(({ id }) => `${url()}/#/c/${id}`)).toContain(owner.url());

    // Nothing asks again, and an installation that has agents takes no file.
    await owner.reload();
    await owner.locator(FIELD).waitFor();
    await expect(owner.locator(".email-banner").count()).resolves.toBe(0);
    expect(leave(OTHER)).toContain("has an agent, or had one");
    expect(waits()).toBeFalsy();
    expect(errors).toStrictEqual([]);
    expect(output).not.toContain("Trabalhe como");
  }, 240_000);
});
