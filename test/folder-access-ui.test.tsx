// "Who gets into <folder>" in Leve, used by clicking: what it shows before Done is what it saves, and marking someone
// and going back saves nothing. A folder that follows the one above only stops when something really changed.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, FolderAccess } from "../src/shared/docs";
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
const closed = vi.fn<() => void>();
const acting = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const show = async (
  own: FolderAccess | null,
  above: FolderAccess = OPEN
): Promise<void> => {
  const parent = folder("Finance", { access: above });
  const inside = folder("Invoices", { access: own, parentId: "Finance" });
  await acting(() => {
    root.render(
      <FolderAccessSheet
        folder={inside}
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
// What Done sends for who gets in, or that it sends nothing.
const done = async (): Promise<unknown> => {
  await acting(() => {
    button("Done").click();
  });
  expect(closed).toHaveBeenCalledOnce();
  expect(call.mock.calls.length).toBeLessThan(2);
  const [sent] = call.mock.calls;
  if (!sent) {
    return "nothing";
  }
  expect(sent).toStrictEqual([
    "docFolderSave",
    expect.objectContaining({ id: "Invoices", parentId: "Finance" }),
  ]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as just checked
  return (sent[1] as { access?: FolderAccess | null }).access;
};

beforeEach(() => {
  setLang("en");
  state = { ...getState(), agents: AGENTS, people: PEOPLE, you: "ana" };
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
    await expect(done()).resolves.toStrictEqual({
      ...OPEN,
      people: { caio: "edit" },
    });
  });

  it("sends only that it asks for approval, when that is all that changed", async () => {
    await show(null);
    await mark("Bia", "Edits", "Sees");
    await acting(() => {
      document.querySelector<HTMLElement>(".lvt-acc__approval button")?.click();
    });
    await expect(done()).resolves.toBeUndefined();
    expect(call.mock.calls[0]?.[1]).toMatchObject({ needsApproval: true });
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
    await expect(done()).resolves.toStrictEqual(
      access({ everyone: "view", people: { bia: "view" } })
    );
  });

  it("doesn't give back editing to who lost it, when the whole company gets it", async () => {
    await show(access({ people: { bia: "edit" } }));
    await mark("Bia", "Sees");
    await mark(COMPANY, "Edits");
    await expect(done()).resolves.toStrictEqual(
      access({ everyone: "edit", people: { bia: "view" } })
    );
  });

  it("doesn't bring back who was taken out by name", async () => {
    await show(access({ people: { bia: "view" } }));
    await mark("Bia", "Can't see");
    await mark(COMPANY, "Sees");
    await expect(done()).resolves.toStrictEqual(access({ everyone: "view" }));
  });

  it("follows the one above again, also after someone is marked and goes back", async () => {
    await show(access({ people: { bia: "edit" } }));
    await acting(() => {
      button("Follow Finance again").click();
    });
    expect(follows()).toBeTruthy();
    await mark("Bia", "Edits", "Sees");
    expect(follows()).toBeTruthy();
    await expect(done()).resolves.toBeNull();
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
      const { allAgents, everyone } = OPEN;
      await expect(done()).resolves.toStrictEqual(
        access({
          ...(above === COMPANY ? { allAgents } : { everyone }),
          ...kept,
        })
      );
    }
  );

  it("goes with that row when nobody marked them", async () => {
    await show(null);
    await mark(COMPANY, "Can't see");
    expect([marked("Bia"), marked("Caio")]).toStrictEqual([
      "Can't see",
      "Can't see",
    ]);
    await expect(done()).resolves.toStrictEqual(access({ allAgents: "read" }));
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
