// Enter held down on a message field. A conversation opens at the press of a
// button, with what was left written in it, and its field takes the focus: the
// browser repeats the same Enter there, where it sends. And the keys that compose
// a character there, which are the keyboard's. The app with its real store, and
// the server replaced at the RPC boundary.
import {
  setImmediate as settled,
  setTimeout as sleep,
} from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Agent, Message, Settings } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  tucano: { onNavigate: noop, viewing: noop },
});
Object.assign(window.HTMLElement.prototype, {
  animate: noop,
  getBoundingClientRect: () => ({ height: 0, left: 0, top: 0, width: 0 }),
  scrollIntoView: noop,
  scrollTo: noop,
});
// What a field opens with, which linkedom doesn't show in it.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: HTMLTextAreaElement) {
    return this.value;
  },
  set(this: HTMLTextAreaElement, text: string) {
    this.value = text;
  },
});
class Observer {
  disconnect = noop;
  observe = noop;
  unobserve = noop;
}
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: Observer,
  Node: window.Node,
  ResizeObserver: Observer,
  addEventListener: window.addEventListener.bind(window),
  cancelAnimationFrame: clearTimeout,
  document,
  getComputedStyle: () => ({
    getPropertyValue: () => "",
    transform: "none",
  }),
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  removeEventListener: window.removeEventListener.bind(window),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  sessionStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  window,
});
const { active, focus, press } = keyboardOf({ document, window });
focusShows(window);
vi.mock(import("open-bot-avatar/dom"), async (original) => ({
  ...(await original()),
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const CEDAR: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "cedar",
  id: "cedar",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Cedar",
  role: "",
  used: 0,
};
const CELERY: Agent = {
  ...CEDAR,
  handle: "celery",
  id: "celery",
  name: "Celery",
};
const ASKED: Message = {
  at: 1,
  author: { id: "ana", kind: "person" },
  conversationId: "seeds",
  id: "asked",
  text: "Which seeds came in?",
};
let viewMode: Settings["viewMode"];
// What went out, and whether the server takes it.
const sent = vi.fn<(text: string, threadId?: string) => void>();
let refuses: boolean;
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  openDm: () => "dm",
  sendMessage: ({ text, threadId }) => {
    sent(text, threadId);
    if (refuses) {
      throw new Error("Not now");
    }
  },
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [CEDAR, CELERY],
        boardReplies: [],
        conversations: [
          {
            id: "seeds",
            kind: "channel",
            members: ["cedar", "celery"],
            name: "seeds",
          },
          { id: "tools", kind: "channel", members: [], name: "tools" },
          {
            id: "dm",
            kind: "dm",
            members: ["cedar"],
            name: "cedar",
            owner: "ana",
          },
        ],
        former: [],
        managesAgents: true,
        memories: [],
        messages: [ASKED],
        pendingDms: [],
        people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
        you: "ana",
      },
      { installation: "Casa", methods: [], name: "Ana", prefs: {} }
    );
    // `looksSeen`: or the window of the looks opens by itself, 0.9 s after the page,
    // and takes the focus. On a busy machine, that is before the field is looked for.
    const settings = { ...snapshot.settings, looksSeen: true, viewMode };
    return { ...snapshot, settings };
  },
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await Promise.resolve(answer(params!));
  },
  connect: async () => {
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { App } = await import("../src/renderer/src/App");
const { composerDraft, setComposerDraft } =
  await import("../src/renderer/src/composer-drafts");

let root: Root;
const find = (selector: string, text = ""): Element | undefined =>
  [...document.querySelectorAll(selector)].find((el) =>
    el.textContent.includes(text)
  );
const open = async (
  mode: Settings["viewMode"],
  view: Parameters<typeof store.navigate>[0]
): Promise<void> => {
  viewMode = mode;
  await act(async () => {
    await store.start();
  });
  await act(async () => {
    store.navigate(view);
    root.render(<App />);
    await settled();
  });
};
// Until what the key set going is over: a message on its way holds the next one.
const hit = async (
  key: string,
  held?: Parameters<typeof press>[1]
): Promise<boolean> => {
  const isTaken = await press(key, held);
  await act(async () => {
    await settled();
  });
  return isTaken;
};
// Each time it repeats, whether the page took it: if not, the field writes a line.
const holdOn = async (
  key: string,
  held?: Parameters<typeof press>[1]
): Promise<boolean[]> => [
  await hit(key, { ...held, repeat: true }),
  await hit(key, { ...held, repeat: true }),
  await hit(key, { ...held, repeat: true }),
];
const TAKEN = [true, true, true];
// What a step needs on the page, as soon as it is there: a busy machine takes longer
// to bring it. Only for what has to arrive. What must not change is checked at once,
// or it could be put right before anyone looks.
const comes = async <T,>(
  look: () => T,
  until = performance.now() + 5000
): Promise<T> => {
  try {
    return look();
  } catch (error) {
    if (performance.now() > until) {
      throw error;
    }
  }
  await act(async () => {
    await sleep(20);
  });
  return await comes(look, until);
};
const shown = (el: Element | null | undefined, what: string): Element => {
  if (!el) {
    throw new Error(`The page does not have ${what}`);
  }
  return el;
};
// Where an element is, from the page down to it, for whoever reads a failure.
const pathTo = (el: Element | null): string =>
  el === null || el === document.body
    ? "body"
    : `${pathTo(el.parentElement)} > ${[el.localName, ...el.classList].join(".")}`;
const field = (): HTMLTextAreaElement => {
  const on = active();
  if (!on.matches("textarea")) {
    const text = on === document.body ? "" : ` "${on.textContent}"`;
    throw new Error(
      `The message field does not have the focus. What has it: ${pathTo(on)}${text}`
    );
  }
  return on;
};
const write = async (text: string): Promise<void> => {
  const into = field();
  await act(async () => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(into, text);
    Object.assign(into, {
      selectionEnd: text.length,
      selectionStart: text.length,
      setSelectionRange: noop,
    });
    into.dispatchEvent(new window.Event("input", { bubbles: true }));
    await settled();
  });
};

// In the list of @, who a new Enter would pick.
const marked = (): string | null | undefined =>
  document.querySelector(".mention-menu__item.is-active strong")?.textContent;

const DRAFT = "Not yet, ask me";
interface Way {
  button: () => Element | undefined;
  // Whose draft it is: the conversation's, or the thread's.
  draft: string;
  from: Parameters<typeof store.navigate>[0];
  mode: Settings["viewMode"];
  threadId?: string;
  what: string;
}
const WAYS: Way[] = [
  {
    button: () => find(".channel-row .nav-item", "seeds"),
    draft: "seeds",
    from: { id: "tools", kind: "conversation" },
    mode: "completo",
    what: "a conversation, from the sidebar",
  },
  {
    button: () => find(".msg__reply"),
    draft: "asked",
    from: { id: "seeds", kind: "conversation" },
    mode: "completo",
    threadId: "asked",
    what: "a thread, from its message",
  },
  {
    button: () => find(".lv-nav--agent", "Cedar"),
    draft: "dm",
    from: { kind: "home" },
    mode: "leve",
    what: "a conversation in Leve, from the sidebar",
  },
];
// Opened with Enter, which has the field by now.
const enter = async (way: Way): Promise<void> => {
  await open(way.mode, way.from);
  setComposerDraft(way.draft, DRAFT);
  await focus(
    await comes(() => shown(way.button(), `the button of ${way.what}`))
  );
  await hit("Enter");
  // The first time it has the focus, and no later.
  const { value } = await comes(field);
  expect(value).toBe(DRAFT);
};
const inSeeds = async (): Promise<void> => {
  await open("completo", { id: "seeds", kind: "conversation" });
  await focus(
    await comes(() => shown(document.querySelector("textarea"), "a field"))
  );
};

beforeEach(() => {
  setLang("en");
  sent.mockClear();
  refuses = false;
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    store.openPanel(null);
    await settled();
  });
  for (const key of ["asked", "dm", "seeds"]) {
    setComposerDraft(key, "");
  }
});

describe.each(WAYS)("the Enter that opened $what", (way) => {
  it("leaves its draft there, as it was, while it is held", async () => {
    await enter(way);
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(sent).not.toHaveBeenCalled();
    expect(field().value).toBe(DRAFT);
  });

  it("sends it once when it is pressed again, however long it is held", async () => {
    await enter(way);
    await holdOn("Enter");
    expect(sent).not.toHaveBeenCalled();
    await expect(hit("Enter")).resolves.toBeTruthy();
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(sent.mock.calls).toStrictEqual([[DRAFT, way.threadId]]);
    expect(composerDraft(way.draft)).toBe("");
  });
});

describe("Enter held down in the message field", () => {
  it("asks once for a message the server refuses", async () => {
    await inSeeds();
    await write(DRAFT);
    refuses = true;
    await hit("Enter");
    await holdOn("Enter");
    expect(sent).toHaveBeenCalledOnce();
    expect(field().value).toBe(DRAFT);
  });

  it("sends nothing after it picked someone in the list of @", async () => {
    await inSeeds();
    await write("@ce");
    await hit("Enter");
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(sent).not.toHaveBeenCalled();
    expect(field().value).toBe("@cedar ");
    await hit("Enter");
    expect(sent.mock.calls).toStrictEqual([["@cedar ", undefined]]);
  });

  it.each([
    { key: "Enter", shiftKey: false },
    { key: "Enter", shiftKey: true },
    { key: "Tab", shiftKey: false },
  ])(
    "picks no one in the list of @ held since before: $key, Shift $shiftKey",
    async ({ key, shiftKey }) => {
      await inSeeds();
      await write("@ce");
      await expect(holdOn(key, { shiftKey })).resolves.toStrictEqual(TAKEN);
      expect(field().value).toBe("@ce");
      await hit(key, { shiftKey });
      expect(field().value).toBe("@cedar ");
      expect(sent).not.toHaveBeenCalled();
    }
  );

  it("breaks the line with Shift for as long as it is held, and sends nothing once Shift is let go", async () => {
    await inSeeds();
    await write(DRAFT);
    const shiftKey = true;
    await expect(hit("Enter", { shiftKey })).resolves.toBeFalsy();
    await expect(holdOn("Enter", { shiftKey })).resolves.toStrictEqual([
      false,
      false,
      false,
    ]);
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends nothing after it ended a character", async () => {
    await inSeeds();
    await write(DRAFT);
    await expect(hit("Enter", { isComposing: true })).resolves.toBeFalsy();
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(sent).not.toHaveBeenCalled();
    await hit("Enter");
    expect(sent).toHaveBeenCalledOnce();
  });
});

describe("a key while a character is being composed, with the list of @ open", () => {
  it.each([
    { after: { marked: undefined, text: "@cedar " }, key: "Enter" },
    { after: { marked: undefined, text: "@cedar " }, key: "Tab" },
    { after: { marked: "Celery", text: "@ce" }, key: "ArrowDown" },
    { after: { marked: "Celery", text: "@ce" }, key: "ArrowUp" },
    { after: { marked: undefined, text: "@ce" }, key: "Escape" },
  ])(
    "is the keyboard's, and the list's when pressed again: $key",
    async ({ after, key }) => {
      await inSeeds();
      await write("@ce");
      const into = field();
      await expect(hit(key, { isComposing: true })).resolves.toBeFalsy();
      expect({ marked: marked(), text: into.value }).toStrictEqual({
        marked: "Cedar",
        text: "@ce",
      });
      await expect(hit(key)).resolves.toBeTruthy();
      expect({ marked: marked(), text: into.value }).toStrictEqual(after);
      expect(sent).not.toHaveBeenCalled();
    }
  );
});
