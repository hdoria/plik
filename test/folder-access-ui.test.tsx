// "Who gets into <folder>" in Leve, used by clicking: what it shows before Done is what it saves, and marking someone
// and going back saves nothing. A folder that follows the one above only stops when something really changed. Saving
// sends only what this person marked: what someone else changed while the sheet was open shows on it, and stays.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, FolderAccess } from "../src/shared/docs";
import type { FolderAccessChange } from "../src/shared/folder-change";
import { setLang } from "../src/shared/lang";
import type { Agent, Person } from "../src/shared/types";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  requestAnimationFrame: vi.fn<() => number>(),
  window,
});
Object.assign(window.HTMLElement.prototype, { focus: vi.fn<() => void>() });

const call = vi.fn<(method: string, params?: unknown) => Promise<unknown>>(
  // oxlint-disable-next-line typescript/no-empty-function -- the sheet only waits for the answer
  async () => {}
);
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one answer for every method
  call: call as never,
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { FolderAccessSheet } =
  await import("../src/renderer/src/components/leve/team/FolderAccess");
const { getState } = await import("../src/renderer/src/store");

const person = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const PEOPLE = [
  person("ana", "Ana", "owner"),
  person("bia", "Bia", "member"),
  person("caio", "Caio", "member"),
];
const agent = (id: string, more: Partial<Agent>): Agent => ({
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: id,
  id,
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: id,
  role: "",
  used: 0,
  ...more,
});
// One area, Sales, that Davi leads.
const AGENTS = [
  agent("davi", { sectorName: "Sales" }),
  agent("eva", { reportsTo: "davi" }),
];
const COMPANY = "The whole company";
const EVERY = "Every colleague";
const SALES = "Colleagues of Sales";

const folder = (id: string, more: Partial<DocFolder>): DocFolder => ({
  access: null,
  createdAt: 1,
  createdBy: "ana",
  id,
  name: id,
  needsApproval: false,
  parentId: null,
  privateTo: null,
  rule: "",
  ...more,
});
const access = (more: Partial<FolderAccess>): FolderAccess => ({
  ...noAccess(),
  ...more,
});
// Everyone sees it and every colleague reads it.
const OPEN = access({ allAgents: "read", everyone: "view" });

let root: Root;
// The folder as it was when the sheet opened: whoever opens it hands it over once.
let opened: DocFolder | undefined;
const closed = vi.fn<() => void>();
const acting = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
// Again with other folders: what someone else changed meanwhile, with the sheet still open.
const show = async (
  own: FolderAccess | null,
  above: FolderAccess = OPEN,
  more: Partial<DocFolder> = {}
): Promise<void> => {
  const parent = folder("Finance", { access: above });
  const inside = folder("Invoices", {
    access: own,
    parentId: "Finance",
    ...more,
  });
  opened ??= inside;
  const first = opened;
  await acting(() => {
    root.render(
      <FolderAccessSheet
        folder={first}
        folders={[parent, inside]}
        onClose={closed}
      />
    );
  });
};
const row = (name: string): Element =>
  document.querySelector(`[role="radiogroup"][aria-label="${name}"]`)!;
const marked = (name: string): string | undefined =>
  row(name).querySelector('[aria-checked="true"]')?.textContent;
const button = (text: string, within: Element | Document = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent === text)!;
const mark = async (name: string, ...options: string[]): Promise<void> => {
  for (const option of options) {
    const target = button(option, row(name));
    expect(target.disabled).toBeFalsy();
    // oxlint-disable-next-line no-await-in-loop -- one click after the other
    await acting(() => {
      target.click();
    });
  }
};
const follows = (): boolean =>
  document
    .querySelector(".lvt-acc__follow")!
    .textContent.startsWith("Today it follows the folder above");
const askApproval = async (): Promise<void> => {
  await acting(() => {
    document.querySelector<HTMLElement>(".lvt-acc__approval button")?.click();
  });
};
// Everything Done sends of the folder, or that it sends nothing.
const saved = async (): Promise<unknown> => {
  await acting(() => {
    button("Done").click();
  });
  expect(closed).toHaveBeenCalledOnce();
  expect(call.mock.calls.length).toBeLessThan(2);
  const [sent] = call.mock.calls;
  if (!sent) {
    return "nothing";
  }
  expect(sent[0]).toBe("docFolderSave");
  return sent[1];
};
// What Done sends when only who gets in was marked: the folder's id and those rows.
const done = async (): Promise<unknown> => {
  const sent = await saved();
  if (sent === "nothing") {
    return sent;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked right after
  const { accessChange } = sent as { accessChange: FolderAccessChange };
  expect(sent).toStrictEqual({ accessChange, id: "Invoices" });
  return accessChange;
};

beforeEach(() => {
  setLang("en");
  state = { ...getState(), agents: AGENTS, people: PEOPLE, you: "ana" };
  opened = undefined;
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await acting(() => {
    root.unmount();
  });
  vi.clearAllMocks();
});

describe("a folder that follows the one above", () => {
  it.each([
    ["Bia", ["Edits", "Sees"]],
    [COMPANY, ["Edits", "Sees"]],
    [COMPANY, ["Can't see", "Sees"]],
    [SALES, ["Reads and keeps", "Reads"]],
    [EVERY, ["Reads and keeps", "Reads"]],
    [EVERY, ["Can't read", "Reads"]],
    // What was already marked, clicked.
    ["Bia", ["Sees"]],
    [SALES, ["Reads"]],
  ])("still does after %s goes through %j", async (name, options) => {
    await show(null);
    await mark(name, ...options);
    expect(follows()).toBeTruthy();
    await expect(done()).resolves.toBe("nothing");
  });

  it("says it has its own rule while something is changed, and saves only that", async () => {
    await show(null);
    await mark("Bia", "Edits", "Sees");
    await mark("Caio", "Edits");
    expect(follows()).toBeFalsy();
    await expect(done()).resolves.toStrictEqual({ people: { caio: "edit" } });
  });

  it("sends only that it asks for approval, when that is all that changed", async () => {
    await show(null);
    await mark("Bia", "Edits", "Sees");
    await askApproval();
    await expect(saved()).resolves.toStrictEqual({
      id: "Invoices",
      needsApproval: true,
    });
  });

  it("goes back to who the one above names", async () => {
    const above = access({ everyone: "view", people: { bia: "edit" } });
    await show(null, above);
    await mark("Bia", "Sees", "Edits");
    expect(follows()).toBeTruthy();
    await expect(done()).resolves.toBe("nothing");
  });
});

describe("a folder with its own rule", () => {
  // Someone named with no more than the whole company has: if it closes to the company, they stay.
  const NAMED = access({
    agents: { eva: "read" },
    allAgents: "read",
    everyone: "view",
    people: { bia: "view" },
    sectors: { davi: "read" },
  });

  it.each([
    ["nothing", []],
    ["Bia", ["Edits", "Sees"]],
    ["Bia", ["Sees"]],
    [COMPANY, ["Edits", "Sees"]],
    [SALES, ["Reads and keeps", "Reads"]],
    [EVERY, ["Can't read", "Reads"]],
  ])("stays as it was after %s goes through %j", async (name, options) => {
    await show(NAMED);
    if (options.length > 0) {
      await mark(name, ...options);
    }
    expect(follows()).toBeFalsy();
    await expect(done()).resolves.toBe("nothing");
  });

  it("stays its own even when it says the same as the one above", async () => {
    await show(OPEN);
    await mark("Bia", "Edits", "Sees");
    expect(follows()).toBeFalsy();
    await expect(done()).resolves.toBe("nothing");
  });

  it("doesn't raise who is named for less than the company has", async () => {
    await show(access({ everyone: "edit", people: { bia: "view" } }));
    await mark("Bia", "Edits");
    await expect(done()).resolves.toBe("nothing");
  });

  it("keeps the name of who goes from editing to only seeing", async () => {
    await show(access({ everyone: "view", people: { bia: "edit" } }));
    await mark("Bia", "Sees");
    await expect(done()).resolves.toStrictEqual({ people: { bia: "view" } });
  });

  it("doesn't give back editing to who lost it, when the whole company gets it", async () => {
    await show(access({ people: { bia: "edit" } }));
    await mark("Bia", "Sees");
    await mark(COMPANY, "Edits");
    await expect(done()).resolves.toStrictEqual({
      everyone: "edit",
      people: { bia: "view" },
    });
  });

  it("doesn't bring back who was taken out by name", async () => {
    await show(access({ people: { bia: "view" } }));
    await mark("Bia", "Can't see");
    await mark(COMPANY, "Sees");
    await expect(done()).resolves.toStrictEqual({
      everyone: "view",
      people: { bia: null },
    });
  });

  it("follows the one above again, also after someone is marked and goes back", async () => {
    await show(access({ people: { bia: "edit" } }));
    await acting(() => {
      button("Follow Finance again").click();
    });
    expect(follows()).toBeTruthy();
    await mark("Bia", "Edits", "Sees");
    expect(follows()).toBeTruthy();
    await expect(done()).resolves.toStrictEqual({ follows: true });
  });

  it("follows the one above again, and changes only what is marked after that", async () => {
    await show(access({ people: { bia: "edit" } }));
    await acting(() => {
      button("Follow Finance again").click();
    });
    await mark("Caio", "Edits");
    expect(follows()).toBeFalsy();
    expect(marked("Bia")).toBe("Sees");
    await expect(done()).resolves.toStrictEqual({
      follows: true,
      people: { caio: "edit" },
    });
  });
});

// The row of the company, or of every colleague, closed after someone was marked the same as it.
describe("someone marked the same as the row above them", () => {
  it.each([
    ["Bia", ["Sees"], COMPANY, "Can't see", { people: { bia: "view" } }],
    [
      "Bia",
      ["Edits", "Sees"],
      COMPANY,
      "Can't see",
      { people: { bia: "view" } },
    ],
    [SALES, ["Reads"], EVERY, "Can't read", { sectors: { davi: "read" } }],
  ] as const)(
    "keeps it when that row closes in the same sheet, %#",
    async (name, options, above, closing, kept) => {
      await show(null);
      await mark(name, ...options);
      await mark(above, closing);
      expect(marked(name)).toBe(options.at(-1));
      await expect(done()).resolves.toStrictEqual({
        ...(above === COMPANY ? { everyone: null } : { allAgents: null }),
        ...kept,
      });
    }
  );

  it("goes with that row when nobody marked them", async () => {
    await show(null);
    await mark(COMPANY, "Can't see");
    expect([marked("Bia"), marked("Caio")]).toStrictEqual([
      "Can't see",
      "Can't see",
    ]);
    await expect(done()).resolves.toStrictEqual({ everyone: null });
  });
});

describe("a folder at the top", () => {
  it("has no one to follow, and saves nothing for a mark undone", async () => {
    const top = folder("Invoices", {});
    await acting(() => {
      root.render(
        <FolderAccessSheet folder={top} folders={[top]} onClose={closed} />
      );
    });
    expect(document.querySelector(".lvt-acc__follow")).toBeNull();
    await mark("Bia", "Edits", "Can't see");
    await expect(done()).resolves.toBe("nothing");
  });
});

describe("someone else changing the same folder while the sheet is open", () => {
  const BIA_EDITS = access({ people: { bia: "edit" } });

  it("keeps out whoever they took out, and saves only what was marked here", async () => {
    await show(BIA_EDITS);
    await show(access({}));
    expect(marked("Bia")).toBe("Can't see");
    await mark("Caio", "Sees");
    await expect(done()).resolves.toStrictEqual({ people: { caio: "view" } });
  });

  it("keeps out whoever they took out after a mark that was undone", async () => {
    await show(BIA_EDITS);
    await mark("Bia", "Sees", "Edits");
    await show(access({}));
    expect(marked("Bia")).toBe("Can't see");
    await expect(done()).resolves.toBe("nothing");
  });

  it("doesn't keep who was marked with what everyone had, when they close it to everyone", async () => {
    await show(OPEN);
    await mark("Bia", "Edits", "Sees");
    await mark(SALES, "Reads");
    await show(access({}));
    expect([marked("Bia"), marked(SALES)]).toStrictEqual([
      "Can't see",
      "Can't read",
    ]);
    await expect(done()).resolves.toBe("nothing");
  });

  it("keeps the marks made here, and shows theirs beside them", async () => {
    await show(access({}));
    await mark("Caio", "Edits");
    await show(access({ allAgents: "read", people: { bia: "view" } }));
    expect(["Bia", "Caio", EVERY].map(marked)).toStrictEqual([
      "Sees",
      "Edits",
      "Reads",
    ]);
    await expect(done()).resolves.toStrictEqual({ people: { caio: "edit" } });
  });

  it("has the last word on the row marked here", async () => {
    await show(BIA_EDITS);
    await mark("Bia", "Sees");
    await show(access({}));
    expect(marked("Bia")).toBe("Sees");
    await expect(done()).resolves.toStrictEqual({ people: { bia: "view" } });
  });

  it("copies nothing of the folder above, which closed meanwhile", async () => {
    await show(null);
    await show(null, access({}));
    expect(marked("Bia")).toBe("Can't see");
    await mark("Caio", "Sees");
    await expect(done()).resolves.toStrictEqual({ people: { caio: "view" } });
  });

  it("doesn't make the folder follow the one above again, when they gave it its own rule", async () => {
    await show(null);
    await show(access({}));
    expect(follows()).toBeFalsy();
    await askApproval();
    await expect(saved()).resolves.toStrictEqual({
      id: "Invoices",
      needsApproval: true,
    });
  });

  it("leaves approval as they put it", async () => {
    await show(null);
    await askApproval();
    await askApproval();
    await show(null, OPEN, { name: "Invoices 2030", needsApproval: true });
    await mark("Bia", "Edits");
    await expect(done()).resolves.toStrictEqual({ people: { bia: "edit" } });
  });
});
