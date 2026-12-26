// A folder's own page in Completo (components/docs/DocFolder.tsx): its name, what it is for and approval are each saved
// by themselves. With the rest of the folder left out, what someone else changed meanwhile stays, who gets in included.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { noAccess } from "../src/shared/docs";
import type { DocFolder } from "../src/shared/docs";
import { setLang } from "../src/shared/lang";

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
type Menu = ComponentProps<
  typeof import("../src/renderer/src/components/Dialogs").ContextMenu
>;
vi.mock(import("../src/renderer/src/components/Dialogs"), async (original) => ({
  ...(await original()),
  // Every item in sight as soon as the menu opens.
  ContextMenu: ({ menu }: Menu) =>
    menu?.items.map(
      (item) =>
        item !== "separator" && (
          <button
            key={item.label}
            onClick={() => {
              item.onClick();
            }}
            type="button"
          >
            {item.label}
          </button>
        )
    ),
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
const { DocFolderView } =
  await import("../src/renderer/src/components/docs/DocFolder");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const FOLDER: DocFolder = {
  access: { ...noAccess(), everyone: "view" },
  createdAt: 1,
  createdBy: "ana",
  id: "f1",
  name: "Invoices",
  needsApproval: false,
  parentId: null,
  privateTo: null,
  rule: "What goes out",
};

let root: Root;
const acting = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const press = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name
  );
  expect(button).toBeDefined();
  await acting(() => {
    button?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
// The DOM of these tests has no typing: the box hears it from React itself.
const type = async (box: Element, value: string): Promise<void> => {
  const key = Object.keys(box).find((k) => k.startsWith("__reactProps"));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what React keeps on the element it drew
  const { onChange } = Reflect.get(box, key ?? "") as {
    onChange: (event: { target: { value: string } }) => void;
  };
  await acting(() => {
    onChange({ target: { value } });
  });
};
// Opening the page may ask for the documents too: what counts is what it saves.
const saves = (): unknown[] =>
  call.mock.calls.filter(([method]) => method === "docFolderSave");

beforeEach(async () => {
  setLang("en");
  setServed({ postgres: { methods: ["docs", "docDecide", "docFolderSave"] } });
  state = {
    ...getState(),
    agents: [],
    people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
    you: "ana",
  };
  root = createRoot(document.querySelector("#root")!);
  await acting(() => {
    root.render(
      <DocFolderView
        folder={FOLDER}
        tree={{
          can: { f1: "edit" },
          dates: [],
          docs: [],
          folders: [FOLDER],
          forAll: [],
        }}
        upload={{
          dismiss: vi.fn<() => void>(),
          refused: [],
          send: vi.fn<() => Promise<void>>(),
          sending: [],
        }}
        words={{ long: () => "", short: () => "" }}
      />
    );
  });
});
afterEach(async () => {
  await acting(() => {
    root.unmount();
  });
  setServed({});
  vi.clearAllMocks();
});

describe("a folder's own page saves only what was changed on it", () => {
  it("sends the name alone", async () => {
    await press("More folder options");
    await press("Rename folder");
    await acting(() => {
      document
        .querySelector("form")
        ?.dispatchEvent(new window.Event("submit", { bubbles: true }));
    });
    expect(saves()).toStrictEqual([
      ["docFolderSave", { id: "f1", name: "Invoices" }],
    ]);
  });

  it("sends what the folder is for alone", async () => {
    await press("Change the rule");
    await type(document.querySelector("textarea")!, "What we send");
    await press("Save");
    expect(saves()).toStrictEqual([
      ["docFolderSave", { id: "f1", rule: "What we send" }],
    ]);
  });

  it("sends approval alone", async () => {
    await press("More folder options");
    await press("Ask for approval in this folder");
    expect(saves()).toStrictEqual([
      ["docFolderSave", { id: "f1", needsApproval: true }],
    ]);
  });
});
