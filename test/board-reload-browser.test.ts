// The board of a page that starts over or closes with something of a to-do not saved yet, in a real browser and in the
// app itself (test/fixtures/board-reload.ts). The core is here, so the page finds it as it was left. A to-do's changes
// are saved one at a time, and the one that waits its turn is only in the page: it is kept in its tab, and saved once
// the page is back, field by field, never over what another device wrote meanwhile. Playwright's Chromium when this
// machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { Method, Params } from "../src/shared/rpc";
import type { Task, TaskInput } from "../src/shared/types";
import type { CoreAnswer } from "./fixtures/board-reload";
import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const FIXTURE = "test/fixtures/board-reload.ts";
// Where the page keeps it (src/shared/tab-texts.ts).
const KEY = "tucano-to-do-saves";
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
  testTimeout: 120_000,
});
setLang("en");

const WAS = "To do: water";
const WAS_NOTES = "Only the front.";
const DAY = new Date(2027, 0, 8, 12).getTime();
const taskOf = (id: string, position: number): Task => ({
  agentId: "cedar",
  createdAt: 1,
  id,
  notes: WAS_NOTES,
  owner: "raven",
  position,
  title: `To do: ${id}`,
});

let tasks: Task[] = [];
// What was asked to be saved, in the order it came.
let asked: TaskInput[] = [];
// The saves that wait for the test, while it holds them.
let held:
  | { answer: () => void; lose: () => void; make: () => CoreAnswer }[]
  | undefined;
// The network loses the answer to every list too.
let isListLost = false;
let refusal: string | undefined;
let hear = (): void => {
  // No page is open yet.
};
const water = (): Task | undefined => tasks.find(({ id }) => id === "water");
// Another device changes it.
const elsewhere = (words: Partial<Task>): void => {
  tasks = tasks.map((t) => (t.id === "water" ? { ...t, ...words } : t));
};
const save = (to: TaskInput): CoreAnswer => {
  const before = tasks.find(({ id }) => id === to.id);
  if (refusal !== undefined || !before) {
    return { error: refusal ?? "That task no longer exists." };
  }
  const after: Task = { ...before, ...to, id: before.id };
  tasks = tasks.map((t) => (t === before ? after : t));
  hear();
  return { result: after };
};
const answerTo = async (
  method: Method,
  params: unknown
): Promise<CoreAnswer> => {
  if (method === "tasks" && isListLost) {
    return { transport: 0 };
  }
  if (method !== "saveTask") {
    return { result: method === "tasks" ? tasks : null };
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what this method is asked with (src/shared/rpc.ts)
  const { task } = params as Params<"saveTask">;
  asked.push(task);
  const make = (): CoreAnswer => save(task);
  if (!held) {
    return make();
  }
  const { waiting } = { waiting: held };
  return await new Promise<CoreAnswer>((resolve) => {
    waiting.push({
      answer: () => {
        resolve(make());
      },
      lose: () => {
        resolve({ transport: 0 });
      },
      make,
    });
  });
};
const holdSaves = (): void => {
  held = [];
};

let serve: Awaited<ReturnType<typeof fixturePage>>;
const WATER = '[data-card="t:water"]';
const TITLE = ".bd-side .title-in";
const NOTES = ".bd-side textarea";
const dialogs: string[] = [];
const visit = async (
  search: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const context = await browser?.newContext({
    viewport: { height: 900, width: 1500 },
  });
  const page = await context?.newPage();
  if (!page) {
    throw new Error("There is no browser");
  }
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  hear = () => {
    void page
      .evaluate(() => {
        window.hear({ for: "raven", type: "tasks" });
      })
      .catch(() => {
        // The page is on its way out.
      });
  };
  try {
    await serve(page.context());
    await page.exposeFunction("askCore", answerTo);
    await untilReady(page, "card t:water", async () => {
      await page.goto(`${FIXTURE_PAGE}?${search}#/board`);
      await page.waitForSelector(WATER);
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await context?.close();
  }
};
// What was on its way is never answered: the network lost it on its way there, or its answer on the way back (`made`).
const cut = (made = false): void => {
  for (const { make } of held ?? []) {
    if (made) {
      make();
    }
  }
  held = undefined;
};
// As the page does by itself to reconnect (`restart` in src/server/index.ts): it tells the app, and goes.
const startOver = async (page: Page): Promise<void> => {
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.evaluate(() => {
      window.dispatchEvent(new Event("tucano:reloading"));
      setTimeout(() => {
        location.reload();
      }, 0);
    }),
  ]);
  await page.waitForSelector(WATER);
};
// All there was to ask was asked, and answered.
const settle = async (page: Page): Promise<void> => {
  await page.waitForTimeout(300);
};
const openWater = async (page: Page): Promise<void> => {
  await page.locator(`${WATER} .bd-c-title`).click();
  await page.locator(TITLE).waitFor();
};
// Writes it, and leaves the field: from then on it is being saved.
const write = async (
  page: Page,
  field: string,
  words: string
): Promise<void> => {
  await page.locator(field).fill(words);
  await page.locator(field).evaluate((at: HTMLElement) => {
    at.blur();
  });
};
const inTab = async (page: Page): Promise<string | null> =>
  await page.evaluate((key) => sessionStorage.getItem(key), KEY);
const isSaved = async (task: Partial<Task>): Promise<void> => {
  await expect.poll(water).toMatchObject(task);
};
const said = async (page: Page): Promise<string[]> =>
  await page.evaluate(() => window.toasted());

const FIRST = { field: NOTES, saved: { notes: "Both sides." } };
// What waits its turn, once something else of the to-do is on its way, and what another device makes of the same.
const CHANGES: {
  first: { field: string; saved: Partial<Task> };
  make: (page: Page) => Promise<void>;
  newer: Partial<Task>;
  to: Partial<Task>;
  what: string;
}[] = [
  {
    first: FIRST,
    make: async (page) => {
      await write(page, TITLE, "Water it all");
    },
    newer: { title: "From the phone" },
    to: { title: "Water it all" },
    what: "its title",
  },
  {
    first: { field: TITLE, saved: { title: "Water the lot" } },
    make: async (page) => {
      await write(page, NOTES, "Only the garden.");
    },
    newer: { notes: "The back yard too." },
    to: { notes: "Only the garden." },
    what: "its details",
  },
  {
    first: FIRST,
    make: async (page) => {
      await page
        .locator(".bd-side .bd-pick button", { hasText: "Rowan" })
        .click();
    },
    newer: { agentId: "" },
    to: { agentId: "rowan" },
    what: "who does it",
  },
  {
    first: FIRST,
    make: async (page) => {
      await page.locator(".bd-side select").selectOption("garden");
    },
    newer: { conversationId: "shed" },
    to: { conversationId: "garden" },
    what: "where it goes",
  },
  {
    first: FIRST,
    make: async (page) => {
      await page.locator('.bd-side input[type="date"]').fill("2027-01-08");
    },
    newer: { dueAt: DAY + 86_400_000 },
    to: { dueAt: DAY },
    what: "when it is due",
  },
  {
    first: FIRST,
    make: async (page) => {
      const [from, to] = await Promise.all(
        ["water", "buy"].map(
          async (id) =>
            await page
              .locator(`[data-card="t:${id}"] .bd-c-title`)
              .boundingBox()
        )
      );
      if (!from || !to) {
        throw new Error("Nothing to drag, or nowhere to drop it");
      }
      await page.mouse.move(from.x + 20, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y - 5, { steps: 8 });
      await page.locator(".bd-clone").waitFor();
      await page.mouse.up();
    },
    newer: { position: 7 },
    to: { position: -1 },
    what: "its place",
  },
];
// The first change is on its way, and the second waits for it.
const makeBoth = async (
  page: Page,
  { first, make }: (typeof CHANGES)[number]
): Promise<void> => {
  // The cards slide into their places as the board opens.
  await settle(page);
  await openWater(page);
  holdSaves();
  await write(page, first.field, Object.values(first.saved).join(""));
  await expect.poll(() => asked.length).toBe(1);
  await make(page);
  await settle(page);
  expect(asked).toHaveLength(1);
};

describe.skipIf(!browser)("a to-do not saved yet, as the page goes", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      FIXTURE,
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
    );
  });

  beforeEach(() => {
    tasks = [taskOf("buy", 0), taskOf("water", 1)];
    asked = [];
    held = undefined;
    isListLost = false;
    refusal = undefined;
    dialogs.length = 0;
  });

  afterAll(async () => {
    await browser?.close();
  });

  describe.each(["pg", ""])("(%s)", (search) => {
    describe.each(CHANGES)("with $what waiting its turn", (change) => {
      it("saves it once the page started over by itself, with what was on its way", async () => {
        await visit(search, async (page) => {
          await makeBoth(page, change);
          cut();
          await startOver(page);
          await isSaved({ ...change.first.saved, ...change.to });
          await settle(page);
          await expect(said(page)).resolves.toStrictEqual([]);
          await expect(inTab(page)).resolves.toBeNull();
          expect(dialogs).toStrictEqual([]);
        });
      });
    });
  });

  describe.each(CHANGES)("with $what waiting its turn", (change) => {
    it("saves only it when what was on its way had been saved", async () => {
      await visit("pg", async (page) => {
        await makeBoth(page, change);
        cut(true);
        await startOver(page);
        await isSaved({ ...change.first.saved, ...change.to });
        await settle(page);
        expect(asked).toHaveLength(2);
        await expect(said(page)).resolves.toStrictEqual([]);
      });
    });

    it("leaves what another device made of it meanwhile, says so, and saves the rest", async () => {
      await visit("pg", async (page) => {
        await makeBoth(page, change);
        cut();
        elsewhere(change.newer);
        await startOver(page);
        await isSaved({ ...change.first.saved, ...change.newer });
        await settle(page);
        expect(water()).toMatchObject(change.newer);
        await expect(said(page)).resolves.toStrictEqual([
          L("ui.board.changedElsewhere", {
            title: change.newer.title ?? WAS,
          }),
        ]);
      });
    });
  });

  it("shows the whole mark of words that wait for them, on a to-do with a channel", async () => {
    await visit("pg", async (page) => {
      // The narrowest that the cards get.
      await page.setViewportSize({ height: 900, width: 390 });
      await openWater(page);
      await page.locator(TITLE).fill("Water it all");
      elsewhere({ conversationId: "garden", title: "From the phone" });
      await startOver(page);
      const mark = page
        .locator('[data-card="t:water"]')
        .getByText(L("ui.agentPage.unsaved"), { exact: true });
      await mark.waitFor();
      await expect(
        mark.evaluate((el) => el.scrollWidth <= el.clientWidth)
      ).resolves.toBeTruthy();
    });
  });

  // The board keeps the card under the mouse in its place, whatever comes over the columns (use-still-board.ts).
  it("shows the words of a to-do that went over the columns, with the mouse on them", async () => {
    await visit("pg", async (page) => {
      await settle(page);
      await openWater(page);
      await page.locator(TITLE).fill("Water it all");
      await page.locator('[data-card="t:buy"]').hover();
      tasks = tasks.filter(({ id }) => id !== "water");
      hear();
      const words = page.locator(".bd-went");
      await words.waitFor();
      await settle(page);
      await expect(
        words.locator("blockquote, button").evaluateAll((all) =>
          all.map((el) => {
            const { height, left, top, width } = el.getBoundingClientRect();
            const at = document.elementFromPoint(
              left + width / 2,
              top + height / 2
            );
            return el.contains(at);
          })
        )
      ).resolves.toStrictEqual([true, true, true, true]);
    });
  });

  it("keeps the title it got on another device", async () => {
    await visit("pg", async (page) => {
      const due = CHANGES.find(({ what }) => what === "when it is due")!;
      await makeBoth(page, due);
      cut();
      elsewhere({ title: "From the phone" });
      await startOver(page);
      await isSaved({ ...due.to, notes: "Both sides." });
      expect(water()?.title).toBe("From the phone");
      expect(asked.some(({ title }) => title !== undefined)).toBeFalsy();
    });
  });

  it.each([
    { field: TITLE, to: { title: "Water it all" }, what: "title" },
    { field: NOTES, to: { notes: "Only the garden." }, what: "details" },
  ])(
    "saves the $what being written, with the keyboard still in it",
    async ({ field, to }) => {
      await visit("pg", async (page) => {
        await openWater(page);
        await page.locator(field).fill(Object.values(to).join(""));
        expect(asked).toStrictEqual([]);
        await startOver(page);
        await isSaved(to);
        await settle(page);
        expect(asked).toHaveLength(1);
        await expect(inTab(page)).resolves.toBeNull();
      });
    }
  );

  it("leaves the details that were erased and put back, when the network lost the first save", async () => {
    await visit("pg", async (page) => {
      await openWater(page);
      const was = await page.locator(NOTES).inputValue();
      expect(was).not.toBe("");
      holdSaves();
      isListLost = true;
      await write(page, NOTES, "");
      await expect.poll(() => asked.length).toBe(1);
      held?.[0]?.lose();
      await expect.poll(async () => await said(page)).toHaveLength(1);
      await write(page, NOTES, was);
      await expect.poll(() => asked.length).toBe(2);
      cut();
      isListLost = false;
      await startOver(page);
      await settle(page);
      expect(water()?.notes).toBe(was);
      await expect(said(page)).resolves.toStrictEqual([]);
      await expect(inTab(page)).resolves.toBeNull();
    });
  });

  it("asks before the page closes with something waiting, and only then", async () => {
    await visit("pg", async (page) => {
      await openWater(page);
      const other = await page.context().newPage();
      await other.close();
      await page.locator(TITLE).fill("Water it all");
      await page.reload();
      await page.waitForSelector(WATER);
      expect(dialogs).toStrictEqual(["beforeunload"]);
      await isSaved({ title: "Water it all" });
      await settle(page);
      await openWater(page);
      await page.reload();
      await page.waitForSelector(WATER);
      expect(dialogs).toStrictEqual(["beforeunload"]);
    });
  });
});
