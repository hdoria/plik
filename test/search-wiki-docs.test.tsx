// ⌘K finds wiki pages, documents and messages by their words: the core's searches, asked a moment after the
// last key; a document in the trash stays out, a failed search leaves other results visible,
// and a message search held back ('busy') is asked again once.
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/shared/lang";

const { window, document } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>',
);
Object.assign(globalThis, {
  window,
  document,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: true }),
});

const doc = (id: string, name: string, trashedAt: number | null = null) => ({
  doc: { id, name, folderId: "f1", trashedAt },
  snippet: "",
});
let wiki: () => unknown = () => [];
let docs: () => unknown = () => [];
let messages: () => unknown = () => [];
const asked: string[] = [];
vi.mock("../src/renderer/src/rpc", () => ({
  callWithTimeout: async (timeout: number, method: string, p: { q: string }) => {
    expect(timeout).toBeGreaterThan(0);
    asked.push(`${method}:${p.q}`);
    return method === "wikiSearch" ? wiki() : method === "docSearch" ? docs() : messages();
  },
}));
const navigate = vi.fn();
const openThread = vi.fn();
vi.mock("../src/renderer/src/store", async (original) => ({
  ...(await original<typeof import("../src/renderer/src/store")>()),
  navigate,
  openThread,
}));
const { useFoundHits } = await import("../src/renderer/src/components/Dialogs");
const { createRoot } = await import("react-dom/client");

let seen: ReturnType<typeof useFoundHits>["hits"] = [];
let pending = false;
let missing: string[] = [];
function Probe({ q }: { q: string }): ReactNode {
  ({ hits: seen, pending, missing } = useFoundHits(q));
  return null;
}
const root = createRoot(document.getElementById("root")!);
const show = async (q: string): Promise<void> => {
  await act(async () => root.render(<Probe q={q} />));
  await act(async () => vi.advanceTimersByTime(300));
  await act(async () => {});
};

beforeEach(() => {
  setLang("pt");
  vi.useFakeTimers();
  asked.length = 0;
  seen = [];
  messages = () => [];
  navigate.mockClear();
  openThread.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("⌘K: wiki pages and documents", () => {
  it("lists the wiki pages and the documents that match, and opens each where it is", async () => {
    wiki = () => [
      {
        title: 'Método "Fiz X para Y e tive resultado Z"',
        kind: "conceito",
        snippet: "",
      },
    ];
    docs = () => [doc("d1", "Proposta Fiz.pdf"), doc("d2", "Velho.pdf", 123)];
    await show("método fiz");
    expect(asked).toEqual(["wikiSearch:método fiz", "docSearch:método fiz", "searchMessages:método fiz"]);
    expect(seen.map((h) => [h.label, h.detail])).toEqual([
      ['Método "Fiz X para Y e tive resultado Z"', "página da wiki"],
      ["Proposta Fiz.pdf", "documento"],
    ]);
    seen[0]!.go();
    seen[1]!.go();
    expect(navigate.mock.calls).toEqual([
      [{ kind: "wiki", title: 'Método "Fiz X para Y e tive resultado Z"' }],
      [{ kind: "documents", folder: "f1", doc: "d1" }],
    ]);
  });

  it("asks once, after the last key, and nothing for an empty box", async () => {
    await act(async () => root.render(<Probe q="m" />));
    await act(async () => root.render(<Probe q="mé" />));
    await show("mét");
    expect(asked).toEqual(["wikiSearch:mét", "docSearch:mét", "searchMessages:mét"]);
    await show("  ");
    expect(seen).toEqual([]);
  });

  it("a search that fails leaves the other", async () => {
    wiki = () => {
      throw new Error("off");
    };
    docs = () => [doc("d1", "Contrato.pdf")];
    await show("contrato");
    expect(seen.map((h) => h.label)).toEqual(["Contrato.pdf"]);
    expect(missing).toEqual(["Wiki"]);
  });

  it("drops what an older search found as soon as the words change", async () => {
    wiki = () => [];
    docs = () => [doc("d1", "Contrato.pdf")];
    await show("contrat");
    expect(seen.map((h) => h.label)).toEqual(["Contrato.pdf"]);
    expect(missing).toEqual([]);
    await act(async () => root.render(<Probe q="xyz" />));
    expect(seen).toEqual([]);
  });

  it("lists the messages found under their own heading, and opens each on its conversation or thread", async () => {
    wiki = () => [];
    docs = () => [];
    messages = () => [
      { conversationId: "c1", messageId: "m1", at: 2, author: "Lia", where: "#engenharia", snippet: "o build do checkout quebrou" },
      { conversationId: "c1", messageId: "m2", threadId: "m0", at: 1, author: "", where: "#engenharia", snippet: "checkout de volta" },
    ];
    await show("checkout");
    expect(seen.map((h) => [h.group, h.label, h.detail])).toEqual([
      ["Mensagens", "o build do checkout quebrou", "Lia · #engenharia"],
      ["Mensagens", "checkout de volta", "#engenharia"],
    ]);
    seen[0]!.go();
    expect(navigate).toHaveBeenLastCalledWith({ kind: "conversation", id: "c1", message: "m1" });
    expect(openThread).not.toHaveBeenCalled();
    seen[1]!.go();
    expect(navigate).toHaveBeenLastCalledWith({ kind: "conversation", id: "c1", message: "m0" });
    expect(openThread).toHaveBeenCalledWith("m0", "m2");
  });

  it("asks the messages again once when the core held the search back, and says it is searching meanwhile", async () => {
    wiki = () => [];
    docs = () => [];
    let tries = 0;
    messages = () => {
      tries++;
      if (tries === 1) throw new Error("busy");
      return [{ conversationId: "c1", messageId: "m1", at: 1, author: "Lia", where: "#geral", snippet: "achou" }];
    };
    await show("achou");
    expect(pending).toBe(true);
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => {});
    expect(tries).toBe(2);
    expect(pending).toBe(false);
    expect(seen.map((h) => h.label)).toEqual(["achou"]);
  });

  it("reports documents and messages when the second busy answer also fails", async () => {
    wiki = () => [];
    docs = () => { throw new Error("offline"); };
    messages = () => { throw new Error("busy"); };
    await show("second attempt");
    await act(async () => vi.advanceTimersByTime(600));
    expect(missing).toEqual(["Documentos", "Mensagens"]);
    expect(asked.filter((s) => s.startsWith("searchMessages"))).toHaveLength(2);
    await act(async () => root.render(<Probe q="different" />));
    expect(missing).toEqual([]);
  });

  it("asks no messages for a single letter", async () => {
    await show("a");
    expect(asked).toEqual(["wikiSearch:a", "docSearch:a"]);
  });
});
