// The bars of choices of People and roles: the theme, the language and the notices with the app closed. On a narrow phone
// a bar with long names was wider than its card, and the last choice stood over the edge. How much room each one gets is
// the stylesheets' alone, so it needs a browser.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { L, LANGS, setLang } from "../src/shared/lang";
import { closeBrowser } from "./helpers/close-browser";

// What the page asks of a browser as it is drawn: one that can be told of things while the app is closed.
const { document, window } = parseHTML("<!doctype html><html></html>");
Object.assign(window, {
  Notification: {},
  PushManager: {},
  isSecureContext: true,
  tucano: {},
});
Object.assign(globalThis, { document, window });
vi.stubGlobal("Notification", { permission: "granted" });
vi.stubGlobal("navigator", { serviceWorker: {}, userAgent: "Chrome" });
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { setServed } = await import("../src/renderer/src/served");
setServed({
  postgres: { methods: ["setMyLanguage", "setWebPush", "webPush"] },
});

const read = (path: string): Buffer =>
  readFileSync(new URL(`../${path}`, import.meta.url));
// The font the app comes with, in the place of the machine's own: how much room a word takes is the same everywhere.
const LETTERS = {
  latin: "U+0000-00FF, U+0131",
  "latin-ext": "U+0100-0130, U+0132-02BA",
};
const fonts = Object.entries(LETTERS)
  .map(([set, range]) => {
    const file = read(
      `node_modules/@fontsource-variable/inter/files/inter-${set}-opsz-normal.woff2`
    );
    return `@font-face { font-family: "Inter Variable"; font-weight: 100 900; unicode-range: ${range};
      src: url(data:font/woff2;base64,${file.toString("base64")}) }`;
  })
  .join("\n");
const css = [
  "styles",
  "skins",
  "desktop",
  "rail",
  "docs",
  "leve",
  "completo",
  "people-roles",
]
  .map((name) => read(`src/renderer/src/${name}.css`).toString("utf-8"))
  .join("\n");

// Playwright's own Chromium, or the Chrome that a CI runner has. With neither, there is nothing to measure.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });

afterEach(() => {
  setLang("en");
});

afterAll(async () => {
  await closeBrowser(browser);
});

const PHONES = [320, 360, 390] as const;
const SCREENS = [...PHONES, 700, 1280] as const;

interface Choice {
  height: number;
  left: number;
  lines: number;
  name: string;
  right: number;
  // Some of its name is past its own edge.
  spills: boolean;
}
interface Bar {
  choices: Choice[];
  chosen: string;
  height: number;
  label: string;
  // The place the card has for the bar, from one side to the other.
  left: number;
  right: number;
  // How large the bar and a choice of it are when nothing holds them.
  free: { bar: number; choice: number; width: number };
  width: number;
}

// Every bar of the page, once with each of its choices as the chosen one: its name is bolder, and so wider.
const drawn = async (screen: number): Promise<Bar[]> => {
  const phone = screen < 700;
  const view = await browser?.newPage({
    hasTouch: phone,
    isMobile: phone,
    viewport: { height: 800, width: screen },
  });
  if (!view) {
    throw new Error("no browser");
  }
  await view.setContent(`<!doctype html><html data-skin="desktop" style='--font: "Inter Variable"'>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${fonts}${css} * { animation: none !important; transition: none !important }</style>
    ${renderToStaticMarkup(
      <div className="app">
        <main className="main">
          <PeopleRolesPage />
        </main>
      </div>
    )}</html>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
  const bars = await view.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".segmented")].flatMap((bar) =>
      [...bar.children].map((chosen): Bar => {
        for (const choice of bar.children) {
          choice.classList.toggle("is-active", choice === chosen);
        }
        const place = bar.parentElement!.getBoundingClientRect();
        const { height, width } = bar.getBoundingClientRect();
        const choices = [...bar.children].map((choice): Choice => {
          const box = choice.getBoundingClientRect();
          const name = document.createRange();
          name.selectNodeContents(choice);
          return {
            height: box.height,
            left: box.left,
            lines: name.getClientRects().length,
            name: choice.textContent,
            right: box.right,
            spills: choice.scrollWidth > choice.clientWidth,
          };
        });
        bar.style.cssText = "position: absolute; width: max-content";
        const free = {
          bar: bar.getBoundingClientRect().height,
          choice: chosen.getBoundingClientRect().height,
          width: bar.getBoundingClientRect().width,
        };
        bar.style.cssText = "";
        return {
          choices,
          chosen: chosen.textContent,
          free,
          height,
          label: bar.getAttribute("aria-label") ?? "",
          left: place.left,
          right: place.right,
          width,
        };
      })
    )
  );
  await view.close();
  return bars;
};

const EACH = LANGS.flatMap((lang) =>
  SCREENS.map((screen) => [lang, screen] as const)
);

describe.skipIf(!browser)("the choices of People and roles", () => {
  it.each(EACH)(
    "are whole inside their card, in %s at %i",
    async (lang, screen) => {
      setLang(lang);
      const bars = await drawn(screen);
      expect(new Set(bars.map(({ label }) => label))).toStrictEqual(
        new Set([
          L("ui.pages.theme"),
          "Idioma · Language",
          L("ui.pushCard.title"),
        ])
      );
      expect(bars).toHaveLength(9);
      for (const { choices, free, left, right } of bars) {
        for (const choice of choices) {
          expect(choice.left).toBeGreaterThanOrEqual(left);
          expect(choice.right).toBeLessThanOrEqual(right);
          expect(choice.spills).toBeFalsy();
          // As easy to touch as one in a bar with all the room.
          expect(choice.height).toBeGreaterThanOrEqual(free.choice - 0.1);
        }
      }
    }
  );

  it.each(EACH)(
    "stay on one line where they fit, in %s at %i",
    async (lang, screen) => {
      setLang(lang);
      const bars = await drawn(screen);
      const fit = bars.filter(
        ({ free, left, right }) => free.width <= right - left
      );
      expect(fit.length).toBeGreaterThanOrEqual(screen < 700 ? 1 : 9);
      for (const { choices, free, height, width } of fit) {
        expect(width).toBeCloseTo(free.width, 1);
        expect(height).toBeCloseTo(free.bar, 1);
        expect(choices.map(({ lines }) => lines)).toStrictEqual([1, 1, 1]);
      }
    }
  );

  it("break only the longest name where they don't fit", async () => {
    setLang("tr");
    const mine = L("ui.pushCard.mine");
    const bars = await drawn(320);
    const notices = bars.find(({ chosen }) => chosen === mine);
    expect(
      notices?.choices.map(({ lines, name }) => [name, lines])
    ).toStrictEqual([
      [L("ui.pushCard.all"), 1],
      [mine, 2],
      [L("ui.pushCard.off"), 1],
    ]);
  });
});
