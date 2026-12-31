// The page in the language of whoever opens it, on the built server in
// Chromium: which files of texts it downloads, what it shows from the first
// moment, and changing language with a network that loses them. Needs
// `npm run build`, Chromium (Playwright) and Docker: runs only with
// POSTGRES_PROOF=1. LANGUAGE_SHOTS=<folder> keeps pictures of the screens.
import { randomBytes } from "node:crypto";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page, Request } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { catalogs } from "../src/shared/lang";
import { PRODUCT } from "../src/shared/product";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { firstNavigation } from "./helpers/first-navigation";
import { withoutFirstSetup } from "./helpers/first-setup";
import { Gate } from "./helpers/gate";
import { pageErrors } from "./helpers/page-errors";
import { pastTheEdge } from "./helpers/past-the-edge";
import type { Measure } from "./helpers/past-the-edge";
import { pickLanguage } from "./helpers/pick-language";

const LATE = 60_000;
const SHOTS = process.env.LANGUAGE_SHOTS ?? "";
const NAME = PRODUCT.displayName;
const LOADING = {
  en: `Loading ${NAME}`,
  pt: `Carregando ${NAME}`,
  tr: `${NAME}'n yükleniyor`,
};
type Code = keyof typeof LOADING;
const TAGS = { en: "en-US", pt: "pt-BR", tr: "tr-TR" };
const TEXTS = /\/assets\/(?<code>en|pt|tr)-[\w-]+\.js$/u;
const all = catalogs();
const words = (code: Code, id: string): string =>
  all[code]?.[id] ?? all.en?.[id] ?? id;

declare global {
  interface Window {
    // All the words the page had on it, from its first moment.
    shown: string[];
    // Gone once the page loads again.
    sameLoad: boolean;
  }
}

let server: BuiltServer;
let browser: Browser;
let key = "";

const save = async (language: Code | undefined): Promise<void> => {
  await server.admin.query(
    language === undefined
      ? "UPDATE people SET prefs = prefs - 'language'"
      : `UPDATE people SET prefs = prefs || '{"language":"${language}"}'`
  );
};
const saved = async (): Promise<unknown> => {
  const { rows } = await server.admin.query<{ language: unknown }>(
    "SELECT prefs->'language' AS language FROM people WHERE role = 'owner'"
  );
  return rows[0]?.language;
};

// A new device of the owner's, with nothing kept, and the languages it asks for:
// all of them in `asked`, and in `came` those of the load it is in, but for the
// ones that the network lost.
async function device(width = 1280): Promise<{
  asked: string[];
  came: () => string[];
  errors: () => string[];
  page: Page;
}> {
  const context = await browser.newContext({
    locale: "pt-BR",
    serviceWorkers: "block",
    viewport: { height: 844, width },
  });
  await context.addCookies([
    { httpOnly: true, name: "tucano", url: server.url, value: key },
  ]);
  await context.addInitScript(() => {
    window.shown = [];
    new MutationObserver(() => {
      const text = document.querySelector("#root")?.textContent ?? "";
      if (text !== "" && text !== window.shown.at(-1)) {
        window.shown.push(text);
      }
    }).observe(document, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const asked: string[] = [];
  const inLoad = new Map<Request, string>();
  page.on("request", (request) => {
    if (request.isNavigationRequest()) {
      inLoad.clear();
    }
    const code = TEXTS.exec(new URL(request.url()).pathname)?.groups?.code;
    if (code !== undefined) {
      asked.push(code);
      inLoad.set(request, code);
    }
  });
  page.on("requestfailed", (request) => {
    inLoad.delete(request);
  });
  return {
    asked,
    came: () => [...inLoad.values()],
    errors: pageErrors(page),
    page,
  };
}

const shot = async (
  page: Page,
  name: string,
  measure?: Measure
): Promise<void> => {
  const past = await pastTheEdge(page, measure);
  expect({ name, past }).toStrictEqual({ name, past: [] });
  if (SHOTS !== "") {
    await page.screenshot({
      animations: "disabled",
      path: path.join(SHOTS, `${name}.png`),
    });
  }
};

const composer = (page: Page): Locator =>
  page.locator(".composer__field textarea");
const picker = (page: Page, name: string): Locator =>
  page
    .getByRole("radiogroup", { name: "Idioma · Language" })
    .getByRole("radio", { exact: true, name });
const opened = async (page: Page, code: Code): Promise<void> => {
  await page
    .getByRole("heading", { name: words(code, "ui.peopleRoles.yourAccess") })
    .first()
    .waitFor();
};
const lose = async (
  page: Page,
  file: RegExp
): Promise<{ stop: () => void }> => {
  let isLost = true;
  await page.route(file, async (route) => {
    await (isLost ? route.abort("internetdisconnected") : route.fallback());
  });
  return {
    stop: () => {
      isLost = false;
    },
  };
};

describe.skipIf(!builtServerReady)("the page in each one's language", () => {
  beforeAll(async () => {
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await server.start({});
    await withoutFirstSetup(server.admin);
    key = `p_${randomBytes(32).toString("base64url")}`;
    await server.admin.query(
      "INSERT INTO person_keys (hash, person_id, created_at) SELECT $1, id, $2 FROM people WHERE role = 'owner'",
      [hashSecret(key), Date.now()]
    );
    browser = await chromium.launch();
  }, 120_000);

  beforeEach(async () => {
    await save("pt");
  });

  afterAll(async () => {
    await browser.close();
    await server.clean();
  });

  it.each([
    ["en", 1280],
    ["en", 390],
    ["tr", 1280],
    ["tr", 390],
  ] as const)(
    "opens in %s at %i, with its texts alone and no other word on the way",
    async (code, width) => {
      await save(code);
      const { asked, errors, page } = await device(width);
      // The app is held, for the server's own screen to be seen. Once let go, all
      // that the page asks for comes, however late and however many times: when
      // the network loses the texts, the page asks for them again on its own.
      const comes = new Gate();
      await page.route(TEXTS, async (route) => {
        await comes.passed();
        await route.fallback();
      });
      await firstNavigation(page, server.url, { waitUntil: "commit" });
      const title = page.locator(".boot-wait__title");
      await title.waitFor();
      // Looked at with its texts asked for and held, not before the page got there.
      await expect.poll(() => asked).toContain(code);
      await expect(title.textContent()).resolves.toBe(LOADING[code]);
      await expect(page.locator("html").getAttribute("lang")).resolves.toBe(
        TAGS[code]
      );
      // It is over the page, and makes it no wider.
      await shot(page, `opening-${code}-${width}`, {
        held: true,
        parts: ".boot-wait *",
      });
      comes.open();
      await composer(page).waitFor();
      await shot(page, `chat-${code}-${width}`);
      expect(new Set(asked)).toStrictEqual(new Set([code]));
      const shown = await page.evaluate(() => window.shown);
      const others = Object.entries(LOADING)
        .filter(([other]) => other !== code)
        .map(([, loading]) => loading);
      expect(
        shown.filter(
          (text) =>
            others.some((other) => text.includes(other)) ||
            /\b(?:ui|shared)\.[a-z]\w*\./iu.test(text)
        )
      ).toStrictEqual([]);
      expect(errors()).toStrictEqual([]);
      await page.context().close();
    },
    LATE
  );

  it(
    "opens in the installation's language for whoever chose none",
    async () => {
      await save(undefined);
      const { asked, page } = await device();
      await firstNavigation(page, server.url);
      await composer(page).waitFor();
      expect(new Set(asked)).toStrictEqual(new Set(["pt"]));
      await page.context().close();
    },
    LATE
  );

  it(
    "loads the page again when the network loses the texts, and never leaves it blank",
    async () => {
      await save("en");
      const { page } = await device();
      const network = await lose(page, /\/assets\/en-[\w-]+\.js$/u);
      await firstNavigation(page, server.url, { waitUntil: "commit" });
      const again = page.waitForEvent("request", {
        predicate: (request) =>
          request.isNavigationRequest() && request.method() === "GET",
      });
      await expect(
        page.locator(".boot-wait__title").textContent()
      ).resolves.toBe(LOADING.en);
      await again;
      network.stop();
      await composer(page).waitFor();
      await expect(page.locator("html").getAttribute("lang")).resolves.toBe(
        "en-US"
      );
      await page.context().close();
    },
    LATE
  );

  it(
    "brings a language when it is picked, without loading the page again, here and on another device",
    async () => {
      const [one, two] = [await device(), await device()];
      await firstNavigation(one.page, `${server.url}/#/people`);
      await firstNavigation(two.page, `${server.url}/#/people`);
      await opened(one.page, "pt");
      await opened(two.page, "pt");
      expect(new Set([...one.asked, ...two.asked])).toStrictEqual(
        new Set(["pt"])
      );
      expect([...one.came(), ...two.came()]).toStrictEqual(["pt", "pt"]);
      await Promise.all(
        [one, two].map(async ({ page }) => {
          await page.evaluate(() => {
            window.sameLoad = true;
          });
        })
      );
      await pickLanguage(one.page, "Türkçe", async () => {
        await opened(one.page, "tr");
      });
      await opened(two.page, "tr");
      expect(one.came()).toStrictEqual(["pt", "tr"]);
      expect(two.came()).toStrictEqual(["pt", "tr"]);
      await expect(
        Promise.all(
          [one, two].map(
            async ({ page }) => await page.evaluate(() => window.sameLoad)
          )
        )
      ).resolves.toStrictEqual([true, true]);
      await expect(saved()).resolves.toBe("tr");
      expect([...one.errors(), ...two.errors()]).toStrictEqual([]);
      await one.page.context().close();
      await two.page.context().close();
    },
    LATE
  );

  it.each([1280, 390])(
    "stays in the language it has when the other doesn't come, at %i",
    async (width) => {
      const { asked, page } = await device(width);
      const english = async (): Promise<void> => {
        await opened(page, "en");
      };
      await firstNavigation(page, `${server.url}/#/people`);
      await opened(page, "pt");
      const network = await lose(page, /\/assets\/en-[\w-]+\.js$/u);
      // Lost by the test, and not cut by the machine's network: never picked
      // again for it.
      await expect(pickLanguage(page, "English", english)).rejects.toThrow(
        "it was not the network that cut it: net::ERR_INTERNET_DISCONNECTED"
      );
      expect(asked.filter((code) => code === "en")).toStrictEqual(["en"]);
      // The option can be anywhere in the window, even where the notice comes up,
      // and the notice stays for as long as the mouse is on it. It is here on
      // purpose, so that the next pick always finds it so.
      await page
        .getByText(
          words("pt", "ui.store.iCouldntBringTheLanguage").replace(
            "{language}",
            "English"
          )
        )
        .hover();
      await expect(
        picker(page, "Português").getAttribute("aria-checked")
      ).resolves.toBe("true");
      await expect(saved()).resolves.toBe("pt");
      await shot(page, `lost-${width}`);
      network.stop();
      await pickLanguage(page, "English", english);
      await expect(saved()).resolves.toBe("en");
      await page.context().close();
    },
    LATE
  );

  it(
    "stays in the language it has when the choice doesn't get to the server",
    async () => {
      const { page } = await device();
      const english = async (): Promise<void> => {
        await opened(page, "en");
      };
      await firstNavigation(page, `${server.url}/#/people`);
      await opened(page, "pt");
      // It has the texts of both from here on: only the choice can be lost.
      await pickLanguage(page, "English", english);
      await pickLanguage(page, "Português", async () => {
        await opened(page, "pt");
      });
      let sent = 0;
      await page.route("**/rpc?*", async (route) => {
        const body = route.request().postData() ?? "";
        if (!body.includes('"setMyLanguage"')) {
          await route.fallback();
          return;
        }
        sent += 1;
        await route.abort("internetdisconnected");
      });
      await expect(pickLanguage(page, "English", english)).rejects.toThrow(
        "it was not the network that cut it: net::ERR_INTERNET_DISCONNECTED"
      );
      expect(sent).toBe(1);
      await expect
        .poll(
          async () =>
            await picker(page, "Português").getAttribute("aria-checked")
        )
        .toBe("true");
      await expect(saved()).resolves.toBe("pt");
      await page.context().close();
    },
    LATE
  );
});
