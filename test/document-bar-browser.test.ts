// The bar over an open document and the head of the folder it is in, laid out in a real browser and in the app itself
// (test/fixtures/open-document.ts): all their buttons are whole and can be pressed however narrow they are and however
// long the folder's name, clear of the menu's button on a phone and of the ones in the corner in focus. Playwright's
// Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { untilStill } from "./helpers/still-page";

const FIXTURE = "test/fixtures/open-document.ts";
const SHORT = "Contratos";
const LONG = "Contratos assinados dos clientes de atendimento e suporte";
const FOLDERS = [SHORT, LONG, LONG.replaceAll(" ", "")];
const LANGS = ["en", "pt", "tr"];
// The menu's button shows up to 760; the details go below the document up to 900.
const WIDTHS = [320, 390, 760, 761, 900, 901, 1280];
const PHONE = 390;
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
// What is waited for (test/helpers/still-page.ts) ends when the page is drawn, which on a busy machine may take seconds.
vi.setConfig({
  expect: { poll: { timeout: 10_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

// What the page is asked for by its address, too (see the fixture).
interface Asked {
  can?: string;
  folder?: string;
  inside?: string;
  lang?: string;
  only?: string;
  private?: string;
}
interface Opening extends Asked {
  // The folder, instead of the document in it.
  head?: boolean;
  // How long what moves in the page is held once it is open, in milliseconds.
  late?: number;
  width: number;
}
// What moves in the page stays where it begins, as on a machine too busy to draw it, until it is let go.
const hold = async (page: Page): Promise<() => Promise<void>> => {
  const pace = await page.context().newCDPSession(page);
  await pace.send("Animation.enable");
  await pace.send("Animation.setPlaybackRate", { playbackRate: 0 });
  return async () => {
    // Not seen yet: it was held.
    const seen = await page
      .locator(".dc-doc")
      .evaluate((held) => getComputedStyle(held).opacity);
    expect(seen).toBe("0");
    await pace.send("Animation.setPlaybackRate", { playbackRate: 1 });
  };
};
const visit = async (
  { head = false, late = 0, width, ...asked }: Opening,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    reducedMotion: "reduce",
    viewport: { height: 800, width },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  setLang(asked.lang ?? "en");
  try {
    await serve(page.context());
    const letGo = late > 0 ? await hold(page) : undefined;
    await untilReady(page, "document open", async () => {
      const query = new URLSearchParams({ folder: SHORT, ...asked });
      const at = head ? "folder" : "folder/doc";
      await page.goto(`${FIXTURE_PAGE}?${query.toString()}#/documents/${at}`);
      await page
        .locator(head ? ".dc-row" : ".dc-viewer li")
        .first()
        .waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const draw = async (): Promise<void> => {
      await wait(late);
      await letGo?.();
    };
    const look = async (): Promise<void> => {
      // The page rises a little as it comes in, and what is fixed in it, as the full screen is, rises along.
      await untilStill(page);
      await check(page);
    };
    await Promise.all([draw(), look()]);
    expect(errors).toStrictEqual([]);
  } finally {
    setLang("en");
    await page.close();
  }
};
// Back to the top of the page, where the bar is, in a window this wide.
const widen = async (page: Page, width: number): Promise<void> => {
  await page.setViewportSize({ height: 800, width });
  await page.evaluate(() => {
    document.querySelector(".dc-doc")?.scrollTo(0, 0);
  });
};
// Focus, with its two buttons already where they stay in the corner.
const focusOn = async (page: Page): Promise<Locator> => {
  await page.keyboard.press("ControlOrMeta+Shift+F");
  const corner = page.locator(".desk-corner");
  await corner.waitFor();
  await corner.evaluate(async (held) => {
    await Promise.all(
      held.getAnimations().map(async ({ finished }) => await finished)
    );
  });
  return corner;
};
// The buttons and labels of a bar, and the menu's button, that aren't whole or can't be pressed all over: one is
// squeezed or its words spill, or a part of it is out of the column it is in or under something else.
const lost = async (page: Page, bar: string): Promise<string[]> =>
  await page.evaluate((at) => {
    const held = document.querySelector(at)!;
    const column = held.getBoundingClientRect();
    const buttons = [
      ...held.querySelectorAll<HTMLElement>("button, .chip"),
      ...document.querySelectorAll<HTMLElement>(".mobile-nav"),
    ].filter((button) => button.checkVisibility());
    return buttons
      .filter((button) => {
        const { bottom, left, right, top } = button.getBoundingClientRect();
        const middle = [(left + right) / 2, (top + bottom) / 2] as const;
        const points = [
          middle,
          [left + 2, middle[1]],
          [right - 2, middle[1]],
          [middle[0], top + 2],
          [middle[0], bottom - 2],
        ] as const;
        return (
          right - left < 26 ||
          button.scrollWidth > button.clientWidth ||
          button.scrollHeight > button.clientHeight ||
          (held.contains(button) &&
            (left < column.left || right > column.right)) ||
          points.some(
            ([x, y]) => !button.contains(document.elementFromPoint(x, y))
          )
        );
      })
      .map((button) => button.ariaLabel ?? button.textContent.trim());
  }, bar);
// How big each button is and how much room its words take, by its name.
interface Shown {
  height: number;
  width: number;
  words: number;
}
const buttonsOf = async (page: Page): Promise<Record<string, Shown>> =>
  await page.locator(".dc-doc__bar > button").evaluateAll((all) =>
    Object.fromEntries(
      all.map((button) => {
        const { height, width } = button.getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(button.lastChild!);
        return [
          button.ariaLabel ?? button.textContent.trim(),
          { height, width, words: words.getBoundingClientRect().width },
        ];
      })
    )
  );
const namesOf = (): string[] =>
  (["details", "fullScreen", "download"] as const).map((name) =>
    L(`ui.docs.docView.${name}`)
  );
// Whether the folder's name is on one line, and whether it is all there.
const nameOf = async (page: Page): Promise<{ line: boolean; whole: boolean }> =>
  await page.locator(".dc-back").evaluate((back) => ({
    line: back.getBoundingClientRect().height < 40,
    whole: [back, ...back.querySelectorAll("span")].every(
      (part) => part.scrollWidth <= part.clientWidth
    ),
  }));
// How far the page is, once whatever was going to move it has begun to.
const scrolled = async (page: Page): Promise<number> =>
  await page.locator(".dc-doc").evaluate(async (doc) => {
    for (let frame = 0; frame < 10; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    }
    return doc.scrollTop;
  });
// The head of a folder: how much is left after its last part, whether the page or the path above it goes past its edges,
// whether the name is whole and the buttons are below it, and how big the one that says who sees the folder is.
interface Head {
  below: boolean;
  left: number;
  spills: boolean;
  who: { height: number; width: number };
  whole: boolean;
}
const headOf = async (page: Page): Promise<Head> =>
  await page.locator(".dc-fhead").evaluate((held) => {
    const name = held.querySelector("h3")!;
    const who = held.querySelector("button")!.getBoundingClientRect();
    const last = held.lastElementChild!.getBoundingClientRect();
    return {
      below: who.top >= name.getBoundingClientRect().bottom,
      left: Math.round(held.getBoundingClientRect().right - last.right),
      spills: [held.parentElement!, held.previousElementSibling!].some(
        (part) => part.scrollWidth > part.clientWidth
      ),
      who: { height: who.height, width: Math.round(who.width) },
      whole: name.scrollWidth <= name.clientWidth,
    };
  });
// Whoever may change it, only read it or has it as their own; long names, in a folder that has one too.
const HEADS: Asked[] = [
  {},
  { can: "view" },
  { private: "" },
  { only: "Maximiliano Fictício" },
  { folder: LONG, inside: LONG },
  { folder: LONG.replaceAll(" ", ""), inside: LONG.replaceAll(" ", "") },
];

describe.skipIf(!browser)("the bar over an open document", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each(LANGS)(
    "has every button whole and within reach at any width, in %s",
    async (lang) => {
      for (const folder of FOLDERS) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await visit({ folder, lang, width: PHONE }, async (page) => {
          await expect(
            page.locator(".dc-doc__bar button").count()
          ).resolves.toBe(5);
          for (const width of WIDTHS) {
            // oxlint-disable-next-line no-await-in-loop -- one width at a time
            await widen(page, width);
            // oxlint-disable-next-line no-await-in-loop -- one width at a time
            const out = await lost(page, ".dc-doc__bar");
            expect({ folder, out, width }).toStrictEqual({
              folder,
              out: [],
              width,
            });
          }
        });
      }
    }
  );

  it.each([320, PHONE])(
    "is easy to press with a finger at %i, and a short folder name is whole",
    async (width) => {
      // Short in the wider letters of other systems too.
      await visit({ folder: "Vendas", width }, async (page) => {
        for (const { height, width: wide } of Object.values(
          await buttonsOf(page)
        ).slice(1)) {
          expect(height).toBeGreaterThanOrEqual(36);
          expect(wide).toBeGreaterThanOrEqual(36);
        }
        await expect(nameOf(page)).resolves.toStrictEqual({
          line: true,
          whole: true,
        });
      });
    }
  );

  it("cuts a long folder name to one line, and says all of it to who points at it", async () => {
    for (const folder of FOLDERS.slice(1)) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await visit({ folder, width: PHONE }, async (page) => {
        await expect(nameOf(page)).resolves.toStrictEqual({
          line: true,
          whole: false,
        });
        await page.getByRole("button", { name: folder }).waitFor();
        await page.getByTitle(folder, { exact: true }).waitFor();
      });
    }
  });

  it.each(LANGS)(
    "keeps the icons where the words don't fit, each with its name, in %s",
    async (lang) => {
      await visit({ lang, width: PHONE }, async (page) => {
        const names = namesOf();
        for (const width of [PHONE, 761, 901]) {
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await widen(page, width);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          const shown = await buttonsOf(page);
          expect(names.map((name) => shown[name]?.words)).toStrictEqual([
            0, 0, 0,
          ]);
        }
        for (const name of names) {
          // oxlint-disable-next-line no-await-in-loop -- one button at a time
          await page
            .getByRole("button", { exact: true, name })
            .and(page.getByTitle(name, { exact: true }))
            .waitFor();
        }
      });
    }
  );

  it("keeps the words where they fit, on a computer and on a tablet", async () => {
    await visit({ width: 1280 }, async (page) => {
      for (const [width, height] of [
        [1280, 28],
        [900, 28],
        [760, 36],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await widen(page, width);
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        const shown = await buttonsOf(page);
        for (const name of namesOf()) {
          expect(shown[name]!.words).toBeGreaterThan(20);
          expect(shown[name]!.height).toBe(height);
        }
      }
    });
  });

  it("leaves room for the window's buttons on a Mac as narrow as a phone", async () => {
    await visit({ width: 430 }, async (page) => {
      await page.evaluate(() => {
        Object.assign(document.documentElement.dataset, { os: "mac" });
      });
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);
      const [menu, back] = await Promise.all(
        [".mobile-nav", ".dc-back"].map(
          async (at) => (await page.locator(at).boundingBox())!
        )
      );
      expect(menu!.x).toBeGreaterThanOrEqual(90);
      expect(back!.x).toBeGreaterThanOrEqual(menu!.x + menu!.width);
    });
  });

  it("is in view when a document opens on a phone, and goes to the details when asked", async () => {
    await visit({ width: PHONE }, async (page) => {
      const details = page.getByRole("button", {
        exact: true,
        name: L("ui.docs.docView.details"),
      });
      const side = page.locator(".dc-side");
      await side.waitFor();
      await expect(scrolled(page)).resolves.toBe(0);
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);

      // They are open already, below the document: the first press shows them.
      await details.click();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);
      await expect(side.count()).resolves.toBe(1);

      await widen(page, PHONE);
      await details.click();
      await side.waitFor({ state: "detached" });
      await expect(scrolled(page)).resolves.toBe(0);

      await details.click();
      await side.waitFor();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);

      await widen(page, PHONE);
      await page
        .getByTitle(L("ui.docs.docView.seeVersionsAndWhoSeesIt"))
        .click();
      await expect(scrolled(page)).resolves.toBeGreaterThan(0);
    });
  });

  it.each([
    {
      at: "their own button on a phone",
      name: "docAbout.closeDetails",
      width: PHONE,
    },
    { at: "the bar on a computer", name: "docView.details", width: 1280 },
  ] as const)(
    "closes the details at the first press of $at",
    async ({ name, width }) => {
      await visit({ width }, async (page) => {
        await page
          .getByRole("button", { exact: true, name: L(`ui.docs.${name}`) })
          .click();
        const side = page.locator(".dc-side");
        await side.waitFor({ state: "detached" });
        await expect(side.count()).resolves.toBe(0);
      });
    }
  );

  it.each(LANGS)("fits in full screen on a phone too, in %s", async (lang) => {
    await visit({ lang, width: PHONE }, async (page) => {
      await page
        .getByRole("button", { exact: true, name: namesOf()[1]! })
        .click();
      const bar = page.locator(".dc-full__bar");
      await bar.waitFor();
      for (const width of [PHONE, 320]) {
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        await page.setViewportSize({ height: 800, width });
        // oxlint-disable-next-line no-await-in-loop -- one width at a time
        const { inside, title } = await bar.evaluate((held) => {
          const { bottom, right, top } = held.getBoundingClientRect();
          const strong = held.querySelector("strong")!;
          return {
            inside: [...held.children].every((part) => {
              const box = part.getBoundingClientRect();
              return (
                box.top >= top && box.bottom <= bottom && box.right <= right
              );
            }),
            title: strong.scrollWidth <= strong.clientWidth,
          };
        });
        expect({ inside, title }).toStrictEqual({ inside: true, title: true });
      }
    });
  });

  it("is at the top in full screen, however late the page is drawn", async () => {
    await visit({ late: 400, width: PHONE }, async (page) => {
      await page
        .getByRole("button", { exact: true, name: namesOf()[1]! })
        .click();
      const bar = await page.locator(".dc-full__bar").boundingBox();
      expect(bar?.y).toBe(0);
    });
  });

  it.each(FOLDERS)(
    "starts after the buttons of focus, in line with them, in %s",
    async (folder) => {
      await visit({ folder, width: 1280 }, async (page) => {
        const corner = await focusOn(page);
        const back = page.locator(".dc-back");
        for (const width of WIDTHS.filter((wide) => wide > 760)) {
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await widen(page, width);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await expect(lost(page, ".desk-corner")).resolves.toStrictEqual([]);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          const [held, at] = await Promise.all(
            [corner, back].map(async (part) => (await part.boundingBox())!)
          );
          expect(at!.x).toBeGreaterThanOrEqual(held!.x + held!.width);
          expect(Math.abs(at!.y - held!.y)).toBeLessThanOrEqual(1);
        }
        await back.click();
        await page.locator(".dc-fhead").waitFor();
      });
    }
  );

  it("is clear of the buttons of focus again after a look at the sidebar", async () => {
    await visit({ width: 1280 }, async (page) => {
      const corner = await focusOn(page);
      await corner
        .getByRole("button", { name: L("ui.desktop.expand") })
        .click();
      await page.locator(".app.is-peeking").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".app:not(.is-peeking)").waitFor();
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);
    });
  });

  it("moves for the buttons of focus only while they are there, and on a Mac goes below them", async () => {
    await visit({ width: 1280 }, async (page) => {
      const paddingOf = async (): Promise<string> =>
        await page
          .locator(".dc-doc__bar")
          .evaluate((bar) => getComputedStyle(bar).padding);
      await expect(paddingOf()).resolves.toBe("14px 20px 6px");
      const corner = await focusOn(page);
      await expect(paddingOf()).resolves.not.toBe("14px 20px 6px");

      // A phone's width has no corner, and the bar is as out of focus.
      await widen(page, PHONE);
      await corner.waitFor({ state: "hidden" });
      await expect(paddingOf()).resolves.toBe("8px 8px 8px 52px");

      await widen(page, 1280);
      await page.evaluate(() => {
        Object.assign(document.documentElement.dataset, { os: "mac" });
      });
      await expect(paddingOf()).resolves.toBe("50px 20px 6px");
      await expect(lost(page, ".dc-doc__bar")).resolves.toStrictEqual([]);

      await corner
        .getByRole("button", { name: L("ui.desktop.leaveFocus") })
        .click();
      await corner.waitFor({ state: "detached" });
      await expect(paddingOf()).resolves.toBe("14px 20px 6px");
    });
  });

  describe("the head of the folder it is in", () => {
    it.each(LANGS)(
      "has a short name and every button whole, on a phone and on a computer, in %s",
      async (lang) => {
        for (const asked of HEADS) {
          // oxlint-disable-next-line no-await-in-loop -- one page at a time
          await visit(
            { ...asked, head: true, lang, width: PHONE },
            async (page) => {
              for (const width of WIDTHS) {
                // oxlint-disable-next-line no-await-in-loop -- one width at a time
                await widen(page, width);
                // oxlint-disable-next-line no-await-in-loop -- one width at a time
                const out = await lost(page, ".dc-fhead");
                // oxlint-disable-next-line no-await-in-loop -- one width at a time
                const { left, spills, whole } = await headOf(page);
                expect({
                  asked,
                  left,
                  out,
                  spills,
                  whole: whole || asked.folder !== undefined,
                  width,
                }).toStrictEqual({
                  asked,
                  left: 0,
                  out: [],
                  spills: false,
                  whole: true,
                  width,
                });
              }
            }
          );
        }
      }
    );

    it("puts the buttons below the name only where they might not fit beside it", async () => {
      await visit({ head: true, width: 1280 }, async (page) => {
        const { who } = await headOf(page);
        // With the sidebar as it comes, 828 is the widest window where they go below.
        for (const width of [...WIDTHS, 828, 829]) {
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          await widen(page, width);
          // oxlint-disable-next-line no-await-in-loop -- one width at a time
          const { below, who: now, whole } = await headOf(page);
          expect({ below, who: now, whole, width }).toStrictEqual({
            below: [320, PHONE, 761, 828].includes(width),
            who,
            whole: true,
            width,
          });
        }
      });
    });

    it("says all of who sees it, in as many lines as that takes", async () => {
      const only = "Maximilianofictíciodasilvasauro";
      await visit({ head: true, only, width: 320 }, async (page) => {
        await expect(lost(page, ".dc-fhead")).resolves.toStrictEqual([]);
        const head = await headOf(page);
        expect(head).toMatchObject({ below: true, left: 0, spills: false });
        expect(head.who.height).toBeGreaterThan(28);
        await page
          .locator(".dc-fhead")
          .getByRole("button", { name: only })
          .waitFor();
      });
    });
  });
});
