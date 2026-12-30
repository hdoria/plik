// What the menu of a file in Documents does goes by the file of now. An open menu keeps the file from when it opened,
// and someone else can rename it, send another version, move it or take it away before the person picks. The same menu
// opens in three places: a folder's row, what a search found and the open file. The pages, the menu, its windows and
// the store are the real ones; only the server is simulated.
import { setImmediate } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";
import type { Deferred } from "../src/runner/browser/deferred";
import { noAccess } from "../src/shared/docs";
import type { Doc, DocFolder, DocVersion, DocsTree } from "../src/shared/docs";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const { document, window } = dom;
Object.assign(document, { oninput: null });
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  requestAnimationFrame: vi.fn<() => number>(),
  window,
});
Object.assign(window, {
  innerHeight: 800,
  innerWidth: 1200,
  tucano: { onNavigate: vi.fn<() => void>(), viewing: vi.fn<() => void>() },
});
// Where the menu opens.
Object.assign(window.HTMLElement.prototype, {
  getBoundingClientRect: () => ({ bottom: 0, height: 0, left: 0, width: 0 }),
});

// What the server says on its own, what it has, how long a read of it takes, and what was asked of it.
let say: (event: CoreEvent) => void = vi.fn<(event: CoreEvent) => void>();
let opening: unknown;
let server: DocsTree;
let reading: Promise<unknown>;
const asked = vi.fn<(what: string, how?: unknown) => void>();
const DOES = new Set(["docMove", "docRename", "docToWiki", "docTrash"]);
const reads = vi.fn<() => Promise<unknown>>(async () => null);
vi.stubGlobal(
  "FileReader",
  class {
    result = "data:,YQ==";
    onload: () => void = vi.fn<() => void>();
    async readAsDataURL(): Promise<void> {
      await reads();
      this.onload();
    }
  }
);
const readDocs = async (): Promise<DocsTree> => {
  const answer = server;
  await reading;
  return answer;
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      if (DOES.has(method)) {
        asked(method, params);
      }
      const answers = new Map<string, unknown>([
        ["docHistory", { events: [], versions: VERSIONS }],
        ["docSearch", server.docs.map((doc) => ({ doc, snippet: "" }))],
        ["docText", { text: "" }],
        ["docs", method === "docs" && (await readDocs())],
        ["inbox", { approvals: [], questions: [] }],
        ["snapshot", opening],
      ]);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each other list the page reads is empty
      return (answers.get(method) ?? []) as never;
    }
  ),
  connect: vi.fn<(apply: typeof say) => Promise<void>>(async (apply) => {
    say = apply;
  }),
  disconnect: vi.fn<() => void>(),
}));

const { createRoot } = await import("react-dom/client");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { DocumentsView } =
  await import("../src/renderer/src/components/docs/Documents");
const { sendToWiki } =
  await import("../src/renderer/src/components/docs/DocActions");
const store = await import("../src/renderer/src/store");

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const FINANCE: DocFolder = {
  access: { ...noAccess(), everyone: "edit" },
  audience: "whole-team",
  createdAt: 1,
  createdBy: "person:ana",
  id: "f1",
  name: "Finance",
  needsApproval: false,
  parentId: null,
  privateTo: null,
  rule: "",
};
const INVOICES: DocFolder = {
  ...FINANCE,
  access: null,
  id: "f2",
  name: "Invoices",
  parentId: "f1",
};
const MARCH: DocFolder = { ...INVOICES, id: "f3", name: "March" };
const NOTES: Doc = {
  catalogedAt: null,
  createdAt: 1,
  createdBy: "person:ana",
  filing: null,
  folderId: "f2",
  hash: "",
  id: "d1",
  kind: "text",
  name: "notes.txt",
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 1,
  status: null,
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: 1,
  updatedBy: "person:ana",
  version: 1,
};
const RENAMED: Doc = { ...NOTES, name: "receipts.txt" };
const NEWER: Doc = { ...NOTES, version: 2 };
const VERSIONS: DocVersion[] = [1, 2].map((n) => ({
  at: n,
  by: "person:ana",
  docId: "d1",
  hash: "",
  id: n,
  n,
  note: "",
  size: 1,
}));
const treeOf = (docs: Doc[]): DocsTree => ({
  can: { f1: "edit", f2: "edit", f3: "edit" },
  dates: [],
  docs,
  folders: [FINANCE, INVOICES, MARCH],
  forAll: ["f1", "f2", "f3"],
});
const POSTGRES: Method[] = [
  "docAddVersion",
  "docAsk",
  "docFolderSave",
  "docHistory",
  "docInboxAdd",
  "docMove",
  "docPurge",
  "docRename",
  "docRestoreVersion",
  "docSearch",
  "docText",
  "docToWiki",
  "docs",
  "inbox",
];
const GONE =
  "That file or folder isn't here anymore, or you don't have access to it.";
const READ_ONLY = "You can only read this folder.";
const RENAME = "Rename";
const MOVE = "Move to another folder";
const WIKI = "Send to the Wiki";
const OPENS = [{ item: RENAME }, { item: MOVE }, { item: WIKI }];

const PLACES = [
  {
    place: "a folder",
    view: { folder: "f2", kind: "documents" },
  },
  {
    place: "a search",
    view: { kind: "documents", q: "notes" },
  },
  {
    place: "the open file",
    view: { doc: "d1", folder: "f2", kind: "documents" },
  },
] as const;
const [FOLDER, SEARCH, OPEN_FILE] = PLACES;

let root: Root;
// Long enough for the search, which waits for the typing to stop.
const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
};
const button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label
  );
const click = async (label: string): Promise<void> => {
  await act(async () => {
    button(label)!.click();
  });
};
// The menu of the nth file on the page.
const openMenu = async (nth = 0): Promise<void> => {
  await act(async () => {
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="More options"]'
      ),
    ][nth]!.click();
  });
};
// The page where the file is, with its menu open.
const openAt = async (
  view: Parameters<typeof store.navigate>[0],
  tree: DocsTree
): Promise<void> => {
  server = tree;
  await store.start();
  store.navigate(view);
  await act(async () => {
    root.render(
      <>
        <DocumentsView />
        <Dialogs />
      </>
    );
  });
  await settle();
  await openMenu();
};
// Someone else changes the documents, and the page hears of it and reads them again.
const change = async (tree: DocsTree): Promise<void> => {
  server = tree;
  await act(async () => {
    say({ type: "docs" });
  });
  await settle();
};
// The same, and the read stays under way until the test ends it.
const startChange = async (tree: DocsTree): Promise<Deferred<unknown>> => {
  const slow = deferred<unknown>();
  reading = slow.promise;
  await change(tree);
  return slow;
};
const finish = async (slow: Deferred<unknown>): Promise<void> => {
  await act(async () => {
    slow.resolve(null);
  });
};
const type = async (
  into: HTMLInputElement | null | undefined,
  text: string
): Promise<void> => {
  await act(async () => {
    // linkedom gives a field without a type none, and React hears only a text one.
    into!.setAttribute("type", "text");
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(into, text);
    into!.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const press = async (selector: string): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
  });
};
const choose = async (selector: string): Promise<void> => {
  await act(async () => {
    const picker = document.querySelector<HTMLInputElement>(selector)!;
    Object.assign(picker, { files: [new File(["a"], "notes.txt")] });
    picker.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
const pickFile = async (selector: string): Promise<void> => {
  await press(selector);
  await choose(selector);
};
const dropFiles = async (...names: string[]): Promise<void> => {
  await act(async () => {
    const drop = new window.Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, {
      dataTransfer: { files: names.map((name) => new File(["a"], name)) },
    });
    document.querySelector(".dc-dropzone")!.dispatchEvent(drop);
  });
};
const dialog = (): Element | null => document.querySelector(".modal");
const field = (): HTMLInputElement | null | undefined =>
  dialog()?.querySelector("input");
// linkedom's button doesn't send its form.
const confirmName = async (): Promise<void> => {
  await act(async () => {
    dialog()!
      .querySelector("form")!
      .dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
  });
};
const folder = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(".dc-pick")].find((b) =>
    b.textContent.includes(name)
  );
const told = (): string[] =>
  store
    .getState()
    .toasts.filter((t) => t.leaving !== true)
    .map((t) => t.text);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["clearTimeout", "setTimeout"] });
  asked.mockClear();
  reading = Promise.resolve();
  opening = {
    agents: [],
    approvals: [],
    artifacts: [],
    browsers: [],
    computers: [],
    connectors: [],
    conversations: [],
    inbox: { approvals: [], questions: [] },
    memories: [],
    messages: [],
    people: [ANA],
    postgres: {
      agents: { manage: true, service: "available" },
      methods: POSTGRES,
    },
    routines: [],
    settings: { language: "en", theme: "system", workspaceName: "Ana" },
    skills: [],
    you: "ana",
  };
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    // A question outlives the page it was asked on: one left open would show in the next test.
    button("Cancel")?.click();
  });
  await act(async () => {
    root.unmount();
  });
  for (const { id } of store.getState().toasts) {
    store.dismissToast(id);
  }
  vi.useRealTimers();
});

describe.each(PLACES)(
  "when the file changes with its menu open in $place",
  ({ view }) => {
    it("opens to rename with its new name, and keeps it", async () => {
      await openAt(view, treeOf([NOTES]));
      await change(treeOf([RENAMED]));
      await click(RENAME);
      expect(field()?.value).toBe("receipts");
      await confirmName();
      expect(asked.mock.calls).toStrictEqual([
        ["docRename", { id: "d1", name: "receipts.txt" }],
      ]);
    });

    it("moves the version of now", async () => {
      await openAt(view, treeOf([NOTES]));
      await change(treeOf([{ ...RENAMED, version: 2 }]));
      await click(MOVE);
      expect(dialog()?.textContent).toContain("Move receipts.txt");
      await act(async () => {
        folder("March")!.click();
      });
      await click("Move here");
      expect(asked.mock.calls).toStrictEqual([
        [
          "docMove",
          { audience: "whole-team", folderId: "f3", id: "d1", version: 2 },
        ],
      ]);
    });

    it("sends the version of now to the wiki", async () => {
      await openAt(view, treeOf([NOTES]));
      await change(treeOf([NEWER]));
      await click(WIKI);
      expect(dialog()).not.toBeNull();
      await click(WIKI);
      expect(asked.mock.calls).toStrictEqual([
        ["docToWiki", { id: "d1", version: 2 }],
      ]);
    });

    it("doesn't offer to the wiki what went back to waiting", async () => {
      await openAt(view, treeOf([NOTES]));
      await change(treeOf([{ ...NEWER, status: "review" }]));
      await click(WIKI);
      expect(dialog()).toBeNull();
      expect(told()).toStrictEqual([
        "This document is still waiting for approval. It goes to the Wiki once approved.",
      ]);
    });

    it("doesn't offer to the wiki what not everyone sees anymore", async () => {
      await openAt(view, treeOf([NOTES]));
      await change({ ...treeOf([NOTES]), forAll: ["f1"] });
      await click(WIKI);
      expect(dialog()).toBeNull();
      expect(told()).toStrictEqual([
        "Only a document the whole team sees goes to the Wiki. This one is in a folder not everyone sees.",
      ]);
    });

    it.each(OPENS)(
      "opens nothing for $item once the person can only read it",
      async ({ item }) => {
        await openAt(view, treeOf([NOTES]));
        await change({
          ...treeOf([NOTES]),
          can: { f1: "view", f2: "view", f3: "edit" },
        });
        await click(item);
        expect(dialog()).toBeNull();
        expect(told()).toStrictEqual([READ_ONLY]);
      }
    );

    it("moves from the folder where it is now, to the one suggested now", async () => {
      await openAt(view, treeOf([NOTES]));
      await change(
        treeOf([
          {
            ...NOTES,
            filing: {
              at: 1,
              by: "ana",
              state: "kept",
              suggestedFolderId: "f1",
            },
            folderId: "f3",
          },
        ])
      );
      // The folder's page no longer has the file; its menu is still open.
      await click(MOVE);
      expect(folder("is here")?.textContent).toContain("March");
      expect(folder("suggested")?.textContent).toContain("Finance");
      expect(folder("suggested")?.getAttribute("aria-checked")).toBe("true");
    });
  }
);

describe.each(PLACES)(
  "when it is picked in $place while the page still reads the change",
  ({ view }) => {
    it("opens to rename with the new name", async () => {
      await openAt(view, treeOf([NOTES]));
      const slow = await startChange(treeOf([RENAMED]));
      await click(RENAME);
      expect(dialog()).toBeNull();
      await finish(slow);
      expect(field()?.value).toBe("receipts");
    });

    it("moves the new version", async () => {
      await openAt(view, treeOf([NOTES]));
      const slow = await startChange(treeOf([NEWER]));
      await click(MOVE);
      await finish(slow);
      await act(async () => {
        folder("March")!.click();
      });
      await click("Move here");
      expect(asked.mock.calls).toStrictEqual([
        [
          "docMove",
          { audience: "whole-team", folderId: "f3", id: "d1", version: 2 },
        ],
      ]);
    });

    it.each(OPENS)(
      "opens nothing for $item once it is gone",
      async ({ item }) => {
        await openAt(view, treeOf([NOTES]));
        const slow = await startChange(treeOf([{ ...NOTES, trashedAt: 2 }]));
        await click(item);
        await finish(slow);
        expect(dialog()).toBeNull();
        expect(told()).toStrictEqual([GONE]);
      }
    );

    it.each(OPENS)(
      "opens nothing for $item once the person left",
      async ({ item }) => {
        await openAt(view, treeOf([NOTES]));
        const slow = await startChange(treeOf([RENAMED]));
        await click(item);
        await act(async () => {
          store.navigate({ folder: "f3", kind: "documents" });
        });
        await finish(slow);
        expect(document.querySelector("h3")?.textContent).toBe("March");
        expect(dialog()).toBeNull();
        expect(told()).toStrictEqual([]);
      }
    );

    it.each(OPENS)(
      "opens nothing for $item when the documents can't be read, and the page says so",
      async ({ item }) => {
        await openAt(view, treeOf([NOTES]));
        const slow = await startChange(treeOf([RENAMED]));
        await click(item);
        await act(async () => {
          slow.reject(new Error("The server didn't answer."));
        });
        expect(dialog()).toBeNull();
        expect(document.querySelector(".dc-state")?.textContent).toContain(
          "I couldn't open your documents.The server didn't answer."
        );
      }
    );
  }
);

describe.each([
  { from: SEARCH, to: "another search", words: "contract" },
  { from: SEARCH, to: "the folders", words: "" },
  { from: FOLDER, to: "a search in the same folder", words: "contract" },
])("when $from.place gives way to $to", ({ from, words }) => {
  it.each(OPENS)("opens nothing for $item", async ({ item }) => {
    await openAt(from.view, treeOf([NOTES]));
    const slow = await startChange(treeOf([RENAMED]));
    await click(item);
    await type(
      document.querySelector<HTMLInputElement>(".dc-search input"),
      words
    );
    await settle();
    await finish(slow);
    expect(dialog()).toBeNull();
    expect(told()).toStrictEqual([]);
  });
});

describe("when another item is picked while the page still reads", () => {
  it("opens nothing for a file that then went to the trash", async () => {
    await openAt(FOLDER.view, treeOf([NOTES]));
    const slow = await startChange(treeOf([RENAMED]));
    await click(RENAME);
    await openMenu();
    await click("Send to the trash");
    await finish(slow);
    expect(asked.mock.calls).toStrictEqual([["docTrash", { id: "d1" }]]);
    expect(dialog()).toBeNull();
  });

  it.each([
    {
      at: OPEN_FILE,
      opens: "Who gets into",
      path: ["Change access"],
      what: "who sees an open file",
    },
    {
      at: OPEN_FILE,
      opens: "Go back to version 1",
      path: ["Go back to this one"],
      what: "going back to a version",
    },
    {
      at: FOLDER,
      opens: "New folder",
      path: ["New", "New folder in here"],
      what: "a new folder in this one",
    },
    {
      at: SEARCH,
      opens: "New folder",
      path: ["New", "New folder"],
      what: "a new folder",
    },
  ])("opens nothing over the window of $what", async ({ at, opens, path }) => {
    await openAt(at.view, treeOf([NEWER]));
    const slow = await startChange(treeOf([{ ...NEWER, name: "new.txt" }]));
    await click(RENAME);
    for (const label of path) {
      // oxlint-disable-next-line no-await-in-loop -- one click after the other
      await click(label);
    }
    await finish(slow);
    expect(document.querySelectorAll(".modal")).toHaveLength(1);
    expect(dialog()?.textContent).toContain(opens);
  });

  it.each([
    {
      at: SEARCH,
      meanwhile: async () => {
        await pickFile('.dc-dropzone > [type="file"]');
      },
      opens: "Where should it go?",
      what: "where to keep a file",
    },
    {
      at: SEARCH,
      meanwhile: async () => {
        await dropFiles("dropped.txt");
      },
      opens: "dropped.txt",
      what: "a file dropped on the page",
    },
    {
      at: FOLDER,
      meanwhile: async () => {
        await press(".dc-trash .text-btn");
        await press(".dc-trash__purge");
      },
      opens: "old.txt",
      what: "deleting a file for good",
    },
    {
      at: SEARCH,
      meanwhile: async () => {
        await act(async () => {
          void sendToWiki([NEWER], true);
        });
      },
      opens: WIKI,
      what: "sending what was just kept to the Wiki",
    },
    {
      at: { view: { kind: "documents", q: "which notes?" } as const },
      meanwhile: async () => {
        await press(".dc-ask-btn");
      },
      opens: "which notes?",
      what: "a question to the documents",
    },
  ])(
    "opens nothing over the window of $what",
    async ({ at, meanwhile, opens }) => {
      const old = { ...NOTES, id: "d9", name: "old.txt", trashedAt: 2 };
      await openAt(at.view, treeOf([NOTES, old]));
      const slow = await startChange(treeOf([RENAMED, old]));
      await click(RENAME);
      await meanwhile();
      await finish(slow);
      expect(document.querySelectorAll(".modal")).toHaveLength(1);
      expect(dialog()?.textContent).toContain(opens);
    }
  );

  it("opens nothing over the next file, asked about once the first was sent", async () => {
    await openAt(SEARCH.view, treeOf([NOTES]));
    await dropFiles("first.txt", "second.txt");
    const slow = await startChange(treeOf([RENAMED]));
    const sent = deferred<unknown>();
    reads.mockReturnValueOnce(sent.promise);
    await click("Save without AI");
    await openMenu();
    await click(RENAME);
    await act(async () => {
      sent.resolve(null);
    });
    // Sending takes as long as the reading of the file.
    for (let i = 0; i < 500 && dialog() === null; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- until it shows
      await act(async () => {
        await setImmediate();
      });
    }
    await finish(slow);
    expect(document.querySelectorAll(".modal")).toHaveLength(1);
    expect(dialog()?.textContent).toContain("second.txt");
  });

  it("still opens to rename when what was dropped can't be kept", async () => {
    await openAt(SEARCH.view, treeOf([NOTES]));
    const slow = await startChange(treeOf([RENAMED]));
    await click(RENAME);
    await dropFiles("film.mp4");
    await finish(slow);
    expect(field()?.value).toBe("receipts");
  });

  it.each([
    { at: SEARCH, input: '.dc-dropzone > [type="file"]', of: "the home" },
    { at: FOLDER, input: '.dc-dropzone > [type="file"]', of: "a folder" },
    { at: OPEN_FILE, input: '.dc-side [type="file"]', of: "an open file" },
  ])("opens nothing behind the file chooser of $of", async ({ at, input }) => {
    await openAt(at.view, treeOf([NOTES]));
    const slow = await startChange(treeOf([RENAMED]));
    await click(RENAME);
    await press(input);
    await finish(slow);
    expect(dialog()).toBeNull();
  });

  it.each([
    {
      at: SEARCH,
      input: '.dc-dropzone > [type="file"]',
      opens: "Where should it go?",
    },
    { at: OPEN_FILE, input: '.dc-side [type="file"]', opens: "notes.txt" },
  ])(
    "opens only $opens when the file chooser let another item be picked",
    async ({ at, input, opens }) => {
      await openAt(at.view, treeOf([NEWER]));
      const slow = await startChange(treeOf([{ ...NEWER, name: "new.txt" }]));
      await press(input);
      await openMenu();
      await click(RENAME);
      await choose(input);
      await finish(slow);
      expect(document.querySelectorAll(".modal")).toHaveLength(1);
      expect(dialog()?.textContent).toContain(opens);
    }
  );

  it("opens nothing over the question of a new version", async () => {
    await openAt(OPEN_FILE.view, treeOf([NEWER]));
    const slow = await startChange(treeOf([{ ...NEWER, name: "new.txt" }]));
    await click(RENAME);
    await pickFile('.dc-side [type="file"]');
    await finish(slow);
    expect(document.querySelectorAll(".modal")).toHaveLength(1);
    expect(dialog()?.textContent).toContain("notes.txt");
  });

  it("opens nothing over a file on the full screen", async () => {
    await openAt(OPEN_FILE.view, treeOf([NOTES]));
    const slow = await startChange(treeOf([RENAMED]));
    await click(RENAME);
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[title="Full screen"]')!
        .click();
    });
    await finish(slow);
    expect(document.querySelector(".dc-full")).not.toBeNull();
    expect(dialog()).toBeNull();
  });

  it("opens only what was picked last", async () => {
    const other = { ...NOTES, id: "d2", name: "contract.txt", updatedAt: 0 };
    await openAt(FOLDER.view, treeOf([NOTES, other]));
    const first = await startChange(treeOf([RENAMED, other]));
    await click(RENAME);
    // Another change comes in, and its read takes longer.
    const second = await startChange(treeOf([RENAMED, other]));
    await openMenu(1);
    await click(RENAME);
    await finish(first);
    expect(dialog()).toBeNull();
    await finish(second);
    expect(field()?.value).toBe("contract");
  });
});

describe.each(PLACES)("once a window is open in $place", ({ view }) => {
  it("stays as the person left it", async () => {
    await openAt(view, treeOf([NOTES]));
    await click(RENAME);
    await type(field(), "budget");
    await change(treeOf([RENAMED]));
    expect(field()?.value).toBe("budget");
    await confirmName();
    expect(asked.mock.calls).toStrictEqual([
      ["docRename", { id: "d1", name: "budget.txt" }],
    ]);
  });

  it("moves the version that the person saw, which the server refuses", async () => {
    await openAt(view, treeOf([NOTES]));
    await click(MOVE);
    await change(treeOf([NEWER]));
    await act(async () => {
      folder("March")!.click();
    });
    await click("Move here");
    expect(asked.mock.calls).toStrictEqual([
      [
        "docMove",
        { audience: "whole-team", folderId: "f3", id: "d1", version: 1 },
      ],
    ]);
  });
});

describe("when the open file leaves with its menu open", () => {
  it("closes the menu with the page", async () => {
    await openAt(OPEN_FILE.view, treeOf([NOTES]));
    await change(treeOf([{ ...NOTES, trashedAt: 2 }]));
    expect(button(RENAME)).toBeUndefined();
  });
});
