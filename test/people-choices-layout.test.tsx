// The bars of choices of People and roles: the theme, the language, the notices with the app closed, and the two sides of a
// team's window. On a narrow phone a bar with long names was wider than its card, and the last choice stood over the edge.
// How much room each one gets is the stylesheets' alone, so it needs a browser.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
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
// The page is drawn once, as it is before anyone has entered: the bars don't wait for the server.
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T => select(real.getState()),
  };
});
const { Modal } = await import("../src/renderer/src/components/Modal");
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

const SCREENS = [320, 360, 390, 700, 1280] as const;

const nothing = (): void => undefined;
const title = (name: string, n: number): string =>
  L("ui.teams.titleCount", { n, title: name });
// Where the bars are, and how many each has. The window of a team only opens with a server, so its bar is written here.
const PLACES: Record<string, { bars: number; draw: () => ReactNode }> = {
  "a team's window": {
    bars: 1,
    draw: () => (
      <Modal className="team-dialog" onClose={nothing} title="Vendas">
        <div className="segmented teams__tabs">
          <button type="button">{title(L("ui.peopleRoles.people"), 12)}</button>
          <button type="button">{title(L("ui.teams.gives"), 25)}</button>
        </div>
      </Modal>
    ),
  },
  "the page": { bars: 3, draw: () => <PeopleRolesPage /> },
};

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
  // The place the card has for the bar, from one side to the other.
  left: number;
  right: number;
  // How large the bar and a choice of it are when nothing holds them.
  free: { bar: number; choice: number; width: number };
  width: number;
}

// Every bar of the page, once with each of its choices as the chosen one: its name is bolder, and so wider.
const drawn = async (where: string, screen: number): Promise<Bar[]> => {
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
        <aside className="sidebar" />
        <main className="main">{PLACES[where]?.draw()}</main>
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
        const card = bar.parentElement!;
        const { paddingLeft, paddingRight } = getComputedStyle(card);
        const edge = card.getBoundingClientRect();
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
          left:
            edge.left + card.clientLeft + Number(paddingLeft.replace("px", "")),
          right:
            edge.right -
            card.clientLeft -
            Number(paddingRight.replace("px", "")),
          width,
        };
      })
    )
  );
  await view.close();
  return bars;
};

const fits = ({ free, left, right }: Bar): boolean =>
  free.width <= right - left;
const EACH = Object.keys(PLACES).flatMap((where) =>
  LANGS.flatMap((lang) =>
    SCREENS.map((screen) => [where, lang, screen] as const)
  )
);

describe.skipIf(!browser)("the choices of People and roles", () => {
  it.each(EACH)(
    "are whole inside their card, on %s in %s at %i",
    async (where, lang, screen) => {
      setLang(lang);
      const bars = await drawn(where, screen);
      expect(new Set(bars.map(({ choices }) => choices[0]?.name)).size).toBe(
        PLACES[where]?.bars
      );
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
    "take a second line only where they don't fit, and in one name, on %s in %s at %i",
    async (where, lang, screen) => {
      setLang(lang);
      const bars = await drawn(where, screen);
      for (const { choices, free, height, width } of bars.filter(fits)) {
        expect(width).toBeCloseTo(free.width, 1);
        expect(height).toBeCloseTo(free.bar, 1);
        expect(choices.every(({ lines }) => lines === 1)).toBeTruthy();
      }
      for (const { choices } of bars.filter((bar) => !fits(bar))) {
        const taller = choices.filter(({ lines }) => lines > 1);
        expect(taller.map(({ lines }) => lines)).toStrictEqual([2]);
      }
      // From 360 on, every bar has the room it needs.
      expect(screen < 360 || bars.every(fits)).toBeTruthy();
    }
  );

  // What the two above have to say of a bar that doesn't fit, they say of these.
  it.each([
    ["the page", "tr"],
    ["a team's window", "pt"],
  ] as const)("don't fit at 320 on %s in %s", async (where, lang) => {
    setLang(lang);
    const bars = await drawn(where, 320);
    expect(bars.every(fits)).toBeFalsy();
  });
});
