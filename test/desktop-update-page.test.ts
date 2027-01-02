// What the app's own page (src/main/connect-page.ts) says of a newer version, in
// a browser, under its own policy and against a stand-in for its bridge: where
// the keyboard stays, what is read aloud, and what a key held down does.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { CONNECT_CSP, connectPage } from "../src/main/connect-page";
import { updateNote } from "../src/main/update-note";
import type { UpdateNote } from "../src/main/update-note";
import { inLang } from "../src/shared/lang";
import type { UpdateState } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

const say = (state: Partial<UpdateState>): UpdateNote | null =>
  updateNote({ status: "off", version: "1.0.0", ...state });
const DOWNLOADING = {
  next: "2.0.0",
  percent: 7,
  status: "downloading",
} as const;
const READY = { next: "2.0.0", status: "ready" } as const;
const FAILED = { errorKind: "other", next: "2.0.0", status: "error" } as const;

describe("what the app's own page says of a newer version", () => {
  it.each([
    ["updates are off", { status: "off" }],
    ["it hasn't looked yet", { status: "idle" }],
    ["it is looking", { status: "checking" }],
    ["it is the latest", { status: "latest" }],
    ["there is no internet", { errorKind: "offline", status: "error" }],
    ["it only failed to look", { errorKind: "other", status: "error" }],
  ] as const)("is nothing when %s", (_, state) => {
    expect(say(state)).toBeNull();
  });

  it.each([
    ["en", "Downloading Plik 2.0.0…", "7%", "Restart and update"],
    ["pt", "Baixando o Plik 2.0.0…", "7%", "Reiniciar e atualizar"],
    ["tr", "Plik 2.0.0 indiriliyor…", "%7", "Yeniden başlat ve güncelle"],
  ])("comes in the app's language: %s", (lang, text, progress, restart) => {
    inLang(lang, () => {
      expect(say(DOWNLOADING)).toStrictEqual({ progress, text });
      expect(say(READY)).toMatchObject({ restart });
    });
  });

  it("is where to get it, when the app couldn't put it in", () => {
    expect(inLang("en", () => say(FAILED))).toStrictEqual({
      download: {
        label: "Download from Releases",
        url: "https://github.com/hdoria/plik/releases/latest",
      },
      text: "I couldn’t update on my own. Download the new version from the Plik releases page.",
    });
  });

  // Which app it is comes with the state (test/updates.test.ts).
  it("sends the person to whoever gave out a company's own app, never to PopOS", () => {
    expect(
      inLang("en", () => say({ ...FAILED, onReleases: false }))
    ).toStrictEqual({
      text: "I couldn’t update on my own. Ask whoever gave you this app for the new version.",
    });
  });
});

// Playwright's own Chromium, or the Chrome that a CI runner has.
const launch = async (): Promise<Browser | undefined> => {
  const own = existsSync(chromium.executablePath());
  try {
    return await chromium.launch(own ? {} : { channel: "chrome" });
  } catch {
    return undefined;
  }
};
const browser = await launch();
vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });
let view: Page | undefined;
afterEach(async () => {
  await view?.close();
});

afterAll(async () => {
  await closeBrowser(browser);
});

// The page's bridge, as src/preload/connect.ts gives it: what main says now, and
// how often the page asked to restart.
interface Said {
  asked: number;
  changed: () => unknown;
  note: UpdateNote | null;
}
declare global {
  interface Window {
    said: Said;
  }
}
const bridge = (note: UpdateNote | null): void => {
  const said: Said = { asked: 0, changed: () => note, note };
  const step = {
    fields: [{ label: "Email", name: "email", value: "" }],
    go: { do: "email", label: "Send code" },
    links: [],
    text: "We send a code to it.",
    title: "Sign in to PopOS",
  };
  Object.assign(window, {
    said,
    tucanoConnect: {
      door: () => step,
      installUpdate: () => {
        said.asked += 1;
      },
      list: () => [],
      onChanged: () => true,
      onUpdate: (changed: () => unknown) => {
        said.changed = changed;
      },
      update: () => said.note,
    },
  });
};

const open = async (state: Partial<UpdateState> = {}): Promise<Page> => {
  view = await browser?.newPage({ viewport: { height: 600, width: 900 } });
  if (!view) {
    throw new Error("no browser");
  }
  const body = inLang("en", () =>
    connectPage({ lang: "en", localKept: false, mac: true })
  );
  await view.route("**/*", async (route) => {
    await route.fulfill({
      body,
      contentType: "text/html; charset=utf-8",
      headers: { "Content-Security-Policy": CONNECT_CSP },
    });
  });
  await view.addInitScript(
    bridge,
    inLang("en", () => say(state))
  );
  await view.goto("http://app.test/");
  await view.locator("#email").waitFor();
  return view;
};
// Main has something else to say of it.
const change = async (page: Page, state: Partial<UpdateState>) => {
  const note = inLang("en", () => say(state));
  await page.evaluate(async (next) => {
    window.said.note = next;
    await window.said.changed();
  }, note);
};
const asked = async (page: Page): Promise<number> =>
  await page.evaluate(() => window.said.asked);

describe.skipIf(!browser)("the app's own page with a newer version", () => {
  it("takes no room while there is nothing to say", async () => {
    const page = await open();
    const where = async () => await page.locator("main").boundingBox();
    const before = await where();
    await page.evaluate(() => {
      document.querySelector("#update")?.remove();
    });
    await expect(where()).resolves.toStrictEqual(before);
  });

  it("says that it is ready also when it opens after that", async () => {
    const page = await open(READY);
    await expect(
      page.locator("#update").getByRole("status").textContent()
    ).resolves.toBe("Plik 2.0.0 is ready. Restart or quit to install.");
    const restart = page.getByRole("button", { name: "Restart and update" });
    await restart.click();
    await expect(asked(page)).resolves.toBe(1);
    await change(page, { status: "idle" });
    await expect(restart.isVisible()).resolves.toBeFalsy();
  });

  it("leaves the keyboard in what is being typed", async () => {
    const page = await open();
    await page.keyboard.type("ana@");
    await change(page, DOWNLOADING);
    await page.keyboard.type("example");
    await change(page, READY);
    await page.keyboard.type(".com");
    await expect(page.locator("#email").inputValue()).resolves.toBe(
      "ana@example.com"
    );
  });

  it("is read aloud once while it comes down, however far it is", async () => {
    const page = await open(DOWNLOADING);
    await page.evaluate(() => {
      const text = document.querySelector("#update-text");
      new MutationObserver(() => {
        document.body.dataset.again = "yes";
      }).observe(text ?? document.body, { childList: true, subtree: true });
    });
    await change(page, { ...DOWNLOADING, percent: 62 });
    await expect(page.locator("#update-progress").textContent()).resolves.toBe(
      "62%"
    );
    await expect(page.locator("#update-text").textContent()).resolves.toBe(
      "Downloading Plik 2.0.0…"
    );
    await expect(page.locator("[data-again]").count()).resolves.toBe(0);
  });

  it("asks to restart once for an Enter held down, and only as it is let go", async () => {
    const page = await open(READY);
    await page.locator("#restart").focus();
    // The first is the press, and the others repeat it.
    for (const _press of [1, 2, 3]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a key goes down in order
      await page.keyboard.down("Enter");
    }
    await expect(asked(page)).resolves.toBe(0);
    await page.keyboard.up("Enter");
    await expect(asked(page)).resolves.toBe(1);
  });

  it("asks nothing for an Enter that was pressed elsewhere, as the one that answered the question", async () => {
    const page = await open(READY);
    await page.evaluate(() => {
      document.addEventListener("keydown", (event) => {
        event.preventDefault();
        document.querySelector<HTMLElement>("#restart")?.focus();
      });
    });
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(asked(page)).resolves.toBe(0);
  });

  // Whoever types fast may let go of the keys that came to it with Enter already down.
  it.each([
    ["Tab", "#update-text", "+Tab +Enter -Tab"],
    ["Tab, and held down", "#update-text", "+Tab +Enter +Enter -Tab +Enter"],
    ["Shift+Tab", "#email", "+Shift +Tab +Enter -Tab -Shift"],
  ])(
    "asks once for an Enter pressed before letting go of %s",
    async (_, from, keys) => {
      const page = await open(READY);
      await page.locator(from).click();
      for (const key of keys.split(" ")) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- keys go down and up in order
        await page.keyboard[key.startsWith("+") ? "down" : "up"](key.slice(1));
      }
      await expect(page.locator("#restart:focus").count()).resolves.toBe(1);
      await expect(asked(page)).resolves.toBe(0);
      await page.keyboard.up("Enter");
      await expect(asked(page)).resolves.toBe(1);
    }
  );

  it("asks nothing more for the Enter that answered the question", async () => {
    const page = await open(READY);
    await page.locator("#restart").press("Enter");
    await expect(asked(page)).resolves.toBe(1);
    // It went down on the question, which closed: only its end comes to the page.
    await page.keyboard.up("Enter");
    await expect(asked(page)).resolves.toBe(1);
  });

  it("asks nothing for an Enter that the keyboard left before it was let go", async () => {
    const page = await open(READY);
    await page.locator("#restart").focus();
    await page.keyboard.down("Enter");
    await page.locator("#email").focus();
    await page.locator("#restart").focus();
    await page.keyboard.up("Enter");
    await expect(asked(page)).resolves.toBe(0);
  });

  it("asks to restart with Space", async () => {
    const page = await open(READY);
    await page.locator("#restart").press("Space");
    await expect(asked(page)).resolves.toBe(1);
  });

  it("has the link to get it by hand open outside the app", async () => {
    const page = await open(FAILED);
    const link = page.getByRole("link", { name: "Download from Releases" });
    await expect(link.getAttribute("target")).resolves.toBe("_blank");
    await expect(link.getAttribute("href")).resolves.toBe(
      "https://github.com/hdoria/plik/releases/latest"
    );
    await expect(page.locator("#restart").isVisible()).resolves.toBeFalsy();
  });
});
