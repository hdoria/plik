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
const createRoot = vi.fn<(place: unknown) => Root>(() => ({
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

const opens = async (body: string): Promise<void> => {
  const { document, window } = parseHTML(
    `<html lang="en"><head></head><body>${body}</body></html>`
  );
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

describe("a page signed out before its app was there", () => {
  it("draws the app in its place", async () => {
    await opens('<div id="root"></div>');
    expect(createRoot).toHaveBeenCalledOnce();
    expect(render).toHaveBeenCalledOnce();
  });

  it("draws nothing over the message of a page signed out before the app was there", async () => {
    await opens("<main>This device has been signed out.</main>");
    expect(createRoot).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("signed out");
  });

  // The page's own script runs in its head, and the server's answer may come while
  // the rest of the page is still on its way.
  it("waits for the page to have a body, says it in the browser's language, and forgets at once what was written", () => {
    const { document, Event: PageEvent } = parseHTML(
      "<html lang='en'><head></head><body><div id='root'></div></body></html>"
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
        { "popos.myEmail.ana.asked": "ana@example.com", "popos.theme": "dark" },
        "removeItem",
        { value: removeItem }
      ),
      navigator: { language: "pt-BR" },
      sessionStorage: { removeItem },
      window: new EventTarget(),
    };
    // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
    new Function(
      ...Object.keys(here),
      `${ACCESS_SHIM}; access.unread = true; access.answer(401)`
    )(...Object.values(here));
    expect(gone).toStrictEqual([
      ...Object.values(TAB_TEXTS),
      "popos.myEmail.ana.asked",
    ]);
    expect(body.textContent).toBe("");
    Object.defineProperty(document, "body", { value: body });
    document.dispatchEvent(new PageEvent("readystatechange"));
    expect(body.textContent).toContain("Este aparelho foi desconectado");
    expect(document.querySelector("#root")).toBeNull();
  });
});
