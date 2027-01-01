// The texts of a file of agents, read from the keyboard before they come in or are downloaded, in a real browser
// (test/fixtures/agent-file-text.tsx). Each is in a fold, some closed at first. Chromium puts a box that scrolls on Tab's
// way by itself, which not every browser does: besides where Tab stops, this reads whether the page asked for it.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped, and
// test/agent-transfer-ui.test.tsx has the rule.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentFilePreview } from "../src/shared/agent-transfer";
import { L, setLang } from "../src/shared/lang";
import type { Files } from "./fixtures/agent-file-text";
import { closeBrowser } from "./helpers/close-browser";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

declare global {
  interface Window {
    files: Files;
  }
}

const FIXTURE = "test/fixtures/agent-file-text.tsx";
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
  expect: { poll: { timeout: 10_000 } },
  hookTimeout: 120_000,
  testTimeout: 60_000,
});
setLang("en");

const CLOSE = L("ui.modal.close");
const BACK = L("ui.newAgent.back");
const PREPARE = L("ui.agentTransfer.prepare");
const FILE = L("ui.agentTransfer.seeFile");
const INSTRUCTIONS = L("ui.postgresAgents.instructions");
const ASKS = L("ui.agentTransfer.routinePrompt");
const SKILL = `${L("ui.agentTransfer.skills")}: week`;
const DESK = `${INSTRUCTIONS}: Desk 2`;
const FARO = `${INSTRUCTIONS}: Faro`;
const DAILY = `${ASKS}: Daily, ${L("ui.agentTransfer.routineAlone", { agent: "Faro" })}`;

const lines = (many: number): string =>
  Array.from({ length: many }, (_, at) => `${at}. Read the numbers.`).join(
    "\n"
  );
const SHORT = "Wait.";
const LONG = lines(60);
// Whole in its box where the window is wide, and in too many lines for it on a narrow phone.
const WIDE = "Read the numbers of the week and send them. ".repeat(16).trim();

const agent = (
  name: string,
  instructions: string
): AgentFilePreview["agents"][number] => ({
  effort: "low",
  handle: name.toLowerCase().replace(" ", "-"),
  instructions,
  look: { color: "sky" },
  name,
  role: "",
  skills: [],
});
// What comes in the file: of two agents, a skill and a routine, by what each says.
const file = ({
  asks = SHORT,
  desk = SHORT,
  faro = SHORT,
  skill = SHORT,
}: Partial<
  Record<"asks" | "desk" | "faro" | "skill", string>
>): AgentFilePreview => ({
  agents: [agent("Desk 2", desk), agent("Faro", faro)],
  left: [],
  once: true,
  plan: "",
  routines: [
    {
      agent: "Faro",
      name: "Daily",
      prompt: asks,
      schedule: { days: [1], time: "09:00" },
      shared: false,
    },
  ],
  skills: [{ body: skill, description: "Every week.", name: "week" }],
});

let serve: Awaited<ReturnType<typeof fixturePage>>;

// Two frames: the page has measured its boxes, and shows what it made of that.
const measured = async (page: Page): Promise<void> => {
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      })
  );
};
// In its window, or as the owner's first setup shows it.
const comes = async (
  page: Page,
  preview: AgentFilePreview,
  where: "comes" | "first" = "comes"
): Promise<void> => {
  await page.evaluate(
    ([brought, place]) => {
      window.files[place](brought);
    },
    [preview, where] as const
  );
  await page.getByRole("button", { exact: true, name: BACK }).waitFor();
  await measured(page);
};
const goes = async (page: Page, text: string): Promise<void> => {
  await page.evaluate((whole) => {
    window.files.goes({
      agents: ["Desk"],
      findings: [],
      more: false,
      skills: [],
      text: whole,
    });
  }, text);
  await page.getByRole("button", { exact: true, name: PREPARE }).click();
  await page.getByRole("button", { exact: true, name: BACK }).waitFor();
  await measured(page);
};

const visit = async (
  check: (page: Page) => Promise<void>,
  colorScheme: "dark" | "light" = "light"
): Promise<void> => {
  const page = await browser!.newPage({
    colorScheme,
    viewport: { height: 900, width: 1000 },
  });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "files", async () => {
      await page.goto(FIXTURE_PAGE);
      await page.waitForFunction(() => "files" in window);
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.context().close();
  }
};

const boxOf = (page: Page, name: string): Locator =>
  page.locator(`pre[aria-label="${name}"]`);

// Whether the page itself puts the box on Tab's way.
const asked = async (page: Page, name: string): Promise<boolean> =>
  (await boxOf(page, name).getAttribute("tabindex")) === "0";

const at = async (page: Page): Promise<string> =>
  await page.evaluate(() => {
    const on = document.activeElement;
    return (
      on?.getAttribute("aria-label") ??
      on?.getAttribute("title") ??
      on?.textContent ??
      ""
    );
  });
// Everywhere Tab stops between the window's first button and the one that goes back, by name.
const stops = async (page: Page): Promise<string[]> => {
  await page.getByRole("button", { exact: true, name: CLOSE }).focus();
  const names: string[] = [];
  while (names.length < 20) {
    // oxlint-disable-next-line no-await-in-loop -- one key after the other
    await page.keyboard.press("Tab");
    // oxlint-disable-next-line no-await-in-loop -- one key after the other
    const name = await at(page);
    if (name === BACK) {
      break;
    }
    names.push(name);
  }
  return names;
};

// Opens or closes the fold of a text from the keyboard.
const turn = async (page: Page, fold: string): Promise<void> => {
  await page.locator("summary", { hasText: fold }).focus();
  await page.keyboard.press("Enter");
  await measured(page);
};

// From the top to the end of the box the keyboard is on.
const readThrough = async (page: Page, name: string): Promise<void> => {
  const box = boxOf(page, name);
  const above = async (): Promise<number> =>
    await box.evaluate((el) => el.scrollTop);
  const below = async (): Promise<number> =>
    await box.evaluate(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop
    );
  await expect(at(page)).resolves.toBe(name);
  await expect(above()).resolves.toBe(0);
  // A key pressed while the box still slides from the last one may be lost to the browser, on a busy machine.
  await box.evaluate((el) => {
    el.addEventListener(
      "scrollend",
      () => {
        el.dataset.rested = "";
      },
      { once: true }
    );
  });
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => await box.getAttribute("data-rested")).toBe("");
  await expect(above()).resolves.toBeGreaterThan(0);
  await page.keyboard.press("End");
  // The browser rounds the heights, so that up to a pixel is left at the end.
  await expect.poll(below).toBeLessThanOrEqual(1);
};

// Of two colors as a browser gives them, "rgb(217, 88, 26)".
const luminance = (color: string): number => {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/gu) ?? [])
    .map((part) => Number(part) / 255)
    .map((v) => (v <= 0.04 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (one: string, other: string): number => {
  const [dim = 0, bright = 0] = [one, other]
    .map(luminance)
    .toSorted((a, b) => a - b);
  return (bright + 0.05) / (dim + 0.05);
};

describe.skipIf(!browser)("a file of agents, from the keyboard", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  afterAll(async () => {
    await closeBrowser(browser);
  });

  it("has each text longer than its box on Tab's way, and the arrows go through it", async () => {
    await visit(async (page) => {
      await comes(page, file({ asks: LONG, desk: LONG }));
      await expect.poll(async () => await asked(page, DESK)).toBeTruthy();
      await expect.poll(async () => await asked(page, DAILY)).toBeTruthy();
      // The other agent's instructions show whole.
      await expect(asked(page, FARO)).resolves.toBeFalsy();
      await expect(stops(page)).resolves.toStrictEqual([
        INSTRUCTIONS,
        DESK,
        INSTRUCTIONS,
        "week",
        ASKS,
        DAILY,
      ]);
      for (const [fold, name] of [
        [INSTRUCTIONS, DESK],
        [ASKS, DAILY],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await page.locator("summary", { hasText: fold }).first().focus();
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await page.keyboard.press("Tab");
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await readThrough(page, name);
      }
    });
  });

  it("has a closed text on Tab's way only while it is open", async () => {
    await visit(async (page) => {
      await comes(page, file({ skill: LONG }));
      const closed = [INSTRUCTIONS, INSTRUCTIONS, "week", ASKS];
      const open = [INSTRUCTIONS, INSTRUCTIONS, "week", SKILL, ASKS];
      await expect(stops(page)).resolves.toStrictEqual(closed);
      for (const _ of ["at first", "again"]) {
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await turn(page, "week");
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect.poll(async () => await asked(page, SKILL)).toBeTruthy();
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect(stops(page)).resolves.toStrictEqual(open);
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await turn(page, "week");
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect(stops(page)).resolves.toStrictEqual(closed);
      }
      await turn(page, "week");
      await page.keyboard.press("Tab");
      await readThrough(page, SKILL);
    });
  });

  it("has a text that shows whole off Tab's way, also once closed and opened again", async () => {
    await visit(async (page) => {
      await comes(page, file({}));
      const folds = [INSTRUCTIONS, INSTRUCTIONS, "week", ASKS];
      await expect(stops(page)).resolves.toStrictEqual(folds);
      for (const _ of ["open", "closed", "open again"]) {
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await turn(page, "week");
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await turn(page, ASKS);
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect(stops(page)).resolves.toStrictEqual(folds);
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect(asked(page, SKILL)).resolves.toBeFalsy();
        // oxlint-disable-next-line no-await-in-loop -- opened and closed, one after the other
        await expect(asked(page, DAILY)).resolves.toBeFalsy();
      }
    });
  });

  it("has no text that shows whole on Tab's way, whatever its lines add up to", async () => {
    const [daily] = file({}).routines ?? [];
    // From one line to as many as a box shows: some add up to a part of a pixel.
    const names = Array.from({ length: 11 }, (_, of) => `${of + 1} lines`);
    await visit(async (page) => {
      await comes(page, {
        ...file({ desk: LONG }),
        routines: names.map((name, of) => ({
          ...daily!,
          name,
          prompt: lines(of + 1),
        })),
      });
      // The page has said which ones scroll.
      await expect.poll(async () => await asked(page, DESK)).toBeTruthy();
      const boxes = await page
        .locator(`pre[aria-label^="${ASKS}"]`)
        .evaluateAll((all) =>
          all.map((el) => ({
            // As tall as it gets, 240 px, but for its border.
            full: el.clientHeight >= 238,
            tab: el.getAttribute("tabindex"),
          }))
        );
      expect(boxes).toStrictEqual(
        names.map(() => ({ full: false, tab: null }))
      );
    });
  });

  it("puts a text on Tab's way when the window gets too narrow for it, and off once it is wide again", async () => {
    await visit(async (page) => {
      await comes(page, file({ desk: WIDE }));
      const folds = [INSTRUCTIONS, INSTRUCTIONS, "week", ASKS];
      await expect(asked(page, DESK)).resolves.toBeFalsy();
      await expect(stops(page)).resolves.toStrictEqual(folds);
      await page.setViewportSize({ height: 900, width: 320 });
      await expect.poll(async () => await asked(page, DESK)).toBeTruthy();
      await expect(stops(page)).resolves.toStrictEqual([
        INSTRUCTIONS,
        DESK,
        ...folds.slice(1),
      ]);
      await page.setViewportSize({ height: 900, width: 1000 });
      await expect.poll(async () => await asked(page, DESK)).toBeFalsy();
      await expect(stops(page)).resolves.toStrictEqual(folds);
    });
  });

  it("has the whole file on Tab's way once it is opened, before the download", async () => {
    await visit(async (page) => {
      await goes(page, LONG);
      await expect(stops(page)).resolves.toStrictEqual([FILE]);
      await turn(page, FILE);
      await expect.poll(async () => await asked(page, FILE)).toBeTruthy();
      // The fold and its text have the same name.
      await expect(stops(page)).resolves.toStrictEqual([FILE, FILE]);
      await page.locator("summary", { hasText: FILE }).focus();
      await page.keyboard.press("Tab");
      await expect(
        boxOf(page, FILE).evaluate((el) => el === document.activeElement)
      ).resolves.toBeTruthy();
      await readThrough(page, FILE);
    });
  });

  it("reads the same in the owner's first setup", async () => {
    await visit(async (page) => {
      await comes(page, file({ asks: LONG, desk: LONG }), "first");
      for (const [fold, name] of [
        [INSTRUCTIONS, DESK],
        [ASKS, DAILY],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await expect.poll(async () => await asked(page, name)).toBeTruthy();
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await page.locator("summary", { hasText: fold }).first().focus();
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await page.keyboard.press("Tab");
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await readThrough(page, name);
      }
      await expect(asked(page, FARO)).resolves.toBeFalsy();
    });
  });

  it("shows every space and line as written, and no word past its edge", async () => {
    const words = `Read:\n\n  - the   numbers;\n      - ${"k".repeat(400)}.\nEnd.`;
    await visit(async (page) => {
      const whole = async (name: string): Promise<void> => {
        const box = boxOf(page, name);
        // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- as laid out: without the spaces that don't show
        await expect(box.innerText()).resolves.toBe(words);
        await expect(
          box.evaluate((el) => el.scrollWidth - el.clientWidth)
        ).resolves.toBe(0);
      };
      await comes(page, file({ asks: words, desk: words, skill: words }));
      await turn(page, "week");
      for (const name of [DESK, SKILL, DAILY]) {
        // oxlint-disable-next-line no-await-in-loop -- one box after the other
        await whole(name);
      }
      await goes(page, words);
      await turn(page, FILE);
      await whole(FILE);
    });
  });

  it.each(["light", "dark"] as const)(
    "has a ring that stands out, whole, while the keyboard is on it, on the %s side",
    async (side) => {
      await visit(async (page) => {
        await comes(page, file({ asks: LONG }));
        await page.locator("summary", { hasText: ASKS }).focus();
        await page.keyboard.press("Tab");
        await expect(at(page)).resolves.toBe(DAILY);
        const ring = await boxOf(page, DAILY).evaluate((el) => {
          const look = getComputedStyle(el);
          const out = [look.outlineOffset, look.outlineWidth]
            .map((size) => Number(size.replace("px", "")))
            .reduce((all, size) => all + size);
          const box = el.getBoundingClientRect();
          // What scrolls around it cuts what goes past its sides.
          const around = el
            .closest(".agent-transfer__body")!
            .getBoundingClientRect();
          return {
            behind: look.backgroundColor,
            color: look.outlineColor,
            cut: Math.max(
              around.left - (box.left - out),
              box.right + out - around.right
            ),
            line: `${look.outlineWidth} ${look.outlineStyle}`,
          };
        });
        expect(ring.line).toBe("2px solid");
        // Less than half a pixel is only the window still settling as it opens.
        expect(ring.cut).toBeLessThan(0.5);
        expect(contrast(ring.color, ring.behind)).toBeGreaterThanOrEqual(3);
      }, side);
    }
  );
});
