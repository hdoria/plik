/* oxlint-disable eslint/class-methods-use-this, eslint/complexity, eslint/curly, eslint/max-classes-per-file, eslint/no-await-in-loop, eslint/no-bitwise, eslint/no-console, eslint/no-empty-function, eslint/no-inline-comments, eslint/no-nested-ternary, eslint/no-plusplus, eslint/no-sequences, eslint/no-shadow, eslint/no-unused-expressions, eslint/no-use-before-define, eslint/no-useless-computed-key, eslint/no-void, eslint/prefer-destructuring, eslint/prefer-named-capture-group, eslint/prefer-template, eslint/require-unicode-regexp, import/consistent-type-specifier-style, promise/always-return, promise/avoid-new, promise/no-nesting, promise/param-names, promise/prefer-catch, react-hooks/exhaustive-deps, react/button-has-type, react/exhaustive-effect-dependencies, react/hooks, react/jsx-no-useless-fragment, react/memo-dependencies, react/no-unstable-nested-components, react/purity, react/refs, react/set-state-in-effect, react/todo, react/use-memo, react/void-use-memo, typescript/consistent-return, typescript/consistent-type-definitions, typescript/no-base-to-string, typescript/no-confusing-void-expression, typescript/no-meaningless-void-operator, typescript/no-non-null-assertion, typescript/no-unnecessary-type-assertion, typescript/no-unsafe-return, typescript/no-unsafe-type-assertion, typescript/prefer-nullish-coalescing, typescript/promise-function-async, typescript/strict-boolean-expressions, typescript/strict-void-return, typescript/use-unknown-in-catch-callback-variable, unicorn/catch-error-name, unicorn/consistent-function-scoping, unicorn/no-array-for-each, unicorn/no-array-sort, unicorn/no-useless-spread, unicorn/no-useless-undefined, unicorn/prefer-add-event-listener, unicorn/prefer-code-point, unicorn/prefer-dom-node-dataset, unicorn/prefer-modern-math-apis, unicorn/prefer-number-properties, unicorn/prefer-query-selector, unicorn/prefer-string-replace-all, unicorn/prefer-ternary, vitest/consistent-test-it, vitest/prefer-import-in-mock, vitest/prefer-strict-equal, vitest/prefer-to-be-falsy, vitest/prefer-to-be-truthy, vitest/require-mock-type-parameters, jsx-a11y/control-has-associated-label, jsx-a11y/no-static-element-interactions -- a proof that is thrown away */

// The real wiki panels with a simulated server and confirmation dialog. No file or content leaves the test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, test, vi } from "vitest";

import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import { MAX_SERVER_DOC_BYTES } from "../src/shared/docs";
import { L } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { Role, WikiSource } from "../src/shared/types";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  window,
  document,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: {} });
const { rpc, navigate, ask } = vi.hoisted(() => ({
  rpc: vi.fn(),
  navigate: vi.fn(),
  ask: vi.fn(),
}));
let state: State;
vi.mock("../src/renderer/src/rpc", async (original) => ({
  ...(await original<typeof import("../src/renderer/src/rpc")>()),
  call: rpc,
}));
vi.mock("../src/renderer/src/components/Dialogs", async (original) => ({
  ...(await original<
    typeof import("../src/renderer/src/components/Dialogs")
  >()),
  confirmDialog: ask,
}));
vi.mock("../src/renderer/src/store", async (original) => ({
  ...(await original<typeof import("../src/renderer/src/store")>()),
  getState: () => state,
  navigate,
  useStore: <T,>(select: (s: State) => T) => select(state),
}));
const { createRoot } = await import("react-dom/client");
const { getState } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { WikiView } =
  await import("../src/renderer/src/components/wiki-6-question-leaves-it-nowhere");
const { NoAnswer } = await import("../src/renderer/src/rpc-errors");
const host = document.getElementById("root")!;
const note: WikiSource = {
  id: "note-1",
  title: "Reunião",
  file: "fontes/Reunião",
  addedBy: "one",
  addedAt: 1,
  kind: "note",
  origin: {},
  status: "done",
};
const file: WikiSource = {
  ...note,
  id: "file-2",
  title: "Pauta.pdf",
  file: "fontes/Pauta",
  kind: "file",
  origin: { original: "fontes/arquivos/Pauta.pdf" },
};
const url = "https://example.com/guia";
const link: WikiSource = {
  ...note,
  id: "link-3",
  title: "Guia",
  file: "fontes/Guia",
  kind: "link",
  origin: { url },
};
const excerpt =
  "Primeira linha.\n![Foto](https://example.com/photo.jpg)\n[Leia](https://example.com/more)";
const methods: Method[] = [
  "snapshot",
  "wiki",
  "wikiSources",
  "wikiSource",
  "wikiAddFile",
  "wikiAddNote",
  "wikiOpenOriginal",
  "wikiRemoveSource",
  "wikiChanges",
  "wikiIngestAgain",
];
const list = { kind: "wiki", tab: "sources" } as const;
const detail = { kind: "wiki", source: file.file } as const;
let root: Root;

const render = async (
  view: State["view"],
  role: Role = "admin",
  wikiRev = 0
) => {
  state = {
    ...getState(),
    ready: true,
    view,
    wikiRev,
    you: "one",
    people: [{ id: "one", name: "Pessoa Fictícia", role, about: "" }],
  };
  await act(async () => root.render(<WikiView />));
};
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  );
const click = (el: Element) =>
  act(
    async () =>
      void el.dispatchEvent(new window.Event("click", { bubbles: true }))
  );
// The native text setter emulates typing underneath React's value tracker.
const type = (field: HTMLInputElement, text: string) =>
  act(async () => {
    field.type = "text";
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const requests = (name: Method) =>
  rpc.mock.calls
    .filter(([method]) => method === name)
    .map(([, params]) => params);
const suggest = () => button(L("ui.wiki.suggestPage"));

beforeEach(() => {
  setServed({ postgres: { methods } });
  setAgentAccess({ service: "available", manage: false });
  root = createRoot(host);
  ask.mockReset().mockResolvedValue(true);
  navigate.mockReset();
  rpc
    .mockReset()
    .mockImplementation(async (method: Method, params?: { id?: string }) => {
      if (method === "wiki")
        return {
          dir: "",
          server: true,
          pages: [],
          kinds: [],
          graph: { nodes: [], edges: [] },
          log: [],
          pending: 0,
          findings: 0,
          recent: [],
          sources: 2,
        };
      if (method === "wikiChanges") return [];
      if (method === "wikiSources") return [note, file];
      if (method === "wikiSource" && params?.id === link.file)
        return { ...link, text: `# ${link.title}\n\n${excerpt}` };
      if (method === "wikiSource")
        return params?.id === file.file
          ? { ...file, text: "# Pauta.pdf\n\nItens **aprovados**." }
          : null;
      if (method === "wikiAddNote") return note;
      if (method === "wikiAddFile") return file;
      if (method === "wikiIngestAgain") return;
      throw new Error(`Unexpected RPC ${method}`);
    });
});
afterEach(async () => {
  await act(async () => root.unmount());
  setAgentAccess(undefined);
  setServed({});
  vi.unstubAllGlobals();
});

it("lists team sources, omits unsupported link imports and opens the selected citation", async () => {
  await render(list, "member");
  expect(host.textContent).toContain(L("ui.wiki.teamSources"));
  expect(host.querySelector('input[type="file"]')).toBeTruthy();
  expect(host.querySelector('.wk-add input[placeholder^="https"]')).toBeNull();
  expect(host.querySelector(".wk-add")?.textContent).not.toContain(
    L("ui.wiki.link2")
  );
  expect(host.textContent).not.toContain(L("ui.wiki.publicLinkNotice"));
  const rows = [...host.querySelectorAll(".wk-source")];
  expect(rows.map((row) => row.querySelector("b")?.textContent)).toEqual([
    note.title,
    file.title,
  ]);
  expect(rows[1]?.textContent).toContain(L("ui.wiki.sourceSaved"));
  await click(rows[1]!);
  expect(navigate).toHaveBeenCalledWith(detail);
  await render(detail, "member");
  expect(requests("wikiSource")).toEqual([{ id: file.file }]);
  expect(host.querySelector(".wk-read__title")?.textContent).toBe(file.title);
  expect(host.querySelector("article strong")?.textContent).toBe("aprovados");
  expect(button(L("ui.wiki.openTheOriginalFile"))).toBeTruthy();
  expect(button(L("ui.wiki.deleteTheSource"))).toBeUndefined();
  expect(requests("wikiAddLink")).toEqual([]);
  expect(requests("wikiIngestAgain")).toEqual([]);
});

const sourceErrors = (): string[] =>
  [...host.querySelectorAll(".wk-read .field__error")].map(
    (p) => p.textContent
  );

test("says of a source that did not open only that, and never in place of a change without an answer", async () => {
  const answers = rpc.getMockImplementation()!;
  const lose = (): void => {
    rpc.mockImplementation(
      async (method: Method, params: unknown): Promise<unknown> => {
        if (method === "wikiSource" || method === "wikiOpenOriginal") {
          throw new NoAnswer(L("ui.rpc.notAnswered"));
        }
        return await answers(method, params);
      }
    );
  };
  const open = async (): Promise<void> => {
    await click(button(L("ui.wiki.openTheOriginalFile"))!);
  };
  await render(detail);
  lose();
  await open();
  expect(sourceErrors()).toStrictEqual([L("ui.rpc.notAnswered")]);
  rpc.mockResolvedValueOnce(null);
  await open();
  expect(sourceErrors()).toStrictEqual([]);
  // Read again after a change in the list: lost, then not.
  await render(detail, "admin", 1);
  expect(sourceErrors()).toStrictEqual([L("ui.rpc.notAnswered")]);
  rpc.mockImplementation(answers);
  await render(detail, "admin", 2);
  expect(sourceErrors()).toStrictEqual([]);
  // What deleting said stays, whatever is lost after it.
  rpc.mockRejectedValueOnce(new NoAnswer(L("ui.rpc.changeNotConfirmed")));
  await click(button(L("ui.wiki.deleteTheSource"))!);
  await click(button(L("ui.wiki.deletePermanentlyKeepPages"))!);
  expect(sourceErrors()).toStrictEqual([L("ui.rpc.changeNotConfirmed")]);
  lose();
  await render(detail, "admin", 3);
  await open();
  expect(requests("wikiSource")).toHaveLength(4);
  expect(sourceErrors()).toStrictEqual([L("ui.rpc.changeNotConfirmed")]);
});

it("explains link sharing before submission, keeps a refusal retryable and sends once while loading", async () => {
  setServed({ postgres: { methods: [...methods, "wikiAddLink"] } });
  await render(list, "member");
  const field = host.querySelector<HTMLInputElement>(
    '.wk-add input[placeholder^="https"]'
  )!;
  const send = button(L("ui.wiki.import3"))!;
  expect(
    document.getElementById(field.getAttribute("aria-describedby")!)
      ?.textContent
  ).toBe(L("ui.wiki.publicLinkNotice"));
  expect(send.disabled).toBe(true);
  await type(field, ` ${url} `);
  expect(requests("wikiAddLink")).toEqual([]);
  rpc.mockRejectedValueOnce(new Error("Página indisponível."));
  await click(send);
  expect(host.querySelector(".wk-add__msg")?.textContent).toContain(
    "Página indisponível."
  );
  expect(field.value).toBe(` ${url} `);
  expect(send.disabled).toBe(false);

  let finish!: (value: WikiSource) => void;
  rpc.mockReturnValueOnce(
    new Promise<WikiSource>((resolve) => {
      finish = resolve;
    })
  );
  await act(async () => {
    field.dispatchEvent(
      Object.assign(new window.Event("keydown", { bubbles: true }), {
        key: "Enter",
      })
    );
    send.click();
  });
  expect(requests("wikiAddLink")).toMatchObject([{ url }, { url }]);
  expect(host.querySelector(".wk-add__msg")?.textContent).toBe(
    L("ui.wiki.fetchingThePage")
  );
  expect(field.disabled).toBe(true);
  expect(send.disabled).toBe(true);
  await act(async () => finish(link));
  expect(field.value).toBe("");
  expect(field.disabled).toBe(false);
  expect(host.querySelector(".wk-add__msg")).toBeNull();
  expect(requests("wikiIngestAgain")).toEqual([]);
  expect(requests("openExternal")).toEqual([]);
});

it("shows the original address and extracted text without loading links or images", async () => {
  setServed({ postgres: { methods: [...methods, "wikiAddLink"] } });
  await render({ kind: "wiki", source: link.file }, "member");
  expect(host.querySelector(".wk-read .wk-folder")?.textContent).toBe(url);
  expect(host.querySelector(".wk-read article")?.textContent).toBe(excerpt);
  expect(host.querySelector(".wk-read a, .wk-read img")).toBeNull();
  expect(button(L("ui.wiki.openTheLink"))).toBeUndefined();
  expect(requests("openExternal")).toEqual([]);
  expect(requests("wikiIngestAgain")).toEqual([]);
});

it("keeps an unsaved note and its refusal on screen, then clears both after a successful retry", async () => {
  await render(list, "member");
  const field = host.querySelector<HTMLInputElement>(".wk-add__line input")!;
  const save = host.querySelector<HTMLButtonElement>(".wk-add__line button")!;
  expect(save.disabled).toBe(true);
  const text = "Rever o prazo do projeto.";
  await type(field, text);
  expect(save.disabled).toBe(false);
  rpc.mockRejectedValueOnce(new Error("Sem espaço para a nota."));
  await click(save);
  expect(host.querySelector(".wk-add__msg")?.textContent).toContain(
    "Sem espaço para a nota."
  );
  expect(field.value).toBe(text);
  expect(save.disabled).toBe(false);
  await click(save);
  expect(requests("wikiAddNote")).toMatchObject([{ text }, { text }]);
  expect(field.value).toBe("");
  expect(host.querySelector(".wk-add__msg")).toBeNull();
  expect(requests("wikiIngestAgain")).toEqual([]);
});

it("skips oversized files before reading, still submitting the file exactly at the server limit", async () => {
  await render(list, "member");
  const read = vi.fn();
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:text/plain;base64,YXRh";
      onload?: () => void;
      readAsDataURL(f: File) {
        read(f.name);
        this.onload?.();
      }
    }
  );
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const files = [
    { name: "grande.txt", size: MAX_SERVER_DOC_BYTES + 1 },
    { name: "ata.txt", size: MAX_SERVER_DOC_BYTES },
  ];
  Object.defineProperty(input, "files", { value: files });
  await act(
    async () =>
      void input.dispatchEvent(new window.Event("change", { bubbles: true }))
  );
  expect(read.mock.calls).toEqual([["ata.txt"]]);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector(".wk-add__msg .field__error")).toBeTruthy();
  });
  expect(requests("wikiAddFile")).toMatchObject([
    { name: "ata.txt", data: "YXRh" },
  ]);
  expect(host.querySelector(".wk-add__msg")?.textContent).toContain(
    L("ui.docs.upload.nameTheFileIsLargerThanMaxmb", {
      name: "grande.txt",
      maxMb: 10,
    })
  );
  expect(input.disabled).toBe(false);
});

it("requires an administrator, the proposal methods and an available service", async () => {
  await render(detail, "member");
  expect(suggest()).toBeUndefined();
  await render(detail, "admin");
  expect(suggest()).toBeTruthy();
  await act(async () =>
    setAgentAccess({ service: "unavailable", manage: true })
  );
  expect(suggest()).toBeUndefined();
  await act(async () => setAgentAccess({ service: "available", manage: true }));
  await render(detail, "owner");
  expect(suggest()).toBeTruthy();
  for (const absent of ["wikiChanges", "wikiIngestAgain"]) {
    setServed({
      postgres: { methods: methods.filter((method) => method !== absent) },
    });
    await render(detail, "admin");
    expect(suggest()).toBeUndefined();
  }
  expect(ask).not.toHaveBeenCalled();
  expect(requests("wikiIngestAgain")).toEqual([]);
});

it("waits for confirmation, shows a refusal and opens pending proposals after a successful retry", async () => {
  await render(detail);
  let decide!: (ok: boolean) => void;
  ask.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      decide = resolve;
    })
  );
  await click(suggest()!);
  expect(ask).toHaveBeenCalledWith(
    expect.objectContaining({
      body: L("ui.wiki.sendSource"),
      confirm: L("ui.wiki.suggestPage"),
    })
  );
  expect(requests("wikiIngestAgain")).toEqual([]);
  await act(async () => decide(false));
  expect(requests("wikiIngestAgain")).toEqual([]);
  expect(navigate).not.toHaveBeenCalled();
  rpc.mockRejectedValueOnce(new Error("Proposta recusada."));
  await click(suggest()!);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Proposta recusada."
  );
  expect(suggest()?.getAttribute("aria-disabled")).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
  let finish!: () => void;
  rpc.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    })
  );
  await click(suggest()!);
  expect(
    button(L("ui.wiki.sendingSource"))?.getAttribute("aria-disabled")
  ).toBe("true");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(ask).toHaveBeenCalledTimes(3);
  expect(requests("wikiIngestAgain")).toEqual([
    { id: file.id },
    { id: file.id },
  ]);
  expect(navigate).toHaveBeenCalledExactlyOnceWith({
    kind: "wiki",
    tab: "pending",
  });
});

test("sends nothing when the role goes just as whoever had it agrees", async () => {
  await render(detail);
  ask.mockImplementationOnce(async () => {
    state = {
      ...state,
      people: state.people.map((p) => ({ ...p, role: "member" as const })),
    };
    return true;
  });
  await click(suggest()!);
  expect(ask).toHaveBeenCalledOnce();
  expect(requests("wikiIngestAgain")).toStrictEqual([]);
  expect(navigate).not.toHaveBeenCalled();
});

it("shows a missing source without sending any model request", async () => {
  await render({ kind: "wiki", source: "fontes/ausente" });
  expect(host.textContent).toContain(L("ui.wiki.thisSourceNoLongerExists"));
  expect(suggest()).toBeUndefined();
  expect(requests("wikiIngestAgain")).toEqual([]);
});
