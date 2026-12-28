// A file or a new folder of Documentos asked for again after its answer was
// lost, from the page (src/renderer/src/made-once.ts), to a server that keeps
// receipts as PostgreSQL's does and to one from before them. Everything is made
// up, and nothing leaves the test.
import { parseHTML } from "linkedom";
import { act, useEffect } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, DocsTree } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";

setLang("en");

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: () => 0,
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: {} });

type Sent = Record<string, unknown>;
const { navigate, rpc } = vi.hoisted(() => ({
  navigate: vi.fn<(view: unknown) => void>(),
  rpc: vi.fn<(method: Method, params?: Sent) => Promise<unknown>>(),
}));
let state: State;
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: rpc as never,
}));
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  navigate,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
const { createRoot } = await import("react-dom/client");
const { getState } = await import("../src/renderer/src/store");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");
const { useDocUpload, useInboxUpload } =
  await import("../src/renderer/src/components/docs/upload");
const { FolderPicker } =
  await import("../src/renderer/src/components/docs/doc-ui");
const { DocumentsView } =
  await import("../src/renderer/src/components/docs/Documents");
const { FolderNewSheet } =
  await import("../src/renderer/src/components/leve/team/FolderAccess");

const GONE = "That is gone.";
const MINE: DocFolder = {
  access: null,
  createdAt: 1,
  createdBy: "person:one",
  id: "mine",
  name: "Only mine",
  needsApproval: false,
  parentId: null,
  privateTo: "one",
  rule: "",
};
const CONTRACTS: DocFolder = {
  ...MINE,
  access: { ...noAccess(), everyone: "edit" },
  id: "contracts",
  name: "Contracts",
  privateTo: null,
};
const TREE: DocsTree = {
  can: { contracts: "edit", mine: "edit" },
  dates: [],
  docs: [],
  folders: [MINE, CONTRACTS],
  forAll: ["contracts"],
};
const MAKES = new Set<Method>(["docAdd", "docInboxAdd", "docFolderSave"]);

interface Made {
  folderId?: unknown;
  id: string;
}
const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;
// What the server has, by the order it was made in, and what each request that had an id made.
let made: Made[] = [];
let receipts = new Map<unknown, { content: string; made: Made }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests, in order: made with the answer lost, or refused with nothing made.
let next: ("lost" | "refused" | undefined)[] = [];
// While it is set, a file isn't read before it.
let reading: Promise<unknown> | undefined;

const make = (method: Method, params: Sent = {}): Made => {
  const { clientId, ...rest } = params;
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  const content = JSON.stringify([method, rest]);
  const before =
    knowsIds && clientId !== undefined ? receipts.get(clientId) : undefined;
  let one = before?.made;
  if (before === undefined) {
    count += 1;
    one = { folderId: rest.folderId ?? "mine", id: `made-${count}` };
    made.push(one);
    if (clientId !== undefined) {
      receipts.set(clientId, { content, made: one });
    }
  } else if (before.content !== content) {
    throw new RpcRejection("Another content.");
  } else if (!made.includes(before.made)) {
    throw new Refused(GONE, "not-found");
  }
  if (fate === "lost" || one === undefined) {
    throw new NoAnswer("No answer.");
  }
  return { ...one };
};

const sent = (): Sent[] =>
  rpc.mock.calls.flatMap(([method, params]) =>
    MAKES.has(method) ? [params ?? {}] : []
  );
const ids = (): unknown[] => sent().map(({ clientId }) => clientId);
const madeIds = (): string[] => made.map(({ id }) => id);
const toasts = () => getState().toasts;
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const show = async (screen: ReactNode): Promise<void> => {
  root = createRoot(host);
  root.render(screen);
  await settle();
};
const leave = async (): Promise<void> => {
  root.unmount();
  await settle();
};
const signOut = (): void => {
  closeWithAccess({ unmount: () => {} });
  window.dispatchEvent(new window.Event("tucano:signed-out"));
};
const gate = (): {
  open: (value?: unknown) => void;
  passed: Promise<unknown>;
} => {
  const door: { open?: (value?: unknown) => void } = {};
  const passed = new Promise((resolve) => {
    door.open = resolve;
  });
  return { open: (value) => door.open?.(value), passed };
};

beforeEach(() => {
  made = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  reading = undefined;
  navigate.mockReset();
  vi.stubGlobal(
    "FileReader",
    class {
      result = "";
      onload?: () => void;
      private async after(read: Promise<unknown>): Promise<void> {
        await read;
        this.onload?.();
      }
      readAsDataURL(file: { text: string }): void {
        this.result = `data:text/plain;base64,${btoa(file.text)}`;
        if (reading === undefined) {
          this.onload?.();
        } else {
          void this.after(reading);
        }
      }
    }
  );
  setServed({
    postgres: { methods: ["snapshot", "docs", "docToWiki", ...MAKES] },
  });
  state = {
    ...getState(),
    people: [{ about: "", id: "one", name: "Someone", role: "owner" }],
    ready: true,
    view: { kind: "documents" },
    you: "one",
  };
  rpc.mockReset().mockImplementation(async (method, params) => {
    await Promise.resolve();
    return MAKES.has(method) ? make(method, params) : TREE;
  });
});
afterEach(async () => {
  await leave();
  signOut();
  setServed({});
  vi.unstubAllGlobals();
});

const file = (name: string, text: string): File =>
  // oxlint-disable-next-line no-unsafe-type-assertion -- what the page and the reader above ask of a file
  ({ name, size: text.length, text }) as unknown as File;
const LEASE = file("Lease.txt", "Payment due");
const NOTES = file("Notes.txt", "Call back");
const PLAN = file("Plan.txt", "Monday");

// The two ways a file goes in, as the screens call them, with what each of them says.
type Send = (folder: DocFolder, files: File[]) => Promise<void>;
let send: Send = async () => {};
const keepSend = (given: Send): void => {
  send = given;
};
const FolderUpload = ({ onReady }: { onReady: typeof keepSend }): ReactNode => {
  const { refused, send: upload } = useDocUpload();
  useEffect(() => {
    onReady(async ({ id, name }, files) => {
      await upload(id, name, files, id === CONTRACTS.id);
    });
  });
  return refused.map(({ key, text }) => <p key={key}>{text}</p>);
};
const InboxUpload = ({ onReady }: { onReady: typeof keepSend }): ReactNode => {
  const { refused, send: upload } = useInboxUpload();
  useEffect(() => {
    onReady(async (_folder, files) => {
      await upload(files);
    });
  });
  return refused.map(({ key, text }) => <p key={key}>{text}</p>);
};
const said = (): string =>
  host.querySelector("p:last-child")?.textContent ?? "";
const give = async (...files: File[]): Promise<void> => {
  await act(async () => {
    await send(CONTRACTS, files);
  });
};

describe.each([
  {
    kept: "Kept in Contracts.",
    keptTwo: "2 files kept in Contracts.",
    method: "docAdd" as const,
    params: { folderId: "contracts" },
    screen: <FolderUpload onReady={keepSend} />,
  },
  {
    kept: "File saved in Only mine.",
    keptTwo: "2 files saved in Only mine.",
    method: "docInboxAdd" as const,
    params: {},
    screen: <InboxUpload onReady={keepSend} />,
  },
])("a file by $method", ({ kept, keptTwo, params, screen }) => {
  beforeEach(async () => {
    await show(screen);
  });

  it("is one when it is sent again after a lost answer, and the notice is the same", async () => {
    const before = toasts().length;
    next = ["lost", "refused", "lost"];
    await give(LEASE);
    expect(said()).toBe("Lease.txt: No answer.");
    // A no to the second try says nothing of the first.
    await give(LEASE);
    expect(said()).toBe("Lease.txt: No room.");
    await give(LEASE);
    expect(toasts()).toHaveLength(before);
    await give(LEASE);
    expect(toasts().at(-1)?.text).toBe(kept);
    expect(sent()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(madeIds()).toStrictEqual(["made-1"]);
  });

  it("is the same request on the screen opened again", async () => {
    next = ["lost"];
    await give(LEASE);
    await leave();
    await show(screen);
    await give(LEASE);
    expect(madeIds()).toStrictEqual(["made-1"]);
  });

  it("is another with other bytes or another name, and the first one again when it is put back", async () => {
    next = ["lost", "lost", "lost", "lost"];
    await give(LEASE);
    await give(file("Lease.txt", "Payment made"));
    await give(file("Lease 2.txt", "Payment due"));
    await give(LEASE);
    const [first, second, third, fourth] = ids();
    expect(new Set([first, second, third])).toHaveProperty("size", 3);
    expect(fourth).toBe(first);
  });

  it("is another when it is sent again on purpose", async () => {
    await give(LEASE);
    await give(LEASE);
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(madeIds()).toStrictEqual(["made-1", "made-2"]);
  });

  it("isn't made again once it was deleted until the person sends it once more", async () => {
    const before = toasts().length;
    next = ["lost"];
    await give(LEASE);
    made = [];
    await give(LEASE);
    expect(said()).toBe(`Lease.txt: ${GONE}`);
    expect(toasts()).toHaveLength(before);
    expect(made).toStrictEqual([]);
    await give(LEASE);
    expect(madeIds()).toStrictEqual(["made-2"]);
  });

  it("is the only one sent again among several, and the notice counts what was kept", async () => {
    next = [undefined, "lost", undefined];
    await give(LEASE, NOTES, PLAN);
    expect(said()).toBe("Notes.txt: No answer.");
    expect(toasts().at(-1)?.text).toBe(keptTwo);
    const [first, lost, third] = ids();
    expect(new Set([first, lost, third])).toHaveProperty("size", 3);
    await give(NOTES);
    expect(toasts().at(-1)?.text).toBe(kept);
    expect(ids().at(-1)).toBe(lost);
    expect(madeIds()).toStrictEqual(["made-1", "made-2", "made-3"]);
    // The others were confirmed: sent again, they are others.
    await give(LEASE);
    expect(ids().at(-1)).not.toBe(first);
  });

  it.each([
    { fate: undefined, how: "answered" },
    { fate: "lost" as const, how: "lost" },
  ])(
    "is one request when it is sent again while the first is on its way ($how)",
    async ({ fate }) => {
      const answered = gate();
      next = [fate];
      rpc.mockImplementationOnce(async (method, asked) => {
        await answered.passed;
        return make(method, asked);
      });
      const both = [send(CONTRACTS, [LEASE]), send(CONTRACTS, [LEASE])];
      await vi.waitFor(() => {
        expect(sent()).toHaveLength(1);
      });
      await settle();
      expect(sent()).toHaveLength(1);
      answered.open();
      await act(async () => {
        await Promise.all(both);
      });
      expect(sent()).toHaveLength(1);
      expect(madeIds()).toStrictEqual(["made-1"]);
      expect(said()).toBe(fate === "lost" ? "Lease.txt: No answer." : "");
    }
  );

  it("leaves nothing for whoever signs in next, also when it was still being read", async () => {
    next = ["lost", "lost"];
    await give(LEASE);
    const [first] = ids();
    signOut();
    const read = gate();
    reading = read.passed;
    const late = send(CONTRACTS, [LEASE]);
    await settle();
    signOut();
    read.open();
    await act(async () => {
      await late;
    });
    reading = undefined;
    await give(LEASE);
    const [, second, third] = ids();
    expect(new Set([first, second, third])).toHaveProperty("size", 3);
  });

  it("doesn't take from whoever signs in next what they sent, when the one before is answered late", async () => {
    const answered = gate();
    rpc.mockImplementationOnce(async (method, asked) => {
      await answered.passed;
      return make(method, asked);
    });
    const late = send(CONTRACTS, [LEASE]);
    await vi.waitFor(() => {
      expect(sent()).toHaveLength(1);
    });
    signOut();
    next = ["lost"];
    await give(LEASE);
    answered.open();
    await act(async () => {
      await late;
    });
    await give(LEASE);
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(second);
  });

  it("is made by a server that doesn't know the id, which makes it again as before", async () => {
    knowsIds = false;
    next = ["lost"];
    await give(LEASE);
    await give(LEASE);
    expect(toasts().at(-1)?.text).toBe(kept);
    expect(madeIds()).toStrictEqual(["made-1", "made-2"]);
  });

  it("goes without an id to the SQLite core", async () => {
    setServed({});
    await give(LEASE);
    expect(sent()).toStrictEqual([
      { ...params, data: btoa("Payment due"), name: "Lease.txt" },
    ]);
  });

  it("isn't said to be in the folder it was moved out of", async () => {
    next = ["lost"];
    await give(LEASE);
    const [one] = made;
    if (one !== undefined) {
      one.folderId = params.folderId === undefined ? "contracts" : "mine";
    }
    await give(LEASE);
    expect(toasts().at(-1)).toMatchObject({ text: "Kept in Documents." });
    expect(toasts().at(-1)?.action).toBeUndefined();
  });
});

describe("a file for a folder", () => {
  it("is another in another folder", async () => {
    await show(<FolderUpload onReady={keepSend} />);
    next = ["lost", "lost"];
    await give(LEASE);
    await act(async () => {
      await send(MINE, [LEASE]);
    });
    expect(new Set(ids())).toHaveProperty("size", 2);
  });

  it("is offered to the wiki also when it was found", async () => {
    await show(<FolderUpload onReady={keepSend} />);
    next = ["lost"];
    await give(LEASE);
    await give(LEASE);
    expect(toasts().at(-1)?.action?.label).toBe(
      L("ui.docs.upload.sendToTheWiki")
    );
  });
});

describe("a file for Chegada", () => {
  it("is another request with a suggestion than without", async () => {
    const { addArrivalOnce } = await import("../src/renderer/src/made-once");
    await show(null);
    next = ["lost", "lost", "lost"];
    const ask = async (consent: boolean): Promise<void> => {
      await expect(
        addArrivalOnce("Lease.txt", consent, Promise.resolve("QQ=="))
      ).rejects.toThrow("No answer.");
    };
    await ask(true);
    await ask(false);
    await ask(true);
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
    expect(sent().map(({ consent }) => consent)).toStrictEqual([
      true,
      undefined,
      true,
    ]);
  });
});

// The screens that make a folder: each opened with its field showing, and where the new folder is heard of.
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  );
  expect(button).toBeDefined();
  await act(async () => {
    button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
};
const field = (selector: string): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(selector);
  if (input === null) {
    throw new Error("No field");
  }
  return input;
};
const submit = async (selector: string, name: string): Promise<void> => {
  const input = field(selector);
  input.type = "text";
  // React listens to the native setter, as when someone types.
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )?.set?.call(input, name);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  await settle();
  field(selector)
    .closest("form")
    ?.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
  await settle();
};
const onMade = vi.fn<(folder: DocFolder) => void>();
const newInPage = async (): Promise<void> => {
  await press(L("ui.docs.documents.new"));
  await press(L("ui.docs.documents.newFolder"));
};
const opened = (): unknown => {
  const [last] = navigate.mock.calls.at(-1) ?? [];
  return last;
};

describe.each([
  {
    heard: opened,
    input: ".modal input",
    is: { folder: "made-1", kind: "documents" },
    name: "the home of Documentos",
    open: async (): Promise<void> => {
      await show(<DocumentsView />);
      await newInPage();
    },
    parentId: null,
  },
  {
    heard: opened,
    input: ".modal input",
    is: { folder: "made-1", kind: "documents" },
    name: "a folder's page",
    open: async (): Promise<void> => {
      state = { ...state, view: { folder: "contracts", kind: "documents" } };
      await show(<DocumentsView />);
      await press(L("ui.docs.docFolder.new"));
      await press(L("ui.docs.docFolder.newFolderInHere"));
    },
    parentId: "contracts",
  },
  {
    heard: (): unknown =>
      document.querySelector(".dc-pick.is-on")?.textContent?.trim(),
    input: ".dc-picker__new input",
    is: L("ui.docs.docUi.newFolder"),
    name: "the folder picker",
    open: async (): Promise<void> => {
      await show(
        <FolderPicker
          confirm="Move"
          onClose={() => {}}
          onPick={async () => {}}
          suggest="contracts"
          title="Where"
        />
      );
      await press(L("ui.docs.docUi.newFolderHere"));
    },
    parentId: "contracts",
  },
  {
    heard: (): unknown => onMade.mock.calls.at(-1)?.[0].id,
    input: ".lv-sheet input",
    is: "made-1",
    name: "the team's sheet",
    open: async (): Promise<void> => {
      onMade.mockReset();
      await show(<FolderNewSheet onClose={() => {}} onMade={onMade} />);
    },
    parentId: null,
  },
])("a new folder from $name", ({ heard, input, is, open, parentId }) => {
  beforeEach(open);

  it("is one when it is asked for again after a lost answer, and the person can ask until then", async () => {
    next = ["lost", "refused"];
    await submit(input, "Leases");
    expect(document.body.textContent).toContain("No answer.");
    await submit(input, "Leases");
    expect(document.body.textContent).toContain("No room.");
    await submit(input, " Leases ");
    expect(sent()).toHaveLength(3);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(madeIds()).toStrictEqual(["made-1"]);
    expect(heard()).toStrictEqual(is);
  });

  it("is another with another name", async () => {
    next = ["lost", "lost", "lost"];
    await submit(input, "Leases");
    await submit(input, "Suppliers");
    await submit(input, "Leases");
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  it("isn't made again once it was removed until the person asks once more", async () => {
    next = ["lost"];
    await submit(input, "Leases");
    made = [];
    await submit(input, "Leases");
    expect(document.body.textContent).toContain(GONE);
    expect(made).toStrictEqual([]);
    await submit(input, "Leases");
    expect(madeIds()).toStrictEqual(["made-2"]);
  });

  it("is another once it was confirmed, or for whoever signs in next", async () => {
    await submit(input, "Leases");
    await leave();
    await open();
    next = ["lost"];
    await submit(input, "Leases");
    signOut();
    await submit(input, "Leases");
    expect(new Set(ids())).toHaveProperty("size", 3);
  });

  it("goes without an id to the SQLite core", async () => {
    setServed({});
    await submit(input, "Leases");
    expect(sent()).toStrictEqual([{ name: "Leases", parentId, rule: "" }]);
  });
});

describe("a new folder", () => {
  it("is another with the same name in another place", async () => {
    const { createFolderOnce } = await import("../src/renderer/src/made-once");
    await show(null);
    next = ["lost", "lost", "lost"];
    for (const parentId of [null, "contracts", null]) {
      // oxlint-disable-next-line no-await-in-loop -- one is asked for after the other
      await expect(createFolderOnce(parentId, "Leases")).rejects.toThrow(
        "No answer."
      );
    }
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
    expect(madeIds()).toStrictEqual(["made-1", "made-2"]);
  });
});
