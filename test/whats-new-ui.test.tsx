// The news after an update (WhatsNew in src/renderer/src/components/Update.tsx): the history of versions is only asked for
// when there is a version to show, and what the network loses is said there and asked for again.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { defaultBrand } from "../src/shared/brand";
import { L, setLang } from "../src/shared/lang";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
Object.assign(window, {
  tucano: {
    onUpdate: vi.fn<() => void>(),
    updateState: async () =>
      await Promise.resolve({ status: "off", version: "0.9.0" }),
  },
});

let fake: State;
vi.mock(
  import("../src/renderer/src/store"),
  async (original): Promise<typeof import("../src/renderer/src/store")> => ({
    ...(await original()),
    updateSettings: vi.fn<() => void>(),
    useStore: <Picked,>(select: (state: State) => Picked): Picked =>
      select(fake),
  })
);
const { getState, updateSettings } = await import("../src/renderer/src/store");
const { createRoot } = await import("react-dom/client");
const { WhatsNew } = await import("../src/renderer/src/components/Update");
const { applyBrand, paintBrandEarly } =
  await import("../src/renderer/src/brand");
const { LOOKS_AFTER_MS } = await import("../src/renderer/src/components/Looks");

const HISTORY = `# Changelog

## [0.9.0] - 2026-12-24

### Added

- **One.** First.
- **Two.** Second. <!-- sqlite -->
- **Three.** Tucano, a third time.
- **Four.** Fourth.
- **Five.** Fifth.

## [0.8.0] - 2026-12-20

### Added

- **Older.** From before.
`;
const PAGE = "https://github.com/hdoria/popos/releases/tag/v0.9.0";
const asked = vi.fn<typeof fetch>();
const comes = async (text = HISTORY): Promise<Response> =>
  await Promise.resolve(new Response(text));
const isLost = async (): Promise<Response> =>
  await Promise.reject(new TypeError("Failed to fetch"));

let root: Root;
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const open = async (seenVersion: string | undefined): Promise<void> => {
  const before = getState();
  const { seenVersion: _seen, ...settings } = before.settings;
  fake = {
    ...before,
    settings: {
      ...settings,
      looksSeen: true,
      ...(seenVersion === undefined ? {} : { seenVersion }),
    },
  };
  await act(async () => {
    root.render(<WhatsNew />);
    await Promise.resolve();
  });
  // The app is seen as it was first (src/renderer/src/use-turn.ts).
  await wait(LOOKS_AFTER_MS);
};
const news = (): Element | null => document.querySelector(".whats-new");
const button = (label: string): Element | undefined =>
  [...document.querySelectorAll(".whats-new button")].find(
    (one) => (one.textContent.trim() || one.getAttribute("title")) === label
  );
const press = async (label: string): Promise<void> => {
  await act(async () => {
    button(label)?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", asked);
  setLang("en");
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  paintBrandEarly();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("the news after an update", () => {
  it.each([
    ["the version already seen", "0.9.0"],
    ["one older than what another app of the workspace showed", "0.10.0"],
  ])("ask for nothing on %s", async (_which, seen) => {
    await open(seen);
    await wait(60_000);
    expect(news()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("open at once, and show what changed when it comes", async () => {
    let send: (answer: Response) => void = vi.fn<() => void>();
    asked.mockReturnValueOnce(
      // oxlint-disable-next-line promise/avoid-new -- it answers when the test says so
      new Promise((resolve) => {
        send = resolve;
      })
    );
    await open("0.8.0");
    expect(news()?.textContent).toContain(L("ui.account.loading"));
    expect(button(L("ui.update.next"))).toBeUndefined();
    send(new Response(HISTORY));
    await wait(0);
    expect(news()?.textContent).toContain("Four. Fourth.");
    expect(news()?.textContent).not.toContain("Older.");
    expect(news()?.textContent).not.toContain(L("ui.account.loading"));
    await press(L("ui.update.next"));
    expect(news()?.textContent).toContain("Five. Fifth.");
    expect(updateSettings).not.toHaveBeenCalled();
    await press(L("ui.update.gotIt"));
    expect(news()).toBeNull();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      seenVersion: "0.9.0",
    });
    expect(asked).toHaveBeenCalledOnce();
  });

  it("ask again by themselves when the network loses them once", async () => {
    asked
      .mockImplementationOnce(isLost)
      .mockImplementation(async () => await comes());
    await open("0.8.0");
    expect(news()?.querySelector('[role="alert"]')).toBeNull();
    await wait(1000);
    expect(news()?.textContent).toContain("One. First.");
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("say that they didn't come, and bring them when asked again", async () => {
    asked.mockImplementation(isLost);
    await open("0.8.0");
    await wait(60_000);
    const alert = news()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(L("ui.peopleRoles.couldntLoad"));
    // Only they say whether the version has a page.
    expect(news()?.querySelector(".modal__foot a")).toBeNull();
    asked.mockImplementation(async () => await comes());
    await press(L("ui.peopleRoles.tryAgain"));
    expect(news()?.textContent).toContain("One. First.");
    expect(news()?.querySelector('[role="alert"]')).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("are still news to whoever closed them before they came", async () => {
    asked.mockImplementation(isLost);
    await open("0.8.0");
    await wait(60_000);
    await press(L("ui.modal.close"));
    expect(news()).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("show all of the version here, with the name it was written with", async () => {
    asked.mockImplementation(async () => await comes());
    await open("0.8.0");
    await wait(0);
    const items = [...document.querySelectorAll(".whats-new li")];
    expect(items.map((item) => item.textContent)).toStrictEqual([
      "One. First.",
      "Two. Second.",
      "Three. Tucano, a third time.",
      "Four. Fourth.",
    ]);
  });

  it("say the brand's name where there is one", async () => {
    asked.mockImplementation(async () => await comes());
    applyBrand({ ...defaultBrand(), custom: true, name: "Acme" });
    await open("0.8.0");
    await wait(0);
    expect(news()?.textContent).toContain("Three. Acme, a third time.");
    expect(news()?.textContent).toContain(
      L("ui.update.whatsNewInTucanoVersion", { app: "Acme", version: "0.9.0" })
    );
  });

  it("offer the full notes only of a version whose page is written down", async () => {
    asked.mockImplementationOnce(async () => await comes());
    await open("0.8.0");
    await wait(0);
    expect(news()?.querySelector(".modal__foot a")).toBeNull();
    await press(L("ui.modal.close"));
    root.unmount();
    root = createRoot(document.querySelector("#root")!);
    asked.mockImplementationOnce(
      async () => await comes(`${HISTORY}\n[0.9.0]: ${PAGE}\n`)
    );
    await open("0.8.0");
    await wait(0);
    expect(news()?.querySelector(".modal__foot a")?.getAttribute("href")).toBe(
      PAGE
    );
  });

  it("don't stay open for a version nothing was written about", async () => {
    asked.mockImplementation(
      async () => await comes(HISTORY.replace("[0.9.0]", "[Unreleased]"))
    );
    await open("0.8.0");
    await wait(0);
    expect(news()).toBeNull();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      seenVersion: "0.9.0",
    });
  });
});
