// What can be done with each row of People and roles, as icons: laid out and used in a real browser by mouse, keyboard
// and touch, on the page's own code (test/fixtures/people-rows.tsx). With a server and a database:
// test/postgres-web-people-ui.test.ts and test/postgres-suspension-ui.test.ts. Playwright's Chromium when this machine
// has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { chromium } from "playwright";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Rows } from "./fixtures/people-rows";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    rows?: Rows;
  }
}

const FIXTURE = "test/fixtures/people-rows.tsx";
const LONG = "Maria Antonieta Fictícia de Albuquerque Cavalcanti e Vasconcelos";
const UNBROKEN = "Joaquimantoniofictíciodealbuquerquecavalcantievasconcelos";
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
vi.setConfig({
  // A busy machine takes its time to load the page and lay it out; a check that passes ends at once.
  expect: { poll: { timeout: 15_000 } },
  hookTimeout: 120_000,
  testTimeout: 120_000,
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

const WIDE: BrowserContextOptions = { viewport: { height: 900, width: 1280 } };
const PHONE: BrowserContextOptions = {
  hasTouch: true,
  isMobile: true,
  viewport: { height: 844, width: 390 },
};
const visit = async (
  options: BrowserContextOptions,
  check: (page: Page) => Promise<void>,
  query = "lang=pt"
): Promise<void> => {
  const context = await browser?.newContext(options);
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  // Less than the test has, for a page that doesn't get there to say what was being waited for.
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "people, teams and accounts", async () => {
      await page.goto(`${FIXTURE_PAGE}?${query}`);
      await page.locator('[data-person="Ana Fictícia"]').waitFor();
      await page.locator('[data-team="Vendas"]').waitFor();
      await page.getByTestId("shared-invite").waitFor();
      await page.locator('[data-account="Claude da equipe"]').waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};

const action = (page: Page, name: string): Locator =>
  page.getByRole("button", { exact: true, name });
const tip = (page: Page): Locator => page.locator(".row-action__tip");
const asked = async (page: Page): Promise<string[] | undefined> =>
  await page.evaluate(() => window.rows?.asked);
// The drawing of an icon.
const drawing = async (page: Page, name: string): Promise<string> =>
  await action(page, name).locator("svg").innerHTML();
// Whether what has the keyboard is this action.
const isAt = async (page: Page, name: string): Promise<boolean> =>
  await action(page, name).evaluate((el) => el === document.activeElement);

// Every action of every row, from the top of the page down, as a screen reader hears it.
const NAMES = [
  "Desconectar Notebook",
  "Desconectar iPhone",
  "Editar acesso de Ana Fictícia",
  "Editar papéis de Ana Fictícia",
  "Suspender Ana Fictícia",
  "Remover Ana Fictícia",
  `Editar acesso de ${LONG}`,
  `Editar papéis de ${LONG}`,
  `Suspender ${LONG}`,
  `Remover ${LONG}`,
  "Reativar Davi Fictício",
  "Remover Davi Fictício",
  `Reativar ${UNBROKEN}`,
  `Remover ${UNBROKEN}`,
  "Gerenciar Vendas",
  "Gerar outro link: Link para várias pessoas",
  "Desligar link para várias pessoas",
  "Gerar outro link: Carla Fictícia",
  "Cancelar convite: Carla Fictícia",
  "Gerar outro link: elisa@pomar.example.test",
  "Cancelar convite: elisa@pomar.example.test",
  "Editar Financeiro",
  "Excluir Financeiro",
];

interface Fit {
  // Rows whose picture lost its place beside the name.
  apart: string[];
  height: number;
  // Rows whose actions, icons or not, go past what the row holds.
  loose: string[];
  // Past an edge of its row, or of the window.
  out: string[];
  sideways: boolean;
  width: number;
}
const fit = async (page: Page): Promise<Fit> =>
  await page.evaluate(() => {
    const boxes = [...document.querySelectorAll(".row-action")].map((el) => ({
      box: el.getBoundingClientRect(),
      name: el.getAttribute("aria-label") ?? el.textContent,
      row: (el.closest(".table__row") ?? el).getBoundingClientRect(),
    }));
    const rows = [
      ...document.querySelectorAll<HTMLElement>(".people-roles .table__row"),
    ].map((el) => ({
      actions: el.querySelector(":scope > .people-roles__actions"),
      end:
        el.getBoundingClientRect().right -
        Number(getComputedStyle(el).paddingRight.replace("px", "")),
      name: el.querySelector("strong")?.textContent ?? "",
      picture: el.querySelector(":scope > :first-child:not(.person-row__who)"),
      who: el.querySelector(":scope > .person-row__who"),
    }));
    return {
      apart: rows
        .filter(
          ({ picture, who }) =>
            picture !== null &&
            who !== null &&
            who.getBoundingClientRect().left <
              picture.getBoundingClientRect().right
        )
        .map(({ name }) => name),
      loose: rows
        .filter(
          ({ actions, end }) =>
            actions !== null && actions.getBoundingClientRect().right > end + 1
        )
        .map(({ name }) => name),
      // The browser measures in fractions of a pixel.
      height: Math.round(Math.min(...boxes.map(({ box }) => box.height))),
      out: boxes
        .filter(
          ({ box, row }) =>
            box.left < row.left - 1 ||
            box.right > row.right + 1 ||
            box.bottom > row.bottom + 1 ||
            row.right > window.innerWidth + 1
        )
        .map(({ name }) => name),
      sideways: [
        document.documentElement,
        ...document.querySelectorAll(".table__row"),
      ].some((el) => el.scrollWidth > el.clientWidth + 1),
      width: Math.round(Math.min(...boxes.map(({ box }) => box.width))),
    };
  });

interface Box {
  bottom: number;
  left: number;
  right: number;
  top: number;
}
interface Row {
  acts: Box;
  // Where what the row holds ends, and how much of it is left beside the picture.
  end: number;
  // Each mark, choice and button.
  held: Pick<Box, "left" | "right">[];
  line: number;
  name: string;
  picture: Box | undefined;
  // A team's, a role's, or another with the same drawing.
  role: boolean;
  who: Box;
}
const rowsOf = async (page: Page): Promise<Row[]> =>
  await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(".people-roles .table__row"),
    ].flatMap((row) => {
      const [who, acts, picture] = [
        ".person-row__who",
        ".people-roles__actions",
        ":first-child:not(.person-row__who)",
      ].map((part) => {
        const box = row
          .querySelector(`:scope > ${part}`)
          ?.getBoundingClientRect();
        return (
          box && {
            bottom: box.bottom,
            left: box.left,
            right: box.right,
            top: box.top,
          }
        );
      });
      if (!who || !acts) {
        return [];
      }
      const { columnGap, paddingLeft, paddingRight } = getComputedStyle(row);
      const [gap = 0, left = 0, right = 0] = [
        columnGap,
        paddingLeft,
        paddingRight,
      ].map((length) => Number(length.replace("px", "")));
      const box = row.getBoundingClientRect();
      const starts = picture ? picture.right + gap : box.left + left;
      return [
        {
          acts,
          end: box.right - right,
          held: [
            ...row.querySelectorAll(":scope > .people-roles__actions > *"),
          ].map((el) => {
            const at = el.getBoundingClientRect();
            return { left: at.left, right: at.right };
          }),
          line: box.right - right - starts,
          name: row.querySelector("strong")?.textContent ?? "",
          picture,
          role: row.classList.contains("people-roles__role-row"),
          who,
        },
      ];
    })
  );

// What a name needs to be read, or all of the line beside its picture where that is less.
const READABLE = 200;
const wrongWith = (
  { acts, end, held, line, picture, role, who }: Row,
  phone: boolean
): string[] => {
  const wide = who.right - who.left;
  const beside =
    acts.left >= who.right - 1 &&
    acts.top < who.bottom &&
    acts.bottom > who.top;
  const wrong: string[] = [];
  // A team's or a role's icons stay beside its name on a phone's width with a mouse, however thin that leaves it.
  if (wide < Math.min(READABLE, line - 1) && !(phone && role)) {
    wrong.push(`a name ${Math.round(wide)} wide`);
  }
  if (picture && who.left < picture.right) {
    wrong.push("a picture apart");
  }
  if (!beside && acts.top < who.bottom - 1) {
    wrong.push("the actions neither beside the name nor under it");
  }
  if (
    held.some(
      ({ left, right }) => left < acts.left - 1 || right > acts.right + 1
    )
  ) {
    wrong.push("an action out of its place");
  }
  if (!phone && Math.abs(acts.right - end) > 1) {
    wrong.push(`the actions ${Math.round(end - acts.right)} from the end`);
  }
  return wrong;
};
const wrongAt = async (page: Page, where: string): Promise<string[]> => {
  const phone = (page.viewportSize()?.width ?? 0) <= 560;
  const rows = await rowsOf(page);
  const { sideways } = await fit(page);
  return [
    ...rows.flatMap((row) =>
      wrongWith(row, phone).map((what) => `${where}, ${row.name}: ${what}`)
    ),
    ...(sideways ? [`${where}: something goes sideways`] : []),
  ];
};

describe.skipIf(!browser)("the actions of each row", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html data-skin="desktop"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("say what they do and whose, and my own row has none", async () => {
    await visit(WIDE, async (page) => {
      const all = page.locator(".row-action");
      await expect(all.count()).resolves.toBe(NAMES.length);
      const heard: string[] = [];
      for (const [n, name] of NAMES.entries()) {
        // The role and the name as the browser gives them to a screen reader, in the page's own order.
        const same = action(page, name).and(all.nth(n));
        // oxlint-disable-next-line no-await-in-loop -- one at a time, on one page
        if ((await same.count()) === 1) {
          heard.push(name);
        }
      }
      expect(heard).toStrictEqual(NAMES);
      const mine = page.locator('[data-person="Sam Fictício"]');
      await expect(mine.locator(".row-action").count()).resolves.toBe(0);
    });
  });

  it("have one icon each, and what takes away is the last and in red", async () => {
    await visit(WIDE, async (page) => {
      const suspend = await drawing(page, "Suspender Ana Fictícia");
      const back = await drawing(page, "Reativar Davi Fictício");
      const remove = await drawing(page, "Remover Ana Fictícia");
      const row = [
        await drawing(page, "Editar acesso de Ana Fictícia"),
        await drawing(page, "Editar papéis de Ana Fictícia"),
        suspend,
        back,
        remove,
      ];
      expect(new Set(row).size).toBe(row.length);
      await expect(drawing(page, "Remover Davi Fictício")).resolves.toBe(
        remove
      );
      await expect(drawing(page, `Suspender ${LONG}`)).resolves.toBe(suspend);
      const colors = await page
        .locator('[data-person="Ana Fictícia"] .row-action')
        .evaluateAll((all) => all.map((el) => getComputedStyle(el).color));
      expect(new Set(colors.slice(0, -1)).size).toBe(1);
      expect(colors.at(-1)).not.toBe(colors[0]);
    });
  });

  it("keep the red of what takes away under the mouse, whichever style comes last", async () => {
    await visit(WIDE, async (page) => {
      // The build may put the icons' own styles before the app's, as here: out of where they came, and in front.
      const left = await page.evaluate(
        (css) => {
          const alone = new CSSStyleSheet();
          alone.replaceSync(css);
          const own = new Set([...alone.cssRules].map((rule) => rule.cssText));
          for (const all of document.styleSheets) {
            for (const rule of own) {
              const at = [...all.cssRules].findIndex(
                ({ cssText }) => cssText === rule
              );
              if (at !== -1) {
                all.deleteRule(at);
                own.delete(rule);
              }
            }
          }
          const first = document.createElement("style");
          first.textContent = css;
          document.head.prepend(first);
          return [...own];
        },
        await readFile("src/renderer/src/row-action.css", "utf-8")
      );
      expect(left).toStrictEqual([]);
      await page.addStyleTag({ content: "* { transition: none !important }" });
      const remove = action(page, "Remover Ana Fictícia");
      const color = async (): Promise<string> =>
        await remove.evaluate((el) => getComputedStyle(el).color);
      const red = await color();
      await remove.hover();
      await tip(page).waitFor();
      await expect(color()).resolves.toBe(red);
    });
  });

  it("show their name to the mouse, inside the window, until it leaves", async () => {
    await visit(WIDE, async (page) => {
      const remove = action(page, "Remover Ana Fictícia");
      // Only the icon is drawn until then.
      await expect(
        remove.getByText("Remover", { exact: true }).isVisible()
      ).resolves.toBeFalsy();
      await remove.hover();
      await tip(page)
        .filter({ hasText: /^Remover$/u, visible: true })
        .waitFor();
      const box = await tip(page).boundingBox();
      const over = await remove.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(900);
      // Beside the button, under it or over it, and never on top of it.
      expect(
        box!.y >= over!.y + over!.height || box!.y + box!.height <= over!.y
      ).toBeTruthy();
      await page.mouse.move(2, 2);
      await expect.poll(async () => await tip(page).count()).toBe(0);
    });
  });

  it("show their name to the keyboard, and Escape puts it away", async () => {
    await visit(WIDE, async (page) => {
      await page.getByLabel("Papel de Ana Fictícia").focus();
      for (const label of [
        "Editar acesso",
        "Editar papéis",
        "Suspender",
        "Remover",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one Tab after the other
        await page.keyboard.press("Tab");
        // oxlint-disable-next-line no-await-in-loop -- as above
        await expect
          .poll(async () => await tip(page).allInnerTexts())
          .toEqual([label]);
      }
      // The mouse passing by doesn't take it from the keyboard.
      await action(page, "Remover Ana Fictícia").hover();
      await page.mouse.move(2, 2);
      await expect(tip(page).allInnerTexts()).resolves.toStrictEqual([
        "Remover",
      ]);
      await page.keyboard.press("Escape");
      await expect.poll(async () => await tip(page).count()).toBe(0);
      await expect(isAt(page, "Remover Ana Fictícia")).resolves.toBeTruthy();
    });
  });

  it("ask before removing, and give the keyboard its place back", async () => {
    await visit(WIDE, async (page) => {
      const dialog = page.getByRole("dialog", {
        name: "Remover Ana Fictícia?",
      });
      await action(page, "Remover Ana Fictícia").focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      await expect(asked(page)).resolves.toStrictEqual([]);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await expect(asked(page)).resolves.toStrictEqual([]);
      await expect
        .poll(async () => await isAt(page, "Remover Ana Fictícia"))
        .toBeTruthy();
      await page.keyboard.press("Enter");
      await dialog
        .getByRole("button", { name: "Remover Ana Fictícia" })
        .click();
      await expect
        .poll(async () => await asked(page))
        .toStrictEqual(["removePerson ana"]);
    });
  });

  it.each([
    [
      "Cancelar convite: Carla Fictícia",
      "Cancelar convite",
      "revokeInvite carla",
    ],
    [
      "Desligar link para várias pessoas",
      "Desligar link",
      "closeSharedInvite many",
    ],
    ["Desconectar Notebook", "Desconectar", "removeDevice laptop"],
  ])("ask before %s too", async (name, confirm, sent) => {
    await visit(WIDE, async (page) => {
      await action(page, name).click();
      const sure = page
        .getByRole("dialog")
        .getByRole("button", { name: confirm });
      await sure.waitFor();
      await expect(asked(page)).resolves.toStrictEqual([]);
      await sure.click();
      await expect.poll(async () => await asked(page)).toStrictEqual([sent]);
    });
  });

  it("suspend and bring back, each from its own icon", async () => {
    await visit(WIDE, async (page) => {
      await action(page, "Suspender Ana Fictícia").click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await expect(asked(page)).resolves.toStrictEqual([]);
      await dialog.getByRole("button", { name: "Suspender conta" }).click();
      await action(page, "Reativar Ana Fictícia").click();
      await page
        .getByRole("dialog", { name: "Ana Fictícia já pode entrar" })
        .waitFor();
      await expect(asked(page)).resolves.toStrictEqual([
        "suspendPerson ana",
        "reactivatePerson ana",
      ]);
    });
  });

  it("are written out on a touch screen, with room for a finger", async () => {
    await visit(PHONE, async (page) => {
      const row = page.locator('[data-person="Ana Fictícia"]');
      await expect(
        row.locator(".row-action").allInnerTexts()
      ).resolves.toStrictEqual([
        "Editar acesso",
        "Editar papéis",
        "Suspender",
        "Remover",
      ]);
      const { height, out, sideways, width } = await fit(page);
      expect(height).toBeGreaterThanOrEqual(44);
      expect(width).toBeGreaterThanOrEqual(44);
      expect({ out, sideways }).toStrictEqual({ out: [], sideways: false });
      await action(page, "Remover Ana Fictícia").tap();
      await page
        .getByRole("dialog", { name: "Remover Ana Fictícia?" })
        .waitFor();
      await expect(asked(page)).resolves.toStrictEqual([]);
    });
  });

  it.each(
    ["en", "pt", "tr"].flatMap((lang) => [
      { lang, touch: false },
      { lang, touch: true },
    ])
  )("fit their rows at any width: %o", async ({ lang, touch }) => {
    await visit(
      touch ? PHONE : WIDE,
      async (page) => {
        for (const width of [1280, 760, 390, 320]) {
          // oxlint-disable-next-line no-await-in-loop -- one width after the other, on one page
          await page.setViewportSize({ height: 844, width });
          // oxlint-disable-next-line no-await-in-loop -- as above
          const { apart, height, loose, out, sideways } = await fit(page);
          expect({ apart, loose, out, sideways, width }).toStrictEqual({
            apart: [],
            loose: [],
            out: [],
            sideways: false,
            width,
          });
          expect(height).toBeGreaterThanOrEqual(touch ? 44 : 28);
        }
      },
      `lang=${lang}`
    );
  });

  // Both the account name and the owner's name can be long, and break in different places.
  it.each([{ touch: false }, { touch: true }])(
    "keep a long account name and its owner inside the row: %o",
    async ({ touch }) => {
      await visit(
        touch ? PHONE : WIDE,
        async (page) => {
          const name = "AssinaturaFicticiaDaEquipeDeAtendimentoCompartilhada";
          const row = page.locator(`[data-account="${name}"]`);
          await row.locator(".ai-accounts__name").getByText(name).waitFor();
          await row
            .locator(".people-roles__actions")
            .getByText(`Só para ${UNBROKEN}`, { exact: true })
            .waitFor();
          for (const width of [390, 320]) {
            // oxlint-disable-next-line no-await-in-loop -- one width after the other, on one page
            await page.setViewportSize({ height: 844, width });
            // oxlint-disable-next-line no-await-in-loop -- as above
            const past = await row.evaluate(
              (el) =>
                el.scrollWidth > el.clientWidth + 1 ||
                el.getBoundingClientRect().right > window.innerWidth + 1
            );
            expect({ past, width }).toStrictEqual({ past: false, width });
          }
        },
        "lang=pt&marks"
      );
    }
  );

  it.each(
    ["en", "pt", "tr"].flatMap((lang) => [
      { lang, touch: false },
      { lang, touch: true },
    ])
  )("leave the name room to be read: %o", async ({ lang, touch }) => {
    await visit(
      touch ? PHONE : WIDE,
      async (page) => {
        await page.locator('[data-runner="runner"]').waitFor();
        await page.locator('[data-state="ready"]').waitFor();
        // The link for several people, and seven invites.
        await page.locator(".people-roles__invite").nth(7).waitFor();
        const found = [];
        for (const width of [390, 560, 561, 570, 620, 680, 800, 1280]) {
          // oxlint-disable-next-line no-await-in-loop -- one width after the other, on one page
          await page.setViewportSize({ height: 844, width });
          // oxlint-disable-next-line no-await-in-loop -- as above
          found.push(...(await wrongAt(page, `${width}`)));
        }
        // Beside the list of conversations, which takes up to half of the window (sidebar-size.ts).
        await page.addStyleTag({
          content: "@media (width > 760px) { .app { padding-left: 50% } }",
        });
        for (const width of [761, 800, 900, 1024, 1280]) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await page.setViewportSize({ height: 844, width });
          // oxlint-disable-next-line no-await-in-loop -- as above
          found.push(...(await wrongAt(page, `${width} beside the list`)));
        }
        // Another system draws the same words wider.
        await page.addStyleTag({
          content: ".people-roles * { letter-spacing: 1px !important }",
        });
        for (const width of [761, 800, 900]) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await page.setViewportSize({ height: 844, width });
          // oxlint-disable-next-line no-await-in-loop -- as above
          found.push(...(await wrongAt(page, `${width}, in wide letters`)));
        }
        expect(found).toStrictEqual([]);
      },
      `lang=${lang}&marks`
    );
  });
});
