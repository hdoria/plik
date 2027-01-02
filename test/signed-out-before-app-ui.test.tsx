// The app's own start (src/renderer/src/main.tsx) on a page that was signed out
// while the app was still being read: the page says so already, with no place
// for the app (ACCESS_SHIM in src/server/web-shim.ts), and nothing is drawn
// over it.
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_SHIM } from "../src/server/web-shim";
import { TAB_TEXTS } from "../src/shared/tab-texts";

const render = vi.fn<() => void>();
const createRoot = vi.fn<() => Root>(() => ({
  render,
  unmount: vi.fn<() => void>(),
}));
vi.mock(import("react-dom/client"), async (actual) => ({
  ...(await actual()),
  createRoot,
}));
vi.mock(import("../src/renderer/src/store"), async (actual) => ({
  ...(await actual()),
  start: vi.fn<() => Promise<void>>(),
}));

const opens = async (body: string, signedOut = false): Promise<void> => {
  const { document, window } = parseHTML(
    `<html lang="en"><head></head><body>${body}</body></html>`
  );
  // As the page's own script marks it. What a window here is given stays with the next one too.
  Reflect.deleteProperty(window, "__TUCANO_SIGNED_OUT__");
  if (signedOut) {
    Object.assign(window, { __TUCANO_SIGNED_OUT__: true });
  }
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  await import("../src/renderer/src/main");
};

beforeEach(() => {
  vi.resetModules();
  createRoot.mockClear();
  render.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// Reading the whole app takes a while on a busy machine.
describe(
  "a page signed out before its app was there",
  { timeout: 30_000 },
  () => {
    it("draws the app in its place", async () => {
      await opens('<div id="root"></div>');
      expect(createRoot).toHaveBeenCalledOnce();
      expect(render).toHaveBeenCalledOnce();
    });

    it("draws nothing over the message of a page signed out before the app was there", async () => {
      await opens("<main>This device has been signed out.</main>", true);
      expect(createRoot).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("signed out");
    });

    // A page that came broken says so, and doesn't stay blank without a word.
    it("fails out loud on a page that has no place for the app for any other reason", async () => {
      await expect(opens("<main>Something else</main>")).rejects.toThrow(
        "#root is missing"
      );
    });

    // The page's own script runs in its head, and the server's answer may come while
    // the rest of the page is still on its way.
    it("waits for the page to have a body, says it in the page's language, and forgets at once what was written", () => {
      const { document, Event: PageEvent } = parseHTML(
        "<html lang='tr-TR'><head></head><body><div id='root'></div></body></html>"
      );
      const { body } = document;
      Object.defineProperties(document, {
        body: { configurable: true, get: () => null },
        readyState: { configurable: true, value: "loading" },
      });
      const gone: string[] = [];
      const removeItem = (key: string): void => {
        gone.push(key);
      };
      const here = {
        document,
        localStorage: Object.defineProperty(
          {
            'popos.drafts.["/","ana","c"].draft': '{"text":"unsent"}',
            "popos.myEmail.ana.asked": "ana@example.com",
            "popos.places./ ana.reading": "{}",
            "popos.theme": "dark",
          },
          "removeItem",
          { value: removeItem }
        ),
        navigator: { language: "pt-BR" },
        sessionStorage: { removeItem },
        window: new EventTarget(),
      };
      // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
      new Function(...Object.keys(here), `${ACCESS_SHIM}; access.answer(401)`)(
        ...Object.values(here)
      );
      expect(gone).toStrictEqual([
        ...Object.values(TAB_TEXTS),
        'popos.drafts.["/","ana","c"].draft',
        "popos.myEmail.ana.asked",
        "popos.places./ ana.reading",
      ]);
      expect(body.textContent).toBe("");
      Object.defineProperty(document, "body", { value: body });
      document.dispatchEvent(new PageEvent("readystatechange"));
      expect(body.textContent).toContain("oturumu kapatıldı");
      // What tells the app not to start.
      expect(here.window).toHaveProperty("__TUCANO_SIGNED_OUT__", true);
      expect(document.querySelector("#root")).toBeNull();
    });
  }
);
