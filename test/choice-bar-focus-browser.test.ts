// The keyboard on what is chosen: in a bar of choices, as the theme or the language, where Tab stops first at the chosen
// one, and on the other buttons that say which one is, as the open page in the sidebar. There nothing showed it: what marks
// the chosen one took the place of the line that goes around what has the focus. It covered a side of the line of the one
// beside it too. In every look, light and dark, and read from the picture of the page as well: in the style sheet the line
// was there all along. And where that mark is all that says what is chosen or open, as the color of an agent, both show.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync, readFileSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SKINS } from "../src/shared/skins";
import { closeBrowser } from "./helpers/close-browser";

const read = (file: string): string =>
  readFileSync(
    new URL(`../src/renderer/src/${file}`, import.meta.url),
    "utf-8"
  );
// What the app opens with, in its order, and what a new agent's window brings.
const css = [
  ...[
    ...read("main.tsx").matchAll(/^import '\.\/(?<file>[\w-]+\.css)'/gmu),
  ].map(({ groups }) => groups?.file ?? ""),
  "postgres-agents.css",
]
  .map(read)
  .join("\n");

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
vi.setConfig({ hookTimeout: 60_000, testTimeout: 60_000 });

// The introduction has no look, and the colors of an Omarchy desktop are one too (App.tsx).
const LOOKS = [undefined, "desktop", ...SKINS].flatMap((skin) =>
  (["light", "dark"] as const).map((theme) => ({ skin, theme }))
);

const PLAIN = { skin: undefined, theme: "light" } as const;

// Each with a button before it, where Tab comes from. Without a frame, the chosen one is lifted only by a look. On a
// phone, the ways to repeat a routine go two by two, and the chosen one is under another as well as beside one.
interface Bar {
  chosen: number;
  classes: string;
  count: number;
  name: string;
  near: number[];
  place?: string;
}
const BARS: Bar[] = [
  {
    chosen: 1,
    classes: "segmented",
    count: 3,
    name: "in a frame",
    near: [0, 2],
  },
  {
    chosen: 3,
    classes: "segmented",
    count: 4,
    name: "in two rows",
    near: [1, 2],
    place: "routine-when",
  },
  {
    chosen: 1,
    classes: "segmented segmented--quiet",
    count: 2,
    name: "without a frame",
    near: [0],
  },
];
const bars = BARS.map(({ chosen, classes, count, name, place = "" }) => {
  const options = Array.from({ length: count }, (_, n) =>
    n === chosen
      ? `<button role="radio" aria-checked="true" class="is-active">Choice ${n}</button>`
      : `<button role="radio" aria-checked="false" tabindex="-1">Choice ${n}</button>`
  );
  return `<section class="${place}" aria-label="${name}">
    <button>Before</button><div class="${classes}" role="radiogroup">${options.join("")}</div></section>`;
}).join("");

// The other buttons where the mark of the chosen one, or of the open page, took the place of the line, each in the boxes it
// has where it is used. A button before it, in the same colors, is where the keyboard comes from.
const BEFORE = "<button>Before</button>";
interface Place {
  /** Which of its buttons is the chosen one. */
  chosen: number;
  html: string;
  /** The looks in which the chosen one has a shadow without the keyboard. All of them when it isn't said. */
  marked?: (string | undefined)[];
  name: string;
  /** The ones so close to the chosen one that it can cover their line. */
  near?: number[];
  /** How far past a button the one beside it already is, when that is more than SOFT. */
  room?: number;
  /** Its sides are curves, where the color of the line can change a little. */
  round?: boolean;
}
const buttons = (
  count: number,
  chosen: number,
  one: (attributes: string, n: number) => string,
  is: string
): string =>
  Array.from({ length: count }, (_, n) => one(n === chosen ? is : "", n)).join(
    ""
  );
const inSidebar = (inside: string): string =>
  `<aside class="sidebar" style="display: block; width: 260px">${inside}</aside>`;
const navItem = (label: string, is = ""): string =>
  `<button class="nav-item ${is}"><span class="nav-item__label">${label}</span></button>`;
const list = (rows: string): string =>
  inSidebar(
    `<nav class="sidebar__scroll">${BEFORE}<div class="section">${rows}</div></nav>`
  );
const rail = (row = ""): string =>
  inSidebar(
    `<nav class="rail">${BEFORE}${buttons(3, 1, (is) => `<div class="rail__row ${is && row}"><button class="rail__item ${is}">A</button></div>`, "is-active")}</nav>`
  );
// The window is low enough for the icons of the rail to touch.
const WINDOW = { height: 440, width: 1000 };
const PLACES: Place[] = [
  {
    chosen: 1,
    html: list(
      buttons(
        3,
        1,
        (is, n) =>
          `<div class="channel-row">${navItem(`channel ${n}`, is)}</div>`,
        "is-active"
      )
    ),
    marked: ["papel"],
    name: "a channel in the sidebar",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: list(
      `<div class="top-row">${navItem("Tuca")}</div>${buttons(2, 0, (is, n) => `<div class="agent-row">${navItem(`Agent ${n}`, is)}</div>`, "is-active")}`
    ),
    marked: ["papel"],
    name: "an agent in the sidebar",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: list(
      buttons(3, 1, (is, n) => navItem(`Person ${n}`, is), "is-active")
    ),
    marked: ["papel"],
    name: "a person in the sidebar",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: list(
      `${navItem("Person")}<div class="channel-row">${navItem("Who left", "is-active")}</div>`
    ),
    marked: ["papel"],
    name: "someone who left, in the sidebar",
    near: [0],
  },
  { chosen: 1, html: rail(), name: "a page in the rail", near: [0, 2] },
  {
    chosen: 1,
    html: rail("is-back"),
    name: "a page back in the rail for a while",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: inSidebar(
      `<nav class="rail">${BEFORE}<div class="rail__servers">${buttons(3, 1, (is, n) => `<button class="rail__item rail__server ${is}"><span class="rail__logo">${n}</span></button>`, "is-active")}</div></nav>`
    ),
    marked: [],
    name: "a server in the rail",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="settings-groups"><div class="settings-groups__bar">${buttons(3, 1, (is, n) => `<button class="${is}">Group ${n}</button>`, "is-active")}</div></div>`,
    name: "a group of the settings",
    near: [0, 2],
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="rt-bar"><button class="rt-failed is-on"><i></i>2 failed</button></div>`,
    name: "the routines that failed",
    round: true,
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="wiki-editor__kinds">${buttons(3, 1, (is, n) => `<button class="wk-pill ${is}" style="--k: #a33"><i></i>Kind ${n}</button>`, "is-on")}</div>`,
    name: "the kind of a page of the wiki",
    round: true,
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="looks__side"><div class="looks__light">${buttons(2, 1, (is, n) => `<button ${is}>Side ${n}</button>`, 'aria-pressed="true"')}</div></div>`,
    name: "light or dark, beside the looks",
    near: [0],
    room: 3.5,
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="picture"><div class="picture__versions">${buttons(3, 1, (is, n) => `<button ${is}>Version ${n}</button>`, 'aria-pressed="true"')}</div></div>`,
    name: "a version of a picture",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="picture__others">${buttons(3, 1, (is) => `<button class="${is}"><img alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='90' height='64'/%3E"></button>`, "is-on")}</div>`,
    name: "another picture",
  },
  ...[
    ["choices", "choice", "a choice in a frame"],
    ["voice-setup__choices", "voice-choice", "a model for the dictation"],
    ["wa-choices", "wa-choice", "what a WhatsApp message does"],
    ["wa-opts", "wa-opt", "a way to connect WhatsApp"],
  ].map(([group = "", one = "", name = ""]) => ({
    chosen: 0,
    html: `${BEFORE}<div class="${group}">${buttons(2, 0, (is, n) => `<button class="${one} ${is}"><strong>Choice ${n}</strong></button>`, "is-on")}</div>`,
    name,
  })),
  ...[
    ["onb-templates", "onb-template", "what a new agent does"],
    ["onb-tasks", "onb-task", "its first task"],
  ].map(([group = "", one = "", name = ""]) => ({
    chosen: 1,
    html: `${BEFORE}<div class="${group}">${buttons(3, 1, (is, n) => `<button class="${one} ${is}">Choice ${n}</button>`, "is-active")}</div>`,
    name,
  })),
];

// The buttons whose mark is all that says what is chosen or open: the line goes around the mark, and both show.
interface Marked extends Place {
  /** How far out its mark goes, where the line begins. */
  from?: number;
  /** Where its mark is, and where it no longer is: how far out, or in when below zero. */
  mark: { at: number; off: number; sides?: (keyof Sides)[] };
  /** With the keyboard on it, its mark is no longer see-through, and has a color of its own. */
  solid?: boolean;
}
const swatches = (chosen: number): string =>
  `${BEFORE}<div class="new-agent__fields"><div class="swatches">${buttons(3, chosen, (is, n) => `<button class="swatch c-${["teal", "rose", "green"][n]} ${is}"></button>`, "is-active")}<label class="swatch swatch--custom ${chosen === 3 ? "is-active" : ""}" ${chosen === 3 ? 'style="--agent: #a33"' : ""}><input type="color" value="#aa3333"></label></div></div>`;
const calendar = (state: string): string =>
  `${BEFORE}<div class="cal__col" style="height: 130px; width: 170px">${buttons(3, 1, (is, n) => `<button class="cal__ev cal__ev--two c-teal ${is}" style="top: ${n * 36 + 6}px"><span class="cal__ev-top"><strong>Routine ${n}</strong></span></button>`, state)}</div>`;
const STRIPE = { at: -1.25, off: -4, sides: ["left" as const] };
const MARKED: Marked[] = [
  {
    chosen: 0,
    from: 4,
    html: swatches(0),
    mark: { at: 3, off: 1 },
    name: "the color of an agent",
    near: [1],
  },
  {
    chosen: 1,
    from: 4,
    html: swatches(1),
    mark: { at: 3, off: 1 },
    name: "the color of an agent, between two",
    near: [0, 2],
  },
  {
    chosen: 3,
    from: 4,
    html: swatches(3),
    mark: { at: 3, off: 1 },
    name: "a color of the person's own",
    near: [2],
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="looks">${buttons(3, 1, (is) => `<button class="look ${is}"></button>`, "is-active")}</div>`,
    mark: { at: -1, off: -3 },
    name: "the face of an agent",
    near: [0, 2],
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="look-pop"><div class="looks">${buttons(3, 0, (is) => `<button class="look ${is}"></button>`, "is-active")}</div></div>`,
    mark: { at: -1, off: -3 },
    name: "the first face, in a box that scrolls",
    near: [1],
  },
  {
    chosen: 1,
    from: 2,
    html: calendar("is-selected"),
    mark: { at: 1, off: -4 },
    name: "the routine open in the calendar",
    near: [0, 2],
  },
  {
    chosen: 1,
    from: 2,
    html: calendar("is-past is-selected"),
    mark: { at: 1, off: -4 },
    name: "one that ran, open in the calendar",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: calendar("is-past"),
    mark: STRIPE,
    name: "a routine that ran",
    near: [0, 2],
  },
  {
    chosen: 1,
    html: calendar("is-off"),
    mark: STRIPE,
    name: "a routine that is off",
    near: [0, 2],
    solid: true,
  },
  {
    chosen: 1,
    html: calendar("is-off is-selected"),
    mark: STRIPE,
    name: "one that is off, open in the calendar",
    near: [0, 2],
    solid: true,
  },
  {
    chosen: 1,
    html: calendar("is-past is-dim"),
    mark: STRIPE,
    name: "a routine of another agent than the one picked",
    near: [0, 2],
    solid: true,
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="note-pill-row" style="background: var(--panel)"><button class="note-pill" aria-expanded="true">Kept one thing</button></div>`,
    mark: { at: -0.5, off: -2 },
    name: "the open note under a reply",
    round: true,
  },
  {
    chosen: 1,
    html: `${BEFORE}<div class="items"><div class="items__head"><span class="items__counts">${buttons(3, 1, (is, n) => `<button class="items__count is-${["bad", "good", "wait"][n]} ${is}"><b>${n}</b> Group</button>`, "is-open")}</span></div></div>`,
    mark: { at: -1.5, off: -2.5 },
    name: "the open group of a list of items",
    near: [0, 2],
    round: true,
  },
  {
    chosen: 0,
    from: 4,
    html: `${BEFORE}<div class="picture__sheet" style="background: var(--panel); height: 120px; width: 200px"><button class="picture__mark is-open" style="left: 40%; top: 50%">1</button></div>`,
    mark: { at: 2, off: -1 },
    name: "the open mark of a picture",
    round: true,
    solid: true,
  },
];
// Its mark goes and comes back by itself.
const RUNNING = {
  from: 2,
  html: calendar("is-past is-live is-selected"),
  name: "the routine running now, open",
};
// Not chosen nor open, where what the mouse is over has a mark too.
const UNDER_THE_MOUSE: Place[] = [
  {
    chosen: 3,
    html: swatches(0),
    name: "a color of the person's own, not chosen",
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="looks"><button class="look"></button></div>`,
    name: "a face not chosen",
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="looks"><button class="look look--add"></button></div>`,
    name: "a picture as the face",
  },
  {
    chosen: 0,
    html: `${BEFORE}<div class="note-pill-row"><button class="note-pill" aria-expanded="false">Kept one thing</button></div>`,
    name: "a note under a reply",
  },
  { chosen: 1, html: calendar(""), name: "a routine to come" },
];
const section = ({ html, name }: { html: string; name: string }): string =>
  `<section aria-label="${name}">${html}</section>`;
const drawn = [
  ...[...PLACES, ...MARKED, ...UNDER_THE_MOUSE].map(section),
  section(RUNNING).replace("<section", "<section data-moves"),
].join("");

// Four dots to a pixel: the middle of the line is a dot of its color alone, wherever the button starts.
const DOTS = 4;
// How far past the button the picture goes.
const AROUND = 8;
// Where a button beside it already is, in the bars with the least room between two.
const SOFT = 2.5;
// How much the color of the line can change on a curve, out of 255.
const CURVE = 32;
// How much the color of a mark is from what is beside it, at least. On a curve, one color can change by less than that.
const SEEN = 8;
type Sides = Record<"bottom" | "left" | "right" | "top", string>;

// The most that one of the parts of a color is from the same part of the other.
const apart = (color: string, other: string): number => {
  const parts = other.split(" ").map(Number);
  return Math.max(
    ...color
      .split(" ")
      .map((part, n) => Math.abs(Number(part) - (parts[n] ?? 0)))
  );
};

// The shadows of a button that are drawn: how far each goes, and its color.
const shadowsOf = (shadow: string): { color: string; size: string }[] =>
  shadow.split(/, (?![^(]*\))/u).flatMap((one) => {
    const { color = "", size = "" } =
      /^(?<color>.*?\)) (?<size>.*)$/u.exec(one)?.groups ?? {};
    return size === "" || color === "rgba(0, 0, 0, 0)" ? [] : [{ color, size }];
  });
// The line of any button, beginning further out.
const lineFrom = (line: string, from: number): ReturnType<typeof shadowsOf> =>
  shadowsOf(line).map(({ color, size }) => ({
    color,
    size: size.replace(/\d+(?=px$)/u, (out) => `${Number(out) + from}`),
  }));

const shadowOf = async (button: Locator): Promise<string> =>
  await button.evaluate((one) => getComputedStyle(one).boxShadow);

// The own color is a field inside what is drawn.
const focus = async (one: Locator): Promise<void> => {
  await one.evaluate((button: HTMLElement) => {
    (button.querySelector("input") ?? button).focus();
  });
};

// The color out of the middle of each side, half a pixel out unless said: where the line goes.
const sidesOf = async (
  page: Page,
  option: Locator,
  out = 0.5
): Promise<Sides> => {
  const box = await option.boundingBox();
  if (!box) {
    throw new Error("the option is not on the page");
  }
  const x = Math.floor(box.x) - AROUND;
  const y = Math.floor(box.y) - AROUND;
  const picture = await page.screenshot({
    clip: {
      height: Math.ceil(box.height) + AROUND * 2 + 1,
      width: Math.ceil(box.width) + AROUND * 2 + 1,
      x,
      y,
    },
  });
  const middle = {
    x: box.x + box.width / 2 - x,
    y: box.y + box.height / 2 - y,
  };
  const places = {
    bottom: { x: middle.x, y: box.y + box.height + out - y },
    left: { x: box.x - out - x, y: middle.y },
    right: { x: box.x + box.width + out - x, y: middle.y },
    top: { x: middle.x, y: box.y - out - y },
  };
  return await page.evaluate(
    async ({ dots, png, spots }) => {
      const answer = await fetch(`data:image/png;base64,${png}`);
      const bitmap = await createImageBitmap(await answer.blob());
      const brush = new OffscreenCanvas(bitmap.width, bitmap.height).getContext(
        "2d"
      );
      brush?.drawImage(bitmap, 0, 0);
      const color = (at: { x: number; y: number }): string =>
        [
          ...(brush?.getImageData(
            Math.floor(at.x * dots),
            Math.floor(at.y * dots),
            1,
            1
          ).data ?? []),
        ].join(" ");
      return {
        bottom: color(spots.bottom),
        left: color(spots.left),
        right: color(spots.right),
        top: color(spots.top),
      };
    },
    { dots: DOTS, png: picture.toString("base64"), spots: places }
  );
};

describe.skipIf(!browser)("what is chosen", () => {
  let page: Page;

  beforeAll(async () => {
    page = await browser!.newPage({
      deviceScaleFactor: DOTS,
      viewport: { height: 600, width: 390 },
    });
    await page.setContent(`<!doctype html><html><style>${css}
      * { transition: none !important } section:not([data-moves]) * { animation: none !important } section[aria-label] { display: grid; gap: 20px; justify-items: start; padding: 20px } section:not([data-now]) { display: none }</style>${bars}${drawn}</html>`);
  });

  afterAll(async () => {
    await closeBrowser(browser);
  });

  const open = async (
    name: string,
    { skin, theme }: (typeof LOOKS)[number]
  ): Promise<{ before: Locator; option: (n: number) => Locator }> => {
    await page.evaluate(
      (look) => {
        const root = document.documentElement;
        root.dataset.theme = look.theme;
        root.dataset.skin = look.skin ?? "";
        root.toggleAttribute("data-skin", look.skin !== undefined);
      },
      { skin, theme }
    );
    const place = page.locator(`section[aria-label="${name}"]`);
    await place.evaluate((one) => {
      delete document.querySelector<HTMLElement>("section[data-now]")?.dataset
        .now;
      one.dataset.now = "";
    });
    return {
      before: place.locator("button").first(),
      option: (n) => place.locator("button, label").nth(n + 1),
    };
  };
  // The shadow of each, one after the other with the focus, in every look: that of the button before the others, of the
  // chosen one, and of the chosen one once nothing has the focus. A script's focus is the keyboard's or the mouse's, as
  // the one before it was.
  const inEveryLook = async (
    { chosen, name }: Place,
    byKeyboard: boolean
  ): Promise<{ any: string; chosen: string; look: string; plain: string }[]> =>
    await page.locator(`section[aria-label="${name}"]`).evaluate(
      (place, { looks, n, visible }) => {
        const root = document.documentElement;
        const all = [...place.querySelectorAll<HTMLElement>("button, label")];
        const [before] = all;
        const one = all[n + 1];
        if (!before || !one) {
          throw new Error("the place has no such button");
        }
        const shadow = (button: HTMLElement): string => {
          const field = button.querySelector("input") ?? button;
          field.focus();
          if (field.matches(":focus-visible") !== visible) {
            throw new Error("the focus came from elsewhere");
          }
          return getComputedStyle(button).boxShadow;
        };
        return looks.map(({ skin, theme }) => {
          root.dataset.theme = theme;
          root.dataset.skin = skin ?? "";
          root.toggleAttribute("data-skin", skin !== undefined);
          const seen = { any: shadow(before), chosen: shadow(one) };
          before.focus();
          return {
            ...seen,
            look: `${skin ?? "no look"}, ${theme}`,
            plain: getComputedStyle(one).boxShadow,
          };
        });
      },
      { looks: LOOKS, n: chosen, visible: byKeyboard }
    );
  const seen = async (
    button: Locator
  ): Promise<{ line: string; sides: Sides }> => ({
    line: await shadowOf(button),
    sides: await sidesOf(page, button),
  });
  const EACH = LOOKS.flatMap((look) =>
    BARS.map((bar) => ({ ...bar, ...look }))
  );

  it.each(EACH)(
    "$name shows the keyboard on a choice as on any button, in $skin $theme",
    async ({ chosen, name, near, ...look }) => {
      const { before, option } = await open(name, look);
      await before.click();
      const { sides: plain } = await seen(option(chosen));
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      const { line, sides } = await seen(before);
      expect(line).toContain("0px 0px 0px 1px");
      expect(new Set(Object.values(sides)).size).toBe(1);
      expect(Object.values(plain)).not.toContain(sides.top);

      await page.keyboard.press("Tab");
      await expect(seen(option(chosen))).resolves.toStrictEqual({
        line,
        sides,
      });
      for (const n of near) {
        // As an arrow does it (radio-keys.ts): after Tab, the browser takes it for the keyboard's.
        // oxlint-disable-next-line no-await-in-loop -- one has the focus at a time
        await option(n).focus();
        // oxlint-disable-next-line no-await-in-loop -- one has the focus at a time
        await expect(seen(option(n)), `choice ${n}`).resolves.toStrictEqual({
          line,
          sides,
        });
      }
    }
  );

  it.each(EACH)(
    "$name leaves the chosen one as it is for the mouse, in $skin $theme",
    async ({ chosen, name, ...look }) => {
      const { before, option } = await open(name, look);
      await before.click();
      const lift = await shadowOf(option(chosen));
      expect(lift === "none").toBe(
        name === "without a frame" && look.skin === undefined
      );

      await option(chosen).click();
      await expect(
        option(chosen).evaluate((one) => one === document.activeElement)
      ).resolves.toBeTruthy();
      await expect(shadowOf(option(chosen))).resolves.toBe(lift);
    }
  );

  describe("in a place of its own", () => {
    beforeAll(async () => {
      await page.setViewportSize(WINDOW);
    });

    it.each(PLACES)(
      "$name shows the keyboard on the chosen one as on any button, in every look",
      async (place) => {
        const { before } = await open(place.name, PLAIN);
        await before.click();
        await page.keyboard.press("Tab");
        const looks = await inEveryLook(place, true);
        expect(looks).toHaveLength(LOOKS.length);
        expect(
          looks.filter(
            ({ any, chosen }) =>
              chosen !== any || !any.includes("0px 0px 0px 1px")
          )
        ).toStrictEqual([]);
      }
    );

    it.each(PLACES)(
      "$name keeps its mark for the mouse, in every look",
      async (place) => {
        const { option } = await open(place.name, PLAIN);
        await option(place.chosen).click();
        const looks = await inEveryLook(place, false);
        expect(
          looks.filter(({ chosen, plain }) => chosen !== plain)
        ).toStrictEqual([]);
        const marked = LOOKS.filter(
          ({ skin }) => !place.marked || place.marked.includes(skin)
        ).map(({ skin, theme }) => `${skin ?? "no look"}, ${theme}`);
        expect(
          looks.filter(({ plain }) => plain !== "none").map(({ look }) => look)
        ).toStrictEqual(marked);
      }
    );

    // Where the line goes doesn't change with the look: one with none, and the one that has a line of its own in the sidebar.
    it.each(
      PLACES.flatMap((place) =>
        [PLAIN, { skin: "papel", theme: "dark" } as const].map((look) => ({
          ...place,
          ...look,
        }))
      )
    )(
      "$name has the four sides of the line in sight, and of those beside it, in $skin $theme",
      async ({
        chosen,
        name,
        near = [],
        room = SOFT,
        round = false,
        ...look
      }) => {
        const { before, option } = await open(name, look);
        await before.click();
        await page.keyboard.press("Tab");
        await before.focus();
        const { top: line } = await sidesOf(page, before);
        const wrong: string[] = [];
        for (const n of [chosen, ...near]) {
          // oxlint-disable no-await-in-loop -- one has the focus at a time
          await before.focus();
          const plain = await sidesOf(page, option(n), room);
          await option(n).focus();
          const around = await sidesOf(page, option(n));
          const soft = await sidesOf(page, option(n), room);
          // oxlint-enable no-await-in-loop
          for (const side of ["bottom", "left", "right", "top"] as const) {
            if (apart(around[side], line) > (round ? CURVE : 0)) {
              wrong.push(`the line of ${n}, ${side}: ${around[side]}`);
            }
            // Past the line it goes on in a soft color, over whatever is there. The mark of the chosen one can have that color too.
            if (n !== chosen && soft[side] === plain[side]) {
              wrong.push(`past the line of ${n}, ${side}: ${soft[side]}`);
            }
          }
        }
        expect(wrong, `the line is ${line}`).toStrictEqual([]);
      }
    );
  });

  describe("with a mark that is all that says it", () => {
    beforeAll(async () => {
      await page.setViewportSize(WINDOW);
    });

    it.each(MARKED)(
      "$name shows the line around its mark, in every look",
      async (place) => {
        const { before } = await open(place.name, PLAIN);
        await before.click();
        await page.keyboard.press("Tab");
        const looks = await inEveryLook(place, true);
        expect(looks).toHaveLength(LOOKS.length);
        expect(
          looks.flatMap(({ any, chosen, look, plain }) => {
            const shown = shadowsOf(chosen);
            const line = lineFrom(any, place.from ?? 0);
            const marks = shadowsOf(plain).map(({ size }) => size);
            // The line is under a mark that is outside the button, and would show through one with some transparency.
            const through = shown.some(
              ({ color, size }) =>
                size === `0px 0px 0px ${place.from}px` &&
                /^rgba\(| \/ /u.test(color)
            );
            const whole =
              !through &&
              any.includes("0px 0px 0px 1px") &&
              line.every(({ color, size }) =>
                shown.some((one) => one.color === color && one.size === size)
              ) &&
              marks.length > 0 &&
              marks.every((mark) => shown.some(({ size }) => size === mark));
            return whole ? [] : [`${look}: ${chosen}`];
          })
        ).toStrictEqual([]);
      }
    );

    it.each(MARKED)(
      "$name keeps its mark alone for the mouse, in every look",
      async (place) => {
        const { before } = await open(place.name, PLAIN);
        await before.click();
        const looks = await inEveryLook(place, false);
        expect(
          looks.filter(({ chosen, plain }) => chosen !== plain)
        ).toStrictEqual([]);
      }
    );

    it.each(
      MARKED.flatMap((place) =>
        [PLAIN, { skin: "papel", theme: "dark" } as const].map((look) => ({
          ...place,
          ...look,
        }))
      )
    )(
      "$name has its mark and the four sides of the line in sight, in $skin $theme",
      async ({
        chosen,
        from = 0,
        mark,
        name,
        near = [],
        round = false,
        solid = false,
        ...look
      }) => {
        const { before, option } = await open(name, look);
        await before.click();
        await page.keyboard.press("Tab");
        await before.focus();
        const { top: line } = await sidesOf(page, before);
        const one = option(chosen);
        const marked = await sidesOf(page, one, mark.at);
        const wrong: string[] = [];
        for (const n of [chosen, ...near]) {
          const start = n === chosen ? from : 0;
          // oxlint-disable no-await-in-loop -- one has the focus at a time
          await before.focus();
          const plain = await sidesOf(page, option(n), start + SOFT);
          await focus(option(n));
          const around = await sidesOf(page, option(n), start + 0.5);
          const soft = await sidesOf(page, option(n), start + SOFT);
          // oxlint-enable no-await-in-loop
          for (const side of ["bottom", "left", "right", "top"] as const) {
            if (apart(around[side], line) > (round ? CURVE : 0)) {
              wrong.push(`the line of ${n}, ${side}: ${around[side]}`);
            }
            if (soft[side] === plain[side]) {
              wrong.push(`past the line of ${n}, ${side}: ${soft[side]}`);
            }
          }
        }
        await focus(one);
        const kept = await sidesOf(page, one, mark.at);
        const off = await sidesOf(page, one, mark.off);
        const sides =
          mark.sides ?? (["bottom", "left", "right", "top"] as const);
        for (const side of sides) {
          if (!solid && apart(kept[side], marked[side]) > (round ? SEEN : 0)) {
            wrong.push(`the mark, ${side}: ${kept[side]}, not ${marked[side]}`);
          }
          if (apart(kept[side], off[side]) < SEEN) {
            wrong.push(`no mark, ${side}: ${kept[side]}`);
          }
        }
        expect(wrong, `the line is ${line}`).toStrictEqual([]);
      }
    );

    it("the routine running now shows the line through its whole beat", async () => {
      const { before } = await open(RUNNING.name, PLAIN);
      await before.click();
      await page.keyboard.press("Tab");
      // The shadow at each quarter of the beat, without the keyboard and with it.
      const { any, reached, still } = await page
        .locator(`section[aria-label="${RUNNING.name}"]`)
        .evaluate((place) => {
          const [first, , one] = place.querySelectorAll("button");
          if (!first || !one) {
            throw new Error("the place has no such button");
          }
          const beat = (): string[] =>
            [0, 0.25, 0.5, 0.75].map((part) => {
              for (const animation of one.getAnimations()) {
                animation.pause();
                animation.currentTime =
                  part * Number(animation.effect?.getTiming().duration);
              }
              return getComputedStyle(one).boxShadow;
            });
          first.focus();
          const all = {
            any: getComputedStyle(first).boxShadow,
            still: beat(),
          };
          one.focus();
          return { ...all, reached: beat() };
        });
      expect(new Set(still).size).toBeGreaterThan(1);
      for (const shadow of reached) {
        expect(shadowsOf(shadow)).toStrictEqual(
          expect.arrayContaining(lineFrom(any, RUNNING.from))
        );
      }
    });

    it.each(UNDER_THE_MOUSE)(
      "$name shows the line with the mouse over it too",
      async (place) => {
        const { before, option } = await open(place.name, PLAIN);
        await before.click();
        await page.keyboard.press("Tab");
        await option(place.chosen).hover();
        const [{ any, chosen } = { any: "", chosen: "" }] = await inEveryLook(
          place,
          true
        );
        expect(any).toContain("0px 0px 0px 1px");
        expect(shadowsOf(chosen)).toStrictEqual(
          expect.arrayContaining(shadowsOf(any))
        );
      }
    );
  });
});
