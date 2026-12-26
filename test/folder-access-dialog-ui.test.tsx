// "Who gets into <folder>" in Completo (components/docs/DocAccess.tsx), with someone else changing the same folder while
// it is open: theirs shows on it and stays, and saving sends only what was picked here. The same for Leve in
// folder-access-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder, FolderAccess } from "../src/shared/docs";
import type { FolderAccessChange } from "../src/shared/folder-change";
import { setLang } from "../src/shared/lang";
import type { Person } from "../src/shared/types";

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

const call = vi.fn<(method: string, params?: unknown) => Promise<unknown>>(
  // oxlint-disable-next-line typescript/no-empty-function -- the page only waits for the answer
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
  toast: vi.fn<() => void>(),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
type ModalProps = ComponentProps<
  typeof import("../src/renderer/src/components/Modal").Modal
>;
vi.mock(import("../src/renderer/src/components/Modal"), async (original) => ({
  ...(await original()),
  Modal: ({ children, title }: ModalProps) => (
    <section aria-label={title}>{children}</section>
  ),
}));

const { createRoot } = await import("react-dom/client");
const { DocAccessDialog } =
  await import("../src/renderer/src/components/docs/DocAccess");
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
const TEAM = "The whole team";
const access = (more: Partial<FolderAccess> = {}): FolderAccess => ({
  ...noAccess(),
  ...more,
});
// The whole team sees it.
const OPEN = access({ everyone: "view" });
const BIA_EDITS = access({ people: { bia: "edit" } });

let root: Root;
const closed = vi.fn<() => void>();
const acting = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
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
// "Invoices", in "Finance". Again with other folders: what someone else changed meanwhile, with the dialog still open.
const show = async (
  own: FolderAccess | null,
  above: FolderAccess = OPEN
): Promise<void> => {
  const inside = folder("Invoices", { access: own, parentId: "Finance" });
  const folders = [folder("Finance", { access: above }), inside];
  await acting(() => {
    root.render(
      <DocAccessDialog
        folder={inside}
        onClose={closed}
        tree={{ can: {}, dates: [], docs: [], folders, forAll: [] }}
      />
    );
  });
};
const optionsOf = (name: string): Element[] => [
  ...document.querySelectorAll(
    `[role="radiogroup"][aria-label="${name}"] [role="radio"]`
  ),
];
const shows = (...names: string[]): (string | undefined)[] =>
  names.map((name) =>
    optionsOf(name)
      .find((o) => o.getAttribute("aria-checked") === "true")
      ?.textContent?.trim()
  );
const click = async (target: Element | undefined): Promise<void> => {
  await acting(() => {
    target?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const pick = async (name: string, ...options: string[]): Promise<void> => {
  for (const option of options) {
    // oxlint-disable-next-line no-await-in-loop -- one click after the other
    await click(optionsOf(name).find((o) => o.textContent?.trim() === option));
    expect(shows(name)).toStrictEqual([option]);
  }
};
const same = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(".dc-inherit input")!;
// Ticked or not, the other way round.
const tick = async (): Promise<void> => {
  const box = same();
  box.checked = !box.checked;
  await click(box);
};
const saveButton = (): HTMLButtonElement =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Save"
  )!;
// What Save sends for who gets in, or that there is nothing to save.
const saved = async (): Promise<unknown> => {
  if (saveButton().disabled) {
    return "nothing";
  }
  await click(saveButton());
  expect(closed).toHaveBeenCalledOnce();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked right after
  const { accessChange } = call.mock.calls[0]![1] as {
    accessChange: FolderAccessChange;
  };
  expect(call.mock.calls).toStrictEqual([
    ["docFolderSave", { accessChange, id: "Invoices" }],
  ]);
  return accessChange;
};

beforeEach(() => {
  setLang("en");
  state = { ...getState(), agents: [], people: PEOPLE, you: "ana" };
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await acting(() => {
    root.unmount();
  });
  vi.clearAllMocks();
});

describe("someone else changing the same folder while the dialog is open", () => {
  it("keeps out whoever they took out, and saves only what was picked here", async () => {
    await show(BIA_EDITS);
    await show(access());
    expect(shows("Bia")).toStrictEqual(["Can't see"]);
    await pick("Caio", "Sees");
    await expect(saved()).resolves.toStrictEqual({ people: { caio: "view" } });
  });

  it("keeps out whoever they took out after a pick that was undone", async () => {
    await show(BIA_EDITS);
    await pick("Bia", "Sees", "Edits");
    await show(access());
    expect(shows("Bia")).toStrictEqual(["Can't see"]);
    await expect(saved()).resolves.toBe("nothing");
  });

  it("keeps out whoever they took out after a pick that was undone, with the team let in here", async () => {
    await show(BIA_EDITS);
    await pick("Bia", "Sees", "Edits");
    await pick(TEAM, "Sees");
    await show(access());
    expect(shows("Bia")).toStrictEqual(["Sees"]);
    await expect(saved()).resolves.toStrictEqual({ everyone: "view" });
  });

  it("leaves the team out when they close it after a pick on it that was undone", async () => {
    await show(OPEN);
    await pick(TEAM, "Can't see", "Sees");
    await show(access());
    expect(shows(TEAM)).toStrictEqual(["Can't see"]);
    await expect(saved()).resolves.toBe("nothing");
  });

  it("doesn't keep who was picked with what the whole team had, when they close it to the team", async () => {
    await show(OPEN);
    await pick("Bia", "Edits", "Sees");
    await show(access());
    expect(shows("Bia")).toStrictEqual(["Can't see"]);
    await expect(saved()).resolves.toBe("nothing");
  });

  it("keeps who was picked with what the whole team had, when the team is closed here", async () => {
    await show(OPEN);
    await pick("Bia", "Edits", "Sees");
    await pick(TEAM, "Can't see");
    expect(shows("Bia", "Caio")).toStrictEqual(["Sees", "Can't see"]);
    await expect(saved()).resolves.toStrictEqual({
      everyone: null,
      people: { bia: "view" },
    });
  });

  it("has the last word on the row picked here, and shows theirs beside it", async () => {
    await show(BIA_EDITS);
    await pick("Bia", "Sees");
    await show(access({ people: { caio: "edit" } }));
    expect(shows("Bia", "Caio")).toStrictEqual(["Sees", "Edits"]);
    await expect(saved()).resolves.toStrictEqual({ people: { bia: "view" } });
  });
});

describe("the same access as the folder above", () => {
  it("copies nothing of the folder above, which closed meanwhile", async () => {
    await show(null);
    expect(same().checked).toBeTruthy();
    await tick();
    await show(null, access());
    expect(shows("Bia")).toStrictEqual(["Can't see"]);
    await pick("Caio", "Sees");
    await expect(saved()).resolves.toStrictEqual({
      follows: false,
      people: { caio: "view" },
    });
  });

  it("has nothing to save when they give the folder its own rule", async () => {
    await show(null);
    await show(access());
    expect(same().checked).toBeFalsy();
    await expect(saved()).resolves.toBe("nothing");
  });

  it("follows the one above when it is asked here", async () => {
    await show(BIA_EDITS);
    await tick();
    expect(same().checked).toBeTruthy();
    await expect(saved()).resolves.toStrictEqual({ follows: true });
  });

  it("goes back to following, with nothing to save, when it is asked again", async () => {
    await show(null);
    await tick();
    expect(saveButton().disabled).toBeFalsy();
    await pick("Bia", "Edits");
    await tick();
    expect(same().checked).toBeTruthy();
    await expect(saved()).resolves.toBe("nothing");
  });

  it("keeps what was picked here when they make the folder follow the one above", async () => {
    await show(access());
    await pick("Bia", "Edits");
    await show(null);
    expect(same().checked).toBeFalsy();
    expect(shows("Bia", "Caio")).toStrictEqual(["Edits", "Sees"]);
    await expect(saved()).resolves.toStrictEqual({
      follows: false,
      people: { bia: "edit" },
    });
  });
});
