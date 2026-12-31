// Two people on the page of the same agent in Chromium, on the built server
// (out/): what one saved shows to the other beside what they were typing, who
// then chooses, from the keyboard and at 390 px. And a save whose answer was
// lost on the way is not shown to them as someone else's. With the server going
// down in the middle of one, the page starts over by itself, and then says that
// it may be lost, or nothing at all when it was saved
// (test/postgres-agent-save-reload-ui.test.tsx has the other ways it may end).
// Needs `npm run build`, Chromium and Docker: runs only with POSTGRES_PROOF=1.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type {
  Browser,
  BrowserContextOptions,
  Locator,
  Page,
  Route,
} from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { skipFirstSetup } from "./helpers/first-setup";
import { makeAgent } from "./helpers/make-agent";
import { errorsByCase } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";

const FIELD = ".composer__field textarea";
const COMPUTER = { viewport: { height: 860, width: 1280 } };
const PHONE = { height: 844, width: 390 };
// Where the pictures go, when asked; nothing is written otherwise.
const SHOTS = process.env.AGENT_EDITS_SHOTS ?? "";

const shoot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS === "") {
    return;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one look after the other
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same
    await page.waitForTimeout(400);
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same
    await page.screenshot({
      path: path.join(SHOTS, `${name}-${colorScheme}.png`),
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
};

const role = (page: Page): Locator => page.getByLabel("Papel", { exact: true });
const job = (page: Page): Locator => page.locator(".agent-page textarea");
const bar = (page: Page): Locator => page.locator(".agent-page__save");
const theirs = (page: Page): Locator => page.locator(".agent-page__changed");
const keep = (page: Page): Locator =>
  theirs(page).getByRole("button", { name: "Ficar com o que está lá" });
const press = async (page: Page, name: string): Promise<void> => {
  await bar(page).getByRole("button", { exact: true, name }).press("Enter");
};
const saved = async (page: Page): Promise<void> => {
  await bar(page).waitFor({ state: "detached" });
};

// What comes of a save.
type Fate = (route: Route) => Promise<void>;
const goesOn: Fate = async (route) => {
  await route.continue();
};
// It stays on its way until the page goes, and never gets there.
const staysOnItsWay: Fate = async () => {};
// It gets there, and the page is told that the network failed.
const losesItsAnswer: Fate = async (route) => {
  await route.fetch();
  await route.abort("connectionreset");
};
const UNSURE = "O servidor não confirmou a mudança.";

describe.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "two people changing the same agent on PostgreSQL",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let ana: Page;
    let bruno: Page;
    const errors = errorsByCase();
    // What the pages ask for passes by here from before they open until they
    // close, and a case only changes what comes of the next save. An interceptor
    // put in place in the middle of a case may miss the very next request.
    const fate = { save: goesOn };
    // Says whether it came: a save that went past this would prove nothing.
    const onNextSave = (comes: Fate): (() => boolean) => {
      let came = false;
      fate.save = async (route) => {
        fate.save = goesOn;
        came = true;
        await comes(route);
      };
      return () => came;
    };

    const pageOf = async (options: BrowserContextOptions): Promise<Page> => {
      const context = await browser.newContext({ locale: "pt-BR", ...options });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      errors.watch(page);
      await page.route("**/rpc*", async (route) => {
        const isSave =
          route.request().postData()?.includes('"updateAgent"') === true;
        await (isSave ? fate.save : goesOn)(route);
      });
      return page;
    };
    const roleKept = async (): Promise<string> => {
      const { rows } = await server.admin.query<{ role: string }>(
        "SELECT role FROM agents WHERE handle = 'lia'"
      );
      return rows[0]?.role ?? "";
    };

    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Fictícia");
      await server.start({});
      browser = await chromium.launch({ headless: true });

      ana = await pageOf(COMPUTER);
      await firstNavigation(
        ana,
        /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
      );
      await ana.locator('form[action="./pair"] button').click();
      const setup = ana.locator(".first-setup");
      await setup.or(ana.locator(FIELD)).first().waitFor();
      if ((await setup.count()) > 0) {
        await skipFirstSetup(ana);
      }
      await ana.locator(FIELD).waitFor();

      const people = new PostgresPeople(server.admin);
      const everyone = await people.people();
      const owner = everyone.find((p) => p.role === "owner");
      if (owner === undefined) {
        throw new Error("no owner");
      }
      const invite = await people.createInvite(owner, { role: "admin" });
      bruno = await pageOf(COMPUTER);
      await firstNavigation(bruno, `${server.url}/?invite=${invite.code}`);
      await bruno.locator("#name").fill("Bruno Fictício");
      await bruno.locator('form[action="./join"] button').click();
      await bruno.locator(FIELD).waitFor();

      await makeAgent(ana, "Lia", {
        job: async (dialog) => {
          await dialog.locator("textarea").fill("Responda com calma.");
          await dialog.getByLabel("Papel").fill("Atende fornecedores");
        },
      });
      await Promise.all(
        [ana, bruno].map(async (page) => {
          const row = page.locator(".agent-row", { hasText: "Lia" });
          await row.hover();
          await row.locator(".agent-row__gear").click();
          await page.getByRole("tab", { name: "Perfil" }).click();
          await role(page).waitFor();
        })
      );
    }, 300_000);

    // A case that stopped halfway leaves no save of the next one to be lost.
    beforeEach(() => {
      fate.save = goesOn;
    });

    afterEach(() => {
      errors.check();
    });

    afterAll(async () => {
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("shows one what the other saved, and each choice does what it says", async () => {
      await role(bruno).fill("Atende clientes");
      await role(ana).fill("Compra papel");
      await press(ana, "Salvar");
      await saved(ana);
      await theirs(bruno)
        .getByText("Compra papel")
        .waitFor()
        .catch(async (error: unknown) => {
          await shoot(bruno, "nothing-said-1280");
          throw error;
        });
      // The keyboard is still where it was, and so is what was typed.
      await expect(role(bruno).inputValue()).resolves.toBe("Atende clientes");
      await expect(
        role(bruno).evaluate((field) => field === document.activeElement)
      ).resolves.toBeTruthy();
      await expect(
        theirs(bruno).getByRole("alert").textContent()
      ).resolves.toContain("Papel");
      await shoot(bruno, "changed-1280");
      await bruno.setViewportSize(PHONE);
      await expect(pastTheEdge(bruno)).resolves.toStrictEqual([]);
      await shoot(bruno, "changed-390");
      await bruno.setViewportSize(COMPUTER.viewport);

      await bruno.waitForTimeout(600);
      await press(bruno, "Salvar por cima");
      await saved(bruno);
      await expect(roleKept()).resolves.toBe("Atende clientes");
      await expect
        .poll(async () => await role(ana).inputValue())
        .toBe("Atende clientes");

      // The other way: theirs stays, and nothing is sent.
      await role(bruno).fill("Conta caixas");
      await role(ana).fill("Vende papel");
      await press(ana, "Salvar");
      await saved(ana);
      await theirs(bruno).getByText("Vende papel").waitFor();
      await bruno.waitForTimeout(600);
      await keep(bruno).press("Enter");
      await saved(bruno);
      await expect(role(bruno).inputValue()).resolves.toBe("Vende papel");
      await expect(
        bruno.evaluate(() => document.activeElement?.getAttribute("role"))
      ).resolves.toBe("status");
      await expect(roleKept()).resolves.toBe("Vende papel");
    }, 180_000);

    // Clicked in the page, one right after the other: a busy machine may take
    // longer than a person does to send the second.
    it("lets go of one field with a double click, though the next comes under it", async () => {
      await role(bruno).fill("Pesa frutas");
      await job(bruno).fill("Pese duas vezes.");
      await role(ana).fill("Lava frutas");
      await job(ana).fill("Lave duas vezes.");
      await press(ana, "Salvar");
      await saved(ana);
      await theirs(bruno).getByText("Lave duas vezes.").waitFor();
      await expect(keep(bruno).count()).resolves.toBe(2);
      await bruno.waitForTimeout(600);
      const under = await keep(bruno)
        .last()
        .evaluate(async (button) => {
          const { height, left, top, width } = button.getBoundingClientRect();
          const names: (string | null | undefined)[] = [];
          for (let nth = 0; nth < 2; nth += 1) {
            const hit = document
              .elementFromPoint(left + width / 2, top + height / 2)
              ?.closest("button");
            names.push(hit?.getAttribute("aria-label"));
            hit?.click();
            // oxlint-disable-next-line eslint/no-await-in-loop -- the page takes the first before the second
            await new Promise((resolve) => {
              setTimeout(resolve, 0);
            });
          }
          return names;
        });
      expect(under).toStrictEqual([
        "Ficar com o que está lá: Instruções",
        "Ficar com o que está lá: Papel",
      ]);
      await expect(job(bruno).inputValue()).resolves.toBe("Lave duas vezes.");
      await expect(role(bruno).inputValue()).resolves.toBe("Pesa frutas");
      await bruno.waitForTimeout(600);
      await keep(bruno).click();
      await saved(bruno);
      await expect(role(bruno).inputValue()).resolves.toBe("Lava frutas");
      await expect(roleKept()).resolves.toBe("Lava frutas");
    }, 180_000);

    it("takes a save whose answer was lost for this person's own", async () => {
      await role(bruno).fill("Escreve cartas");
      const isLost = onNextSave(losesItsAnswer);
      await press(bruno, "Salvar");
      await expect.poll(roleKept).toBe("Escreve cartas");
      await expect
        .poll(async () => await role(ana).inputValue())
        .toBe("Escreve cartas");
      await expect(theirs(bruno).count()).resolves.toBe(0);
      // Still theirs to change, with nobody in between.
      await role(bruno).fill("Escreve cartas e avisos");
      await press(bruno, "Salvar");
      await saved(bruno);
      await expect(roleKept()).resolves.toBe("Escreve cartas e avisos");
      expect(isLost()).toBeTruthy();
    }, 180_000);

    // Down and up again, which starts every open page over by itself.
    const restart = async (whileDown?: () => Promise<unknown>) => {
      await Promise.all([
        ...[ana, bruno].map(
          async (page) => await page.waitForEvent("load", { timeout: 90_000 })
        ),
        (async () => {
          await server.stop();
          await whileDown?.();
          await server.start({});
        })(),
      ]);
    };

    it("says that a save may be lost when the server goes down with it on its way, and leads back", async () => {
      await role(bruno).fill("Guarda livros");
      const isHeld = onNextSave(staysOnItsWay);
      await press(bruno, "Salvar");
      await expect.poll(isHeld).toBeTruthy();
      await bruno.locator(".sidebar").getByText("Lia").first().click();
      await bruno.locator(FIELD).waitFor();
      await restart();
      const note = bruno.locator(".toast", {
        hasText: `Não consegui terminar de salvar Lia. ${UNSURE}`,
      });
      await note.waitFor();
      const back = note.getByRole("button", { name: "Voltar ao agente" });
      // It waits while someone is on it.
      await back.focus();
      await shoot(bruno, "reloaded-1280");
      await back.press("Enter");
      await bar(bruno).getByText(UNSURE).waitFor();
      await expect(role(bruno).inputValue()).resolves.toBe("Guarda livros");
      // Nothing was sent again by itself.
      await expect(roleKept()).resolves.toBe("Escreve cartas e avisos");
      await bruno.reload();
      await bar(bruno).getByText(UNSURE).waitFor();
      await press(bruno, "Salvar");
      await saved(bruno);
      await expect(roleKept()).resolves.toBe("Guarda livros");
    }, 240_000);

    it("says nothing of a save that got there before the server went down", async () => {
      await role(bruno).fill("Conta histórias");
      const isHeld = onNextSave(staysOnItsWay);
      await press(bruno, "Salvar");
      await expect.poll(isHeld).toBeTruthy();
      await restart(
        async () =>
          await server.admin.query(
            "UPDATE agents SET role = 'Conta histórias' WHERE handle = 'lia'"
          )
      );
      await role(bruno).waitFor();
      await expect
        .poll(async () => await role(bruno).inputValue())
        .toBe("Conta histórias");
      await expect(bar(bruno).count()).resolves.toBe(0);
      await expect(bruno.locator(".toast").count()).resolves.toBe(0);
      await expect(
        bruno.evaluate(() => sessionStorage.getItem("tucano-agent-edits"))
      ).resolves.toBeNull();
    }, 240_000);
  }
);
