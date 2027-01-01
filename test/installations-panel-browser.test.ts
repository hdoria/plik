// The panel (docs/installations-panel.md) in a real browser, with its own
// content policy on: a link opens it, a server's text stays text, and every
// page fits a phone and a desktop, light and dark. Playwright's Chromium when
// this machine has it, otherwise the Chrome installed; with neither, skipped.
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import type { Logged } from "../src/server/panel/door";
import { obey, startPanel } from "../src/server/panel/start";
import type { Running } from "../src/server/panel/start";
import type { Summary } from "../src/server/panel/summary";
import {
  DOWN,
  measuredNothing,
  telling,
  wellOne,
} from "./helpers/panel-servers";

const MINUTE = 60_000;
const START = Date.UTC(2027, 0, 1, 12);
// Where to leave a photo of each page, for whoever wants to look at them.
const PHOTOS = process.env.PANEL_PHOTOS ?? "";

const launch = async (): Promise<Browser | undefined> => {
  try {
    return await chromium.launch(
      existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }
    );
  } catch {
    return undefined;
  }
};
const browser = await launch();

let base = "";
let now = START;
let panel: Running;
let origin = "";
let logged: Logged[] = [];

// The address people open has the port, so it is chosen before the panel opens.
const freePort = async (): Promise<number> => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const at = server.address();
  server.close();
  await once(server, "close");
  return typeof at === "object" ? (at?.port ?? 0) : 0;
};

beforeEach(async () => {
  base = mkdtempSync(path.join(tmpdir(), "panel-browser-"));
  now = START;
  logged = [];
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  panel = await startPanel(
    {
      folder: path.join(base, "data"),
      host: "127.0.0.1",
      origin,
      port,
      timeZone: "UTC",
    },
    (line) => {
      logged.push(line);
    },
    () => now
  );
});

afterEach(async () => {
  await panel.close();
  rmSync(base, { force: true, recursive: true });
});

afterAll(async () => {
  await browser?.close();
});

const command = (...args: string[]): string =>
  obey(args, { folder: path.join(base, "data"), origin }, now) ?? "";
const keyOf = (name: string): string =>
  /^PLIK_PANEL_KEY=(?<key>.+)$/mu.exec(command("server", "add", name))?.groups
    ?.key ?? "";
const linkOf = (name: string): string =>
  /http\S+/u.exec(command("person", "link", name))?.[0] ?? "";
const tell = async (key: string, summary: Summary): Promise<number> =>
  await new Promise((resolve, reject) => {
    const sent = request(
      `${origin}/report`,
      {
        agent: false,
        headers: { authorization: `Bearer ${key}` },
        method: "POST",
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }
    );
    sent.on("error", reject);
    sent.end(JSON.stringify(summary));
  });
// Who was let in, with what the browser complained of.
const came = async (
  o: { language?: string } = {}
): Promise<{ page: Page; said: string[] }> => {
  if (!browser) {
    throw new Error("No browser");
  }
  const context = await browser.newContext({ locale: o.language ?? "en-US" });
  onTestFinished(async () => {
    await context.close();
  });
  const page = await context.newPage();
  const said: string[] = [];
  page.on("console", (message) => said.push(message.text()));
  page.on("pageerror", (error) => said.push(String(error)));
  await page.goto(linkOf("Ana Souza"));
  return { page, said };
};
const enter = async (page: Page): Promise<void> => {
  await page.getByRole("button").click();
  await page.waitForURL(`${origin}/`);
};
// Every state at once, with a day of history.
const everyState = async (): Promise<void> => {
  const north = keyOf("north-host");
  const oak = keyOf("oak-host");
  const south = keyOf("south-host");
  const west = keyOf("west-host");
  command("server", "add", "east-host");
  const wells = (...slugs: string[]): Summary =>
    telling(
      now,
      slugs.map((slug) => wellOne(slug, now))
    );
  now = START - 3 * 60 * MINUTE;
  await tell(north, wells("acme", "globex", "old-bakery"));
  for (const ago of [47, 20, 0]) {
    now = START - ago * MINUTE;
    const summary = telling(
      now,
      [
        wellOne("acme", now),
        wellOne("globex", now, {
          ...DOWN,
          url: "https://chat.a-company-with-quite-a-long-name.example",
        }),
        wellOne("initech", now, {
          backupAt: null,
          problems: [
            {
              kind: "backup-unchecked",
              text: "backup: it is not set up. docs/backup.md says how",
            },
          ],
          unchecked: ["backup"],
        }),
      ],
      {
        disk: { freeBytes: 3_100_000_000, totalBytes: 80_000_000_000 },
        problems: [{ kind: "disk", text: "disk: 3.1 GB free of 80.0 GB (3%)" }],
      }
    );
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other, as time goes
    await tell(north, summary);
    if (ago === 47) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above
      await tell(south, wells("umbrella"));
    }
  }
  await tell(oak, wells("hooli", "stark-labs"));
  await tell(west, measuredNothing(now, ["wayne"]));
};

const numbers = (color: string): number[] =>
  (color.match(/[\d.]+/gu) ?? []).map(Number);
const light = (rgb: number[]): number => {
  const [red = 0, green = 0, blue = 0] = rgb.map((one) => {
    const part = one / 255;
    return part <= 0.04 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
// How far a text is from what is behind it, which may be seen through.
const contrast = (color: string, behind: string[]): number => {
  let under = [255, 255, 255];
  for (const one of behind.toReversed()) {
    const [red = 0, green = 0, blue = 0, alpha = 1] = numbers(one);
    const over = [red, green, blue];
    under = under.map((part, i) => (over[i] ?? 0) * alpha + part * (1 - alpha));
  }
  const [less = 0, more = 0] = [light(numbers(color)), light(under)].toSorted(
    (one, other) => one - other
  );
  return (more + 0.05) / (less + 0.05);
};
// The texts that are hard to read, by the measure of WCAG's AA.
const faint = async (page: Page): Promise<string[]> => {
  const texts = await page.evaluate(() =>
    [...document.querySelectorAll("body, body *:not(script)")]
      .filter((one) =>
        [...one.childNodes].some(
          (node) =>
            node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== ""
        )
      )
      .map((one) => {
        const behind: string[] = [];
        for (let at: Element | null = one; at; at = at.parentElement) {
          behind.push(getComputedStyle(at).backgroundColor);
        }
        return {
          behind,
          color: getComputedStyle(one).color,
          text: one.textContent,
        };
      })
  );
  return texts
    .filter(({ behind, color }) => contrast(color, behind) < 4.5)
    .map(({ text }) => text.trim());
};

describe.skipIf(!browser)("the panel in a browser", () => {
  it("opens by its link, which leaves no code in the address", async () => {
    await tell(keyOf("north-host"), telling(now, [wellOne("acme", now)]));
    const { page, said } = await came();
    expect(page.url()).toBe(`${origin}/enter`);
    await enter(page);
    await expect(
      page.getByRole("heading", { level: 2 }).textContent()
    ).resolves.toBe("north-host");
    // Its own style is let in, and nothing else was tried.
    await expect(
      page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    ).resolves.toBe("rgb(248, 248, 250)");
    await page.getByRole("link", { name: "History of north-host" }).click();
    await page.getByRole("link", { name: "All servers" }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Code").waitFor();
    // The browser says that the last page was a 401, which is the way in.
    expect(said.filter((line) => !line.includes("401"))).toStrictEqual([]);
    expect(logged.map(({ what }) => what)).toStrictEqual([
      "no email is set, so nobody is told when a server goes quiet",
      "came in",
    ]);
  });

  it("shows what a server says as text, whatever it is", async () => {
    const mark = '<img src="x" onerror="document.title=1"><b id="in">x</b>';
    await tell(
      keyOf("north-host"),
      telling(now, [
        wellOne(mark, now, {
          problems: [{ kind: `new-kind:${mark}`, text: mark }],
          server: mark,
          url: `data:text/html,${mark}`,
          version: mark,
        }),
      ])
    );
    const { page, said } = await came();
    await enter(page);
    await expect(page.getByText(mark).count()).resolves.toBeGreaterThan(3);
    await expect(page.locator("#in, main img").count()).resolves.toBe(0);
    await expect(page.locator("a[target]").count()).resolves.toBe(0);
    await expect(page.title()).resolves.toBe("(1) Installations · Plik");
    expect(said).toStrictEqual([]);
  });

  it("fits a phone and a desktop, light and dark, and every text can be read", async () => {
    const { page } = await came({ language: "pt-BR" });
    const look = async (name: string): Promise<void> => {
      for (const [width, height] of [
        [1280, 800],
        [390, 844],
      ] as const) {
        for (const colorScheme of ["light", "dark"] as const) {
          // oxlint-disable eslint/no-await-in-loop -- it is one page, one look at a time
          await page.setViewportSize({ height, width });
          await page.emulateMedia({ colorScheme });
          const wide = await page.evaluate(
            () => document.documentElement.scrollWidth
          );
          const where = `${name}-${width}-${colorScheme}`;
          expect([where, wide]).toStrictEqual([where, width]);
          expect([where, await faint(page)]).toStrictEqual([where, []]);
          if (PHOTOS !== "") {
            await page.screenshot({
              fullPage: true,
              path: path.join(PHOTOS, `${where}.png`),
            });
          }
          // oxlint-enable eslint/no-await-in-loop
        }
      }
    };
    await look("door");
    await enter(page);
    await look("empty");
    await tell(keyOf("birch-host"), telling(now, [wellOne("acme", now)]));
    await page.reload();
    await look("well");
    command("server", "remove", "birch-host");
    await everyState();
    await page.reload();
    await look("states");
    await page.getByRole("link", { name: "Histórico de north-host" }).click();
    await look("history");
    command("person", "remove", "Ana Souza");
    await page.goto(linkOf("Ana Souza"));
    command("person", "link", "Ana Souza");
    await page.getByRole("button").click();
    await page.getByRole("alert").waitFor();
    await look("refused");
  }, 120_000);
});
