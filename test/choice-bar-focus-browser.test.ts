// The keyboard on what is chosen: in a bar of choices, as the theme or the language, where Tab stops first at the chosen
// one, and on the other buttons that say which one is, as the open page in the sidebar. There nothing showed it: what marks
// the chosen one took the place of the line that goes around what has the focus. It covered a side of the line of the one
// beside it too. In every look, light and dark, and read from the picture of the page as well: in the style sheet the line
// was there all along. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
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
// What the app opens with, in its order.
const css = [
  ...read("main.tsx").matchAll(/^import '\.\/(?<file>[\w-]+\.css)'/gmu),
]
  .map(({ groups }) => read(groups?.file ?? ""))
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
const drawn = PLACES.map(
  ({ html, name }) => `<section aria-label="${name}">${html}</section>`
).join("");

// Four dots to a pixel: the middle of the line is a dot of its color alone, wherever the button starts.
const DOTS = 4;
// How far past the button the picture goes.
const AROUND = 5;
// Where a button beside it already is, in the bars with the least room between two.
const SOFT = 2.5;
// How much the color of the line can change on a curve, out of 255.
const CURVE = 32;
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

const shadowOf = async (button: Locator): Promise<string> =>
  await button.evaluate((one) => getComputedStyle(one).boxShadow);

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
      * { animation: none !important; transition: none !important } section[aria-label] { display: grid; gap: 20px; justify-items: start; padding: 20px } section:not([data-now]) { display: none }</style>${bars}${drawn}</html>`);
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
      option: (n) => place.locator("button").nth(n + 1),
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
        const all = [...place.querySelectorAll("button")];
        const [before] = all;
        const one = all[n + 1];
        if (!before || !one) {
          throw new Error("the place has no such button");
        }
        const shadow = (button: HTMLButtonElement): string => {
          button.focus();
          if (button.matches(":focus-visible") !== visible) {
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
});
