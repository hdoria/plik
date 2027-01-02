// A note, a link and files given to the wiki again after their answer was lost,
// from the page (src/renderer/src/wiki-requests.ts), to a server that keeps
// receipts as PostgreSQL's does and to one from before them. Everything is made
// up, and nothing leaves the test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import { L } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import { digestsDone, followed } from "./helpers/digests";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: function ResizeObserver() {
    return { disconnect: vi.fn<() => void>(), observe: vi.fn<() => void>() };
  },
  cancelAnimationFrame: () => {},
  document,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: () => 0,
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: {} });

type Sent = Record<string, string | undefined>;
const { rpc } = vi.hoisted(() => ({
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
  getState: () => state,
  navigate: vi.fn<() => void>(),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the one selector's type, over the test's state
  useStore: ((select: (s: State) => unknown) => select(state)) as never,
}));
vi.mock(import("../src/renderer/src/digest"), async (original) =>
  followed(await original())
);
const { createRoot } = await import("react-dom/client");
const { getState } = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");
const { WikiView } = await import("../src/renderer/src/components/Wiki");

const GONE = "This source was removed.";
const ADDING: Method[] = ["wikiAddNote", "wikiAddLink", "wikiAddFile"];
const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;
// The sources the server has, by the order they were saved in, and what each request that had an id made.
let sources: string[] = [];
let receipts = new Map<string, { content: string; made: string }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests, in order: saved with the answer lost, or refused with nothing saved.
let next: ("lost" | "refused" | undefined)[] = [];
// While it is set, a file isn't read before it.
let reading: Promise<unknown> | undefined;

const save = (method: Method, params: Sent = {}): unknown => {
  const { clientId, ...rest } = params;
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  const content = JSON.stringify([method, rest]);
  const before =
    knowsIds && clientId !== undefined ? receipts.get(clientId) : undefined;
  if (before === undefined) {
    count += 1;
    const made = `source-${count}`;
    sources.push(made);
    if (clientId !== undefined) {
      receipts.set(clientId, { content, made });
    }
  } else if (before.content !== content) {
    throw new RpcRejection("Another content.");
  } else if (!sources.includes(before.made)) {
    throw new Refused(GONE, "not-found");
  }
  if (fate === "lost") {
    throw new NoAnswer("No answer.");
  }
  return {};
};

const sent = (method: Method): Sent[] =>
  rpc.mock.calls.flatMap(([asked, params]) =>
    asked === method ? [params ?? {}] : []
  );
const ids = (method: Method): (string | undefined)[] =>
  sent(method).map(({ clientId }) => clientId);
const said = (): string =>
  host.querySelector(".wk-add__msg")?.textContent ?? "";

const show = async (): Promise<void> => {
  root = createRoot(host);
  await act(async () => {
    root.render(<WikiView />);
    await Promise.resolve();
  });
};
const FIELDS = {
  wikiAddLink: 'input[placeholder^="https"]',
  wikiAddNote: `input[placeholder="${L("ui.wiki.helenPrefersTexting")}"]`,
};
type Written = keyof typeof FIELDS;
const fieldOf = (method: Written): HTMLInputElement => {
  const field = host.querySelector<HTMLInputElement>(FIELDS[method]);
  if (field === null) {
    throw new Error("No field");
  }
  return field;
};
const write = async (method: Written, text: string): Promise<void> => {
  const field = fieldOf(method);
  await act(async () => {
    field.type = "text";
    // React listens to the native setter, as when someone types.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};
const send = async (method: Written): Promise<void> => {
  await act(async () => {
    fieldOf(method)
      .closest(".wk-add__line")
      ?.querySelector("button")
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const named = (name: string, text: string) => ({ name, size: 1, text });
const fileInput = (): HTMLInputElement => {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) {
    throw new Error("No file field");
  }
  return input;
};
const finished = async (total: number): Promise<void> => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(sent("wikiAddFile")).toHaveLength(total);
    expect(fileInput().disabled).toBeFalsy();
  });
};
const choose = async (...files: ReturnType<typeof named>[]): Promise<void> => {
  const input = fileInput();
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};
const pick = async (
  total: number,
  ...files: ReturnType<typeof named>[]
): Promise<void> => {
  await choose(...files);
  await finished(total);
};
const drop = async (file: ReturnType<typeof named>): Promise<void> => {
  await act(async () => {
    host.querySelector(".wk-add")?.dispatchEvent(
      Object.assign(new window.Event("drop", { bubbles: true }), {
        dataTransfer: { files: [file], types: ["Files"] },
      })
    );
    await Promise.resolve();
  });
};
const settle = async (): Promise<void> => {
  await act(digestsDone);
};
const gate = (): { open: () => void; passed: Promise<unknown> } => {
  const door: { open?: (value?: unknown) => void } = {};
  const passed = new Promise((resolve) => {
    door.open = resolve;
  });
  return { open: () => door.open?.(), passed };
};

beforeEach(async () => {
  sources = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  reading = undefined;
  vi.stubGlobal(
    "FileReader",
    class {
      result = "";
      onload?: () => void;
      private async after(read: Promise<unknown>): Promise<void> {
        await read;
        this.onload?.();
      }
      readAsDataURL(file: ReturnType<typeof named>): void {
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
    postgres: { methods: ["snapshot", "wiki", "wikiSources", ...ADDING] },
  });
  state = {
    ...getState(),
    people: [{ about: "", id: "one", name: "Someone", role: "member" }],
    ready: true,
    view: { kind: "wiki", tab: "sources" },
    you: "one",
  };
  rpc.mockReset().mockImplementation(async (method, params) => {
    await Promise.resolve();
    if (ADDING.includes(method)) {
      return save(method, params);
    }
    if (method === "wikiSources" || method === "wikiChanges") {
      return [];
    }
    return {
      dir: "",
      findings: 0,
      graph: { edges: [], nodes: [] },
      kinds: [],
      log: [],
      pages: [],
      pending: 0,
      recent: [],
      server: true,
      sources: 0,
    };
  });
  await show();
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
  vi.unstubAllGlobals();
});

describe.each([
  { method: "wikiAddNote" as const, other: "Closed today", text: "Closed" },
  {
    method: "wikiAddLink" as const,
    other: "https://example.com/b",
    text: "https://example.com/a",
  },
])("what is written for $method", ({ method, other, text }) => {
  it("is one source when it is sent again after a lost answer, and stays on screen until then", async () => {
    await write(method, text);
    next = ["lost", "refused", "lost"];
    await send(method);
    expect(said()).toContain("No answer.");
    expect(fieldOf(method).value).toBe(text);
    // A no to the second try says nothing of the first.
    await send(method);
    expect(said()).toContain("No room.");
    expect(fieldOf(method).value).toBe(text);
    await send(method);
    await send(method);
    expect(new Set(ids(method))).toHaveProperty("size", 1);
    expect(sent(method)).toHaveLength(4);
    expect(sources).toStrictEqual(["source-1"]);
    expect(fieldOf(method).value).toBe("");
    expect(said()).toBe("");
  });

  it("is another source with other content, and the first one again when it is put back", async () => {
    next = ["lost", "lost"];
    await write(method, text);
    await send(method);
    await write(method, other);
    await send(method);
    await write(method, text);
    await send(method);
    const [first, second, third] = ids(method);
    expect(first).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(second).not.toBe(first);
    expect(third).toBe(first);
    expect(sources).toStrictEqual(["source-1", "source-2"]);
  });

  it("is another source when it is saved again on purpose", async () => {
    await write(method, text);
    await send(method);
    await write(method, text);
    await send(method);
    expect(new Set(ids(method))).toHaveProperty("size", 2);
    expect(sources).toStrictEqual(["source-1", "source-2"]);
  });

  it("isn't saved again once it was removed until the person sends it once more", async () => {
    next = ["lost"];
    await write(method, text);
    await send(method);
    sources = [];
    await send(method);
    expect(said()).toContain(GONE);
    expect(fieldOf(method).value).toBe(text);
    expect(sources).toStrictEqual([]);
    await send(method);
    expect(sources).toStrictEqual(["source-2"]);
  });

  it("is saved by a server that doesn't know the id, which saves it again as before", async () => {
    knowsIds = false;
    next = ["lost"];
    await write(method, text);
    await send(method);
    await send(method);
    expect(sources).toStrictEqual(["source-1", "source-2"]);
    expect(fieldOf(method).value).toBe("");
  });

  it("goes without an id to the SQLite core", async () => {
    setServed({});
    await write(method, text);
    await send(method);
    expect(sent(method)).toStrictEqual([
      method === "wikiAddNote" ? { text } : { url: text },
    ]);
  });
});

describe("files", () => {
  const hours = named("hours.txt", "Closed on Mondays");
  const days = named("days.txt", "Closed on Mondays");

  it("each have an id, and only the one that lost its answer keeps it", async () => {
    next = [undefined, "lost"];
    await pick(2, hours, days);
    expect(said()).toBe("days.txt: No answer.");
    await pick(4, hours, days);
    const [first, lost, again, found] = ids("wikiAddFile");
    expect(new Set([first, lost, again])).toHaveProperty("size", 3);
    expect(found).toBe(lost);
    // The first was confirmed: picked again, it is saved again.
    expect(sources).toStrictEqual(["source-1", "source-2", "source-3"]);
    expect(said()).toBe("");
  });

  it("are others with other bytes under the same name", async () => {
    next = ["lost"];
    await pick(1, hours);
    await pick(2, named("hours.txt", "Open"));
    expect(new Set(ids("wikiAddFile"))).toHaveProperty("size", 2);
    expect(sources).toStrictEqual(["source-1", "source-2"]);
  });

  it("are one when the lost one is dropped on the wiki instead of picked", async () => {
    next = ["lost"];
    await pick(1, hours);
    await drop(hours);
    await finished(2);
    expect(new Set(ids("wikiAddFile"))).toHaveProperty("size", 1);
    expect(sources).toStrictEqual(["source-1"]);
  });

  it("aren't saved again once they were removed until the person sends them once more", async () => {
    next = ["lost"];
    await pick(1, hours);
    sources = [];
    await pick(2, hours);
    expect(said()).toBe(`hours.txt: ${GONE}`);
    expect(sources).toStrictEqual([]);
    await pick(3, hours);
    expect(sources).toStrictEqual(["source-2"]);
  });

  it.each(
    (["reading", "digest"] as const).flatMap((slow) => [
      { fate: undefined, slow },
      { fate: "lost" as const, slow },
    ])
  )(
    "are one request when dropped again while the first goes up, even with its answer ($fate) coming before the $slow ends",
    async ({ fate, slow }) => {
      const answered = gate();
      const known = gate();
      next = [fate];
      rpc.mockImplementationOnce(async (method, params) => {
        await answered.passed;
        return save(method, params);
      });
      await choose(hours);
      await vi.waitFor(() => {
        expect(sent("wikiAddFile")).toHaveLength(1);
      });
      if (slow === "reading") {
        reading = known.passed;
      } else {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(
          async (...asked) => {
            await known.passed;
            return await digest(...asked);
          }
        );
      }
      await drop(hours);
      answered.open();
      await finished(1);
      known.open();
      reading = undefined;
      await settle();
      expect(sent("wikiAddFile")).toHaveLength(1);
      expect(said()).toBe(fate === "lost" ? "hours.txt: No answer." : "");
      await pick(2, hours);
      // Lost, it was saved already, and this one finds it. Confirmed, this one is picked on purpose.
      expect(sources).toHaveLength(fate === "lost" ? 1 : 2);
      expect(new Set(ids("wikiAddFile"))).toHaveProperty(
        "size",
        fate === "lost" ? 1 : 2
      );
    }
  );

  it("go without an id to the SQLite core", async () => {
    setServed({});
    await pick(1, hours);
    expect(sent("wikiAddFile")).toStrictEqual([
      { data: btoa(hours.text), name: hours.name },
    ]);
  });
});
