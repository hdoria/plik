// What an agent may do with each connected service, on its page: the level beside the name, or under it on a phone where
// the two don't fit. How much room each one gets is the stylesheets' alone, so it needs a browser.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import type { ServiceRow } from "../src/renderer/src/agent-picks";
import { toAgent } from "../src/shared/agents";
import { LANGS, setLang } from "../src/shared/lang";
import { closeBrowser } from "./helpers/close-browser";

// What the page's modules ask of a browser as they load.
const { document, window } = parseHTML("<!doctype html><html></html>");
Object.assign(window, { tucano: {} });
Object.assign(globalThis, { document, window });
const { ServiceList } =
  await import("../src/renderer/src/components/AgentPicks");

const read = (path: string): Buffer =>
  readFileSync(new URL(`../${path}`, import.meta.url));
// The font the app writes with, in the place of the machine's own: how much room a word takes is the same everywhere.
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
  "completo",
  "postgres-agents",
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

const AGENT = toAgent(
  {
    createdAt: 1,
    handle: "lia",
    id: "lia",
    instructions: "",
    look: { color: "teal" },
    name: "Lia",
    role: "",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const service = (id: string, name: string, stopped = false): ServiceRow => ({
  id,
  key: `service:${id}`,
  may: true,
  name,
  on: "write",
  stopped,
});
const ROWS = [
  service("a", "Documents", true),
  service("b", "Shop"),
  service("c", "Spreadsheets of the Finance and Commercial teams"),
];

// The list's own width in a window that wide, with its border.
const ROOM = { 320: 246, 360: 286, 390: 316, 1280: 718 };
type Screen = keyof typeof ROOM;
const PHONES = [320, 360, 390] as const;
const SCREENS = [...PHONES, 1280] as const;

interface Box {
  bottom: number;
  left: number;
  right: number;
  top: number;
}
interface Line {
  // The words of its name that go on in the next line.
  broken: string[];
  level: Box;
  name: Box;
  // How wide the level is when nothing holds it.
  needs: number;
  row: Box;
}

const drawn = async (screen: Screen): Promise<Line[]> => {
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
    <style>${fonts}${css} * { animation: none !important }</style>
    ${renderToStaticMarkup(
      <div style={{ width: ROOM[screen] }}>
        <ServiceList
          agent={AGENT}
          edits={{ "service:c": "read" }}
          onOpen={vi.fn<() => void>()}
          rows={ROWS}
        />
      </div>
    )}</html>`);
  await view.evaluate(async () => {
    await document.fonts.ready;
  });
  const lines = await view.evaluate(() =>
    [...document.querySelectorAll(".agent-page__pick")].map((row) => {
      const name = row.querySelector(".grow")!;
      const level = row.querySelector("select")!;
      const said = name.firstChild!;
      const words = [...name.textContent.matchAll(/\S+/gu)];
      const broken = words
        .filter(({ 0: word, index }) => {
          const range = document.createRange();
          range.setStart(said, index);
          range.setEnd(said, index + word.length);
          return range.getClientRects().length > 1;
        })
        .map(([word]) => word);
      const [line, called, picked] = [row, name, level].map((el): Box => {
        const { bottom, left, right, top } = el.getBoundingClientRect();
        return { bottom, left, right, top };
      });
      level.style.cssText = "max-width: none; position: absolute; width: auto";
      const needs = level.getBoundingClientRect().width;
      level.style.cssText = "";
      return { broken, level: picked!, name: called!, needs, row: line! };
    })
  );
  await view.close();
  return lines;
};

const EACH = LANGS.flatMap((lang) =>
  SCREENS.map((screen) => [lang, screen] as const)
);

describe.skipIf(!browser)(
  "the level of each service on an agent's page",
  () => {
    it.each(EACH)("is whole, in %s at %i", async (lang, screen) => {
      setLang(lang);
      const lines = await drawn(screen);
      expect(lines).toHaveLength(ROWS.length);
      for (const { level, needs } of lines) {
        expect(level.right - level.left).toBeGreaterThanOrEqual(needs - 0.5);
        expect(level.bottom - level.top).toBeGreaterThanOrEqual(44);
      }
    });

    it.each(EACH)(
      "is in line with the others, inside the list, in %s at %i",
      async (lang, screen) => {
        setLang(lang);
        const lines = await drawn(screen);
        expect(new Set(lines.map(({ level }) => level.left)).size).toBe(1);
        expect(new Set(lines.map(({ level }) => level.right)).size).toBe(1);
        for (const { level, row } of lines) {
          expect(level.left).toBeGreaterThanOrEqual(row.left + 14);
          expect(level.right).toBeLessThanOrEqual(row.right - 14);
        }
      }
    );

    it.each(EACH)(
      "leaves the name its words whole, in %s at %i",
      async (lang, screen) => {
        setLang(lang);
        for (const { broken, level, name } of await drawn(screen)) {
          expect(broken).toStrictEqual([]);
          expect(
            name.right <= level.left || name.bottom <= level.top
          ).toBeTruthy();
        }
      }
    );

    it.each([390, 1280] as const)(
      "stays beside the name where both fit, at %i",
      async (screen) => {
        setLang("pt");
        for (const { level, name } of await drawn(screen)) {
          expect(name.right).toBeLessThanOrEqual(level.left);
        }
      }
    );
  }
);
