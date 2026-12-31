// The keyboard on a bar of choices, as the theme or the language. Tab stops first at the chosen one, and there nothing
// showed it: what lifts the chosen one took the place of the line that goes around what has the focus. It covered a side
// of the line of the one beside it too. In every look, light and dark, and read from the picture of the page as well: in
// the style sheet the line was there all along. Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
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

// Four dots to a pixel: the middle of the line is a dot of its color alone, wherever the button starts.
const DOTS = 4;
// How far past the button the picture goes.
const AROUND = 5;
type Sides = Record<"bottom" | "left" | "right" | "top", string>;

const shadowOf = async (button: Locator): Promise<string> =>
  await button.evaluate((one) => getComputedStyle(one).boxShadow);

// The color half a pixel out of the middle of each side, where the line goes.
const sidesOf = async (page: Page, option: Locator): Promise<Sides> => {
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
    bottom: { x: middle.x, y: box.y + box.height + 0.5 - y },
    left: { x: box.x - 0.5 - x, y: middle.y },
    right: { x: box.x + box.width + 0.5 - x, y: middle.y },
    top: { x: middle.x, y: box.y - 0.5 - y },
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

describe.skipIf(!browser)("a bar of choices", () => {
  let page: Page;

  beforeAll(async () => {
    page = await browser!.newPage({
      deviceScaleFactor: DOTS,
      viewport: { height: 600, width: 390 },
    });
    await page.setContent(`<!doctype html><html><style>${css}
      * { animation: none !important; transition: none !important } section[aria-label] { display: grid; gap: 20px; justify-items: start; padding: 20px }</style>${bars}</html>`);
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
    const place = page.getByRole("region", { exact: true, name });
    return {
      before: place.getByRole("button"),
      option: (n) => place.getByRole("radio").nth(n),
    };
  };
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
});
