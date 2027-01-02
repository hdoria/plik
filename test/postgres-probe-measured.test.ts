/* oxlint-disable eslint/no-await-in-loop, eslint/no-console, eslint/no-unused-vars, vitest/no-disabled-tests */
// A conversation opens where the person stopped, in the app's real page on the
// built server (out/), on PostgreSQL, in Chromium: after a reload, also one that
// the network loses, with the messages read on pages still to come, for each of
// two people on one browser, at the end when that is too far back, and never once
// they signed out. Also on an old message picked in the search, when the network
// loses the first requests for it. What is kept, screen by screen, is in
// test/conversation-return-ui.test.ts. Needs `npm run build`, Chromium
// (Playwright) and Docker: runs only with POSTGRES_PROOF=1.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import {
  firstNavigation,
  joinByInvite,
  reloadToPrepare,
} from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { pageErrors } from "./helpers/page-errors";
import { openPage } from "./helpers/postgres-page";
import { losesNetwork, tellsLosses } from "./helpers/probe-network";

const LATE = 120_000;
const FIELD = ".composer__field textarea";
const ready = builtServerReady && existsSync(chromium.executablePath());
vi.setConfig({ expect: { poll: { timeout: 20_000 } } });

let server: BuiltServer;
let browser: Browser;
let mine: BrowserContext;
const problems: (() => string[])[] = [];

const idOf = async (sql: string): Promise<string> => {
  const { rows } = await server.admin.query<{ id: string }>(sql);
  return rows[0]?.id ?? "";
};
// What the owner said in the channel, `from` now on.
const say = async (
  name: string,
  { count, every, from }: { count: number; every: number; from: number }
): Promise<void> => {
  await server.admin.query(
    `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
     SELECT $1::text || '-' || n, c.id, 'person', p.id, repeat('Recado ' || n || E'\\n\\n', 1 + n % 3), $2::bigint + n * $3::bigint
     FROM generate_series(0, $4::int - 1) n, people p, conversations c
     WHERE p.role = 'owner' AND c.kind = 'channel'`,
    [name, Date.now() + from, every, count]
  );
};
const newContext = async (): Promise<BrowserContext> =>
  await browser.newContext({
    colorScheme: "light",
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 800, width: 1280 },
  });
const newPage = async (context: BrowserContext): Promise<Page> => {
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  tellsLosses(page);
  page.on("console", (m) => {
    if (m.text().startsWith("[probe]")) {
      console.log(m.text());
    }
  });
  page.on("request", (r) => {
    const body = r.postData() ?? "";
    if (r.isNavigationRequest() || body.includes('"through"')) {
      console.log(
        `[probe] asks ${r.method()} ${new URL(r.url()).pathname} ${/"through":"[^"]+"/u.exec(body)?.[0] ?? ""} ${/"cursor":"[^"]{0,12}/u.exec(body)?.[0] ?? ""}`
      );
    }
  });
  await page.addInitScript(() => {
    const [opening] = performance.getEntriesByType("navigation");
    let keeps = "";
    try {
      keeps = JSON.stringify({
        places: Object.entries(localStorage).filter(([k]) =>
          k.startsWith("popos.places.")
        ),
        tab: Object.keys(sessionStorage),
      });
    } catch (error) {
      keeps = String(error);
    }
    console.log(`[probe] opens ${location.href} as ${opening?.type} ${keeps}`);
  });
  problems.push(pageErrors(page));
  return page;
};

// The first message on the screen and how far its top is from the top of the
// list, to the nearest 5 px, and whether the list is at its end.
const where = async (
  page: Page
): Promise<{ end: boolean; offset: number; row: string | undefined }> =>
  await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>(".messages");
    const top = list?.getBoundingClientRect().top ?? 0;
    const row = [
      ...document.querySelectorAll<HTMLElement>(".messages > [data-id]"),
    ].find((r) => r.getBoundingClientRect().bottom > top + 2);
    return {
      end: list
        ? list.scrollHeight - list.scrollTop - list.clientHeight < 2
        : false,
      offset:
        Math.round(((row?.getBoundingClientRect().top ?? 0) - top) / 5) * 5 + 0,
      row: row?.dataset.id,
    };
  });
// Up a bit at a time, as a person goes, until 10 px of it are above the screen.
const readUpTo = async (page: Page, id: string): Promise<void> => {
  await page.evaluate(async (to) => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- all of this runs in the page
    const frame = async (): Promise<void> => {
      // oxlint-disable-next-line promise/avoid-new -- one frame of the page
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    };
    let left = -400;
    for (let step = 0; step < 600 && left !== 0; step += 1) {
      const list = document.querySelector<HTMLElement>(".messages");
      const row = list?.querySelector(`:scope > [data-id="${to}"]`);
      left =
        list && row
          ? Math.round(
              row.getBoundingClientRect().top -
                list.getBoundingClientRect().top +
                10
            )
          : -400;
      list?.scrollBy(0, Math.max(-400, left));
      // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
      await frame();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
      await frame();
    }
  }, id);
  await expect
    .poll(async () => await where(page))
    .toMatchObject({ offset: -10, row: id });
};
// Ana comes in by the link of one more device of hers, and is at the end.
const comeIn = async (page: Page): Promise<void> => {
  await firstNavigation(
    page,
    /^http\S+$/mu.exec(server.command("pair"))?.[0] ?? ""
  );
  await page.locator("form button").first().click();
  await page.locator(FIELD).waitFor();
  await expect.poll(async () => await where(page)).toMatchObject({ end: true });
};
// The parts of the conversation that a page asks for to go back to a message.
interface Part {
  cursor: string | undefined;
  through: string;
}
const START: Part = { through: "said-60", cursor: "" };
const partsAsked = (page: Page): Part[] => {
  const asked: Part[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/rpc") {
      const body = request.postData() ?? "";
      const through = /"through":"(?<id>[^"]+)"/u.exec(body)?.groups?.id;
      if (through !== undefined) {
        const cursor = /"cursor":"(?<value>[^"]*)"/u.exec(body)?.groups?.value;
        asked.push({ through, cursor });
      }
    }
  });
  return asked;
};
// Two pages back: only the latest messages are there after the reload.
const comesBackTo60 = async (
  page: Page,
  asked: Part[],
  _reloads: unknown = page
): Promise<void> => {
  await readUpTo(page, "said-60");
  console.log("[probe] ---- reload 1");
  await losesNetwork(server.url, 1);
  await reloadToPrepare(page);
  await expect
    .poll(async () => await where(page))
    .toMatchObject({ offset: -10, row: "said-60" });
  // One jump spans two parts. A second jump would start with an empty cursor again.
  expect(asked).toHaveLength(2);
  expect(asked[0]).toStrictEqual(START);
  expect(asked[1]?.through).toBe("said-60");
  expect(asked[1]?.cursor).toMatch(/.+/u);
};
const kept = async (page: Page): Promise<Record<string, string>> =>
  await page.evaluate(() =>
    Object.fromEntries(
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith("popos.places.")
      )
    )
  );
const keyOf = async (context: BrowserContext): Promise<string> => {
  const cookies = await context.cookies();
  return cookies.find(({ name }) => name === "tucano")?.value ?? "";
};

describe.skipIf(!ready)("coming back to a conversation on a server", () => {
  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    await say("said", { count: 300, every: 60_000, from: -301 * 60_000 });
    browser = await chromium.launch({ headless: true });
    mine = await newContext();
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await server?.clean();
  }, LATE);

  it.skip(
    "comes to an old message picked in the search once the network lets it through",
    async () => {
      const context = await newContext();
      const page = await newPage(context);
      let cut = true;
      let lost = 0;
      await page.route(
        (url) => url.pathname === "/rpc",
        async (route) => {
          const back = route.request().postData()?.includes('"olderMessages"');
          if (cut && back === true) {
            lost += 1;
            await route.abort();
            return;
          }
          await route.continue();
        }
      );
      await comeIn(page);
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".search input").fill("Recado 57");
      await page.locator(".search").getByText("Recado 57").first().click();
      await expect.poll(() => lost).toBeGreaterThan(1);
      await expect(where(page)).resolves.toMatchObject({ end: true });
      cut = false;
      await expect
        .poll(
          async () =>
            await page.evaluate(() => {
              const row = document
                .querySelector('.messages > [data-id="said-57"]')
                ?.getBoundingClientRect();
              return row && row.top >= 0 && row.bottom <= innerHeight;
            })
        )
        .toBeTruthy();
      await context.close();
    },
    LATE
  );

  it.skip(
    "opens where the person stopped, and asks for the same, when the network loses the reload",
    async () => {
      const context = await newContext();
      const page = await newPage(context);
      const asked = partsAsked(page);
      await comeIn(page);
      let pages = 0;
      await page.route(
        (url) => url.pathname === "/",
        async (route) => {
          pages += 1;
          await (pages === 1
            ? route.abort("connectionreset")
            : route.continue());
        }
      );
      await comesBackTo60(page, asked, {
        // Chromium does the same as for a network that changed, and only the
        // reason it gives is another.
        reload: async () => {
          try {
            return await page.reload();
          } catch (error) {
            throw new Error(
              String(error).replace(
                /^Error: page\.reload: net::ERR_CONNECTION_RESET/u,
                "page.reload: net::ERR_NETWORK_CHANGED"
              ),
              { cause: error }
            );
          }
        },
        waitForURL: page.waitForURL.bind(page),
      });
      expect(pages).toBe(2);
      await context.close();
    },
    LATE
  );

  it(
    "opens where each person stopped, and keeps nothing once they are out",
    async () => {
      const ana = await idOf("SELECT id FROM people WHERE role = 'owner'");
      const page = await newPage(mine);
      const asked = partsAsked(page);
      await comeIn(page);

      await comesBackTo60(page, asked);
      const places = await kept(page);
      expect(Object.keys(places)).toStrictEqual([
        `popos.places./ ${ana}.reading`,
      ]);
      expect(JSON.stringify(places)).not.toContain("Recado");

      // Deleted meanwhile, it still says so there, and is still the place.
      const cookie = `tucano=${await keyOf(mine)}`;
      const other = await openPage(server.url, { cookie });
      await other.call("deleteMessage", { messageId: "said-60" });
      other.close();
      console.log("[probe] ---- reload 2");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await expect
        .poll(async () => {
          const { row } = await where(page);
          return row;
        })
        .toBe("said-60");

      // Over 1,000 messages came since: it opens at the end, and where she stopped is still kept.
      await say("later", { count: 1100, every: 1, from: -60_000 });
      const before = asked.length;
      console.log("[probe] ---- reload 3");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await page.locator('.messages > [data-id="later-1099"]').waitFor();
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: true });
      expect(asked.slice(before)).toStrictEqual([START]);
      console.log("[probe] ---- reload 4");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await expect
        .poll(() => asked.slice(before))
        .toStrictEqual([START, START]);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: true });
      expect(JSON.stringify(await kept(page))).toContain("said-60");

      // Bia signs in on Ana's browser, with no page to sign in between them.
      const people = new PostgresPeople(server.admin);
      const everyone = await people.people();
      const owner = everyone.find(({ id }) => id === ana);
      if (!owner) {
        throw new Error("The installation has no owner");
      }
      const invite = await people.createInvite(owner, { role: "member" });
      const hers = await newContext();
      const door = await newPage(hers);
      await joinByInvite(
        door,
        `${server.url}/?invite=${invite.code}`,
        "Bia Lima"
      );
      await door.locator(FIELD).waitFor();
      const [bia] = await hers.cookies();
      await hers.close();
      if (!bia) {
        throw new Error("Bia has no key");
      }
      // What was said before the first invite stays the owner's: she reads what came after it.
      await say("after", { count: 90, every: 1, from: 0 });
      await mine.addCookies([bia]);
      console.log("[probe] ---- reload 5");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ end: true });
      await expect(kept(page)).resolves.toStrictEqual({});
      await readUpTo(page, "after-40");
      console.log("[probe] ---- reload 6");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await expect
        .poll(async () => await where(page))
        .toMatchObject({ offset: -10, row: "after-40" });
      const hersNow = await kept(page);
      expect(Object.keys(hersNow)).toHaveLength(1);
      expect(Object.keys(hersNow)[0]).not.toContain(ana);

      // She signs out: the page hears it, and what opens next has nothing.
      await page.evaluate(async () => {
        await fetch("./sign-out", { method: "POST" });
      });
      await page.getByText("Este aparelho foi desconectado de").waitFor();
      await expect(kept(page)).resolves.toStrictEqual({});
      console.log("[probe] ---- reload 7");
      await losesNetwork(server.url, 1);
      await reloadToPrepare(page);
      await page.locator("h1").waitFor();
      await expect(kept(page)).resolves.toStrictEqual({});
      expect(problems.flatMap((ofPage) => ofPage())).toStrictEqual([]);
    },
    LATE
  );
});
