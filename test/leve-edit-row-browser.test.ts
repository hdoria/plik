// A row of Leve's settings that turns into a field, in a real browser: there, Enter goes on to press the button that
// has the focus by then, repeats while it is held down, and what goes away may still say that it lost the focus. The
// rows themselves: test/leve-edit-row-ui.test.tsx. Playwright's Chromium when this machine has it, otherwise the Chrome
// installed; with neither, skipped.
import { existsSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { build } from "vite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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

// The page's code, in one piece.
const bundled = async (): Promise<string> => {
  const made = await build({
    build: {
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: path.join(import.meta.dirname, "fixtures/leve-edit-row.tsx"),
        output: { codeSplitting: false },
      },
      write: false,
    },
    configFile: false,
    logLevel: "error",
    oxc: { jsx: { runtime: "automatic" } },
  });
  const code = (Array.isArray(made) ? made : [made])
    .flatMap((o) => ("output" in o ? o.output : []))
    .find((o) => o.type === "chunk")?.code;
  if (code === undefined) {
    throw new Error("nothing was built");
  }
  return code;
};

describe.skipIf(!browser)("a row that turns into a field", () => {
  let code: string;
  let page: Page;
  beforeAll(async () => {
    code = await bundled();
  });
  beforeEach(async () => {
    page = await browser!.newPage();
    // What a page takes here is under a second, but on a busy machine it went over five without drawing. Less than the
    // test has, to say what was being waited for.
    page.setDefaultTimeout(60_000);
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: code, type: "module" });
    await page.locator("button.lv-set__row").waitFor();
    return async () => {
      await page.close();
    };
  });

  afterAll(async () => {
    await browser?.close();
  });

  const kept = async (): Promise<string> =>
    await page.evaluate(
      () => document.querySelector("output")?.textContent ?? ""
    );
  // What has the focus, and whether it shows.
  const focused = async (): Promise<string> =>
    await page.evaluate(() => {
      const here = document.activeElement;
      const name = here?.matches("input") === true ? "field" : here?.className;
      return `${name === "" ? here?.textContent : name}${here?.matches(":focus-visible") === true ? ", shown" : ""}`;
    });
  const opened = async (): Promise<void> => {
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.locator("input").waitFor();
  };

  it("stays a field while the Enter that opened it is held down", async () => {
    await page.keyboard.press("Tab");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(focused()).resolves.toBe("field, shown");
    await page.keyboard.type(" Maria");
    await page.keyboard.press("Enter");
    await expect(kept()).resolves.toBe("Ana Maria");
  });

  it("is a row again with the Enter that keeps it, also held down, and has the focus", async () => {
    await opened();
    await page.keyboard.type(" Maria");
    await page.keyboard.down("Enter");
    await expect(focused()).resolves.toBe("lv-set__row, shown");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(focused()).resolves.toBe("lv-set__row, shown");
    await expect(kept()).resolves.toBe("Ana Maria");
    await page.keyboard.press("Tab");
    await expect(focused()).resolves.toBe("Depois, shown");
  });

  it("keeps nothing with Esc, and has the focus", async () => {
    await opened();
    await page.keyboard.type(" Maria");
    await page.keyboard.press("Escape");
    await expect(focused()).resolves.toBe("lv-set__row, shown");
    await page.keyboard.press("Tab");
    await expect(kept()).resolves.toBe("");
  });

  it.each([
    {
      how: "Tab",
      leave: async () => {
        await page.keyboard.press("Tab");
      },
      to: "Depois, shown",
    },
    {
      how: "a click",
      leave: async () => {
        await page.getByText("Depois").click();
      },
      to: "Depois",
    },
  ])(
    "is kept once when $how leaves it, and the focus goes there",
    async ({ leave, to }) => {
      await opened();
      await page.keyboard.type(" Maria");
      await leave();
      await expect(kept()).resolves.toBe("Ana Maria");
      await expect(focused()).resolves.toBe(to);
      await expect(page.locator("input").count()).resolves.toBe(0);
    }
  );

  it.each(["Enter", "Escape"])(
    "doesn't show the focus that %s gives it back to whoever clicked it",
    async (key) => {
      await page.locator("button.lv-set__row").click();
      await expect(focused()).resolves.toBe("field, shown");
      await page.keyboard.type(" Maria");
      await page.keyboard.press(key);
      await expect(focused()).resolves.toBe("lv-set__row");
      await page.keyboard.press("Tab");
      await expect(focused()).resolves.toBe("Depois, shown");
    }
  );
});
