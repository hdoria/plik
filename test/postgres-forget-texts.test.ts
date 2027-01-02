// A browser nobody is signed in on keeps nothing its app left in the tab unsent,
// nor the address someone asked to sign in with, nor where they stopped reading,
// nor the messages they wrote and had not sent
// (src/server/forget-texts.ts). Only a real one says whether the page's own
// protection lets that script run, and no other. No database: it has this name
// to run where Chromium is installed (.github/workflows/postgres-proof.yml).
// With the app itself, on the built server, it is in
// test/postgres-web-agents-ui.test.ts.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { Pool } from "pg";
import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { emailSecrets } from "../src/core/postgres/email-secrets";
import { EmailSignIn } from "../src/core/postgres/email-sign-in";
import { PostgresPeople } from "../src/core/postgres/people";
import { DEFAULT_PAGE_BRAND } from "../src/server/brand";
import { forgettingPage } from "../src/server/forget-texts";
import { htmlPage, usedPage } from "../src/server/pair-http";
import { noAccessPage, PAGE_CSP } from "../src/server/people";
import { signInDoorPage, signInPost } from "../src/server/sign-in-http";
import { TAB_TEXTS } from "../src/shared/tab-texts";
import { firstNavigation } from "./helpers/first-navigation";
import { pageErrors } from "./helpers/page-errors";

const TEXTS = Object.values(TAB_TEXTS);
const WRITTEN = Object.fromEntries(TEXTS.map((key) => [key, `Ana's ${key}`]));
const CALL = "tucano.inCall";
// What it keeps for every tab: the addresses asked for, and what stays.
const ASKED = {
  "popos.myEmail.ana.asked": "0 ana@example.com",
  "popos.myEmail.bia.asked": "25 bia@example.com",
};
const PLACES = {
  "popos.places./ ana.reading": '{"chat/c":{"id":"m","offset":-10}}',
  "popos.places./os/ bia.reading": '{"chat/c":{"id":"n","offset":0}}',
};
const DRAFTS = {
  'popos.drafts.["/","ana","c"].draft': '{"at":1,"text":"Ana\'s words"}',
  'popos.drafts.["/os/","bia","c","root"].draft': '{"at":1,"text":"Bia\'s"}',
};
const STAYS = {
  "popos.drafts.shown": "yes",
  "popos.myEmail.ana": "10",
  "popos.myEmail.ana.signedIn": "5",
  "popos.places.shown": "yes",
  "someone.asked": "yes",
  "someone.reading": "yes",
  theme: "dark",
};

const pool = new Pool();
const emails = new EmailSignIn(pool, {
  kick: () => {
    // Nothing is sent here.
  },
  people: new PostgresPeople(pool),
  secrets: emailSecrets(Buffer.alloc(32), "installation"),
});
vi.spyOn(emails, "flow").mockResolvedValue(undefined);

// What the app's page does here: it writes as it goes (App.tsx), after the next
// page was asked for.
const APP = `<!doctype html><title>App</title><script>
Object.assign(localStorage, ${JSON.stringify(STAYS)});
onpagehide = () => {
  Object.assign(localStorage, ${JSON.stringify({ ...ASKED, ...DRAFTS, ...PLACES })});
  sessionStorage.setItem("${CALL}", "c1");
  for (const [key, text] of Object.entries(${JSON.stringify(WRITTEN)})) sessionStorage.setItem(key, text);
};
</script>`;
// Someone else's script, however it gets in.
const PLANTED = `<!doctype html><title>Door</title><img src="x" onerror="document.title='Broken in'"><script>document.title = "Broken in"</script>`;

// Whoever is signed in on the browser that asks, and the ways in on offer.
let here: object | undefined;
let ways = { company: false, email: true, removed: false };

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://site");
  const visit = {
    door: {
      base: "/",
      brand: DEFAULT_PAGE_BRAND,
      company: ways.company,
      emails: ways.email ? emails : undefined,
      langOf: () => "en" as const,
      me: async () => await Promise.resolve(here),
    },
    ip: "203.0.113.7",
    req,
    res,
  };
  if (req.method === "POST") {
    void signInPost(visit);
  } else if (pathname === "/removed") {
    forgettingPage(res, noAccessPage(DEFAULT_PAGE_BRAND), 401);
  } else if (pathname === "/planted") {
    forgettingPage(res, PLANTED, 401);
  } else if (pathname === "/used") {
    htmlPage(res, usedPage(DEFAULT_PAGE_BRAND), 410);
  } else if (here === undefined || pathname === "/door") {
    void signInDoorPage(visit, null, ways.removed);
  } else {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(APP);
  }
});
let origin = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const at = server.address();
  origin =
    at === null || typeof at === "string" ? "" : `http://127.0.0.1:${at.port}`;
});

beforeEach(() => {
  here = undefined;
  ways = { company: false, email: true, removed: false };
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

const scriptsOf = (html: string): string[] =>
  html.match(/(?<=<script[^>]*>).*?(?=<\/script>)/gsu) ?? [];
const kept = async (page: Page): Promise<Record<string, string>> =>
  await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage)));
const shared = async (page: Page): Promise<Record<string, string>> =>
  await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));

describe("the script of a page nobody is signed in on", () => {
  it.each(["/", "/removed"])("is let in by its hash alone: %s", async (at) => {
    const answer = await fetch(origin + at);
    const scripts = scriptsOf(await answer.text());
    expect(scripts).toHaveLength(1);
    const hash = createHash("sha256")
      .update(scripts[0] ?? "")
      .digest("base64");
    expect(answer.headers.get("content-security-policy")).toBe(
      `${PAGE_CSP}; script-src 'sha256-${hash}'`
    );
  });

  it("is on no other page: a form refused, a used link, or who is still in", async () => {
    const refused = await fetch(`${origin}/sign-in`, {
      body: new URLSearchParams({ do: "email", email: "no address" }),
      headers: { origin },
      method: "POST",
    });
    const used = await fetch(`${origin}/used`);
    here = { name: "Ana" };
    const stillIn = await fetch(`${origin}/door`);
    const answers = [refused, used, stillIn];
    expect(answers.map(({ status }) => status)).toStrictEqual([400, 410, 401]);
    for (const answer of answers) {
      expect(answer.headers.get("content-security-policy")).toBe(PAGE_CSP);
    }
    const pages = await Promise.all(
      answers.map(async (answer) => await answer.text())
    );
    expect(pages.flatMap(scriptsOf)).toStrictEqual([]);
  });
});

// A new text kept in the tab has to be on the list the page empties.
describe("the list", () => {
  it("has every text the app keeps in its tab", () => {
    const app = path.join(import.meta.dirname, "../src/renderer/src");
    const code = readdirSync(app, { encoding: "utf-8", recursive: true })
      // Which call the tab is in has no words in it.
      .filter((file) => /\.tsx?$/u.test(file) && file !== "call-room.ts")
      .map((file) => readFileSync(path.join(app, file), "utf-8"))
      .filter((text) => text.includes("sessionStorage.setItem("));
    // One name for each place that keeps something: another in the same file is
    // seen too.
    const places = code.flatMap(
      (text) => text.match(/sessionStorage\.setItem\(/gu) ?? []
    );
    const names = code.flatMap(
      (text) => text.match(/(?<=TAB_TEXTS\.)\w+/gu) ?? []
    );
    expect(places).toHaveLength(names.length);
    expect(names.toSorted()).toStrictEqual(Object.keys(TAB_TEXTS).toSorted());
  });
});

// Opening a browser can take longer than vitest's 5 s.
const LATE = { timeout: 30_000 };

describe.skipIf(!existsSync(chromium.executablePath()))(
  "in a browser",
  LATE,
  () => {
    let browser: Browser;
    const wrong: (() => string[])[] = [];

    beforeAll(async () => {
      browser = await chromium.launch({ headless: true });
    }, 60_000);
    beforeEach(() => {
      wrong.length = 0;
    });

    afterAll(async () => {
      await browser.close();
    });

    async function opened(options?: BrowserContextOptions): Promise<Page> {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      wrong.push(pageErrors(page));
      return page;
    }

    // The device was signed out while the app was open, and it didn't hear.
    async function reloadedSignedOut(at = "/"): Promise<Page> {
      here = { name: "Ana" };
      const page = await opened();
      await firstNavigation(page, origin);
      here = undefined;
      await (at === "/" ? page.reload() : page.goto(origin + at));
      return page;
    }

    it.each([
      { company: false, email: true, removed: false },
      { company: true, email: false, removed: false },
      { company: false, email: false, removed: false },
      { company: false, email: true, removed: true },
    ])("leaves no text or address after a reload: %o", async (offered) => {
      ways = offered;
      const page = await reloadedSignedOut();
      await page.locator("h1").waitFor();
      await expect(page.locator("#email").count()).resolves.toBe(
        offered.email ? 1 : 0
      );
      await expect(kept(page)).resolves.toStrictEqual({ [CALL]: "c1" });
      await expect(shared(page)).resolves.toStrictEqual(STAYS);
      expect(wrong.flatMap((ofPage) => ofPage())).toStrictEqual([]);
      await page.context().close();
    });

    it("leaves the words of a search out of the address, and any other screen in it", async () => {
      const page = await opened();
      const after = async (hash: string): Promise<string> => {
        here = { name: "Ana" };
        await page.goto("about:blank");
        await firstNavigation(page, `${origin}/${hash}`);
        here = undefined;
        await page.reload();
        await page.locator("#email").waitFor();
        return page.url();
      };
      await expect(
        after("#/search?q=salary&author=person%3Abia")
      ).resolves.toBe(`${origin}/`);
      await expect(after("#/c/general")).resolves.toBe(`${origin}/#/c/general`);
      await page.context().close();
    });

    it("leaves none on the page of who was removed either", async () => {
      const page = await reloadedSignedOut("/removed");
      await page.getByText("This device has been signed out").waitFor();
      await expect(kept(page)).resolves.toStrictEqual({ [CALL]: "c1" });
      await expect(shared(page)).resolves.toStrictEqual(STAYS);
      await page.context().close();
    });

    it.each(["/", "/door"])(
      "keeps them all for who is still signed in, at %s",
      async (at) => {
        here = { name: "Ana" };
        const page = await opened();
        await firstNavigation(page, origin);
        await page.goto(origin + at);
        await expect(kept(page)).resolves.toStrictEqual({
          ...WRITTEN,
          [CALL]: "c1",
        });
        await expect(shared(page)).resolves.toStrictEqual({
          ...ASKED,
          ...DRAFTS,
          ...PLACES,
          ...STAYS,
        });
        await page.context().close();
      }
    );

    it("runs no other script on that page", async () => {
      const page = await reloadedSignedOut("/planted");
      await expect(kept(page)).resolves.toStrictEqual({ [CALL]: "c1" });
      await expect(page.title()).resolves.toBe("Door");
      await page.context().close();
    });

    it("opens as before where nothing is kept, or no script runs", async () => {
      const closed = await opened();
      await closed.addInitScript(() => {
        for (const name of ["sessionStorage", "localStorage"]) {
          Object.defineProperty(window, name, {
            get: () => {
              throw new DOMException("Access is denied", "SecurityError");
            },
          });
        }
      });
      await firstNavigation(closed, origin);
      const still = await opened({ javaScriptEnabled: false });
      await firstNavigation(still, origin);
      for (const page of [closed, still]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await page.locator("#email").fill("ana@example.com");
      }
      expect(wrong.flatMap((ofPage) => ofPage())).toStrictEqual([]);
      await closed.context().close();
      await still.context().close();
    });
  }
);
