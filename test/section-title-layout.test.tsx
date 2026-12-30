// The title of a section, and the "?" that explains it, need a browser: where they go is the stylesheets' alone. On a
// phone, an agent whose name is one long word took "What … does" past the edge of the page, and the "?" with it, where
// no finger reaches.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_LIMITS } from "../src/shared/agents";
import { L, LANGS, setLang } from "../src/shared/lang";
import { closeBrowser } from "./helpers/close-browser";

// What the app's pages look for as they are read.
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  window: dom.window,
});
const { Section } = await import("../src/renderer/src/components/Pages");

const css = [
  "styles",
  "skins",
  "desktop",
  "rail",
  "leve",
  "completo",
  "postgres-agents",
]
  .map((name) =>
    readFileSync(
      new URL(`../src/renderer/src/${name}.css`, import.meta.url),
      "utf-8"
    )
  )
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

const SHORT = "Lia";
const SPACED = "Customer support in the second half year";
const ONE_WORD = "Customersupportinthesecondhalfoftheyears";
const whatDoes = (name: string): string =>
  L("ui.pages.whatNameDoes", { hasName: true, name });

interface Shown {
  aside?: ReactNode;
  title: string;
}

// The sections, one below the other, in what an agent's page has around them. Every letter is as wide as the next, with
// room between them, so that the longest word is longer than a phone's line in the fonts of any machine.
const open = async (
  screen: number,
  sections: readonly Shown[]
): Promise<View> => {
  const view = await browser?.newPage({
    viewport: { height: 700, width: screen },
  });
  if (!view) {
    throw new Error("no browser");
  }
  await view.setContent(`<!doctype html><html data-skin="plik"><style>${css}
    * { font-family: monospace !important; letter-spacing: 1px !important; animation: none !important }</style>
    ${renderToStaticMarkup(
      <div className="page-body">
        <div className="agent-page">
          <fieldset className="member-lock">
            <div className="agent-sections">
              {sections.map(({ aside, title }) => (
                <Section
                  aside={aside}
                  help={L("ui.postgresAgents.instructionsHint")}
                  key={title}
                  title={title}
                >
                  <div className="lrow">{SHORT}</div>
                  <div className="lrow">{SHORT}</div>
                </Section>
              ))}
            </div>
          </fieldset>
        </div>
      </div>
    )}</html>`);
  return view;
};

interface Placed {
  // The words of the title that take more than a line.
  broken: string[];
  // What is wrong with it, in words.
  faults: string[];
  lines: number;
}

// The title of each section and its "?", as they are before anyone presses it.
const titles = async (view: View): Promise<Placed[]> =>
  await view.locator(".lgroup").evaluateAll((sections) =>
    sections.map((section) => {
      const words = section.querySelector("h2")?.firstChild;
      const ask = section.querySelector("summary");
      if (!words || !ask) {
        throw new Error("no title");
      }
      const page = section.getBoundingClientRect();
      const boxesOf = (from: number, to: number): DOMRect[] => {
        const range = document.createRange();
        range.setStart(words, from);
        range.setEnd(words, to);
        return [...range.getClientRects()];
      };
      // How many lines these letters of the title take.
      const linesOf = (from: number, to: number): number =>
        new Set(boxesOf(from, to).map(({ top }) => Math.round(top))).size;
      const text = words.textContent ?? "";
      const all = boxesOf(0, text.length);
      const mark = ask.getBoundingClientRect();
      const faults: string[] = [];
      if (all.some((b) => b.left < page.left || b.right > page.right + 0.5)) {
        faults.push("the title is past the edge");
      }
      if (mark.right > page.right + 0.5) {
        faults.push('the "?" is past the edge');
      }
      if (mark.width !== 16 || mark.height !== 16) {
        faults.push('the "?" is squeezed');
      }
      if (all.some((b) => b.right > mark.left)) {
        faults.push('the title is under the "?"');
      }
      const broken = [...text.matchAll(/\S+/gu)]
        .filter(({ 0: word, index }) => linesOf(index, index + word.length) > 1)
        .map(([word]) => word);
      return { broken, faults, lines: linesOf(0, text.length) };
    })
  );

interface Bubble {
  // Where it opens, from the "?".
  at: [number, number];
  faults: string[];
}

// What each "?" says once it is pressed, one at a time. Playwright presses it as a finger does: only where it shows,
// with nothing over it.
const bubbles = async (view: View): Promise<Bubble[]> => {
  const found: Bubble[] = [];
  for (const section of await view.locator(".lgroup").all()) {
    const ask = section.locator("summary");
    // oxlint-disable no-await-in-loop -- one is open at a time
    await ask.click();
    found.push(
      await section.evaluate((all) => {
        const bubble = all.querySelector(".help-tip__pop");
        const mark = all.querySelector("summary")?.getBoundingClientRect();
        const title = all.querySelector("h2")?.getBoundingClientRect();
        if (!bubble || !mark || !title) {
          throw new Error("no bubble");
        }
        const is = bubble.getBoundingClientRect();
        const faults: string[] = [];
        if (is.left < 0 || is.right > document.documentElement.clientWidth) {
          faults.push("past the edge of the screen");
        }
        if (is.width < 200) {
          faults.push("squeezed");
        }
        if (
          is.left < title.right &&
          is.top < title.bottom &&
          is.bottom > title.top
        ) {
          faults.push("over the title");
        }
        // Nothing of the page is over it: seen from inside each corner.
        for (const x of [is.left + 12, is.right - 12]) {
          for (const y of [is.top + 8, is.bottom - 8]) {
            if (!bubble.contains(document.elementFromPoint(x, y))) {
              faults.push("something covers it");
            }
          }
        }
        return { at: [is.left - mark.left, is.top - mark.top], faults };
      })
    );
    await ask.click();
    // oxlint-enable no-await-in-loop
  }
  return found;
};

describe.skipIf(!browser)("the title of a section with an agent's name", () => {
  const NAMES = [SHORT, SPACED, ONE_WORD];
  const PHONES = [390, 320];

  it("is measured with the longest name there may be", () => {
    expect(ONE_WORD).toHaveLength(AGENT_LIMITS.name);
    expect(SPACED).toHaveLength(AGENT_LIMITS.name);
  });

  it.each(LANGS)(
    'stays in the page of a phone with its "?", in %s',
    async (lang) => {
      setLang(lang);
      for (const phone of PHONES) {
        // oxlint-disable no-await-in-loop -- one page at a time
        const view = await open(
          phone,
          NAMES.map((name) => ({ title: whatDoes(name) }))
        );
        const [short, spaced, oneWord] = await titles(view);
        expect(short).toStrictEqual({ broken: [], faults: [], lines: 1 });
        expect(spaced).toMatchObject({ broken: [], faults: [] });
        // Only the word that has no room in a line goes on to the next.
        expect(oneWord).toMatchObject({ broken: [ONE_WORD], faults: [] });
        // A screen reader still says it in one piece.
        for (const name of NAMES) {
          await expect(
            view
              .getByRole("heading", { exact: true, name: whatDoes(name) })
              .count()
          ).resolves.toBe(1);
        }
        const said = await bubbles(view);
        expect(said.map(({ faults }) => faults)).toStrictEqual([[], [], []]);
        await view.close();
        // oxlint-enable no-await-in-loop
      }
    }
  );

  it.each(LANGS)("stays in a line on a computer, in %s", async (lang) => {
    setLang(lang);
    const view = await open(
      1280,
      NAMES.map((name) => ({ title: whatDoes(name) }))
    );
    await expect(titles(view)).resolves.toStrictEqual(
      NAMES.map(() => ({ broken: [], faults: [], lines: 1 }))
    );
    // There, what the "?" says opens beside it.
    await expect(bubbles(view)).resolves.toStrictEqual(
      NAMES.map(() => ({ at: [24, -9], faults: [] }))
    );
    await view.close();
  });

  it("keeps a common word whole beside what stands at the right", async () => {
    const title = L("ui.specialty.title");
    const view = await open(320, [
      { aside: "Study the job for a while before it starts", title },
    ]);
    await expect(titles(view)).resolves.toStrictEqual([
      { broken: [], faults: [], lines: 1 },
    ]);
    await view.close();
  });
});
