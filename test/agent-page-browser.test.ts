// An agent's page longer than the window, in a real browser and in the app itself (test/fixtures/agent-page.ts), with
// something to save. When someone else saved the same agent meanwhile, letting theirs stay leaves the page where it was,
// with the keyboard on the note that says so. The keyboard goes along the bar without moving the page, and the line being
// typed stays above the bar. Once the bar goes, saved or discarded, who was in it is on the open tab. What the "?" by a
// title says opens where the page has room for it. Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AGENT_LIMITS } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { Agent } from "../src/shared/types";
import type {
  AnswerSaves,
  HoldSaves,
  OtherSaves,
  RefuseSaves,
} from "./fixtures/agent-page";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";
import { bubbleOf } from "./helpers/help-bubble";
import { untilStill } from "./helpers/still-page";

declare global {
  interface Window {
    answerSaves: AnswerSaves;
    holdSaves: HoldSaves;
    otherSaves: OtherSaves;
    refuseSaves: RefuseSaves;
  }
}

const FIXTURE = "test/fixtures/agent-page.ts";
// As long as the page takes a change for unread (READ_MS in src/renderer/src/components/AgentChanged.tsx).
const READ_MS = 500;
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
vi.setConfig({ hookTimeout: 120_000, testTimeout: 120_000 });
setLang("en");

let serve: Awaited<ReturnType<typeof fixturePage>>;

// `pace` is how fast what moves in the page goes: at 0.1 it takes ten times as
// long.
const visit = async (
  width: number,
  check: (page: Page) => Promise<void>,
  height = 800,
  pace = 1
): Promise<void> => {
  const page = await browser!.newPage({ viewport: { height, width } });
  page.setDefaultTimeout(60_000);
  if (pace !== 1) {
    const session = await page.context().newCDPSession(page);
    await session.send("Animation.enable");
    await session.send("Animation.setPlaybackRate", { playbackRate: pace });
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await untilReady(page, "agent to change", async () => {
      await page.goto(`${FIXTURE_PAGE}#/agent/lia`);
      await page.getByLabel(L("ui.pages.role"), { exact: true }).waitFor();
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    // The page rises 4px into place, and until it lands .main overflows by what
    // is left of the rise. On a busy machine it lands late.
    await untilStill(page);
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};
// How far the page is scrolled, and what holds it: that one has no bar, so
// whoever is there can't bring it back.
const placeOf = async (
  page: Page
): Promise<{ at: number; held: { at: number; more: number } }> =>
  await page.evaluate(() => {
    const [holder, scroller] = [".main", ".page__scroll"].map((at) =>
      document.querySelector(at)!
    );
    return {
      at: scroller!.scrollTop,
      held: {
        at: holder!.scrollTop,
        more: holder!.scrollHeight - holder!.clientHeight,
      },
    };
  });

// With the mouse, right where it is. Playwright's own click scrolls to it first,
// though the bar it is in is always in view, and that alone moves the page.
const press = async (page: Page, button: Locator): Promise<void> => {
  const { height, width, x, y } = (await button.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
};

const BAR = ".agent-page__save";
// Where Tab stops in the bar: its buttons, and what someone else made of a field.
const STOPS = `${BAR} :is(button, [tabindex="0"])`;
const LONG = "Say the price.\n".repeat(30);
// Why each channel, skill and service of a save was refused, all in one.
const REFUSAL =
  "Support: this channel was archived meanwhile. Sales: only who manages the channel may change this. Follow up: this skill is not in the team any more. Calendar: the service asks for its password again. Drive: the service did not answer, and nothing was changed there.";
// What someone else made of the fields being changed.
const THEIRS = {
  "a change of theirs": { role: "Buys" },
  "long instructions of theirs": { instructions: LONG },
  "only its buttons": {},
  "several beside a refusal": { handle: "bia", name: "Bia", role: "Buys" },
  // More than the bar shows at once.
  "several of theirs": {
    handle: "bia",
    instructions: LONG,
    name: "Bia",
    role: "Buys",
  },
  "three of theirs": { instructions: LONG, name: "Bia", role: "Buys" },
} satisfies Record<string, Partial<Agent>>;
type Bar = keyof typeof THEIRS;
const change = async (page: Page, bar: Bar): Promise<void> => {
  const theirs: Partial<Agent> = THEIRS[bar];
  if (bar !== "long instructions of theirs") {
    await page.getByLabel(L("ui.pages.role"), { exact: true }).fill("Sells");
  }
  if (theirs.name !== undefined) {
    await page.getByLabel(L("ui.pages.name"), { exact: true }).fill("Nia");
  }
  if (theirs.handle !== undefined) {
    await page.getByLabel("@handle", { exact: true }).fill("nia");
  }
  if (theirs.instructions !== undefined) {
    await page
      .getByLabel(L("ui.postgresAgents.instructions"), { exact: true })
      .press("a");
  }
  if (bar === "only its buttons") {
    await page.locator(BAR).waitFor();
    return;
  }
  if (bar === "several beside a refusal") {
    await page.evaluate((why) => {
      window.refuseSaves(why);
    }, REFUSAL);
    await page
      .locator(BAR)
      .getByRole("button", { name: L("ui.dialogs.save") })
      .click();
    await page.locator(BAR).getByText(REFUSAL).waitFor();
  }
  await page.evaluate((what) => {
    window.otherSaves(what);
  }, theirs);
  await page
    .getByRole("button", { name: L("ui.agentPage.keepTheirs") })
    .nth(Object.keys(theirs).length - 1)
    .waitFor({ state: "attached" });
};
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.evaluate((to) => {
    document.querySelector(".page__scroll")!.scrollTop = to;
  }, top);
};
// A key, and the frame that shows what it did.
const key = async (page: Page, name: string): Promise<void> => {
  await page.keyboard.press(name);
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      })
  );
};
// Where the page is, which stop of the bar has the keyboard, and whether all of
// that stop shows, with the ring around it: in the bar, and in whatever scrolls
// inside it.
const stopOf = async (
  page: Page
): Promise<{ at: number; shown: boolean; stop: number }> =>
  await page.evaluate(
    ({ bar, stops }) => {
      const on = document.activeElement!;
      const box = on.getBoundingClientRect();
      const { outlineOffset, outlineWidth } = getComputedStyle(on);
      const ring =
        Number(outlineOffset.replace("px", "")) +
        Number(outlineWidth.replace("px", ""));
      let shown = ring > 0;
      for (
        let around = on.parentElement;
        around !== null;
        around = around.parentElement
      ) {
        if (
          around.matches(bar) ||
          getComputedStyle(around).overflowY !== "visible"
        ) {
          const { bottom, top } = around.getBoundingClientRect();
          shown &&=
            box.top - ring >= top - 1 && box.bottom + ring <= bottom + 1;
        }
      }
      return {
        at: document.querySelector(".page__scroll")!.scrollTop,
        shown,
        stop: [...document.querySelectorAll(stops)].indexOf(on),
      };
    },
    { bar: BAR, stops: STOPS }
  );
// How far above the bar, and above the end of the window, a row of the
// instructions ends.
const roomUnder = async (
  field: Locator,
  row: number
): Promise<{ bar: number; end: number }> =>
  await field.evaluate(
    (text, { bar, rows }) => {
      const { lineHeight, paddingTop } = getComputedStyle(text);
      const end =
        text.getBoundingClientRect().top +
        text.clientTop +
        Number(paddingTop.replace("px", "")) +
        rows * Number(lineHeight.replace("px", ""));
      return {
        bar: document.querySelector(bar)!.getBoundingClientRect().top - end,
        end: innerHeight - end,
      };
    },
    { bar: BAR, rows: row + 1 }
  );

// What has the keyboard, whether that shows, and how far the page is scrolled.
const keyboardAt = async (
  page: Page
): Promise<{ at: number; on: string | null; ring: boolean }> =>
  await page.evaluate(() => {
    const on = document.activeElement!;
    const { boxShadow, outlineStyle } = getComputedStyle(on);
    return {
      at: document.querySelector(".page__scroll")!.scrollTop,
      on: on === document.body ? null : on.textContent,
      ring: boxShadow !== "none" || outlineStyle !== "none",
    };
  });
// Something to save, further down the page, with the keyboard in the last field.
const typeRole = async (page: Page): Promise<void> => {
  await page.getByLabel(L("ui.pages.role"), { exact: true }).fill("Sells");
  await page.locator(BAR).waitFor();
  await page
    .getByLabel(L("ui.postgresAgents.instructions"), { exact: true })
    .evaluate((text: HTMLTextAreaElement) => {
      text.setSelectionRange(0, 0);
      text.focus({ preventScroll: true });
    });
  await scrollTo(page, 300);
};
const barGoes = async (page: Page): Promise<void> => {
  await page.locator(BAR).waitFor({ state: "detached" });
  await page.evaluate(
    async () =>
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(resolve);
        });
      })
  );
};
// An agent's name goes in the title of its instructions, by the "?" that explains them: a short one, and the longest
// there may be, with and without spaces.
const LONGEST = "Customer support in the second half year";
const NAMES = ["Lia", LONGEST, "Customersupportinthesecondhalfoftheyears"];
const helped = (page: Page): Locator =>
  page.locator(".lgroup", { has: page.locator(".help-tip") });
const rename = async (page: Page, name: string): Promise<void> => {
  await page.evaluate((to) => {
    window.otherSaves({ name: to });
  }, name);
  await helped(page)
    .getByRole("heading", {
      exact: true,
      name: L("ui.pages.whatNameDoes", { hasName: true, name }),
    })
    .waitFor();
};
// Hides the sidebar, or brings it back, with no press of the mouse, which would close what is open.
const flipSidebar = async (page: Page): Promise<void> => {
  const hidden = page.locator(".app.is-collapsed");
  const was = await hidden.count();
  await page.keyboard.press("ControlOrMeta+Shift+B");
  await hidden.waitFor({ state: was === 0 ? "attached" : "detached" });
  await untilStill(page);
};
// Once the page has taken in what changed, all of what the "?" says shows. The page draws that a frame later, or more on
// a busy machine.
const isInside = async (page: Page): Promise<void> => {
  await untilStill(page);
  await expect
    .poll(async () => await bubbleOf(helped(page)), { timeout: 10_000 })
    .toMatchObject({ faults: [] });
};
const isBeside = async (page: Page): Promise<void> => {
  await untilStill(page);
  await expect
    .poll(async () => await bubbleOf(helped(page)), { timeout: 10_000 })
    .toStrictEqual({ at: [24, -9], faults: [] });
};
const ENDS = [
  { ends: "saved", tabs: 2, with: "ui.dialogs.save" },
  { ends: "discarded", tabs: 1, with: "ui.teams.discard" },
];

describe.skipIf(!browser)("an agent's page longer than the window", () => {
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

  it("is measured in its place, however long it takes to get there", async () => {
    await visit(
      1280,
      async (page) => {
        await expect(placeOf(page)).resolves.toStrictEqual({
          at: 0,
          held: { at: 0, more: 0 },
        });
        // It did come in slowly: what moves goes by a clock behind the page's.
        const pace = await page.evaluate(
          () => Number(document.timeline.currentTime) / performance.now()
        );
        expect(pace).toBeLessThan(0.5);
      },
      800,
      0.1
    );
  });

  it.each([
    { bar: "goes", from: "the top", width: 1280 },
    { bar: "stays", from: "the top", width: 1280 },
    { bar: "goes", from: "further down", width: 1280 },
    { bar: "goes", from: "the top", width: 390 },
    { bar: "stays", from: "the top", width: 390 },
    { bar: "goes", from: "further down", width: 390 },
  ])(
    "stays where it was when theirs stays, from $from at $width, when the bar $bar",
    async ({ bar, from, width }) => {
      await visit(width, async (page) => {
        await page
          .getByLabel(L("ui.pages.role"), { exact: true })
          .fill("Sells");
        if (bar === "stays") {
          await page
            .getByLabel(L("ui.pages.name"), { exact: true })
            .fill("Bia");
        }
        await page.evaluate(() => {
          window.otherSaves({ role: "Buys" });
        });
        const keep = page.getByRole("button", {
          name: L("ui.agentPage.keepTheirs"),
        });
        await keep.waitFor();
        const shown = await page.evaluate(() => performance.now());
        const at = from === "the top" ? 0 : 300;
        await page.evaluate((top) => {
          document.querySelector(".page__scroll")!.scrollTop = top;
        }, at);
        await page.waitForFunction(
          ({ ms, since }) => performance.now() - since >= ms,
          { ms: READ_MS, since: shown }
        );
        const held = { at: 0, more: 0 };
        await expect(placeOf(page)).resolves.toStrictEqual({ at, held });

        await press(page, keep);
        // The note has the keyboard, and is there for a screen reader to say.
        const said = page.getByRole("status").filter({
          hasText: L("ui.agentPage.keptTheirs", { field: L("ui.pages.role") }),
        });
        await said.and(page.locator(":focus")).waitFor({ state: "attached" });
        await expect(page.locator(".agent-page__save").count()).resolves.toBe(
          bar === "stays" ? 1 : 0
        );
        await expect(placeOf(page)).resolves.toStrictEqual({ at, held });

        // A screen reader brings it into view: what moves is what can be scrolled back.
        await said.evaluate((note) => {
          note.scrollIntoView();
        });
        const brought = await placeOf(page);
        expect(brought.held).toStrictEqual(held);
        expect(brought.at).toBeGreaterThan(at);
      });
    }
  );

  it.each<{ bar: Bar; height: number; width: number }>([
    { bar: "only its buttons", height: 800, width: 1280 },
    { bar: "a change of theirs", height: 800, width: 1280 },
    { bar: "several of theirs", height: 800, width: 1280 },
    { bar: "only its buttons", height: 800, width: 390 },
    { bar: "a change of theirs", height: 800, width: 390 },
    { bar: "several of theirs", height: 800, width: 390 },
    // A phone on its side.
    { bar: "several of theirs", height: 390, width: 844 },
    // Where the refusal and the buttons take all of the bar.
    { bar: "several beside a refusal", height: 480, width: 320 },
  ])(
    "stays where it was as Tab goes along the bar, at $width by $height, with $bar",
    async ({ bar, height, width }) => {
      const check = async (page: Page): Promise<void> => {
        await change(page, bar);
        const stops = await page.locator(STOPS).count();
        // From the last field, at its first line.
        await page
          .getByLabel(L("ui.postgresAgents.instructions"), { exact: true })
          .evaluate((text: HTMLTextAreaElement) => {
            text.setSelectionRange(0, 0);
            text.focus({ preventScroll: true });
          });
        await scrollTo(page, 300);
        const forth = Array.from({ length: stops }, (_, stop) => stop);
        const back = forth.slice(0, -1).toReversed();
        const went: Awaited<ReturnType<typeof stopOf>>[] = [];
        for (const name of [
          ...forth.map(() => "Tab"),
          ...back.map(() => "Shift+Tab"),
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          await key(page, name);
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          went.push(await stopOf(page));
        }
        expect(went).toStrictEqual(
          [...forth, ...back].map((stop) => ({ at: 300, shown: true, stop }))
        );
      };
      await visit(width, check, height);
    }
  );

  it("shows a long refusal and Save at once on a narrow phone, under what they made of the fields", async () => {
    await visit(
      320,
      async (page) => {
        await change(page, "several beside a refusal");
        const bar = (await page.locator(BAR).boundingBox())!;
        for (const what of [
          page.locator(BAR).getByText(REFUSAL),
          page.locator(STOPS).last(),
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          const box = (await what.boundingBox())!;
          expect(box.y).toBeGreaterThan(bar.y);
          expect(box.y + box.height).toBeLessThan(bar.y + bar.height);
        }
      },
      720
    );
  });

  it.each<{ bar: Bar; height: number; width: number }>([
    { bar: "only its buttons", height: 800, width: 1280 },
    { bar: "a change of theirs", height: 800, width: 1280 },
    { bar: "only its buttons", height: 800, width: 390 },
    { bar: "a change of theirs", height: 800, width: 390 },
    // Windows that are low, or narrow, for all that the bar may have to show.
    { bar: "a change of theirs", height: 500, width: 1280 },
    { bar: "three of theirs", height: 500, width: 1280 },
    { bar: "a change of theirs", height: 844, width: 390 },
    { bar: "three of theirs", height: 844, width: 390 },
    { bar: "a change of theirs", height: 500, width: 390 },
    { bar: "long instructions of theirs", height: 500, width: 390 },
    { bar: "three of theirs", height: 500, width: 390 },
    { bar: "several beside a refusal", height: 500, width: 390 },
  ])(
    "keeps the line being typed above the bar, at $width by $height, with $bar",
    async ({ bar, height, width }) => {
      const check = async (page: Page): Promise<void> => {
        await change(page, bar);
        const field = page.getByLabel(L("ui.postgresAgents.instructions"), {
          exact: true,
        });
        await field.evaluate((text: HTMLTextAreaElement) => {
          text.setSelectionRange(0, 0);
          text.focus({ preventScroll: true });
        });
        await scrollTo(page, 0);
        let row = 0;
        const room: number[] = [];
        // How far above the end of the window the line was whenever the page moved.
        const movedAt: number[] = [];
        let { at } = await placeOf(page);
        // Past the end of the window, and then new lines there.
        for (const name of [
          ...Array.from({ length: 40 }, () => "ArrowDown"),
          "Enter",
          "Enter",
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          await key(page, name);
          row += 1;
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          const under = await roomUnder(field, row);
          room.push(under.bar);
          // oxlint-disable-next-line no-await-in-loop -- one key after the other
          const now = await placeOf(page);
          if (now.at !== at) {
            movedAt.push(under.end - (now.at - at));
            ({ at } = now);
          }
        }
        // It moves, and never before the line is past the middle of the window.
        expect(movedAt).not.toStrictEqual([]);
        expect(Math.max(...movedAt)).toBeLessThanOrEqual(height / 2);

        // Behind the bar, it comes back with the next letter, and with the keyboard
        // on its way back from the bar.
        const behind = async (): Promise<void> => {
          const { at: from } = await placeOf(page);
          const { bar: over } = await roomUnder(field, row);
          await scrollTo(page, from - over - 20);
          const { bar: covered } = await roomUnder(field, row);
          expect(covered).toBeLessThan(0);
        };
        await behind();
        await key(page, "a");
        const typed = await roomUnder(field, row);
        await page
          .locator(STOPS)
          .first()
          .evaluate((stop: HTMLElement) => {
            stop.focus({ preventScroll: true });
          });
        await behind();
        await key(page, "Shift+Tab");
        await field.and(page.locator(":focus")).waitFor();
        const returned = await roomUnder(field, row);
        expect(
          Math.min(...room, typed.bar, returned.bar)
        ).toBeGreaterThanOrEqual(0);
      };
      await visit(width, check, height);
    }
  );

  it.each([1280, 390])(
    "says under each channel it leads that no agent will answer there, at %i",
    async (width) => {
      await visit(width, async (page) => {
        await page
          .getByRole("tab", { name: L("ui.pages.channelsAndSkills") })
          .click();
        const rowOf = (name: string): Locator =>
          page.locator(`[data-pick="channel:${name}"]`);
        const heightOf = async (name: string): Promise<number> =>
          (await rowOf(name).boundingBox())!.height;
        // Until then, the place where it comes takes no room.
        await expect(heightOf("sales")).resolves.toBeCloseTo(
          await heightOf("stock"),
          1
        );
        const isSaidUnder = async (name: string): Promise<void> => {
          const words = L("ui.agentPage.nobodyAnswers", {
            channel: `#${name}`,
          });
          const said = rowOf(name).getByRole("status");
          await expect(said.textContent()).resolves.toBe(words);
          // What the browser gives a screen reader with the switch.
          const described = rowOf(name).getByRole("switch", {
            description: words,
          });
          await expect(described.count()).resolves.toBe(1);
          // Under the name and the switch, inside the row and the window.
          const row = (await rowOf(name).boundingBox())!;
          const box = (await said.boundingBox())!;
          const toggle = (await described.boundingBox())!;
          expect(box.y).toBeGreaterThanOrEqual(toggle.y + toggle.height);
          expect(box.x).toBeGreaterThanOrEqual(row.x);
          expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width);
          expect(row.x + row.width).toBeLessThanOrEqual(width);
        };
        const long = "questions-from-customers-of-the-new-store";
        await rowOf("stock").getByRole("switch").click();
        await rowOf("sales").getByRole("switch").click();
        await rowOf(long).getByRole("switch").click();
        await isSaidUnder("sales");
        await isSaidUnder(long);
        await expect(rowOf("stock").getByRole("status").count()).resolves.toBe(
          0
        );
        await rowOf("sales").getByRole("switch").click();
        await expect(
          rowOf("sales").getByRole("status").textContent()
        ).resolves.toBe("");
        await expect(heightOf("sales")).resolves.toBeCloseTo(
          await heightOf("stock"),
          1
        );
      });
    }
  );

  it.each([761, 800, 900, 1024, 1100, 1280])(
    'shows all of what the "?" by the title says in a window of %i, with the sidebar and without it',
    async (width) => {
      await visit(width, async (page) => {
        const ask = helped(page).locator("summary");
        const said: Record<string, string[]> = {};
        for (const sidebar of ["with", "without"]) {
          for (const name of NAMES) {
            // oxlint-disable no-await-in-loop -- one is open at a time
            await rename(page, name);
            await ask.click();
            await untilStill(page);
            const { faults } = await bubbleOf(helped(page));
            said[`${sidebar} the sidebar, ${name}`] = faults;
            await ask.click();
            // oxlint-enable no-await-in-loop
          }
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          await flipSidebar(page);
        }
        const cases = Object.keys(said);
        expect(cases).toHaveLength(2 * NAMES.length);
        expect(said).toStrictEqual(
          Object.fromEntries(cases.map((one) => [one, []]))
        );
      });
    }
  );

  it('opens what the "?" says beside it where a computer has room', async () => {
    await visit(1280, async (page) => {
      const ask = helped(page).locator("summary");
      const places: [number, number][] = [];
      const open = async (): Promise<void> => {
        await ask.click();
        await untilStill(page);
        const { at } = await bubbleOf(helped(page));
        places.push(at);
        await ask.click();
      };
      await open();
      await flipSidebar(page);
      for (const name of NAMES) {
        // oxlint-disable no-await-in-loop -- one is open at a time
        await rename(page, name);
        await open();
        // oxlint-enable no-await-in-loop
      }
      expect(places).toStrictEqual(["Lia", ...NAMES].map(() => [24, -9]));
    });
  });

  it('keeps what the "?" says inside the page as its name, the window and the sidebar change', async () => {
    expect(LONGEST).toHaveLength(AGENT_LIMITS.name);
    await visit(1100, async (page) => {
      await helped(page).locator("summary").click();
      await isBeside(page);
      // Someone else gives the agent a long name.
      await rename(page, LONGEST);
      await isInside(page);
      await flipSidebar(page);
      await page.setViewportSize({ height: 800, width: 1280 });
      await isBeside(page);
      await page.setViewportSize({ height: 800, width: 800 });
      await isInside(page);
      await page.setViewportSize({ height: 800, width: 1100 });
      await flipSidebar(page);
      await isInside(page);
      await flipSidebar(page);
      await page.setViewportSize({ height: 800, width: 1280 });
      await isBeside(page);
      // What takes room at the right of the page, as its scrollbar does.
      await page.addStyleTag({
        content: ".page__scroll { border-right: 480px solid }",
      });
      await isInside(page);
    });
  });

  describe.each([1280, 390])("once the bar goes, at %i", (width) => {
    it.each(ENDS)(
      "has who uses the keyboard on the open tab when it is $ends, where the page was",
      async ({ ends, tabs }) => {
        await visit(width, async (page) => {
          await typeRole(page);
          for (let went = 0; went < tabs; went += 1) {
            // oxlint-disable-next-line no-await-in-loop -- one key after the other
            await key(page, "Tab");
          }
          await key(page, "Enter");
          await barGoes(page);
          await expect(keyboardAt(page)).resolves.toStrictEqual({
            at: 300,
            on: L("ui.pages.profile"),
            ring: true,
          });
          // Nothing is over it: the tabs stay at the top as the page scrolls.
          const tab = page.getByRole("tab", { selected: true });
          await expect(
            tab.evaluate((on) => {
              const { height, width: wide, x, y } = on.getBoundingClientRect();
              return document
                .elementFromPoint(x + wide / 2, y + height / 2)
                ?.isSameNode(on);
            })
          ).resolves.toBeTruthy();
          await expect(
            page
              .getByRole("status")
              .filter({ hasText: L("ui.pages.saved") })
              .count()
          ).resolves.toBe(ends === "saved" ? 1 : 0);
          await key(page, "Tab");
          await expect(keyboardAt(page)).resolves.toMatchObject({
            on: L("ui.pages.channelsAndSkills"),
          });
        });
      }
    );

    it.each(ENDS)(
      "shows no ring to who uses the mouse when it is $ends, where the page was",
      async ({ with: label }) => {
        await visit(width, async (page) => {
          await typeRole(page);
          await press(
            page,
            page.locator(BAR).getByRole("button", { name: L(label) })
          );
          await barGoes(page);
          await expect(keyboardAt(page)).resolves.toMatchObject({
            at: 300,
            ring: false,
          });
        });
      }
    );

    it("doesn't move a page too low to show the tabs", async () => {
      await visit(
        width,
        async (page) => {
          await typeRole(page);
          await scrollTo(page, 0);
          await press(page, page.locator(STOPS).first());
          await barGoes(page);
          await expect(keyboardAt(page)).resolves.toStrictEqual({
            at: 0,
            on: L("ui.pages.profile"),
            ring: false,
          });
        },
        260
      );
    });

    it("leaves the keyboard in the field they went on to while it was saved", async () => {
      await visit(width, async (page) => {
        await typeRole(page);
        await page.evaluate(() => {
          window.holdSaves();
        });
        await key(page, "Tab");
        await key(page, "Tab");
        await key(page, "Enter");
        const field = page.getByLabel(L("ui.postgresAgents.instructions"), {
          exact: true,
        });
        // Past the buttons, which are off meanwhile.
        await key(page, "Shift+Tab");
        await field.and(page.locator(":focus")).waitFor();
        await page.evaluate(() => {
          window.answerSaves();
        });
        await barGoes(page);
        await expect(
          field.evaluate((on) => on.isSameNode(document.activeElement))
        ).resolves.toBeTruthy();
      });
    });
  });
});
