// A page that reloads with files still in a message field, in a real browser and in the app itself
// (test/fixtures/conversation-files.ts): the words come back, the files don't, and the field says so, on the screen and
// to a screen reader, until the person does something about it. What is kept and counted: test/lost-attachments.test.ts.
// The same of what they had ticked for that message alone, and when it counts: test/lost-message-choices-ui.test.tsx.
// Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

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

let serve: Awaited<ReturnType<typeof fixturePage>>;

const FILES = ["budget.csv", "contract.pdf"].map((name) => ({
  buffer: Buffer.from("made up"),
  mimeType: "application/octet-stream",
  name,
}));
const ONE =
  "The page reloaded and your attachment wasn't kept. Attach it again to send it.";
const TWO =
  "The page reloaded and your 2 attachments weren't kept. Attach them again to send them.";

// What the field calls each choice for one message, and what it says once a reload took it.
const FILES_HERE = "Files of this conversation";
const DOCUMENTS = "Read text from my personal documents for this request only";
const SEARCH = "Search the web";
const unticked = (option: string): string =>
  `The page reloaded and what you had ticked for this message wasn't kept: “${option}”. It only counts if you tick it again.`;

const CHANNEL = ".conversation";
const THREAD = ".side-panel--thread";
const text = (page: Page, where = CHANNEL): Locator =>
  page.locator(`${where} .composer textarea`);
const notice = (page: Page, where = CHANNEL): Locator =>
  page.locator(`${where} .composer__lost`);
const attach = async (
  page: Page,
  files: typeof FILES,
  where = CHANNEL
): Promise<void> => {
  await page
    .locator(`${where} .composer input[type=file]`)
    .setInputFiles(files);
  await page
    .locator(`${where} .composer__file`)
    .nth(files.length - 1)
    .waitFor();
};
const reload = async (page: Page): Promise<void> => {
  await untilReady(page, "message field after the reload", async () => {
    await page.reload();
    await text(page).waitFor();
  });
};
const openThread = async (page: Page, nth: number): Promise<void> => {
  const message = page.locator(`${CHANNEL} .msg`).nth(nth);
  await message.hover();
  await message.locator(".msg__reply").click();
  await text(page, THREAD).waitFor();
};
// What the tab keeps of the fields as the page goes.
const kept = async (page: Page): Promise<unknown> =>
  await page.evaluate<unknown>(`
    dispatchEvent(new Event("tucano:reloading"));
    JSON.parse(sessionStorage.getItem("tucano-drafts")).drafts;
  `);
// What a screen reader is told by the message fields since the page opened: only
// what changes inside a region that was already there.
const heard = async (page: Page): Promise<string[]> =>
  await page.evaluate<string[]>("saidByFields");

const visit = async (
  search: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser!.newPage({
    viewport: { height: 800, width: 1280 },
  });
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await serve(page.context());
    await page.addInitScript(() => {
      const told: string[] = [];
      Object.assign(window, { saidByFields: told });
      new MutationObserver((changes) => {
        for (const { target } of changes) {
          const el = target instanceof Element ? target : target.parentElement;
          const region = el?.closest(".composer [role=status]");
          const said = region?.textContent ?? "";
          if (said !== "") {
            told.push(said);
          }
        }
      }).observe(document, {
        characterData: true,
        childList: true,
        subtree: true,
      });
    });
    await untilReady(page, "message field", async () => {
      await page.goto(`${FIXTURE_PAGE}?lang=en${search}#/c/planejamento`);
      await text(page).waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

describe.skipIf(!browser)("a page reloaded with files in a message", () => {
  beforeAll(async () => {
    serve = await fixturePage(
      "test/fixtures/conversation-files.ts",
      (code) =>
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`,
      true
    );
  });

  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    ["on PostgreSQL", ""],
    ["without it", "&sqlite"],
  ])(
    "says that they have to be attached again, once, %s",
    async (_, search) => {
      await visit(search, async (page) => {
        await text(page).fill("The numbers of May");
        await attach(page, FILES);
        await expect(notice(page).count()).resolves.toBe(0);
        await reload(page);

        await expect(text(page).inputValue()).resolves.toBe(
          "The numbers of May"
        );
        await expect(page.locator(".composer__file").count()).resolves.toBe(0);
        await notice(page).getByText(TWO).waitFor();
        await expect(heard(page)).resolves.toStrictEqual([TWO]);
        // Nor does it say it again, or go, as the person writes on.
        await text(page).pressSequentially(", by shop");
        await expect(notice(page).textContent()).resolves.toBe(TWO);
        await expect(heard(page)).resolves.toStrictEqual([TWO]);

        await attach(page, FILES.slice(1));
        await expect(notice(page).count()).resolves.toBe(0);
      });
    }
  );

  it("says it where nothing was written, until the person closes it", async () => {
    await visit("", async (page) => {
      await attach(page, FILES.slice(1));
      await reload(page);
      await notice(page).getByText(ONE).waitFor();
      await expect(text(page).inputValue()).resolves.toBe("");
      await expect(heard(page)).resolves.toStrictEqual([ONE]);

      // With the keyboard, which goes on in the field.
      await page.getByRole("button", { name: "Close notice" }).press("Enter");
      await notice(page).waitFor({ state: "detached" });
      await expect(
        text(page).evaluate((el) => el === document.activeElement)
      ).resolves.toBeTruthy();

      await reload(page);
      await expect(notice(page).count()).resolves.toBe(0);
      await expect(heard(page)).resolves.toStrictEqual([]);
    });
  });

  it("waits to say it for the person to be back in the tab", async () => {
    await visit("", async (page) => {
      await attach(page, FILES);
      await page.addInitScript(() => {
        let away = true;
        Object.defineProperty(document, "hidden", { get: () => away });
        addEventListener("back", () => {
          away = false;
          document.dispatchEvent(new Event("visibilitychange"));
        });
      });
      await reload(page);
      await notice(page).waitFor();
      // Longer than it takes to say it.
      await page.waitForTimeout(500);
      await expect(heard(page)).resolves.toStrictEqual([]);
      await page.evaluate(() => dispatchEvent(new Event("back")));
      await notice(page).getByText(TWO).waitFor();
      await expect(heard(page)).resolves.toStrictEqual([TWO]);
    });
  });

  it("says nothing of a message without files", async () => {
    await visit("", async (page) => {
      await text(page).fill("No files here");
      await reload(page);
      await expect(text(page).inputValue()).resolves.toBe("No files here");
      await expect(notice(page).count()).resolves.toBe(0);
      await expect(heard(page)).resolves.toStrictEqual([]);
    });
  });

  it("says it in the conversation they were in, each one anew", async () => {
    await visit("", async (page) => {
      const go = async (name: string): Promise<void> => {
        await page.locator(".channel-row .nav-item", { hasText: name }).click();
      };
      await attach(page, FILES);
      await go("compras");
      await page
        .locator(`${CHANNEL} .composer__file`)
        .first()
        .waitFor({ state: "detached" });
      await reload(page);
      await go("compras");
      await expect(notice(page).count()).resolves.toBe(0);
      await attach(page, FILES);
      await go("planejamento");
      await notice(page).getByText(TWO).waitFor();
      await reload(page);

      // The same words, of other files: said again as the other one opens.
      await notice(page).getByText(TWO).waitFor();
      const before = await heard(page);
      await go("compras");
      await vi.waitFor(
        async () => {
          await expect(heard(page)).resolves.toStrictEqual([...before, TWO]);
        },
        { timeout: 20_000 }
      );
    });
  });

  it("says it in a thread, and not in its channel", async () => {
    await visit("", async (page) => {
      await openThread(page, 0);
      await attach(page, FILES, THREAD);
      await reload(page);
      if ((await text(page, THREAD).count()) === 0) {
        await openThread(page, 0);
      }
      await notice(page, THREAD).getByText(TWO).waitFor();
      await expect(notice(page).count()).resolves.toBe(0);
    });
  });

  // From one thread to another the message field is the same one, unlike from one conversation to another.
  it("says it anew in the next thread they open", async () => {
    await visit("", async (page) => {
      const go = async (nth: number, wrote: string): Promise<void> => {
        await openThread(page, nth);
        await vi.waitFor(
          async () => {
            await expect(text(page, THREAD).inputValue()).resolves.toBe(wrote);
          },
          { timeout: 20_000 }
        );
      };
      await go(0, "");
      await text(page, THREAD).fill("The proposal");
      await attach(page, FILES, THREAD);
      await go(1, "");
      await text(page, THREAD).fill("The sales");
      await attach(page, FILES, THREAD);
      await reload(page);

      await go(0, "The proposal");
      await notice(page, THREAD).getByText(TWO).waitFor();
      const before = await heard(page);
      await go(1, "The sales");
      await vi.waitFor(
        async () => {
          await expect(heard(page)).resolves.toStrictEqual([...before, TWO]);
        },
        { timeout: 20_000 }
      );
    });
  });

  const tick = async (page: Page, option: string): Promise<void> => {
    if (option === FILES_HERE) {
      await page.getByRole("button", { name: option }).click();
      await page.getByRole("checkbox", { name: "proposta-comercial" }).check();
      await page.getByRole("button", { name: option }).click();
      return;
    }
    await page.getByRole("checkbox", { name: option }).check();
  };
  // The option is back by then, and nothing is ticked in it.
  const isOffered = async (page: Page, option: string): Promise<void> => {
    const at = page.getByRole(option === FILES_HERE ? "button" : "checkbox", {
      name: option,
    });
    await at.waitFor();
    if (option === FILES_HERE) {
      await at.click();
      await page
        .getByRole("checkbox", { name: "proposta-comercial" })
        .waitFor();
    }
    await expect(
      page.locator(".composer__bar input:checked").count()
    ).resolves.toBe(0);
  };
  const toLia = async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      location.hash = "#/c/lia-dm";
    });
    await page.getByRole("checkbox", { name: DOCUMENTS }).waitFor();
  };

  it.each([
    [FILES_HERE, "files", "planning"],
    [SEARCH, "searchWeb", "planning"],
    [DOCUMENTS, "personalDocs", "lia-dm"],
  ])(
    "says that “%s” has to be ticked again, once, and keeps its kind alone",
    async (option, kind, where) => {
      await visit("&choices", async (page) => {
        if (where === "lia-dm") {
          await toLia(page);
        }
        const wrote = "@lia compare the two contracts";
        await text(page).fill(wrote);
        await tick(page, option);
        await expect(kept(page)).resolves.toStrictEqual({
          [where]: { lostChoices: [kind], text: wrote },
        });
        await reload(page);

        await expect(text(page).inputValue()).resolves.toBe(wrote);
        await notice(page).getByText(unticked(option)).waitFor();
        await isOffered(page, option);
        await expect(heard(page)).resolves.toStrictEqual([unticked(option)]);
        if (option === FILES_HERE) {
          await page.getByRole("button", { name: option }).click();
        }
        await tick(page, option);
        await notice(page).waitFor({ state: "detached" });
      });
    }
  );

  it("says it with the attachments at once, and then what is left", async () => {
    await visit("&choices", async (page) => {
      await toLia(page);
      await text(page).fill("Compare the two contracts");
      await attach(page, FILES);
      await tick(page, DOCUMENTS);
      await reload(page);
      const both = `${TWO} What you had ticked for this message wasn't kept either: “${DOCUMENTS}”. It only counts if you tick it again.`;
      await notice(page).getByText(both).waitFor();
      await expect(heard(page)).resolves.toStrictEqual([both]);

      await attach(page, FILES);
      await notice(page).getByText(unticked(DOCUMENTS)).waitFor();
      await expect(heard(page)).resolves.toStrictEqual([
        both,
        unticked(DOCUMENTS),
      ]);
      await page.getByRole("button", { name: "Close notice" }).click();
      await notice(page).waitFor({ state: "detached" });
    });
  });

  it("says nothing of a choice that was unticked, nor where there are none", async () => {
    await visit("&choices", async (page) => {
      await text(page).fill("@lia compare the two contracts");
      await tick(page, SEARCH);
      await page.getByRole("checkbox", { name: SEARCH }).uncheck();
      await reload(page);
      await isOffered(page, SEARCH);
      await expect(notice(page).count()).resolves.toBe(0);
      await expect(heard(page)).resolves.toStrictEqual([]);
    });
    await visit("&choices&sqlite", async (page) => {
      await text(page).fill("@lia compare the two contracts");
      await expect(page.locator(".composer__consent").count()).resolves.toBe(0);
      await reload(page);
      await expect(notice(page).count()).resolves.toBe(0);
    });
  });
});
