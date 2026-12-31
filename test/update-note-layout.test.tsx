// How the note of a newer desktop app sits at the sidebar's foot (src/renderer/src/components/Update.tsx). The stylesheets
// decide it, so it needs a browser: with nothing to say it takes no room, and is still there for who hears the page, and an
// app's long name stays inside it.
import { existsSync, readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { chromium } from "playwright";
import type { Browser, Page as View } from "playwright";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SIDEBAR_DEFAULT, SIDEBAR_MIN } from "../src/renderer/src/sidebar-size";
import type { State } from "../src/renderer/src/store";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { setLang } from "../src/shared/lang";
import type { UpdateState } from "../src/shared/types";
import { closeBrowser } from "./helpers/close-browser";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: dom.Node,
  document: dom.document,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window: dom.window,
});
let app: (state: UpdateState) => void = () => {
  throw new Error("The page doesn't listen to the app");
};
Object.assign(dom.window, {
  __TUCANO_WEB__: true,
  tucano: {
    onUpdate: (hear: typeof app) => {
      app = hear;
    },
    updateState: async () =>
      await Promise.resolve({ status: "off", version: "1.0.0" }),
  },
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));

let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { Sidebar } = await import("../src/renderer/src/components/Sidebar");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const css = ["styles", "skins", "desktop", "rail", "completo"]
  .map((name) =>
    readFileSync(
      new URL(`../src/renderer/src/${name}.css`, import.meta.url),
      "utf-8"
    )
  )
  .join("\n");

// Playwright's own Chromium, or the Chrome that a CI runner has. With neither, there is nothing to measure.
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

let view: View;
beforeAll(async () => {
  if (browser) {
    view = await browser.newPage();
  }
});

afterAll(async () => {
  setServed({});
  setLang("en");
  await closeBrowser(browser);
});

const ana = { about: "", id: "ana", name: "Ana", role: "owner" } as const;
// A server on PostgreSQL has none of the foot's own rows yet.
const postgres = postgresSnapshot(
  {
    agents: [],
    boardReplies: [],
    conversations: [],
    former: [],
    managesAgents: true,
    messages: [],
    pendingDms: [],
    people: [ana],
    you: "ana",
  },
  {
    agents: { manage: true, service: "unavailable" },
    installation: "Team",
    methods: ["setMyTheme"],
    name: "Ana",
    prefs: { language: "pt" },
  }
);
const show = async (
  says: Partial<UpdateState>,
  { page = 1280, rows = false, width = SIDEBAR_DEFAULT } = {}
): Promise<void> => {
  await view.setViewportSize({ height: 700, width: page });
  setLang("pt");
  setServed(rows ? {} : postgres);
  state = { ...getState(), people: [ana], ready: true, you: "ana" };
  const at = dom.document.querySelector("#root")!;
  const root = createRoot(at);
  await act(async () => {
    root.render(<Sidebar />);
    await Promise.resolve();
  });
  await act(async () => {
    app({ status: "off", version: "1.0.0", ...says });
    await Promise.resolve();
  });
  const { innerHTML } = at;
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  await view.setContent(`<!doctype html><html data-skin="desktop"><style>${css} * { animation: none !important }</style>
    <div id="root"><div class="app" style="--sidebar-w: ${width}px">${innerHTML}<main class="main"></main></div></div>`);
};
const footHeight = async (): Promise<number> =>
  await view
    .locator(".sidebar__foot")
    .evaluate((foot) => foot.getBoundingClientRect().height);

describe.skipIf(!browser)("the note of a newer desktop app", () => {
  it("takes no room with nothing to say, and is there for who hears the page", async () => {
    await show({ status: "off" });
    await expect(footHeight()).resolves.toBe(0);
    // Hidden, it would come in without a word.
    await expect(
      view.locator(".sidebar__foot").getByRole("status").count()
    ).resolves.toBe(1);
    await show({ next: "2.0.0", status: "ready" });
    await expect(footHeight()).resolves.toBeGreaterThan(40);
    await show({ status: "off" }, { rows: true });
    await expect(footHeight()).resolves.toBeGreaterThan(40);
  });

  // On a phone the bar is a drawer over the page. What hangs from it isn't the page's to scroll, so the bar is measured too.
  it.each([1280, 390, 320])(
    "leaves nothing to scroll with nothing to say, at %i px",
    async (page) => {
      await show({ status: "off" }, { page });
      const spare = await view
        .locator(".sidebar__foot")
        .getByRole("status")
        .evaluate((note) => {
          const whole = document.scrollingElement!;
          const [below, underBar] = [whole, note.closest(".sidebar")!].map(
            (box) => box.scrollHeight - box.clientHeight
          );
          note.scrollIntoView();
          return { below, moved: whole.scrollTop, underBar };
        });
      expect(spare).toStrictEqual({ below: 0, moved: 0, underBar: 0 });
    }
  );

  const failed = { errorKind: "other", status: "error" } as const;

  it("has a download that looks like the other buttons", async () => {
    await show({ ...failed, next: "2.0.0", onReleases: true });
    await expect(
      view
        .locator(".update-note a.btn")
        .evaluate((link) => getComputedStyle(link).textDecorationLine)
    ).resolves.toBe("none");
  });

  it.each(
    [SIDEBAR_MIN, SIDEBAR_DEFAULT].flatMap((width) =>
      ["Atendimento e Vendas Casa do Norte Verde", "W".repeat(40)].flatMap(
        (appName) =>
          [
            { status: "ready" } as const,
            { ...failed, onReleases: false },
            { ...failed, onReleases: true },
          ].map((says) => [width, appName, says] as const)
      )
    )
  )("keeps a long name inside, at %i px: %s, %o", async (width, name, says) => {
    await show({ appName: name, next: "2.0.0", ...says }, { width });
    const spills = await view.locator(".update-note").evaluate((note) => {
      const said = document.createRange();
      said.selectNodeContents(note.querySelector('[role="status"]')!);
      const words = said.getBoundingClientRect();
      const edge = note.getBoundingClientRect();
      const others = [...note.querySelectorAll("a, button")].map((el) =>
        el.getBoundingClientRect()
      );
      const outside = [words, ...others].some(
        (one) =>
          one.left < edge.left ||
          one.right > edge.right ||
          one.bottom > edge.bottom
      );
      const over = others.some(
        (one) =>
          one.left < words.right &&
          one.right > words.left &&
          one.top < words.bottom &&
          one.bottom > words.top
      );
      return { outside, over };
    });
    expect(spills).toStrictEqual({ outside: false, over: false });
  });
});
