// What the wiki takes the person to when an answer comes: the page they saved,
// the map after a page or the schema, the sources after a source or files
// (src/renderer/src/components/Wiki.tsx). It only takes who stayed on the screen
// they asked from (src/renderer/src/go-on.ts). What wasn't done is told to who
// left, and the text that wasn't saved waits for them
// (src/renderer/src/wiki-unsaved.ts). The real pages and store, with the server
// replaced at the RPC boundary. Everything is made up.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  FailedError,
  NoAnswer,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { setServed } from "../src/renderer/src/served";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { WIKI_METHODS } from "../src/server/postgres-wiki";
import { WIKI_SOURCE_METHODS } from "../src/server/postgres-wiki-sources";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { WikiPage, WikiSource, WikiVersion } from "../src/shared/types";
import { digestsDone, followed } from "./helpers/digests";
import { latch } from "./helpers/latch";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
// The text a textarea starts with, which linkedom leaves out.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: HTMLElement) {
    return this.textContent;
  },
  set(this: HTMLElement, text: string) {
    this.textContent = text;
  },
});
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

const BEFORE: WikiVersion = {
  action: "edit",
  after: "What it said before.",
  at: 1,
  before: null,
  by: "me",
  id: 7,
  title: "Suppliers",
};

let emit: (e: CoreEvent) => void = noop;
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
let answers: Answers = {};
const { ask } = vi.hoisted(() => ({ ask: vi.fn<() => Promise<boolean>>() }));
const asked = vi.fn<(method: Method, params?: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    asked(method, params);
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
vi.mock(import("../src/renderer/src/digest"), async (original) =>
  followed(await original())
);
vi.mock(import("../src/renderer/src/components/Dialogs"), async (original) => ({
  ...(await original()),
  confirmDialog: ask,
}));
const { createRoot } = await import("react-dom/client");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const store = await import("../src/renderer/src/store");
const { forgetUnsavedWiki, ...unsaved } =
  await import("../src/renderer/src/wiki-unsaved");

// Whatever was asked meanwhile is answered and drawn.
const settled = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    // A file leaves only after its digest, however long the computer takes.
    await digestsDone();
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
    wikiHistory: async () => await Promise.resolve([BEFORE]),
    wikiPage: async ({ title }) => await Promise.resolve(pageOf(title)),
    wikiSchema: async () => await Promise.resolve("How the team writes."),
    wikiSource: async () => await Promise.resolve(SOURCE),
    wikiSources: async () => await Promise.resolve([SOURCE]),
  };
  vi.stubGlobal(
    "FileReader",
    class {
      error = new Error("Not read.");
      result = "";
      onerror?: () => void;
      onload?: () => void;
      async readAsDataURL({ inside = "YXRh" }: Chosen): Promise<void> {
        const read = await inside;
        this.result = `data:text/plain;base64,${read}`;
        (read === UNREAD ? this.onerror : this.onload)?.();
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
const UNREAD = "unread";
// `inside`: what is in it, in base64, which may take a while to be read.
interface Chosen {
  inside?: Promise<string> | string;
  lastModified?: number;
  name: string;
}
const fileOf = (file: Chosen | string) => ({
  lastModified: 1,
  size: 3,
  ...(typeof file === "string" ? { name: file } : file),
});
const drop = async (file: Chosen | string = "hours.txt"): Promise<void> => {
  await settled(() => {
    document.querySelector(".wk-stage")?.dispatchEvent(
      Object.assign(new window.Event("drop", { bubbles: true }), {
        dataTransfer: {
          files: [fileOf(file)],
          types: ["Files"],
        },
      })
    );
  });
};
const wasAsked = async (method: Method): Promise<void> => {
  await vi.waitFor(() => {
    expect(asked.mock.calls.map(([name]) => name)).toContain(method);
  });
};
const toasts = (): string[] => store.getState().toasts.map(({ text }) => text);
// A notice outlives the case that made it.
const closeNotices = async (): Promise<void> => {
  await settled(() => {
    for (const { id } of store.getState().toasts) {
      store.dismissToast(id);
    }
  });
};
const notices = () =>
  store.getState().toasts.filter(({ leaving }) => leaving !== true);
// The files chosen with the button of the sources.
const choose = async (...files: (Chosen | string)[]): Promise<void> => {
  const input = document.querySelector('input[type="file"]');

  expect(input).toBeTruthy();

  await settled(() => {
    Object.defineProperty(input, "files", {
      configurable: true,
      value: files.map(fileOf),
    });
    input?.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
const field = (part: "text" | "title"): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`.wiki-editor__${part}`)!;
const type = async (el: HTMLInputElement, value: string): Promise<void> => {
  await settled(() => {
    // Read by React to know that this field takes text.
    if (el.localName === "input" && !el.type) {
      el.type = "text";
    }
    // Past what React keeps of the field, or it hears no change.
    const { prototype } =
      el.localName === "input"
        ? window.HTMLInputElement
        : window.HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const write = async (
  value: string,
  part: "text" | "title" = "text"
): Promise<void> => {
  await type(field(part), value);
};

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
    expect(asked.mock.calls.map(([name]) => name)).not.toContain("wikiRemove");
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

// What was asked, with its failure on the way until it is let in.
const failing = async (
  { act: doIt, from, method }: Omit<Asking, "answer" | "to">,
  failure: Error
) => {
  const { open, opened } = latch();
  Object.assign(answers, {
    [method]: async () => {
      await opened;
      throw failure;
    },
  });
  await go(from);
  await doIt();
  await wasAsked(method);
  return async (): Promise<void> => {
    await settled(open);
  };
};
const save = async (): Promise<void> => {
  await press(L("ui.wiki.save2"));
};
const NO = "Not today.";
interface Failing extends Omit<Asking, "answer" | "to"> {
  inPlace: string;
  // In the language that the page has by then.
  refused: () => string;
  unsure: () => string;
}
const unsureOf = (title: string): string =>
  L("ui.wiki.unsure", { title, why: NO });
const FAILING: [string, Failing][] = [
  [
    "a page isn't saved",
    {
      act: save,
      from: WRITING,
      inPlace: NO,
      method: "wikiSave",
      refused: () => `${L("ui.wiki.notSaved", { title: "Suppliers" })} ${NO}`,
      unsure: () => unsureOf("Suppliers"),
    },
  ],
  [
    "the schema isn't saved",
    {
      act: save,
      from: SCHEMA,
      inPlace: NO,
      method: "wikiSaveSchema",
      refused: () =>
        `${L("ui.wiki.notSaved", { title: L("ui.wiki.wikiSchema") })} ${NO}`,
      unsure: () => unsureOf(L("ui.wiki.wikiSchema")),
    },
  ],
  [
    "a page isn't deleted",
    {
      act: trash,
      from: PAGE,
      inPlace: NO,
      method: "wikiRemove",
      refused: () =>
        `${L("ui.wiki.pageNotDeleted", { title: "Suppliers" })} ${NO}`,
      unsure: () => unsureOf("Suppliers"),
    },
  ],
  [
    "a source isn't deleted",
    {
      act: async () => {
        await press(L("ui.wiki.deleteTheSource"));
        await press(L("ui.wiki.deletePermanentlyKeepPages"));
      },
      from: ONE_SOURCE,
      inPlace: NO,
      method: "wikiRemoveSource",
      refused: () =>
        `${L("ui.wiki.sourceNotDeleted", { title: "Minutes" })} ${NO}`,
      unsure: () => unsureOf("Minutes"),
    },
  ],
  [
    "an earlier version isn't restored",
    {
      act: async () => {
        await press(L("ui.wiki.history"));
        await press(L("ui.wiki.restore"));
      },
      from: PAGE,
      inPlace: NO,
      method: "wikiRestore",
      refused: () =>
        `${L("ui.wiki.notRestored", { title: "Suppliers" })} ${NO}`,
      unsure: () => unsureOf("Suppliers"),
    },
  ],
  [
    "a chosen file isn't kept",
    {
      act: async () => {
        await choose("chosen.txt");
      },
      from: SOURCES,
      inPlace: `chosen.txt: ${NO}`,
      method: "wikiAddFile",
      refused: () => `chosen.txt: ${NO}`,
      unsure: () => `chosen.txt: ${NO}`,
    },
  ],
];

describe.each(FAILING)("when %s", (_what, asking) => {
  beforeEach(closeNotices);

  it.each(LEAVING)("tells the person %s", async (_where, leave) => {
    const answered = await failing(asking, new RpcRejection(NO));
    await leave();
    const before = place();
    await answered();
    expect(notices().map(({ text }) => text)).toStrictEqual([asking.refused()]);
    expect(place()).toStrictEqual(before);
  });

  it.each<[string, Error]>([
    ["didn't answer", new NoAnswer(NO)],
    ["failed at it", new FailedError(NO)],
  ])("doesn't say so when the server %s", async (_how, failure) => {
    const answered = await failing(asking, failure);
    await go(CONVERSATION);
    await answered();
    expect(notices().map(({ text }) => text)).toStrictEqual([asking.unsure()]);
  });

  it("says it on the screen to who stayed, and nowhere else", async () => {
    const answered = await failing(asking, new RpcRejection(NO));
    await answered();
    expect(store.getState().view).toStrictEqual(asking.from);
    expect(
      [...document.querySelectorAll(".field__error")].map(
        ({ textContent }) => textContent
      )
    ).toStrictEqual([asking.inPlace]);
    expect(notices()).toStrictEqual([]);
  });

  it("says nothing to another account that opened meanwhile", async () => {
    const answered = await failing(asking, new RpcRejection(NO));
    await go(CONVERSATION);
    answers.snapshot = async () => await Promise.resolve(snapshotFor("other"));
    await act(store.start);
    await answered();
    expect(notices()).toStrictEqual([]);
  });
});

const WORDS = "What only this person knows.";
const heading = (): string | null | undefined =>
  document.querySelector(".field__error")?.textContent;
// The button of the only notice there is.
const backToText = async (): Promise<void> => {
  const [notice] = notices();

  expect(notice?.action?.label).toBe(L("ui.wiki.backToText"));

  await settled(() => {
    notice?.action?.run();
    root.render(<WikiView />);
  });
};
// Written and saved, left for a conversation, and only then refused.
const lose = async (
  from: View,
  failure: Error = new RpcRejection(NO),
  name?: string
): Promise<void> => {
  const answered = await failing(
    {
      act: async () => {
        await write(name === undefined ? WORDS : `${WORDS} ${name}`);
        if (name !== undefined) {
          await write(name, "title");
        }
        await save();
      },
      from,
      method: from === SCHEMA ? "wikiSaveSchema" : "wikiSave",
    },
    failure
  );
  await go(CONVERSATION);
  await answered();
};
const lastSaved = (): unknown =>
  asked.mock.calls.findLast(([method]) => method === "wikiSave")?.[1];

// The new page isn't there.
const onlySuppliers = (): void => {
  answers.wikiPage = async ({ title }) =>
    await Promise.resolve(title === "Suppliers" ? pageOf(title) : null);
};
const editor = () => ({
  name: document.querySelector(".wiki-editor__title") && field("title").value,
  text: field("text").value,
  why: heading()?.includes(NO),
});

describe("a text of the wiki that wasn't saved", () => {
  // Each case starts with an account that has nothing waiting.
  let person = 0;
  beforeEach(async () => {
    await closeNotices();
    person += 1;
    const viewer = `person-${person}`;
    answers.snapshot = async () => await Promise.resolve(snapshotFor(viewer));
    await act(store.start);
  });

  const KINDS: [string, View, string | undefined][] = [
    ["a page", WRITING, undefined],
    ["the schema", SCHEMA, undefined],
    ["a new page", NEW_PAGE, "Prices"],
  ];
  const writtenIn = (from: View, name = "Suppliers") => ({
    name: from === SCHEMA ? null : name,
    text: name === "Suppliers" ? WORDS : `${WORDS} ${name}`,
    why: true,
  });

  it.each(KINDS)(
    "of %s comes back from the notice, with why",
    async (_what, from, name) => {
      onlySuppliers();
      await lose(from, new RpcRejection(NO), name);
      await backToText();
      expect(store.getState().view).toStrictEqual(from);
      expect(editor()).toStrictEqual(writtenIn(from, name));
    }
  );

  it.each(KINDS)("of %s waits in its editor", async (_what, from, name) => {
    onlySuppliers();
    await lose(from, new RpcRejection(NO), name);
    await go(MAP);
    await go(from);
    expect(editor()).toStrictEqual(writtenIn(from, name));
  });

  it("goes over the copy it was written on, not over what someone saved since", async () => {
    await lose(WRITING);
    answers.wikiPage = async ({ title }) =>
      await Promise.resolve({
        ...pageOf(title),
        body: "Someone else's.",
        hash: "hash-of-theirs",
      });
    await backToText();
    expect(field("text").value).toBe(WORDS);
    expect(heading()).toBe(L("ui.wiki.pageChanged"));
    await save();
    expect(lastSaved()).toStrictEqual({
      body: WORDS,
      expectedHash: "hash-of-Suppliers",
      kind: "Topic",
      rename: "Suppliers",
      title: "Suppliers",
    });
  });

  // Pages are found by any spelling of their title.
  it.each([
    ["the notice", backToText],
    [
      "the page",
      async () => {
        await go({ ...WRITING, title: "SUPPLIERS" });
      },
    ],
  ])(
    "comes back from %s after someone changed the case of the title",
    async (_where, open) => {
      await lose(WRITING);
      answers.wikiPage = async () =>
        await Promise.resolve({
          ...pageOf("SUPPLIERS"),
          body: "Someone else's.",
        });
      await open();
      expect(field("text").value).toBe(WORDS);
      expect(heading()).toBe(L("ui.wiki.pageChanged"));
    }
  );

  it("of the schema doesn't go over what someone saved since", async () => {
    await lose(SCHEMA);
    answers.wikiSchema = async () => await Promise.resolve("Someone else's.");
    await backToText();
    expect(heading()).toBe(L("ui.wiki.schemaChanged"));
    asked.mockClear();
    await save();
    expect(asked.mock.calls.map(([method]) => method)).toStrictEqual([
      "wikiSchema",
    ]);
    expect(heading()).toBe(L("ui.wiki.schemaChanged"));
    expect(field("text").value).toBe(WORDS);
  });

  it("of the schema doesn't go over it either from who stayed", async () => {
    const answered = await failing(
      {
        act: async () => {
          await write(WORDS);
          await save();
        },
        from: SCHEMA,
        method: "wikiSaveSchema",
      },
      new RpcRejection(NO)
    );
    await answered();
    answers.wikiSchema = async () => await Promise.resolve("Someone else's.");
    asked.mockClear();
    await save();
    expect(asked.mock.calls.map(([method]) => method)).toStrictEqual([
      "wikiSchema",
    ]);
    expect(heading()).toBe(L("ui.wiki.schemaChanged"));
  });

  it("of the schema is saved again over the one it was written on", async () => {
    await lose(SCHEMA);
    answers.wikiSaveSchema = async () => {
      await Promise.resolve();
    };
    await backToText();
    asked.mockClear();
    await save();
    expect(asked).toHaveBeenCalledWith("wikiSaveSchema", { text: WORDS });
    expect(store.getState().view).toStrictEqual(MAP);
    answers.wikiSchema = async () => await Promise.resolve(WORDS);
    await go(SCHEMA);
    expect(field("text").value).toBe(WORDS);
    expect(heading()).toBeUndefined();
  });

  it("is over once it is saved", async () => {
    await lose(WRITING);
    answers.wikiSave = async () => await Promise.resolve(pageOf("Suppliers"));
    await backToText();
    await save();
    expect(store.getState().view).toStrictEqual(PAGE);
    await go(WRITING);
    expect(field("text").value).toBe("About Suppliers.\n");
    expect(heading()).toBeUndefined();
  });

  it("is over once the person cancels it", async () => {
    await lose(WRITING);
    await backToText();
    await press(L("ui.wiki.cancel"));
    await go(WRITING);
    expect(field("text").value).toBe("About Suppliers.\n");
  });

  it("isn't brought back when the server had saved it after all", async () => {
    await lose(WRITING, new NoAnswer(NO));
    answers.wikiPage = async ({ title }) =>
      await Promise.resolve({
        ...pageOf(title),
        body: `${WORDS}\n`,
        hash: "hash-of-mine",
      });
    await backToText();
    expect(heading()).toBeUndefined();
    await write(`${WORDS} And more.`);
    answers.wikiSave = async () => await Promise.resolve(pageOf("Suppliers"));
    await save();
    expect(lastSaved()).toMatchObject({ expectedHash: "hash-of-mine" });
  });

  it("opens the new page that the server had saved after all", async () => {
    await lose(NEW_PAGE, new NoAnswer(NO), "Prices");
    answers.wikiPage = async ({ title }) =>
      await Promise.resolve({
        ...pageOf(title),
        body: `${WORDS} Prices\n`,
        kind: L("ui.wiki.topic"),
      });
    await backToText();
    expect(field("title").value).toBe("Prices");
    expect(heading()).toBeUndefined();
    await go(MAP);
    await go(NEW_PAGE);
    expect(field("text").value).toBe("");
  });

  it("isn't brought back for a type that nobody chose", async () => {
    onlySuppliers();
    const answered = await failing(
      {
        act: async () => {
          await write(WORDS);
          await write("Prices", "title");
          await save();
        },
        from: NEW_PAGE,
        method: "wikiSave",
      },
      new NoAnswer(NO)
    );
    await answered();
    await write(`${WORDS}!`);
    await write(WORDS);
    answers.wikiPage = async ({ title }) =>
      await Promise.resolve({
        ...pageOf(title),
        body: `${WORDS}\n`,
        kind: L("ui.wiki.topic"),
      });
    await go(MAP);
    await go(NEW_PAGE);
    expect(field("text").value).toBe("");
  });

  it("is known not to be saved once the server says what it has", async () => {
    await lose(WRITING, new NoAnswer(NO));
    await backToText();
    expect(field("text").value).toBe(WORDS);
    expect(heading()).toBe(L("ui.wiki.notSaved", { title: "Suppliers" }));
  });

  it("isn't said not to be saved when the server has something else there", async () => {
    await lose(NEW_PAGE, new NoAnswer(NO), "Prices");
    await backToText();
    expect(field("text").value).toBe(`${WORDS} Prices`);
    expect(heading()).toBe(unsureOf("Prices"));
  });

  it("goes over any of the saves nobody heard of", async () => {
    await lose(SCHEMA, new NoAnswer(NO));
    await backToText();
    await write(`${WORDS} And more.`);
    await save();
    // The first of the two had been saved.
    answers.wikiSchema = async () => await Promise.resolve(WORDS);
    answers.wikiSaveSchema = async () => {
      await Promise.resolve();
    };
    asked.mockClear();
    await save();
    expect(asked).toHaveBeenCalledWith("wikiSaveSchema", {
      text: `${WORDS} And more.`,
    });
    expect(store.getState().view).toStrictEqual(MAP);
  });

  it("comes back also while the server doesn't answer", async () => {
    await lose(WRITING, new NoAnswer(NO));
    answers.wikiPage = async () => {
      await Promise.resolve();
      throw new NoAnswer("Nobody there.");
    };
    await backToText();
    expect(field("text").value).toBe(WORDS);
    expect(heading()).toBe(unsureOf("Suppliers"));
  });

  it("isn't shown to who can no longer read the page", async () => {
    await lose(WRITING);
    answers.wikiPage = async () => {
      await Promise.resolve();
      throw new RpcRejection("Not for you.");
    };
    await go(WRITING);
    expect(field("text")).toBeNull();
    expect(document.body.textContent).not.toContain(WORDS);
  });

  it("keeps what is written in it after it came back", async () => {
    await lose(WRITING);
    await backToText();
    await write(`${WORDS} And more.`);
    await go(CONVERSATION);
    await go(WRITING);
    expect(field("text").value).toBe(`${WORDS} And more.`);
  });

  it("keeps what was written between saving and the answer", async () => {
    const answered = await failing(
      {
        act: async () => {
          await write(WORDS);
          await save();
          await write(`${WORDS} And more.`);
        },
        from: WRITING,
        method: "wikiSave",
      },
      new RpcRejection(NO)
    );
    await go(CONVERSATION);
    await answered();
    await go(WRITING);
    expect(field("text").value).toBe(`${WORDS} And more.`);
  });

  it("waits with the others: two new pages come back one at a time", async () => {
    answers.wikiPage = async () => await Promise.resolve(null);
    const both = latch();
    answers.wikiSave = async ({ title }) => {
      await both.opened;
      throw new RpcRejection(`${title}: ${NO}`);
    };
    const send = async (name: string): Promise<void> => {
      await go(NEW_PAGE);
      await write(`${WORDS} ${name}`);
      await write(name, "title");
      await save();
      await go(CONVERSATION);
    };
    await send("Prices");
    await send("Contracts");
    await settled(both.open);
    await go(NEW_PAGE);
    expect(field("text").value).toBe(`${WORDS} Contracts`);
    await press(L("ui.wiki.cancel"));
    await go(NEW_PAGE);
    expect(field("text").value).toBe(`${WORDS} Prices`);
  });

  it("doesn't take the place of what is being written in another editor", async () => {
    await lose(WRITING);
    await go(NEW_PAGE);
    await write("Another one.");
    await backToText();
    expect(store.getState().view).toStrictEqual(NEW_PAGE);
    expect(field("text").value).toBe("Another one.");
    expect(toasts().at(-1)).toBe(
      L("ui.wiki.textWaits", { title: "Suppliers" })
    );
  });

  it("comes back over the same editor, opened again before the answer", async () => {
    const answered = await failing(
      {
        act: async () => {
          await write(WORDS);
          await save();
        },
        from: WRITING,
        method: "wikiSave",
      },
      new RpcRejection(NO)
    );
    await go(CONVERSATION);
    await go(WRITING);
    await answered();
    await backToText();
    expect(field("text").value).toBe(WORDS);
  });

  it("is never shown to another account", async () => {
    await lose(WRITING);
    const mine = answers.snapshot!;
    answers.snapshot = async () => await Promise.resolve(snapshotFor("other"));
    await act(store.start);
    await go(WRITING);
    expect(field("text").value).toBe("About Suppliers.\n");
    await go(CONVERSATION);
    answers.snapshot = mine;
    await act(store.start);
    await go(WRITING);
    expect(field("text").value).toBe(WORDS);
  });
});

const timesSent = (method: Method): number =>
  asked.mock.calls.filter(([one]) => one === method).length;
const sentLast = (method: Method): unknown =>
  asked.mock.calls.findLast(([one]) => one === method)?.[1];
const saveButton = (): HTMLButtonElement =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === L("ui.wiki.save2")
  )!;
// Whether Enter goes on to press Save.
const enter = (repeat: boolean): boolean =>
  saveButton().dispatchEvent(
    Object.assign(
      new window.Event("keydown", { bubbles: true, cancelable: true }),
      { key: "Enter", repeat }
    )
  );

// What is saved from then on is answered when the test says, in the order it says.
const answering = () => {
  const sends: { no: (error: Error) => void; yes: () => void }[] = [];
  const wait = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      sends.push({ no: reject, yes: resolve });
    });
  };
  answers.wikiSave = async ({ body, kind = "", title }) => {
    await wait();
    const page = { ...pageOf(title), body, hash: "hash-of-mine", kind };
    answers.wikiPage = async () => await Promise.resolve(page);
    return page;
  };
  answers.wikiSaveSchema = async ({ text }) => {
    await wait();
    answers.wikiSchema = async () => await Promise.resolve(text);
  };
  return sends;
};

// What goes on being written once Save was pressed, until the server answers.
describe("what is typed after Save, before its answer", () => {
  const MORE = `${WORDS} And more.`;
  let person = 0;
  beforeEach(async () => {
    await closeNotices();
    person += 1;
    const viewer = `typist-${person}`;
    answers.snapshot = async () => await Promise.resolve(snapshotFor(viewer));
    await act(store.start);
    onlySuppliers();
  });

  interface Typed {
    from: View;
    lands: View;
    method: "wikiSave" | "wikiSaveSchema";
    name?: string;
    // What goes to the server, over what was saved first.
    over: () => unknown;
    title: () => string;
  }
  // In the language that the page has by then.
  const over = (name: string, kind: () => string) => () => ({
    body: MORE,
    expectedHash: "hash-of-mine",
    kind: kind(),
    rename: name,
    title: name,
  });
  const A_PAGE: Typed = {
    from: WRITING,
    lands: PAGE,
    method: "wikiSave",
    over: over("Suppliers", () => "Topic"),
    title: () => "Suppliers",
  };
  const A_NEW_PAGE: Typed = {
    from: NEW_PAGE,
    lands: OTHER_PAGE,
    method: "wikiSave",
    name: "Prices",
    over: over("Prices", () => L("ui.wiki.topic")),
    title: () => "Prices",
  };
  const THE_SCHEMA: Typed = {
    from: SCHEMA,
    lands: MAP,
    method: "wikiSaveSchema",
    over: () => ({ text: MORE }),
    title: () => L("ui.wiki.wikiSchema"),
  };
  const TYPED: [string, Typed][] = [
    ["a page", A_PAGE],
    ["a new page", A_NEW_PAGE],
    ["the schema", THE_SCHEMA],
  ];
  // Written and saved, with the answer on its way until it is let in.
  const begin = async (
    { from, name }: Typed,
    failure?: Error
  ): Promise<() => Promise<void>> => {
    const { open, opened } = latch();
    const answer = async (): Promise<void> => {
      await opened;
      if (failure !== undefined) {
        throw failure;
      }
    };
    answers.wikiSave = async ({ body, kind = "", title }) => {
      await answer();
      const page = { ...pageOf(title), body, hash: "hash-of-mine", kind };
      answers.wikiPage = async ({ title: asIs }) =>
        await Promise.resolve(asIs === title ? page : null);
      return page;
    };
    answers.wikiSaveSchema = async ({ text }) => {
      await answer();
      answers.wikiSchema = async () => await Promise.resolve(text);
    };
    await go(from);
    await write(WORDS);
    if (name !== undefined) {
      await write(name, "title");
    }
    await save();
    return async () => {
      await settled(open);
    };
  };

  it.each(TYPED)(
    "stays in the editor of %s, and is saved over what the server has by then",
    async (_what, typed) => {
      const answered = await begin(typed);
      await write(MORE);
      await answered();
      expect(store.getState().view).toStrictEqual(typed.from);
      expect(field("text").value).toBe(MORE);
      expect([heading(), notices()]).toStrictEqual([undefined, []]);
      await save();
      expect(sentLast(typed.method)).toStrictEqual(typed.over());
      expect(timesSent(typed.method)).toBe(2);
      expect(store.getState().view).toStrictEqual(typed.lands);
    }
  );

  it("stays also when it is the title or the type", async () => {
    const answered = await begin(A_PAGE);
    await write("Vendors", "title");
    await type(
      document.querySelector<HTMLInputElement>(".wiki-editor__kind")!,
      "Firm"
    );
    await answered();
    expect(field("title").value).toBe("Vendors");
    await save();
    expect(sentLast("wikiSave")).toStrictEqual({
      body: WORDS,
      expectedHash: "hash-of-mine",
      kind: "Firm",
      rename: "Suppliers",
      title: "Vendors",
    });
  });

  it.each(TYPED)(
    "closes the editor of %s as before once it reads as it was sent",
    async (_what, typed) => {
      const answered = await begin(typed);
      await write(MORE);
      await write(`${WORDS}\n`);
      await answered();
      expect(store.getState().view).toStrictEqual(typed.lands);
      expect(notices()).toStrictEqual([]);
    }
  );

  it.each(
    TYPED.flatMap(([what, typed]) => [
      { failure: new RpcRejection(NO), how: "refused", typed, what },
      { failure: new NoAnswer(NO), how: "unknown", typed, what },
    ])
  )(
    "stays in the editor of $what, which goes on, once the save is $how",
    async ({ failure, typed }) => {
      const answered = await begin(typed, failure);
      await write(MORE);
      await answered();
      expect(field("text").value).toBe(MORE);
      expect(heading()).toBe(NO);
      await write(`${MORE} Much more.`);
      await save();
      expect(timesSent(typed.method)).toBe(2);
      expect(sentLast(typed.method)).toMatchObject(
        typed === THE_SCHEMA
          ? { text: `${MORE} Much more.` }
          : { body: `${MORE} Much more.` }
      );
    }
  );

  it.each(TYPED)(
    "goes over what was saved of %s also for who left meanwhile, who is told",
    async (_what, typed) => {
      const answered = await begin(typed);
      await write(MORE);
      await go(CONVERSATION);
      await answered();
      expect(notices().map(({ text }) => text)).toStrictEqual([
        L("ui.wiki.unfinished", { title: typed.title() }),
      ]);
      await backToText();
      expect(field("text").value).toBe(MORE);
      expect(heading()).toBeUndefined();
      await save();
      expect(sentLast(typed.method)).toStrictEqual(typed.over());
    }
  );

  it.each(TYPED)(
    "is given up with the editor of %s, and nobody is told",
    async (_what, typed) => {
      const answered = await begin(typed);
      await write(MORE);
      await press(L("ui.wiki.cancel"));
      await answered();
      expect(notices()).toStrictEqual([]);
      await go(typed.from);
      expect(field("text").value).not.toBe(MORE);
    }
  );

  it("is nothing to another account, nor waits for the one that wrote it", async () => {
    const answered = await begin(A_PAGE);
    await write(MORE);
    await go(CONVERSATION);
    const mine = answers.snapshot!;
    answers.snapshot = async () => await Promise.resolve(snapshotFor("other"));
    await act(store.start);
    await answered();
    expect(notices()).toStrictEqual([]);
    answers.snapshot = mine;
    await act(store.start);
    await go(WRITING);
    expect(field("text").value).toBe(WORDS);
  });

  // It was refused once, so it opens again in the same place.
  it.each(
    TYPED.flatMap(([what, typed]) => [
      { leaves: false, typed, what, where: "there" },
      { leaves: true, typed, what, where: "after leaving again" },
    ])
  )(
    "has what was typed in $what by who left and came back before the answer, $where",
    async ({ leaves, typed }) => {
      const refused = await begin(typed, new RpcRejection(NO));
      await refused();
      await closeNotices();
      const { open, opened } = latch();
      answers.wikiSave = async ({ body, kind = "", title }) => {
        await opened;
        const page = { ...pageOf(title), body, hash: "hash-of-mine", kind };
        answers.wikiPage = async () => await Promise.resolve(page);
        return page;
      };
      answers.wikiSaveSchema = async ({ text }) => {
        await opened;
        answers.wikiSchema = async () => await Promise.resolve(text);
      };
      await save();
      await write("Before leaving.");
      await go(CONVERSATION);
      await go(typed.from);
      expect(field("text").value).toBe("Before leaving.");
      await write(MORE);
      await settled(open);
      if (leaves) {
        await go(CONVERSATION);
        await go(
          typed === A_NEW_PAGE ? { ...WRITING, title: "Prices" } : typed.from
        );
      }
      expect(field("text").value).toBe(MORE);
      expect([heading(), notices()]).toStrictEqual([undefined, []]);
      await save();
      expect(sentLast(typed.method)).toStrictEqual(typed.over());
    }
  );

  // Refused once, so each time it opens again it is the same text.
  const sendTwice = async (typed: Typed) => {
    const refused = await begin(typed, new RpcRejection(NO));
    await refused();
    await closeNotices();
    const sends = answering();
    await save();
    await write("Before leaving.");
    await go(CONVERSATION);
    await go(typed.from);
    return sends;
  };

  it.each(TYPED)(
    "goes as it is on the screen when an older save of %s fails after a newer one",
    async (_what, typed) => {
      const sends = await sendTwice(typed);
      await write("Between the two.");
      await save();
      await write(MORE);
      await settled(() => {
        sends[1]?.yes();
      });
      await settled(() => {
        sends[0]?.no(new Error("The connection dropped."));
      });
      expect([field("text").value, heading(), notices()]).toStrictEqual([
        MORE,
        undefined,
        [],
      ]);
      await save();
      expect(sentLast(typed.method)).toStrictEqual(typed.over());
    }
  );

  it.each(TYPED)(
    "is said why not of %s, also when an older save goes after it",
    async (_what, typed) => {
      const sends = await sendTwice(typed);
      await write(MORE);
      await save();
      await settled(() => {
        sends[1]?.no(new RpcRejection("Too long."));
      });
      await settled(() => {
        sends[0]?.yes();
      });
      expect([field("text").value, heading(), notices()]).toStrictEqual([
        MORE,
        "Too long.",
        [],
      ]);
    }
  );

  it.each(
    TYPED.flatMap(([what, typed]) => [
      { ends: "goes", typed, what },
      { ends: "fails", typed, what },
    ])
  )(
    "is over in $what for who cancels it after coming back, and the save $ends",
    async ({ ends, typed }) => {
      const sends = await sendTwice(typed);
      await write(MORE);
      await press(L("ui.wiki.cancel"));
      await settled(() => {
        if (ends === "goes") {
          sends[0]?.yes();
        } else {
          sends[0]?.no(new RpcRejection(NO));
        }
      });
      expect(notices()).toStrictEqual([]);
      await go(typed.from);
      expect(field("text").value).not.toBe(MORE);
    }
  );

  // Both are new pages, which open in the same place.
  it("waits when another text took the place of its editor", async () => {
    const no = latch();
    const yes = latch();
    answers.wikiSave = async () => {
      await no.opened;
      throw new RpcRejection(NO);
    };
    const send = async (name: string): Promise<void> => {
      await go(NEW_PAGE);
      await write(WORDS);
      await write(name, "title");
      await save();
    };
    await send("Hours");
    await go(CONVERSATION);
    await send("Prices");
    await settled(no.open);
    answers.wikiSave = async ({ title }) => {
      await yes.opened;
      return { ...pageOf(title), hash: "hash-of-mine" };
    };
    await save();
    await write(MORE);
    await backToText();
    expect(field("title").value).toBe("Hours");
    await settled(yes.open);
    expect(field("title").value).toBe("Hours");
    expect(toasts().at(-1)).toBe(L("ui.wiki.unfinished", { title: "Prices" }));
  });

  it.each(TYPED)(
    "has the editor of %s send once, however many times Save is pressed",
    async (_what, typed) => {
      const answered = await begin(typed, new RpcRejection(NO));
      const button = saveButton();
      // It holds the keyboard's place, which a `disabled` one loses.
      expect([
        button.getAttribute("aria-disabled"),
        button.hasAttribute("disabled"),
      ]).toStrictEqual(["true", false]);
      await save();
      await save();
      expect(timesSent(typed.method)).toBe(1);
      await answered();
      expect(saveButton()).toBe(button);
      expect(button.hasAttribute("aria-disabled")).toBeFalsy();
      await save();
      expect(timesSent(typed.method)).toBe(2);
    }
  );

  // The second one comes before anything is drawn again.
  it("is sent once by two clicks in a row", async () => {
    await go(WRITING);
    answers.wikiSave = async ({ title }) =>
      await Promise.resolve(pageOf(title));
    await write(WORDS);
    await settled(() => {
      for (const _ of [1, 2]) {
        saveButton().dispatchEvent(
          new window.Event("click", { bubbles: true })
        );
      }
    });
    expect(timesSent("wikiSave")).toBe(1);
    expect(store.getState().view).toStrictEqual(PAGE);
  });

  it("isn't sent again by the Enter that saved, still held down", async () => {
    await begin(A_PAGE);
    expect([enter(false), enter(true)]).toStrictEqual([true, false]);
  });
});

const openedBy = async (viewer: string): Promise<void> => {
  answers.snapshot = async () => await Promise.resolve(snapshotFor(viewer));
  await settled(() => {
    void store.start();
  });
};

// An opening is who uses this page, and since when.
describe("an opening of the wiki that ended", () => {
  let person = 0;
  const mine = (): string => `opener-${person}`;
  beforeEach(async () => {
    await closeNotices();
    person += 1;
    await openedBy(mine());
  });
  const NEXT: [string, () => string][] = [
    ["another account came", () => "other"],
    ["the same one opened again", mine],
  ];

  it.each(NEXT)(
    "sends no schema whose check was on its way when %s",
    async (_what, viewer) => {
      await lose(SCHEMA);
      await backToText();
      const check = latch();
      answers.wikiSchema = async () => {
        await check.opened;
        return "How the team writes.";
      };
      answers.wikiSaveSchema = async () => {
        await Promise.resolve();
      };
      asked.mockClear();
      await save();
      await openedBy(viewer());
      await settled(check.open);
      expect(timesSent("wikiSaveSchema")).toBe(0);
      await openedBy(mine());
      await go(MAP);
      await go(SCHEMA);
      expect(field("text").value).toBe("How the team writes.");
      expect(heading()).toBeUndefined();
    }
  );

  it.each(NEXT)(
    "keeps no text whose save was refused once %s",
    async (_what, viewer) => {
      const answered = await failing(
        {
          act: async () => {
            await write(WORDS);
            await save();
          },
          from: WRITING,
          method: "wikiSave",
        },
        new RpcRejection(NO)
      );
      await openedBy(viewer());
      await answered();
      await openedBy(mine());
      await go(MAP);
      await go(WRITING);
      expect(field("text").value).toBe("About Suppliers.\n");
      expect(heading()).toBeUndefined();
      expect(notices()).toStrictEqual([]);
    }
  );

  it.each(NEXT)(
    "opens nothing that was being read when %s",
    async (_what, viewer) => {
      const first = latch();
      answers.wikiPage = async ({ title }) => {
        await first.opened;
        return { ...pageOf(title), body: "Read for who was here." };
      };
      const opening = unsaved.openWikiText("Suppliers");
      answers.wikiPage = async ({ title }) =>
        await Promise.resolve(pageOf(title));
      await openedBy(viewer());
      await settled(first.open);
      await expect(opening).resolves.toMatchObject({
        body: "About Suppliers.\n",
      });
    }
  );

  it("says nothing of a reading that was refused to who was here before", async () => {
    const first = latch();
    answers.wikiPage = async () => {
      await first.opened;
      throw new RpcRejection(NO);
    };
    const opening = unsaved.openWikiText("Suppliers");
    answers.wikiPage = async ({ title }) =>
      await Promise.resolve(pageOf(title));
    await openedBy("other");
    await settled(first.open);
    await expect(opening).resolves.toMatchObject({
      body: "About Suppliers.\n",
    });
  });

  it("brings no text back to another account that came while its place was looked up", async () => {
    onlySuppliers();
    await lose(NEW_PAGE, new RpcRejection(NO), "Prices");
    const look = latch();
    answers.wikiPage = async () => {
      await look.opened;
      return null;
    };
    asked.mockClear();
    const opening = unsaved.openWikiText("");
    await wasAsked("wikiPage");
    await openedBy("other");
    await settled(look.open);
    await expect(opening).resolves.toMatchObject({
      body: "",
      name: "",
      said: "",
    });
  });

  it("looks for its place again when the same account opened again meanwhile", async () => {
    onlySuppliers();
    await lose(NEW_PAGE, new RpcRejection(NO), "Prices");
    const body = `${WORDS} Prices`;
    const look = latch();
    answers.wikiPage = async () => {
      await look.opened;
      return { ...pageOf("Prices"), body };
    };
    asked.mockClear();
    const opening = unsaved.openWikiText("");
    await wasAsked("wikiPage");
    onlySuppliers();
    await openedBy(mine());
    await settled(look.open);
    await expect(opening).resolves.toMatchObject({ body, page: null });
  });

  it("brings no text back that was saved while its place was looked up", async () => {
    onlySuppliers();
    await lose(NEW_PAGE, new RpcRejection(NO), "Prices");
    await backToText();
    const look = latch();
    answers.wikiPage = async () => {
      await look.opened;
      return null;
    };
    const opening = unsaved.openWikiText("");
    answers.wikiSave = async () => await Promise.resolve(pageOf("Prices"));
    await save();
    await settled(look.open);
    await expect(opening).resolves.toMatchObject({ body: "", name: "" });
  });

  it("leaves nothing of its editor on the screen of another account", async () => {
    await go(WRITING);
    await write(WORDS);
    await openedBy("other");
    expect(field("text").value).toBe("About Suppliers.\n");
  });
});

const restores = (): number => timesSent("wikiRestore");

describe("an earlier version clicked twice", () => {
  it("is restored once", async () => {
    const { open, opened } = latch();
    answers.wikiRestore = async () => {
      await opened;
      return pageOf("Suppliers");
    };
    asked.mockClear();
    await go(PAGE);
    await press(L("ui.wiki.history"));
    await press(L("ui.wiki.restore"));
    // Something else in the wiki changes, and the page is read again.
    await settled(() => {
      emit({ type: "wiki" });
    });
    await press(L("ui.wiki.restore"));
    expect(restores()).toBe(1);
    await settled(open);
  });

  it("is tried again once it was refused", async () => {
    answers.wikiRestore = async () => {
      await Promise.resolve();
      throw new RpcRejection(NO);
    };
    asked.mockClear();
    await go(PAGE);
    await press(L("ui.wiki.history"));
    await press(L("ui.wiki.restore"));
    await press(L("ui.wiki.restore"));
    expect(restores()).toBe(2);
  });
});

const noteField = (): HTMLInputElement =>
  [...document.querySelectorAll<HTMLInputElement>(".wk-add__line input")].at(
    -1
  )!;
const addNote = async (): Promise<void> => {
  await type(noteField(), "Call them on Monday.");
  await press(L("ui.wiki.save"));
};
// A file that takes a while to be read.
const slow = () => {
  const { open, opened } = latch();
  const inside = async (): Promise<string> => {
    await opened;
    return "Zmlyc3Q=";
  };
  return { file: { inside: inside(), name: "a.txt" }, open };
};

// Refuses the one with this in it, until told otherwise.
const refusing = (inside: string) => {
  let refused: string | undefined = inside;
  answers.wikiAddFile = async ({ data }) => {
    await Promise.resolve();
    if (data === refused) {
      throw new RpcRejection(NO);
    }
    return SOURCE;
  };
  return () => {
    refused = undefined;
  };
};
// The desktop app, with a server of its own that isn't on PostgreSQL.
const goOnDesktop = async (): Promise<void> => {
  answers.wikiChanges = async () => await Promise.resolve([]);
  await go(SOURCES);
  await settled(() => {
    setServed({});
  });
};
const PLACES: [string, () => Promise<void>][] = [
  [
    "on PostgreSQL",
    async () => {
      await go(SOURCES);
    },
  ],
  ["on the desktop app", goOnDesktop],
];

describe("the files of the sources that weren't kept", () => {
  const REFUSED = new Set<string>();
  beforeEach(async () => {
    await closeNotices();
    REFUSED.clear();
    answers.wikiAddFile = async ({ name }) => {
      await Promise.resolve();
      if (REFUSED.has(name)) {
        throw new RpcRejection(NO);
      }
      return SOURCE;
    };
  });

  it("keep their reason when another file is kept", async () => {
    REFUSED.add("a.txt");
    await go(SOURCES);
    await drop("a.txt");
    await drop("b.txt");
    expect(shown()).toBe(`a.txt: ${NO}`);
    await choose("c.txt");
    expect(shown()).toBe(`a.txt: ${NO}`);
  });

  it.each(PLACES)(
    "keep their reason when a different one with the same name, size and time is kept %s",
    async (_, open) => {
      const accept = refusing("Zmlyc3Q=");
      await open();
      await choose({ inside: "Zmlyc3Q=", name: "report.txt" });
      await choose({ inside: "c2Vjb25k", name: "report.txt" });
      expect(timesSent("wikiAddFile")).toBe(2);
      expect(shown()).toBe(`report.txt: ${NO}`);
      accept();
      await choose({ inside: "Zmlyc3Q=", name: "report.txt" });
      expect(shown()).toBe("");
    }
  );

  it.each(PLACES)(
    "lose it when that one is kept, whenever it was last written %s",
    async (_, open) => {
      const accept = refusing("Zmlyc3Q=");
      await open();
      await choose({ inside: "Zmlyc3Q=", name: "report.txt" });
      accept();
      await choose({
        inside: "Zmlyc3Q=",
        lastModified: 2,
        name: "report.txt",
      });
      expect(shown()).toBe("");
    }
  );

  it("are told apart on the desktop app by all that is in them, a piece at a time", async () => {
    const MB = 1024 * 1024;
    // Three pieces and a little more, with one letter that isn't the same.
    const long = (at: number): string =>
      `${"A".repeat(at)}B${"A".repeat(3 * MB - at)}`;
    const worked = vi.spyOn(crypto.subtle, "digest");
    onTestFinished(() => {
      worked.mockRestore();
    });
    const accept = refusing(long(MB));
    await goOnDesktop();
    await choose({ inside: long(MB), name: "log.txt" });
    await choose(
      { inside: long(0), name: "log.txt" },
      { inside: long(3 * MB), name: "log.txt" }
    );
    expect(timesSent("wikiAddFile")).toBe(3);
    expect(shown()).toBe(`log.txt: ${NO}`);
    accept();
    await choose({ inside: long(MB), name: "log.txt" });
    expect(shown()).toBe("");
    const sizes = worked.mock.calls.map(([, piece]) => piece.byteLength);
    expect(Math.max(...sizes)).toBeLessThan(1.1 * MB);
  });

  it("go on the desktop app also when what is in them can't be worked out", async () => {
    const worked = vi.spyOn(crypto.subtle, "digest");
    onTestFinished(() => {
      worked.mockRestore();
    });
    worked.mockRejectedValueOnce(new Error("Not worked out."));
    await goOnDesktop();
    await choose({ inside: "Zmlyc3Q=", name: "a.txt" });
    expect(worked).toHaveBeenCalledOnce();
    expect(timesSent("wikiAddFile")).toBe(1);
    // With no id for the request, which only PostgreSQL takes:
    const file = { data: "Zmlyc3Q=", name: "a.txt" };
    expect(asked).toHaveBeenCalledWith("wikiAddFile", file);
    expect(shown()).toBe("");
  });

  it("are each said, also with the same name and reason", async () => {
    REFUSED.add("report.txt");
    await go(SOURCES);
    await choose(
      { inside: "Zmlyc3Q=", name: "report.txt" },
      { inside: "c2Vjb25k", name: "report.txt" }
    );
    expect(shown()).toBe(`report.txt: ${NO}report.txt: ${NO}`);
    await choose({ inside: "c2Vjb25k", name: "report.txt" });
    expect(shown()).toBe(`report.txt: ${NO}report.txt: ${NO}`);
  });

  it("lose it when one that couldn't be read is read and kept", async () => {
    await go(SOURCES);
    await choose({ inside: UNREAD, name: "a.txt" });
    expect(shown()).toBe("a.txt: Not read.");
    // Another one, written at another time.
    await choose({ lastModified: 2, name: "a.txt" });
    expect(shown()).toBe("a.txt: Not read.");
    await choose({ name: "a.txt" });
    expect(shown()).toBe("");
  });

  it("don't go on once another account came", async () => {
    const first = latch();
    answers.wikiAddFile = async () => {
      await first.opened;
      return SOURCE;
    };
    await go(SOURCES);
    await choose("a.txt", "b.txt");
    await wasAsked("wikiAddFile");
    await openedBy("other");
    await settled(first.open);
    expect(timesSent("wikiAddFile")).toBe(1);
  });

  it("don't leave when another account came while they were read", async () => {
    const reading = slow();
    await go(SOURCES);
    await choose(reading.file);
    await openedBy("other");
    await settled(reading.open);
    expect(timesSent("wikiAddFile")).toBe(0);
    expect(shown()).toBe("");
  });

  it("don't leave when the page lost the server while they were read", async () => {
    const reading = slow();
    await go(SOURCES);
    await choose(reading.file);
    await settled(() => {
      window.dispatchEvent(new window.Event("tucano:reloading"));
    });
    await settled(reading.open);
    expect(timesSent("wikiAddFile")).toBe(0);
    expect(shown()).toBe("");
  });

  it("don't hold the same one that another account chose", async () => {
    const reading = slow();
    await go(SOURCES);
    await choose(reading.file);
    await openedBy("other");
    await choose({ inside: "Zmlyc3Q=", name: "a.txt" });
    expect(timesSent("wikiAddFile")).toBe(1);
    await settled(reading.open);
    expect(timesSent("wikiAddFile")).toBe(1);
    expect(shown()).toBe("");
  });

  it("don't take a note along to another account", async () => {
    const reading = slow();
    answers.wikiAddNote = async () => await Promise.resolve(SOURCE);
    await go(SOURCES);
    await drop(reading.file);
    await addNote();
    await openedBy("other");
    expect(noteField().value).toBe("");
    await settled(reading.open);
    expect(timesSent("wikiAddNote")).toBe(0);
    expect(shown()).toBe("");
  });

  it("keep their reason when a note is kept", async () => {
    REFUSED.add("a.txt");
    answers.wikiAddNote = async () => await Promise.resolve(SOURCE);
    await go(SOURCES);
    await choose("a.txt");
    await addNote();
    await wasAsked("wikiAddNote");
    expect(shown()).toBe(`a.txt: ${NO}`);
  });

  it("lose it once they are sent again and kept", async () => {
    REFUSED.add("a.txt").add("b.txt");
    await go(SOURCES);
    await choose("a.txt", "b.txt");
    expect(shown()).toBe(`a.txt: ${NO}b.txt: ${NO}`);
    REFUSED.delete("a.txt");
    await drop("a.txt");
    expect(shown()).toBe(`b.txt: ${NO}`);
  });

  it("wait there for who went to a page of the wiki meanwhile", async () => {
    const answered = await failing(
      {
        act: async () => {
          await choose("chosen.txt");
        },
        from: SOURCES,
        method: "wikiAddFile",
      },
      new RpcRejection(NO)
    );
    await go(OTHER_PAGE);
    await answered();
    await go(SOURCES);
    expect(shown()).toBe(`chosen.txt: ${NO}`);
  });

  it("aren't named to another account", async () => {
    REFUSED.add("a.txt");
    await go(SOURCES);
    await choose("a.txt");
    answers.snapshot = async () => await Promise.resolve(snapshotFor("other"));
    await act(store.start);
    await go(SOURCES);
    expect(shown()).toBe("");
  });
});

// Last: a page whose access ended keeps nothing more.
describe("a device that was signed out", () => {
  it("has none of the text that wasn't saved, nor keeps more", async () => {
    await lose(WRITING);
    await settled(forgetUnsavedWiki);
    await go(WRITING);
    expect(field("text").value).toBe("About Suppliers.\n");
    await lose(WRITING);
    await go(WRITING);
    expect(field("text").value).toBe("About Suppliers.\n");
  });
});
