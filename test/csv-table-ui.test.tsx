// A CSV opened in Documents and beside a conversation has each value in its own
// column, whether its columns are separated by a comma or by a semicolon
// (src/shared/csv.ts), as the agent that is sent one reads it
// (src/core/wiki-extract.ts).
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { parseCsv } from "../src/core/wiki-extract";
import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { Doc, DocFolder, DocsTree } from "../src/shared/docs";
import type { Artifact } from "../src/shared/types";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});
Object.assign(window, {
  __TUCANO_WEB__: true,
  matchMedia: () => ({ matches: false }),
  tucano: {},
});

const answers = vi.hoisted((): Record<string, unknown> => ({}));
let now: Partial<State> = {};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string) => Promise<never>>(
    async (method) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what each test says the server answers
      await Promise.resolve(answers[method] as never)
  ),
}));
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ...now }),
  };
});
const { createRoot } = await import("react-dom/client");
const { DocumentsView } =
  await import("../src/renderer/src/components/docs/Documents");
const { FileViewer } =
  await import("../src/renderer/src/components/FileViewer");
const { SidePanel } = await import("../src/renderer/src/components/Panel");

const NAME = "clientes.csv";
const artifact: Artifact = {
  agentId: "",
  conversationId: "c1",
  createdAt: 1,
  id: "f1",
  kind: "csv",
  messageId: "m1",
  name: NAME,
  size: 100,
  source: "anexo",
  title: NAME,
};
const folder: DocFolder = {
  access: noAccess(),
  createdAt: 1,
  createdBy: "person:one",
  id: "mine",
  name: "Personal",
  needsApproval: false,
  parentId: null,
  privateTo: "one",
  rule: "",
};
const doc: Doc = {
  catalogedAt: null,
  createdAt: 1,
  createdBy: "person:one",
  filing: null,
  folderId: folder.id,
  hash: "",
  id: "d1",
  kind: "csv",
  name: NAME,
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 100,
  status: null,
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: 1,
  updatedBy: "person:one",
  version: 1,
};
const tree: DocsTree = {
  can: { [folder.id]: "edit" },
  dates: [],
  docs: [doc],
  folders: [folder],
  forAll: [],
};

let root: Root;
let revision = 0;
const cells = (): (string | null)[][] =>
  [...document.querySelectorAll("table.csv tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent)
  );
const open = async (screen: ReactNode, text: string): Promise<void> => {
  answers.artifactText = text;
  answers.docText = { text };
  await act(async () => {
    root.render(screen);
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

beforeEach(() => {
  setServed({ postgres: { methods: ["docs", "docText", "docHistory"] } });
  answers.docs = tree;
  answers.docHistory = { events: [], versions: [] };
  revision += 1;
  now = {
    artifacts: [artifact],
    docsRev: revision,
    panel: { id: artifact.id, kind: "artifact" },
    panelWide: true,
    view: { doc: doc.id, folder: folder.id, kind: "documents" },
    you: "one",
  };
  const host = document.querySelector("#root");
  if (host === null) {
    throw new Error("no page");
  }
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
});

// As Excel saves them in Portuguese, where the comma is of the cents.
const SEMICOLONS: [string, string, string[][]][] = [
  [
    "with a comma in a value",
    "Cliente;Preço;Pagamento\r\nSão João;R$ 1.234,56;à vista\r\n",
    [
      ["Cliente", "Preço", "Pagamento"],
      ["São João", "R$ 1.234,56", "à vista"],
    ],
  ],
  [
    "with a comma from its first line on",
    "São João;R$ 1.234,56;à vista\r\nAna;9,90;a prazo",
    [
      ["São João", "R$ 1.234,56", "à vista"],
      ["Ana", "9,90", "a prazo"],
    ],
  ],
  [
    "with as many commas as semicolons in its first line",
    "Ana;10,50\nBia;7,25",
    [
      ["Ana", "10,50"],
      ["Bia", "7,25"],
    ],
  ],
  [
    "with a comma between quotes",
    '"Cidade, bairro, rua";Valor\n"Recife, PE";10',
    [
      ["Cidade, bairro, rua", "Valor"],
      ["Recife, PE", "10"],
    ],
  ],
  [
    "under a title of its own",
    "Vendas\nCliente;Valor\nAna;10,50",
    [["Vendas"], ["Cliente", "Valor"], ["Ana", "10,50"]],
  ],
  [
    "under a title with a comma, and a last line of its own",
    "Saldo: 1.234,56\nData;Valor\n01/12;10,50\n02/12;7\n\nFim",
    [
      ["Saldo: 1.234,56"],
      ["Data", "Valor"],
      ["01/12", "10,50"],
      ["02/12", "7"],
      ["Fim"],
    ],
  ],
  [
    "with a comma and a space in every line",
    "Nome;Cidade, UF\nAna;Recife, PE",
    [
      ["Nome", "Cidade, UF"],
      ["Ana", "Recife, PE"],
    ],
  ],
  [
    "with lines of other lengths",
    "a;b;c\n1;2",
    [
      ["a", "b", "c"],
      ["1", "2"],
    ],
  ],
];
const COMMAS: [string, string, string[][]][] = [
  [
    "with a semicolon in a value",
    "Nome,Nota\nAna,bom;rápido;barato;leve",
    [
      ["Nome", "Nota"],
      ["Ana", "bom;rápido;barato;leve"],
    ],
  ],
  [
    "with more semicolons than commas in its first line",
    "Nome,Nota (0;5;10)\nAna,5",
    [
      ["Nome", "Nota (0;5;10)"],
      ["Ana", "5"],
    ],
  ],
  [
    "with one line, and a semicolon in it",
    "Ana,bom; barato",
    [["Ana", "bom; barato"]],
  ],
  [
    "with semicolons between quotes in its first line",
    '"a;b;c",d\n"x; ""y""\nz",2',
    [
      ["a;b;c", "d"],
      ['x; "y"\nz', "2"],
    ],
  ],
  [
    "of numbers alone",
    "1,2,3\n4,5,6",
    [
      ["1", "2", "3"],
      ["4", "5", "6"],
    ],
  ],
  ["of one column", "Nome\nAna", [["Nome"], ["Ana"]]],
  [
    "of one column, with semicolons in it",
    'Contato\na@example.com;b@example.com\n"Ana, Bia"\nc@example.com',
    [
      ["Contato"],
      ["a@example.com;b@example.com"],
      ["Ana, Bia"],
      ["c@example.com"],
    ],
  ],
];

describe.each([
  ["in Documents", <DocumentsView key="documents" />],
  ["beside the conversation", <SidePanel key="panel" />],
])("a CSV opened %s", (_where, screen) => {
  it.each(SEMICOLONS)("separated by semicolons, %s", async (_a, text, rows) => {
    await open(screen, text);
    expect(cells()).toStrictEqual(rows);
  });

  it.each(COMMAS)("separated by commas, %s", async (_a, text, rows) => {
    await open(screen, text);
    expect(cells()).toStrictEqual(rows);
  });
});

test("keeps a file separated by tabs as it was, with a semicolon in a value", async () => {
  const text = "a;b\tc,d\n1;2;3\t4";
  await open(
    <FileViewer
      kind="csv"
      loadText={async () => await Promise.resolve(text)}
      name="medidas.tsv"
      size={text.length}
      title="medidas"
      url="./doc/d2/medidas.tsv"
    />,
    text
  );
  expect(cells()).toStrictEqual([
    ["a;b", "c,d"],
    ["1;2;3", "4"],
  ]);
});

test.each([...SEMICOLONS, ...COMMAS])(
  "has the same columns for an agent, %s",
  (_a, text, rows) => {
    expect(parseCsv(text)).toStrictEqual(rows);
  }
);
