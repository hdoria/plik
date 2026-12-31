// What the wiki takes the person to when an answer comes: the page they saved,
// the map after a page or the schema, the sources after a source or files
// (src/renderer/src/components/Wiki.tsx). It only takes who stayed on the screen
// they asked from (src/renderer/src/go-on.ts). The real pages and store, with the
// server replaced at the RPC boundary. Everything is made up.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { WIKI_METHODS } from "../src/server/postgres-wiki";
import { WIKI_SOURCE_METHODS } from "../src/server/postgres-wiki-sources";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { WikiPage, WikiSource } from "../src/shared/types";
import { latch } from "./helpers/latch";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: function ResizeObserver() {
    return { disconnect: noop, observe: noop, unobserve: noop };
  },
  cancelAnimationFrame: clearTimeout,
  document,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: () => 0,
  window,
});

const pageOf = (title: string): WikiPage => ({
  backlinks: [],
  body: `About ${title}.\n`,
  file: "",
  hash: `hash-of-${title}`,
  kind: "Topic",
  links: [],
  meta: {},
  missing: [],
  summary: "",
  title,
  updatedAt: 1,
  updatedBy: "me",
});
const SOURCE: WikiSource & { text: string } = {
  addedAt: 1,
  addedBy: "me",
  file: "fontes/minutes",
  id: "source-1",
  kind: "file",
  origin: {},
  status: "done",
  text: "# Minutes\n\nWhat was said.",
  title: "Minutes",
};

let emit: (e: CoreEvent) => void = noop;
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
let answers: Answers = {};
const { ask } = vi.hoisted(() => ({ ask: vi.fn<() => Promise<boolean>>() }));
const asked = vi.fn<(method: Method) => void>();
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    asked(method);
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await answer(params!);
  },
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));
vi.mock(import("../src/renderer/src/components/Dialogs"), async (original) => ({
  ...(await original()),
  confirmDialog: ask,
}));
const { createRoot } = await import("react-dom/client");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const store = await import("../src/renderer/src/store");

// Whatever was asked meanwhile is answered and drawn.
const settled = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const snapshotFor = (viewer: string) =>
  postgresSnapshot(
    {
      agents: [],
      boardReplies: [],
      conversations: [],
      former: [],
      managesAgents: true,
      messages: [],
      pendingDms: [],
      people: [{ about: "", id: viewer, name: "Alex", role: "owner" }],
      you: viewer,
    },
    {
      installation: "Team",
      methods: [...WIKI_METHODS, ...WIKI_SOURCE_METHODS],
      name: "Alex",
      prefs: { language: "en" },
    }
  );
let root: Root;
beforeEach(async () => {
  asked.mockReset();
  ask.mockReset().mockResolvedValue(true);
  answers = {
    snapshot: async () => await Promise.resolve(snapshotFor("me")),
    wiki: async () =>
      await Promise.resolve({
        dir: "",
        findings: 0,
        graph: {
          edges: [],
          nodes: [{ kind: "Topic", links: 0, title: "Suppliers" }],
        },
        kinds: [],
        log: [],
        pages: [
          {
            kind: "Topic",
            summary: "",
            title: "Suppliers",
            updatedAt: 1,
            updatedBy: "me",
          },
        ],
        pending: 0,
        recent: [],
        server: true,
        sources: 1,
      }),
    wikiPage: async ({ title }) => await Promise.resolve(pageOf(title)),
    wikiSchema: async () => await Promise.resolve("How the team writes."),
    wikiSource: async () => await Promise.resolve(SOURCE),
    wikiSources: async () => await Promise.resolve([SOURCE]),
  };
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:text/plain;base64,YXRh";
      onload?: () => void;
      readAsDataURL(): void {
        this.onload?.();
      }
    }
  );
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    await store.start();
  });
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
  vi.unstubAllGlobals();
});

type View = Parameters<typeof store.navigate>[0];
const MAP: View = { kind: "wiki" };
const PAGE: View = { kind: "wiki", title: "Suppliers" };
const OTHER_PAGE: View = { kind: "wiki", title: "Prices" };
const WRITING: View = { edit: true, kind: "wiki", title: "Suppliers" };
const NEW_PAGE: View = { edit: true, kind: "wiki", title: "" };
const SCHEMA: View = { edit: true, kind: "wiki" };
const ONE_SOURCE: View = { kind: "wiki", source: SOURCE.file };
const SOURCES: View = { kind: "wiki", tab: "sources" };
const CONVERSATION: View = { id: "general", kind: "conversation" };

const go = async (view: View): Promise<void> => {
  await settled(() => {
    store.navigate(view);
    root.render(<WikiView />);
  });
};
// Where the person is, and where back and forward would take them.
const place = (): unknown => {
  const { navBack, navForward, view } = store.getState();
  return { navBack, navForward, view };
};
const click = async (
  found: () => Element | null | undefined
): Promise<void> => {
  const el = found();

  expect(el).toBeTruthy();

  await settled(() => {
    el?.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const press = async (label: string): Promise<void> => {
  await click(() =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === label
    )
  );
};
const trash = async (): Promise<void> => {
  await click(() =>
    document.querySelector(`button[title="${L("ui.wiki.delete")}"]`)
  );
};
const drop = async (name = "hours.txt"): Promise<void> => {
  await settled(() => {
    document.querySelector(".wk-stage")?.dispatchEvent(
      Object.assign(new window.Event("drop", { bubbles: true }), {
        dataTransfer: {
          files: [{ name, size: 3 }],
          types: ["Files"],
        },
      })
    );
  });
};
const wasAsked = async (method: Method): Promise<void> => {
  await vi.waitFor(() => {
    expect(asked).toHaveBeenCalledWith(method);
  });
};
const toasts = (): string[] => store.getState().toasts.map(({ text }) => text);

interface Asking {
  act: () => Promise<void>;
  answer: unknown;
  from: View;
  method: Method;
  to: View;
}
const ASKING: [string, Asking][] = [
  [
    "a page is saved",
    {
      act: async () => {
        await press(L("ui.wiki.save2"));
      },
      answer: pageOf("Suppliers"),
      from: WRITING,
      method: "wikiSave",
      to: PAGE,
    },
  ],
  [
    "the schema is saved",
    {
      act: async () => {
        await press(L("ui.wiki.save2"));
      },
      answer: undefined,
      from: SCHEMA,
      method: "wikiSaveSchema",
      to: MAP,
    },
  ],
  [
    "a page is deleted",
    {
      act: trash,
      answer: undefined,
      from: PAGE,
      method: "wikiRemove",
      to: MAP,
    },
  ],
  [
    "a source is deleted",
    {
      act: async () => {
        await press(L("ui.wiki.deleteTheSource"));
        await press(L("ui.wiki.deletePermanentlyKeepPages"));
      },
      answer: undefined,
      from: ONE_SOURCE,
      method: "wikiRemoveSource",
      to: SOURCES,
    },
  ],
  [
    "files are dropped on the map",
    {
      act: drop,
      answer: SOURCE,
      from: MAP,
      method: "wikiAddFile",
      to: SOURCES,
    },
  ],
  [
    "files are dropped beside an open page",
    {
      act: drop,
      answer: SOURCE,
      from: PAGE,
      method: "wikiAddFile",
      to: SOURCES,
    },
  ],
];
// Asked, with the answer on its way until it is let in.
const start = async ({ act: doIt, answer, from, method }: Asking) => {
  const { open, opened } = latch();
  Object.assign(answers, {
    [method]: async () => {
      await opened;
      return answer;
    },
  });
  await go(from);
  await doIt();
  await wasAsked(method);
  return async (): Promise<void> => {
    await settled(open);
  };
};

const LEAVING: [string, () => Promise<void>][] = [
  [
    "in the conversation they opened",
    async () => {
      await go(CONVERSATION);
    },
  ],
  [
    "on the page of the wiki they opened",
    async () => {
      await go(OTHER_PAGE);
    },
  ],
  [
    "in the editor they opened",
    async () => {
      await go(NEW_PAGE);
    },
  ],
  [
    "on the same screen, opened again",
    async () => {
      await go(CONVERSATION);
      await settled(store.goBack);
    },
  ],
  [
    "in the agent builder over it",
    async () => {
      await settled(store.openTuca);
    },
  ],
];

describe.each(ASKING)("when %s", (_what, asking) => {
  it("takes who stayed there to what comes next, one step on", async () => {
    const answered = await start(asking);
    expect(store.getState().view).toStrictEqual(asking.from);
    await answered();
    const { navBack, navForward, view } = store.getState();
    expect(view).toStrictEqual(asking.to);
    expect(navBack.at(-1)).toStrictEqual(asking.from);
    expect(navForward).toStrictEqual([]);
  });

  it("takes who touched the way to the same screen meanwhile too", async () => {
    const answered = await start(asking);
    await go({ ...asking.from });
    await answered();
    expect(store.getState().view).toStrictEqual(asking.to);
  });

  it.each(LEAVING)("leaves the person %s", async (_where, leave) => {
    const answered = await start(asking);
    await leave();
    const before = place();
    await answered();
    expect(place()).toStrictEqual(before);
  });
});

describe("a page being deleted", () => {
  it("leaves the person where they went during the question", async () => {
    const { open, opened } = latch();
    ask.mockImplementation(async () => {
      await opened;
      return true;
    });
    answers.wikiRemove = async () => {
      await Promise.resolve();
    };
    await go(PAGE);
    await trash();
    await go(CONVERSATION);
    const before = place();
    await settled(open);
    await wasAsked("wikiRemove");
    expect(place()).toStrictEqual(before);
  });

  it("does not send the deletion if another account opens during the question", async () => {
    const { open, opened } = latch();
    ask.mockImplementation(async () => {
      await opened;
      return true;
    });
    await go(PAGE);
    await trash();
    answers.snapshot = async () => await Promise.resolve(snapshotFor("other"));
    await act(store.start);
    await settled(open);
    expect(asked).not.toHaveBeenCalledWith("wikiRemove");
  });

  it("goes to the map also when the page was read as gone before the answer", async () => {
    const answered = await start({
      act: trash,
      answer: undefined,
      from: PAGE,
      method: "wikiRemove",
      to: MAP,
    });
    answers.wikiPage = async () => await Promise.resolve(null);
    await settled(() => {
      emit({ type: "wiki" });
    });
    expect(document.body.textContent).toContain(
      L("ui.wiki.thisPageDoesntExistYet")
    );
    await answered();
    expect(store.getState().view).toStrictEqual(MAP);
  });
});

// Each case has a file of its own: a notice outlives the case that made it.
const refuse = async (name: string, from: View) => {
  const { open, opened } = latch();
  answers.wikiAddFile = async () => {
    await opened;
    throw new Error("No room.");
  };
  await go(from);
  await drop(name);
  await wasAsked("wikiAddFile");
  return async (): Promise<void> => {
    await settled(open);
  };
};
const shown = (): string =>
  document.querySelector(".wk-add__msg")?.textContent ?? "";

describe("a dropped file that wasn't saved", () => {
  it("is said in the sources to who stayed, and nowhere else", async () => {
    const answered = await refuse("stayed.txt", MAP);
    await answered();
    expect(store.getState().view).toStrictEqual(SOURCES);
    expect(shown()).toBe("stayed.txt: No room.");
    expect(toasts()).not.toContain("stayed.txt: No room.");
  });

  it("is said over the page of the wiki they opened, and waits in the sources", async () => {
    const answered = await refuse("page.txt", MAP);
    await go(OTHER_PAGE);
    await answered();
    expect(store.getState().view).toStrictEqual(OTHER_PAGE);
    expect(toasts()).toContain("page.txt: No room.");
    await go(SOURCES);
    expect(shown()).toBe("page.txt: No room.");
  });

  it("is said over the conversation they opened", async () => {
    const answered = await refuse("conversation.txt", PAGE);
    await go(CONVERSATION);
    await answered();
    expect(store.getState().view).toStrictEqual(CONVERSATION);
    expect(toasts()).toContain("conversation.txt: No room.");
  });
});

describe("an answer from a closed opening", () => {
  it("does not navigate when the same person has opened the workspace again", async () => {
    const [, saving] = ASKING[0]!;
    const answered = await start(saving);
    await act(store.start);
    await go(WRITING);
    const before = place();
    await answered();
    expect(place()).toStrictEqual(before);
  });

  it("does not navigate while the server is reopening", async () => {
    const [, saving] = ASKING[0]!;
    const answered = await start(saving);
    await settled(() => {
      window.dispatchEvent(new window.Event("tucano:reloading"));
    });
    const before = place();
    await answered();
    expect(place()).toStrictEqual(before);
  });

  it("does not show a file name after the person signs out", async () => {
    let signedOut = false;
    const signedIn = window.tucano;
    Object.assign(window, {
      tucano: { ...signedIn, isSignedOut: () => signedOut },
    });
    try {
      const name = "signed-out.txt";
      const answered = await refuse(name, MAP);
      await go(OTHER_PAGE);
      await settled(() => {
        signedOut = true;
        window.dispatchEvent(new window.Event("tucano:signed-out"));
      });
      await answered();
      expect(toasts()).not.toContain(`${name}: No room.`);
      await go(SOURCES);
      expect(shown()).not.toContain(name);
    } finally {
      Object.assign(window, { tucano: signedIn });
    }
  });

  it("does not take a schema save from before administration was lost", async () => {
    const [, saving] = ASKING[1]!;
    const answered = await start(saving);
    await settled(() => {
      emit({
        people: [{ about: "", id: "me", name: "Alex", role: "member" }],
        type: "people",
      });
      emit({
        people: [{ about: "", id: "me", name: "Alex", role: "owner" }],
        type: "people",
      });
    });
    const before = place();
    await answered();
    expect(place()).toStrictEqual(before);
  });
});
