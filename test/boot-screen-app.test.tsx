// The opening screen under a company's brand (src/shared/boot-screen.ts), from the folder the company fills to what
// the app draws: its icon where the toucan is, only when it set one. The server's page is built with the same
// function; the built server is checked in test/postgres-brand-server.test.ts. Every name here is made up.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseHTML } from "linkedom";
import { act } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";

import { brandAt, brandIndex, loadServerBrand } from "../src/server/brand";
import type { ServerBrand } from "../src/server/brand";
import { bootScreen } from "../src/shared/boot-screen";
import { L } from "../src/shared/lang";

const HTML =
  '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>';
const { document, window } = parseHTML(HTML);
Object.assign(document, { oninput: null });
Object.assign(window, {
  __TUCANO_WEB__: true,
  tucano: { onNavigate() {}, viewing() {} },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});
// The workspace never arrives: the opening screen stays.
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  connect: async () => {
    await Promise.resolve();
  },
}));

const { createRoot } = await import("react-dom/client");
const { App } = await import("../src/renderer/src/App");
const { applyBrand, brandFromPage } = await import("../src/renderer/src/brand");

const root = mkdtempSync(path.join(tmpdir(), "boot-screen-"));

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

// The first bytes of a square PNG, all the server reads of one.
const png = (side: number): Buffer => {
  const body = Buffer.alloc(33);
  body.write("89504e470d0a1a0a0000000d49484452", 0, "hex");
  body.writeUInt32BE(side, 16);
  body.writeUInt32BE(side, 20);
  return body;
};
// The build's folder, with the product's own icon in it.
const pageDir = path.join(root, "page");
mkdirSync(pageDir);
writeFileSync(path.join(pageDir, "apple-touch-icon.png"), png(180));

const company = (folder: string, brand: object): ServerBrand => {
  const brandDir = path.join(root, folder);
  mkdirSync(path.join(brandDir, "art"), { recursive: true });
  writeFileSync(path.join(brandDir, "art", "icon.png"), png(192));
  writeFileSync(path.join(brandDir, "brand.json"), JSON.stringify(brand));
  return loadServerBrand({ brandDir, pageDir });
};
const acme = company("acme", { icon: "art/icon.png", name: "Acme Works" });
const globex = company("globex", { name: "Globex Lab" });

// What the app shows on a page this server sends, until the workspace arrives.
const opening = async (served: ServerBrand): Promise<string> => {
  const page = parseHTML(brandIndex(HTML, served));
  applyBrand(brandFromPage(page.document), document);
  const app = createRoot(document.querySelector("#root")!);
  await act(async () => {
    app.render(<App />);
    await Promise.resolve();
  });
  const shown = document.querySelector(".boot-wait")?.innerHTML ?? "";
  await act(async () => {
    app.unmount();
    await Promise.resolve();
  });
  return shown;
};
// What is inside it: the mark that it's slow depends on how long the test took.
const screen = (name: string, icon: string | null): string =>
  parseHTML(
    bootScreen({
      icon,
      slow: L("ui.app.takingLongerThanUsual"),
      title: L("ui.app.loadingYourTucano", { product: name }),
    })
  ).document.firstElementChild?.innerHTML ?? "nothing";

describe("the app's opening screen", () => {
  it.each(["/", "/os/"])(
    "shows the company's own icon, served in %s",
    async (base) => {
      const served = brandAt(acme, base);
      const { icon } = served.public;
      expect(icon).toMatch(
        new RegExp(`^${base}brand/icon\\.png\\?v=[\\w-]{16}$`, "u")
      );
      const shown = await opening(served);
      expect(shown).toBe(screen("Acme Works", icon));
      expect(shown).toContain(`url(&quot;${icon}&quot;)`);
      expect(shown).not.toContain("avatar--tuca");
    }
  );

  it("keeps the toucan for a company without one, never the product's icon", async () => {
    const served = brandAt(globex, "/");
    expect(served.public.icon).toMatch(/^\/brand\/icon\.png/u);
    const shown = await opening(served);
    expect(shown).toBe(screen("Globex Lab", null));
    expect(shown).toContain("avatar--tuca is-busy");
    expect(shown).not.toContain("brand/icon.png");
  });
});
