// The search's page of results in Chromium, on the built server (out/) and a real database: from "Go to" to an answer
// in its thread and back, with the keyboard alone; an answer that comes late, a search that fails and one that finds
// nothing; someone taken out of a closed channel with its messages on the list; and the page at 390 px.
// Needs `npm run build`, Chromium and Docker: runs only with POSTGRES_PROOF=1. Everyone and everything is made up.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page, Route } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import {
  firstNavigation,
  joinByInvite,
  reloadToPrepare,
} from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { errorsByCase } from "./helpers/page-errors";
import { openPage } from "./helpers/postgres-page";
import type { Page as Line } from "./helpers/postgres-page";

const FIELD = ".composer__field textarea";
const HIT = ".search-page__hit";
// The app's own way back (nav-keys.ts). The browser's leaves the app.
const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const COMPUTER = { viewport: { height: 860, width: 1280 } };
const PHONE = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 780, width: 390 },
};
// Where the pictures go, when asked; nothing is written otherwise.
const SHOTS = process.env.SEARCH_RESULTS_SHOTS ?? "";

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

interface Said {
  at: number;
  author: string;
  conversation: string;
  id: string;
  text: string;
  thread?: string;
}

const words = (page: Page): Locator =>
  page.getByRole("searchbox", { name: "Palavras para buscar" });
const filter = (page: Page, name: string): Locator =>
  page.getByRole("combobox", { exact: true, name });
const day = (page: Page, name: string): Locator =>
  page.getByLabel(name, { exact: true });
const button = (page: Page, name: string): Locator =>
  page.getByRole("button", { exact: true, name });
const says = async (page: Page, text: string): Promise<void> => {
  await page
    .locator(".search-page__said")
    .getByText(text, { exact: true })
    .waitFor();
};
const keys = async (page: Page): Promise<string[]> =>
  await page
    .locator(HIT)
    .evaluateAll((all: HTMLElement[]) =>
      all.map((one) => one.dataset.key ?? "")
    );
const hasKeyboard = async (at: Locator): Promise<boolean> =>
  await at.evaluate((el) => el === document.activeElement);
// A field is on the screen a moment before it has the keyboard, and what is typed in that moment is lost.
const typeIn = async (page: Page, at: Locator, text: string): Promise<void> => {
  await at.waitFor();
  await expect.poll(async () => await hasKeyboard(at)).toBeTruthy();
  await page.keyboard.type(text);
};
// The day on this computer's calendar, as the field has it.
const dayAgo = (days: number): string => {
  const at = new Date(Date.now() - days * DAY);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};
// Tab after Tab, until it is there.
const tabTo = async (page: Page, at: Locator): Promise<void> => {
  for (let i = 0; i < 12; i += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one Tab after the other
    await page.keyboard.press("Tab");
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same
    if (await hasKeyboard(at)) {
      return;
    }
  }
  throw new Error("Tab didn't get there");
};

// From "Go to", with the keyboard alone.
const searchFor = async (page: Page, text: string): Promise<void> => {
  await page.keyboard.press("ControlOrMeta+k");
  const box = page.getByRole("dialog", { name: "Ir pra" });
  await typeIn(page, box.getByRole("combobox"), text);
  const all = box.getByRole("option", {
    name: `Todos os resultados de “${text}”`,
  });
  await all.waitFor();
  await expect
    .poll(async () => {
      await page.keyboard.press("ArrowDown");
      return await all.getAttribute("aria-selected");
    })
    .toBe("true");
  await page.keyboard.press("Enter");
  await words(page).waitFor();
};
const isOpenInThread = async (page: Page, id: string): Promise<void> => {
  const thread = page.locator(".side-panel--thread");
  await thread.locator(`[data-id="${id}"]`).waitFor();
  await expect(
    thread.getByText("Quem confere o quadro?").count()
  ).resolves.toBeGreaterThan(0);
};
const goesOn = async (route: Route): Promise<void> => {
  await route.continue();
};

describe.skipIf(!builtServerReady || !existsSync(chromium.executablePath()))(
  "the page of the search's results, in the browser",
  () => {
    let server: BuiltServer;
    let browser: Browser;
    let ana: Page;
    let bia: Page;
    // What the owner does somewhere else.
    let line: Line;
    let biaId = "";
    let open = "";
    let closed = "";
    const errors = errorsByCase();
    // What becomes of what Ana's page asks for. All of it passes by here from before the page opens until it closes,
    // and a case only changes this: an interceptor put in place in the middle of a case may miss the very next request.
    let fate = goesOn;

    const newPage = async (
      options: Parameters<Browser["newContext"]>[0]
    ): Promise<Page> => {
      const context = await browser.newContext({
        colorScheme: "light",
        locale: "pt-BR",
        serviceWorkers: "block",
        ...options,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      errors.watch(page);
      return page;
    };
    const signIn = async (page: Page): Promise<void> => {
      await firstNavigation(
        page,
        /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
      );
      await page.locator('form[action="./pair"] button').click();
      await page.locator(FIELD).waitFor();
    };
    const say = async (said: Said[]): Promise<void> => {
      await server.admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
         SELECT id, conversation, 'person', author, text, at, thread
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::bigint[], $6::text[])
             WITH ORDINALITY AS said (id, conversation, author, text, at, thread, n) ORDER BY n`,
        [
          said.map(({ id }) => id),
          said.map(({ conversation }) => conversation),
          said.map(({ author }) => author),
          said.map(({ text }) => text),
          said.map(({ at }) => at),
          said.map(({ thread }) => thread ?? null),
        ]
      );
    };
    beforeAll(async () => {
      server = await builtServer("Pomar");
      server.command("owner", "Ana Fictícia");
      await server.start({});
      await withoutFirstSetup(server.admin);
      browser = await chromium.launch({ headless: true });

      ana = await newPage(COMPUTER);
      await ana.route("**/rpc?*", async (route) => {
        await fate(route);
      });
      await signIn(ana);
      const cookies = await ana.context().cookies();
      line = await openPage(server.url, {
        cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
      });
      const { code } = await line.call<{ code: string }>("invitePerson", {
        role: "member",
      });
      bia = await newPage(COMPUTER);
      await joinByInvite(bia, `${server.url}/?invite=${code}`, "Bia Inventada");
      await bia.locator(FIELD).waitFor();
      const people = await server.admin.query<{ id: string; role: string }>(
        "SELECT id, role FROM people ORDER BY role = 'owner' DESC"
      );
      const anaId = people.rows[0]?.id ?? "";
      biaId = people.rows[1]?.id ?? "";
      open = await line.call<string>("createChannel", {
        label: "Obra",
        name: "obra",
      });
      closed = await line.call<string>("createChannel", {
        label: "Diretoria",
        name: "diretoria",
        people: [biaId],
      });

      const now = Date.now();
      await say([
        ...Array.from({ length: 40 }, (_, i) => ({
          at: now - 2 * MINUTE,
          author: anaId,
          conversation: open,
          id: `etapa-${String(i).padStart(2, "0")}`,
          text: `Orçamento da etapa ${i + 1}`,
        })),
        {
          at: now - 3 * DAY,
          author: anaId,
          conversation: open,
          id: "quadro",
          text: "Quem confere o quadro?",
        },
        {
          at: now - 3 * DAY + MINUTE,
          author: biaId,
          conversation: open,
          id: "cozinha",
          text: "O orçamento da cozinha já está conferido",
          thread: "quadro",
        },
        {
          at: now - 60 * DAY,
          author: biaId,
          conversation: open,
          id: "telhado",
          text: "Orçamento antigo do telhado",
        },
      ]);
      await line.call("wikiSave", {
        body: "O orçamento fica com a Bia.",
        title: "Como pedir um orçamento",
      });
      await reloadToPrepare(ana);
      await ana.locator(FIELD).waitFor();
    }, 300_000);

    afterEach(() => {
      fate = goesOn;
      errors.check();
    });

    afterAll(async () => {
      line?.close();
      await browser?.close();
      await server?.clean();
    }, 120_000);

    it("goes from Go to to an answer in its thread and back, with the keyboard alone", async () => {
      const options = ana.getByRole("textbox", { name: "Filtrar opções" });
      await searchFor(ana, "orcamento");
      await expect(words(ana).inputValue()).resolves.toBe("orcamento");
      await expect(hasKeyboard(words(ana))).resolves.toBeTruthy();
      await says(ana, "30 resultados até aqui");
      await shoot(ana, "computer-results");

      // The 40 of one same millisecond come over two pages, each of them once.
      await ana.keyboard.press("ArrowDown");
      await ana.keyboard.press("End");
      await ana.keyboard.press("Tab");
      await expect(
        hasKeyboard(button(ana, "Mais resultados"))
      ).resolves.toBeTruthy();
      await ana.keyboard.press("Enter");
      await says(ana, "42 resultados");
      const all = await keys(ana);
      expect(new Set(all).size).toBe(42);
      await expect(hasKeyboard(ana.locator(HIT).nth(30))).resolves.toBeTruthy();

      await words(ana).focus();
      await tabTo(ana, filter(ana, "Quem escreveu"));
      await ana.keyboard.press("Enter");
      await typeIn(ana, options, "Bia");
      await ana.keyboard.press("Enter");
      await says(ana, "2 resultados");
      await expect(keys(ana)).resolves.toStrictEqual([
        "message-cozinha",
        "message-telhado",
      ]);
      await day(ana, "De").fill(dayAgo(10));
      await says(ana, "1 resultado");
      await filter(ana, "Conversa").focus();
      await ana.keyboard.press("Enter");
      await typeIn(ana, options, "Obra");
      await ana.keyboard.press("Enter");
      await ana.waitForURL(/[?&]conversation=/u);
      await says(ana, "1 resultado");
      await shoot(ana, "computer-filters");
      const { hash } = new URL(ana.url());

      await tabTo(ana, ana.locator(HIT));
      await ana.keyboard.press("Enter");
      await isOpenInThread(ana, "cozinha");
      await shoot(ana, "computer-thread");
      const isBack = async (): Promise<void> => {
        await says(ana, "1 resultado");
        expect(new URL(ana.url()).hash).toBe(hash);
        await expect(words(ana).inputValue()).resolves.toBe("orcamento");
        await expect(
          filter(ana, "Quem escreveu").textContent()
        ).resolves.toContain("Bia");
        await expect(filter(ana, "Conversa").textContent()).resolves.toContain(
          "#obra"
        );
        await expect(day(ana, "De").inputValue()).resolves.toBe(dayAgo(10));
        await expect(keys(ana)).resolves.toStrictEqual(["message-cozinha"]);
      };
      await button(ana, "‹ Voltar aos resultados").focus();
      await ana.keyboard.press("Enter");
      await isBack();
      await expect(hasKeyboard(ana.locator(HIT))).resolves.toBeTruthy();

      // And by the app's shortcut, also after the page was loaded again.
      await ana.keyboard.press("Enter");
      await isOpenInThread(ana, "cozinha");
      await ana.keyboard.press(BACK);
      await isBack();
      await ana.reload();
      await isBack();
    }, 180_000);

    it("keeps to the latest words when an older answer comes after theirs", async () => {
      await searchFor(ana, "telhado");
      await says(ana, "1 resultado");
      const held: Route[] = [];
      fate = async (route) => {
        const sent = route.request().postData() ?? "";
        if (sent.includes('"searchResults"') && sent.includes("etapa")) {
          held.push(route);
        } else {
          await route.continue();
        }
      };
      await words(ana).fill("etapa");
      await ana.keyboard.press("Enter");
      await expect.poll(() => held.length).toBe(1);
      await says(ana, "Buscando…");
      await words(ana).fill("cozinha");
      await ana.keyboard.press("Enter");
      await says(ana, "1 resultado");
      const answered = ana.waitForResponse((r) =>
        (r.request().postData() ?? "").includes("etapa")
      );
      await held[0]?.continue();
      await answered;
      // Its answer comes by the other line, a moment later.
      await ana.waitForTimeout(1000);
      await expect(keys(ana)).resolves.toStrictEqual(["message-cozinha"]);
      await says(ana, "1 resultado");
    }, 120_000);

    it("tells a search that failed from one that found nothing", async () => {
      let losses = 0;
      fate = async (route) => {
        const isSearch =
          route.request().postData()?.includes('"searchResults"') === true;
        if (isSearch && losses === 0) {
          losses += 1;
          await route.abort();
        } else {
          await route.continue();
        }
      };
      // Not the words of the page that is open: asking for them again asks for nothing.
      await searchFor(ana, "conferido");
      const alert = ana.locator(".search-page").getByRole("alert");
      await alert
        .getByText("A busca não terminou, então pode haver resultados.")
        .waitFor();
      await expect(ana.getByText("Nada com").count()).resolves.toBe(0);
      await shoot(ana, "computer-failed");
      await alert.getByRole("button", { name: "Tentar de novo" }).focus();
      await ana.keyboard.press("Enter");
      await says(ana, "1 resultado");
      await expect(alert.count()).resolves.toBe(0);

      await words(ana).fill("girafa");
      await says(ana, "Nada com “girafa”.");
      await expect(alert.count()).resolves.toBe(0);
      await shoot(ana, "computer-nothing");
    }, 120_000);

    it("takes what someone lost off the list, out of the next page and away from its address", async () => {
      const now = Date.now();
      const { rows } = await server.admin.query<{ id: string }>(
        "SELECT id FROM people WHERE role = 'owner'"
      );
      await say(
        Array.from({ length: 70 }, (_, i) => ({
          at: now - i,
          author: rows[0]?.id ?? "",
          conversation: i % 2 === 0 ? closed : open,
          id: `pauta-${String(i).padStart(2, "0")}`,
          text: `Pauta ${i % 2 === 0 ? "reservada" : "da obra"} ${i}`,
        }))
      );
      await reloadToPrepare(bia);
      await bia.locator(FIELD).waitFor();
      await searchFor(bia, "pauta");
      await says(bia, "30 resultados até aqui");
      const reserved = bia.locator(HIT, { hasText: "Pauta reservada" });
      await expect(reserved.count()).resolves.toBe(15);
      // Opened once, to know its address, and back on the list with the keyboard on it.
      await reserved.first().click();
      await bia.locator('[data-id="pauta-00"]').waitFor();
      const address = bia.url();
      await bia.keyboard.press(BACK);
      await says(bia, "30 resultados até aqui");
      await expect(hasKeyboard(reserved.first())).resolves.toBeTruthy();

      await line.call("setChannelPeople", { id: closed, remove: [biaId] });
      await expect.poll(async () => await reserved.count()).toBe(0);
      await says(bia, "15 resultados até aqui");
      await button(bia, "Mais resultados").click();
      await expect(
        bia.locator(HIT).filter({ hasText: "Pauta da obra" }).nth(20).waitFor()
      ).resolves.toBeUndefined();
      await expect(reserved.count()).resolves.toBe(0);

      // Nor by the address it had, nor by a filter on that conversation.
      await bia.goto("about:blank");
      await bia.goto(address);
      await bia.locator(FIELD).waitFor();
      await expect(bia.locator('[data-id="pauta-00"]').count()).resolves.toBe(
        0
      );
      await bia.goto(`${server.url}/#/search?q=pauta&conversation=${closed}`);
      await says(bia, "Nada com “pauta”.");
      await expect(filter(bia, "Conversa").textContent()).resolves.toContain(
        "Conversa indisponível"
      );
      await expect(bia.getByText("Diretoria").count()).resolves.toBe(0);
    }, 180_000);

    it("fits 390 px, and goes to a result and back with a finger", async () => {
      const phone = await newPage(PHONE);
      await signIn(phone);
      await phone.goto(`${server.url}/#/search?q=orcamento`);
      await says(phone, "30 resultados até aqui");
      const fits = async (): Promise<boolean> =>
        await phone.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll(".search-page *")].every((el) => {
              const { left, right, width } = el.getBoundingClientRect();
              return width <= 1 || (left >= 0 && right <= innerWidth);
            })
        );
      await expect(fits()).resolves.toBeTruthy();
      await shoot(phone, "phone-results");

      await phone.getByRole("radio", { name: "Wiki" }).tap();
      await says(phone, "1 resultado");
      await expect(fits()).resolves.toBeTruthy();
      await shoot(phone, "phone-wiki");
      await phone.getByRole("radio", { name: "Mensagens" }).tap();
      await says(phone, "30 resultados até aqui");

      await words(phone).fill("cozinha");
      await says(phone, "1 resultado");
      await phone.locator(HIT).tap();
      await isOpenInThread(phone, "cozinha");
      await button(phone, "‹ Voltar aos resultados").tap();
      await says(phone, "1 resultado");
      await expect(words(phone).inputValue()).resolves.toBe("cozinha");
      await phone.context().close();
    }, 120_000);
  }
);
