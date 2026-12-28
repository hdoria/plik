// What a server's page says of a newer desktop app, what it calls that app and
// where it sends people (src/renderer/src/components/Update.tsx): PopOS's
// releases page is only for PopOS, and only when there is a version to get. The app's own page follows the
// same rules (test/desktop-update-page.test.ts).
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { UpdateState } from "../src/shared/types";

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
// The app around the page: what it says of itself, and what it is asked for.
let app: (state: unknown) => void = () => {
  throw new Error("The page doesn't listen to the app");
};
const checkUpdates = vi.fn<() => void>();
const installUpdate = vi.fn<() => void>();
Object.assign(window, {
  tucano: {
    checkUpdates,
    installUpdate,
    onUpdate: (hear: typeof app) => {
      app = hear;
    },
    updateState: async () =>
      await Promise.resolve({ status: "off", version: "1.0.0" }),
  },
});

const { createRoot } = await import("react-dom/client");
const { UpdateNote, UpdateSettings } =
  await import("../src/renderer/src/components/Update");

const RELEASES = "https://github.com/hdoria/popos/releases";
const FAILED = { errorKind: "other", next: "2.0.0", status: "error" } as const;
const READY = { next: "2.0.0", status: "ready" } as const;

let root: Root;
// What the app says, on the two places of the page that show it: the note at the
// sidebar's foot and the settings.
const says = async (
  state: Omit<Partial<UpdateState>, "appName"> & { appName?: unknown }
): Promise<void> => {
  await act(async () => {
    root.render(
      <>
        <UpdateNote />
        <UpdateSettings />
      </>
    );
    await Promise.resolve();
  });
  await act(async () => {
    app({ status: "off", version: "1.0.0", ...state });
    await Promise.resolve();
  });
};
const text = (): string => document.querySelector(".hint")?.textContent ?? "";
const note = (): Element | null => document.querySelector(".update-note");
// Where a screen reader hears the note from.
const heard = (): Element | null => document.querySelector('[role="status"]');
const links = (): [string, string | null][] =>
  [...document.querySelectorAll("a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);
const buttons = (): string[] =>
  [...document.querySelectorAll("button")].map((one) => one.textContent);
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (one) => one.textContent === label
  );
  await act(async () => {
    button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};

beforeEach(() => {
  setLang("en");
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  vi.clearAllMocks();
});

describe("in a company's own app", () => {
  // The page is a PopOS server's: only what the app says tells them apart.
  const company = { onReleases: false };

  it.each([
    [
      "en",
      "Couldn’t update on its own. Ask whoever gave you this app for the new version.",
    ],
    [
      "pt",
      "Não deu pra atualizar sozinho. Peça a versão nova a quem te passou este app.",
    ],
    [
      "tr",
      "Kendiliğinden güncellenemedi. Yeni sürümü bu uygulamayı sana verenden iste.",
    ],
  ])(
    "says to ask whoever gave it out for the version it couldn't put in (%s)",
    async (lang, ask) => {
      setLang(lang);
      await says({ ...FAILED, ...company });
      expect(text()).toContain(ask);
      expect(note()?.textContent).toContain(ask);
      expect(links()).toStrictEqual([]);
      expect(buttons()).toStrictEqual([L("ui.update.checkForUpdates")]);
    }
  );

  it.each([
    ["updates are off", { status: "off" }],
    ["it hasn't looked yet", { status: "idle" }],
    ["it is looking", { status: "checking" }],
    ["it is the latest", { checkedAt: 1, status: "latest" }],
    ["one comes down", { next: "2.0.0", percent: 7, status: "downloading" }],
    ["one is ready", READY],
    ["there is no internet", { errorKind: "offline", status: "error" }],
    ["it only failed to look", { errorKind: "other", status: "error" }],
    ["it couldn't put one in", FAILED],
  ] as const)("never leads to PopOS's releases: %s", async (_, state) => {
    await says({ ...state, ...company });
    expect(text()).toContain("You’re on version 1.0.0.");
    expect(links()).toStrictEqual([]);
  });

  it("still puts in the version that is ready", async () => {
    await says({ ...READY, ...company });
    expect(note()?.textContent).toContain("2.0.0 is ready");
    await press("Restart");
    expect(installUpdate).toHaveBeenCalledOnce();
  });
});

describe("when the app only failed to look", () => {
  it("says so, offers to look again and nothing to download", async () => {
    await says({ errorKind: "other", onReleases: true, status: "error" });
    expect(text()).toContain("Couldn’t check for updates. Try again later.");
    expect(links()).toStrictEqual([
      ["Release notes", `${RELEASES}/tag/v1.0.0`],
    ]);
    await press("Check for updates");
    expect(checkUpdates).toHaveBeenCalledOnce();
  });
});

// An app from before it said whose it is was always PopOS.
describe.each([
  ["PopOS", { onReleases: true }],
  ["an app that doesn't say", {}],
])("in %s", (_, popos) => {
  it("gets by hand the version that it couldn't put in", async () => {
    await says({ ...FAILED, ...popos });
    expect(text()).toContain(
      "Couldn’t update on its own. Download the latest version from Releases."
    );
    expect(links()).toStrictEqual([
      ["Download from Releases", `${RELEASES}/latest`],
      ["Download from Releases", `${RELEASES}/latest`],
      ["Release notes", `${RELEASES}/tag/v1.0.0`],
    ]);
    expect(note()?.querySelectorAll("a")).toHaveLength(1);
    expect(buttons()).toStrictEqual(["Check for updates"]);
  });

  it("links to what changed in the version that is ready", async () => {
    await says({ ...READY, ...popos });
    expect(links()).toStrictEqual([
      ["Changed", `${RELEASES}/tag/v2.0.0`],
      ["Release notes", `${RELEASES}/tag/v2.0.0`],
    ]);
    expect(buttons()).toStrictEqual(["Restart", "Restart and update"]);
  });
});

const DOWNLOADING = {
  next: "2.0.0",
  percent: 7,
  status: "downloading",
} as const;
const OFFLINE = { errorKind: "offline", status: "error" } as const;

describe.each([
  ["PopOS", { appName: "PopOS", onReleases: true }, "PopOS"],
  [
    "a company's own app",
    { appName: "Acme Works", onReleases: false },
    "Acme Works",
  ],
  ["an app that doesn't say its name", {}, "PopOS"],
])("what it is called, in %s", (_, says_, name) => {
  it.each([
    ["is ready", READY, `${name} 2.0.0 is ready.`],
    ["comes down", DOWNLOADING, `Downloading ${name} 2.0.0… 7%`],
    ["waits for the internet", OFFLINE, `${name} will try checking`],
    ["is looked for", { status: "idle" }, `${name} looks for new versions`],
  ] as const)("in the settings, when it %s", async (_when, state, words) => {
    await says({ ...state, ...says_ });
    expect(text()).toContain(words);
  });

  it("in the note, when it is ready and when it didn't go in", async () => {
    await says({ ...READY, ...says_ });
    expect(heard()?.textContent).toBe(`${name} 2.0.0 is ready`);
    await says({ ...FAILED, ...says_ });
    expect(heard()?.textContent).toMatch(
      new RegExp(`^${name} 2\\.0\\.0 Couldn’t update on its own\\.`, "u")
    );
  });

  it.each([
    ["updates are off, as in a browser", { status: "off" }],
    ["it hasn't looked yet", { status: "idle" }],
    ["it is looking", { status: "checking" }],
    [
      "it is looking again for one that didn't go in",
      { next: "2.0.0", status: "checking" },
    ],
    ["it is the latest", { checkedAt: 1, status: "latest" }],
    ["one comes down", DOWNLOADING],
    ["it only failed to look", { errorKind: "other", status: "error" }],
    ["there is no internet", OFFLINE],
    [
      "there is no internet for one that didn't go in",
      { ...OFFLINE, next: "2.0.0" },
    ],
  ] as const)("has no note when %s", async (_when, state) => {
    await says({ ...state, ...says_ });
    expect(note()).toBeNull();
    expect(heard()?.textContent).toBe("");
  });
});

describe("the name an app says", () => {
  it.each([
    ["nothing", ""],
    ["spaces around it", " Acme Works "],
    ["41 letters", "A".repeat(41)],
    ["markup", "<b>Acme</b>"],
    ["another line", "Acme\nWorks"],
    ["what turns the line around", "Acme\u202EWorks"],
    ["what doesn't show", "\u3164"],
    ["a number", 7],
    ["an object", { toString: () => "Acme Works" }],
    ["null", null],
  ])("isn't shown when it is %s", async (_, appName) => {
    await says({ ...READY, appName, onReleases: false });
    expect(heard()?.textContent).toBe("PopOS 2.0.0 is ready");
    expect(text()).toContain("PopOS 2.0.0 is ready.");
  });

  it("is shown up to 40 letters", async () => {
    const appName = "Á".repeat(40);
    await says({ ...READY, appName, onReleases: false });
    expect(heard()?.textContent).toBe(`${appName} 2.0.0 is ready`);
  });
});

describe("the note, to who hears the page", () => {
  it("comes in a place that was there before it, once", async () => {
    await says({ status: "checking" });
    const place = heard();
    expect(place?.textContent).toBe("");
    await says({ ...FAILED, onReleases: true });
    expect(heard()).toBe(place);
    const words = [...(place?.childNodes ?? [])];
    expect(words.length).toBeGreaterThan(0);
    // The app says the same again: what is there isn't written over.
    await says({ ...FAILED, error: "Again", onReleases: true });
    expect([...(place?.childNodes ?? [])]).toStrictEqual(words);
    // The button is beside the words, never read with them.
    expect(place?.querySelector("a, button")).toBeNull();
    // It went in after all.
    await says({ ...READY, onReleases: true });
    expect(heard()).toBe(place);
    expect(place?.textContent).toBe("PopOS 2.0.0 is ready");
  });
});
