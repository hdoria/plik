// What a screen reader gets of the people and agents on screen, from the names a real browser works out, in the app
// itself (test/fixtures/room-names.ts) and on its board (test/fixtures/board-keys.tsx): each name once where it is written beside the face, and still said where the face
// is alone. Playwright's Chromium when this machine has it, otherwise the Chrome installed; with neither, skipped.
import { existsSync } from "node:fs";

import { chromium } from "playwright";
import type { Browser, CDPSession, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FIXTURE_PAGE, fixturePage, untilReady } from "./helpers/fixture-page";

const APP = "test/fixtures/room-names.ts";
const BOARD = "test/fixtures/board-keys.tsx";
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

const pages = new Map<string, Awaited<ReturnType<typeof fixturePage>>>();

type Tree = Awaited<ReturnType<typeof treeOf>>;
const treeOf = async (keys: CDPSession) => {
  const { nodes } = await keys.send("Accessibility.getFullAXTree");
  return new Map(nodes.map((node) => [node.nodeId, node]));
};

// What has its own name is said by it, whole, whatever is inside.
const NAMED = new Set(["button", "image", "link", "StaticText"]);
const heardFrom = (tree: Tree, id: string): string[] => {
  const node = tree.get(id);
  if (!node) {
    return [];
  }
  const name = String(node.name?.value ?? "").trim();
  if (!node.ignored && NAMED.has(String(node.role?.value))) {
    return name === "" ? [] : [name];
  }
  return (node.childIds ?? []).flatMap((child) => heardFrom(tree, child));
};
// What is said of each of these on the page, in order.
const heard = async (page: Page, selector: string): Promise<string[]> => {
  const keys = await page.context().newCDPSession(page);
  const { root } = await keys.send("DOM.getDocument");
  const { nodeIds } = await keys.send("DOM.querySelectorAll", {
    nodeId: root.nodeId,
    selector,
  });
  const tree = await treeOf(keys);
  const nodes = [...tree.values()];
  const said: string[] = [];
  for (const nodeId of nodeIds) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, on one page
    const { node } = await keys.send("DOM.describeNode", { nodeId });
    const at = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId);
    said.push(at ? heardFrom(tree, at.nodeId).join(" | ") : "");
  }
  await keys.detach();
  return said;
};

// One of the pages at this address, once it has what is wanted. In the app it is Bia, who looks after it.
const visit = async (
  address: string,
  wanted: string,
  check: (page: Page) => Promise<void>,
  fixture = APP
): Promise<void> => {
  const page = await browser!.newPage({
    viewport: { height: 900, width: 1280 },
  });
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await pages.get(fixture)!(page.context());
    await untilReady(page, wanted, async () => {
      await page.goto(`${FIXTURE_PAGE}?you=bia${address}`);
      await page.locator(wanted).first().waitFor();
    });
    await check(page);
    expect(errors).toStrictEqual([]);
  } finally {
    await page.close();
  }
};

const ME = "Bia Exemplo de Sobrenome Muito Mais Comprido";
const MARIA = "Maria Fictícia de Albuquerque Cavalcanti";
const JOAQUIM = "Joaquimfictíciodealbuquerquecavalcanti";
const LONG_ROLE = "Atendimento e relacionamento com clientes";

describe.skipIf(!browser)("the names a screen reader says", () => {
  beforeAll(async () => {
    for (const fixture of [APP, BOARD]) {
      pages.set(
        fixture,
        // oxlint-disable-next-line no-await-in-loop -- one build at a time
        await fixturePage(
          fixture,
          (code) =>
            `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div>${code}</body></html>`
        )
      );
    }
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("come once in the column of who is in a channel, of agents and of people", async () => {
    await visit("#/c/vendas", ".in-room .in-room__row", async (page) => {
      const rows = await heard(page, ".in-room__row:not(.in-room__add)");
      expect(rows.toSorted()).toStrictEqual(
        [
          "Caio Vendas",
          "Assistente de Contratos, Licitações e Convênios Jurídico",
          `Assistente de Suporte e Relações Internacionais ${LONG_ROLE}`,
          `Lia ${LONG_ROLE}`,
          "Assistente de Pesquisas e Relatórios",
          `${ME} | you`,
          "Davi",
          MARIA,
          JOAQUIM,
        ].toSorted()
      );
    });
  });

  it("come once in the sidebar, of agents and of people", async () => {
    await visit("#/c/vendas", ".sidebar .person-item", async (page) => {
      const rows = await heard(page, ".sidebar .nav-item");
      const of = (name: string): string[] =>
        rows.filter((row) => row.includes(name));
      expect(of("Caio")).toStrictEqual(["Caio Vendas"]);
      expect(of("Lia ")).toStrictEqual([`Lia ${LONG_ROLE}`]);
      expect(of("Pesquisas")).toStrictEqual([
        "Assistente de Pesquisas e Relatórios",
      ]);
      expect(of("Davi")).toHaveLength(1);
      // The name first, with no initials before it. What the person is comes after.
      expect(of("Davi")[0]).toMatch(/^Davi\b/u);
      expect(of("Maria")[0]).toMatch(/^Maria Fictícia\b/u);
    });
  });

  it("come once over a message", async () => {
    await visit("#/c/vendas", ".msg--person", async (page) => {
      const [said] = await heard(page, ".msg--person");
      expect(said?.split(" | ").filter((s) => s === "Davi")).toHaveLength(1);
      expect(said?.split(" | ")).not.toContain("D");
    });
  });

  it("are said by the face alone: an agent mentioned by its handle, and me by my picture", async () => {
    await visit("#/c/vendas", ".msg .mention", async (page) => {
      await expect(heard(page, ".msg .mention")).resolves.toStrictEqual([
        "Caio @short",
      ]);
    });
    await visit("#/people", ".me-photo", async (page) => {
      const [said] = await heard(page, ".me-photo");
      expect(said?.split(" | ")[0]).toBe(ME);
      expect(said?.split(" | ")).not.toContain("BE");
    });
  });

  it("come once on the board, and a face says who its card doesn't name", async () => {
    await visit(
      "",
      ".bd-done-row",
      async (page) => {
        const words = async (selector: string): Promise<string[][]> => {
          const said = await heard(page, selector);
          return said.map((s) => s.split(" | "));
        };
        // On a card that is done, only the face says who did it.
        const done = await words(".bd-done-row");
        expect(done[0]?.slice(0, 2)).toStrictEqual(["Cedar", "Do sown"]);
        const [routine] = await words(".bd-card.routine .bd-c-top");
        expect(routine?.filter((s) => s === "Cedar")).toHaveLength(1);
        // Of the two on a task, the line names who is at work.
        const team = await words(".bd-c-top:has(.bd-crew)");
        expect(team[0]?.slice(0, 2)).toStrictEqual(["Rowan", "Cedar on it"]);
      },
      BOARD
    );
  });
});
