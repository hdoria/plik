// A message of mine open to be changed, from the keyboard. "Edit" turns into the
// field at the press of a key, and the field back into "Edit": the browser
// repeats the same Enter in what has the focus by then. The conversation with
// its real store, and the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Agent, Message } from "../src/shared/types";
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
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: Observer,
  cancelAnimationFrame: clearTimeout,
  document,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});
const { active, focus, press } = keyboardOf({ document, window });
// What the page gave the focus to, and how.
const given = vi.spyOn(window.HTMLElement.prototype, "focus");
// The click on the button of a form sends it.
document.addEventListener("click", (event) => {
  const { target } = event;
  if (target instanceof HTMLElement && target.matches("[type=submit]")) {
    target
      .closest("form")!
      .dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
  }
});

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
const ASKED: Message = {
  at: 1,
  author: { id: "ana", kind: "person" },
  conversationId: "seeds",
  id: "asked",
  text: "Which seeds came in?",
};
const NEW_WORDS = "Which seeds came in today?";
const METHODS: Method[] = [
  "deleteMessage",
  "editMessage",
  "markRead",
  "threadMessages",
];
let light: boolean;
let messages: Message[];
const edit = vi.fn<(asked: Params<"editMessage">) => Promise<void>>();
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
const answers: Answers = {
  editMessage: async (asked) => {
    await edit(asked);
  },
  markRead: async () => {
    await Promise.resolve();
  },
  snapshot: async () => {
    const snapshot = postgresSnapshot(
      {
        agents: [CEDAR],
        boardReplies: [],
        conversations: [
          { id: "seeds", kind: "channel", members: ["cedar"], name: "seeds" },
        ],
        former: [],
        managesAgents: false,
        memories: [],
        messages,
        pendingDms: [],
        people: [{ about: "", id: "ana", name: "Ana", role: "member" }],
        you: "ana",
      },
      {
        installation: "Casa",
        methods: METHODS,
        name: "Ana",
        prefs: { language: "en" },
      }
    );
    return await Promise.resolve({
      ...snapshot,
      settings: {
        ...snapshot.settings,
        ...(light ? { viewMode: "leve" as const } : {}),
      },
    });
  },
  threadMessages: async () => await Promise.resolve([]),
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
    return await answer(params!);
  },
  connect: async () => {
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { forgetEdit } = await import("../src/renderer/src/own-messages");
const { ConversationView } =
  await import("../src/renderer/src/components/Conversation");

let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await settled();
  });
};
const drawn = async (): Promise<void> => {
  await act(async () => {
    root.render(<ConversationView id="seeds" />);
    await settled();
  });
};
const open = async (
  shown: Message[] = [ASKED],
  isLight = false
): Promise<void> => {
  messages = shown;
  light = isLight;
  await act(async () => {
    await store.start();
  });
  await drawn();
};
const button = (label: string, id = ASKED.id): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[data-id="${id}"] button`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label
  );
const editButton = (id?: string): HTMLElement | undefined =>
  button(L("ui.ownMessage.edit"), id);
const cancel = (): HTMLElement | undefined =>
  button(L("ui.conversation.cancel"));
const save = (): HTMLElement | undefined => button(L("ui.ownMessage.save"));
const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(".msg__edit textarea");
type Held = Parameters<typeof press>[1];
// Until what the key set going is over.
const hit = async (key: string, held?: Held): Promise<boolean> => {
  const isTaken = await press(key, held);
  await settle();
  return isTaken;
};
// Each time it repeats, whether the page took it: if not, a field writes a line,
// and a button is pressed.
const holdOn = async (key: string, held?: Held): Promise<boolean[]> => [
  await hit(key, { ...held, repeat: true }),
  await hit(key, { ...held, repeat: true }),
  await hit(key, { ...held, repeat: true }),
];
const TAKEN = [true, true, true];
const LEFT = [false, false, false];
const write = async (text: string): Promise<void> => {
  await act(async () => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(field(), text);
    field()!.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
// "Edit", pressed from the keyboard, and other words written since.
const enter = async (words?: string): Promise<void> => {
  await focus(editButton());
  await hit("Enter");
  expect(active()).toBe(field());
  if (words !== undefined) {
    await write(words);
  }
};
// The server is still to answer: what to call as it does.
const onItsWay = (): { refuse: () => void; take: () => void } => {
  let refuse = noop;
  let take = noop;
  edit.mockReturnValueOnce(
    // oxlint-disable-next-line promise/avoid-new -- answered when the test says so
    new Promise((resolve, reject) => {
      take = resolve;
      refuse = () => {
        reject(new Error("Not now"));
      };
    })
  );
  return { refuse, take };
};

beforeEach(() => {
  setLang("en");
  edit.mockReset().mockResolvedValue(undefined);
  forgetEdit(ASKED.id);
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    store.openPanel(null);
    await settled();
  });
});

describe.each([false, true])(
  "the Enter that opened my message (light view: %s)",
  (isLight) => {
    it("leaves its field open, as it was, while it is held", async () => {
      await open([ASKED], isLight);
      await enter();
      await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
      expect(active()).toBe(field());
      expect(field()!.value).toBe(ASKED.text);
      expect(edit).not.toHaveBeenCalled();
    });

    it("saves once when it is pressed again, and doesn't open the field again while it is held", async () => {
      await open([ASKED], isLight);
      await enter(NEW_WORDS);
      await holdOn("Enter");
      expect(edit).not.toHaveBeenCalled();
      await hit("Enter");
      expect(field()).toBeNull();
      expect(active()).toBe(editButton());
      await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
      expect(field()).toBeNull();
      expect(active()).toBe(editButton());
      expect(edit.mock.calls).toStrictEqual([
        [{ messageId: ASKED.id, text: NEW_WORDS }],
      ]);
      await hit("Enter");
      expect(active()).toBe(field());
    });
  }
);

describe("Enter held down in the field", () => {
  it("breaks the line with Shift, from a press of its own, and saves nothing once Shift is let go", async () => {
    await open();
    const shiftKey = true;
    await focus(editButton());
    await hit("Enter", { shiftKey });
    // The one that opened it writes nothing.
    await expect(holdOn("Enter", { shiftKey })).resolves.toStrictEqual(TAKEN);
    await expect(hit("Enter", { shiftKey })).resolves.toBeFalsy();
    await expect(holdOn("Enter", { shiftKey })).resolves.toStrictEqual(LEFT);
    await write(NEW_WORDS);
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(edit).not.toHaveBeenCalled();
    expect(field()!.value).toBe(NEW_WORDS);
  });

  it("saves nothing after it ended a character", async () => {
    await open();
    await enter(NEW_WORDS);
    await expect(hit("Enter", { isComposing: true })).resolves.toBeFalsy();
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(edit).not.toHaveBeenCalled();
    await hit("Enter");
    expect(edit).toHaveBeenCalledOnce();
  });

  it("asks once for a change the server refuses, and once more when it is pressed again", async () => {
    await open();
    edit.mockRejectedValueOnce(new Error("Not now"));
    await enter(NEW_WORDS);
    await hit("Enter");
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(edit).toHaveBeenCalledOnce();
    expect(active()).toBe(field());
    expect(field()!.value).toBe(NEW_WORDS);
    await hit("Enter");
    expect(edit).toHaveBeenCalledTimes(2);
    expect(active()).toBe(editButton());
  });
});

describe("the focus, as the field closes", () => {
  const WAYS: { leave: () => Promise<void>; what: string; words?: string }[] = [
    {
      leave: async () => {
        await hit("Enter");
      },
      what: "with Enter, nothing changed",
    },
    {
      leave: async () => {
        await hit("Enter");
      },
      what: "with Enter, once it is saved",
      words: NEW_WORDS,
    },
    {
      leave: async () => {
        await hit("Escape");
      },
      what: "with Esc",
      words: NEW_WORDS,
    },
    {
      leave: async () => {
        await focus(cancel());
        await hit("Enter");
        await holdOn("Enter");
      },
      what: "with Enter on Cancel, held down",
      words: NEW_WORDS,
    },
    {
      leave: async () => {
        await focus(save());
        await hit("Enter");
        await holdOn("Enter");
      },
      what: "with Enter on Save, held down",
      words: NEW_WORDS,
    },
  ];

  it.each(WAYS)(
    "goes back to Edit, and moves no page: $what",
    async ({ leave, words }) => {
      await open();
      await enter(words);
      await leave();
      expect(field()).toBeNull();
      expect(active()).toBe(editButton());
      expect(given.mock.contexts.at(-1)).toBe(editButton());
      expect(given.mock.lastCall).toStrictEqual([{ preventScroll: true }]);
    }
  );

  it("goes back to Edit once the change from Save is made, which is off meanwhile", async () => {
    await open();
    const { take } = onItsWay();
    await enter(NEW_WORDS);
    await focus(save());
    await hit("Enter");
    expect(active()).toBe(document.body);
    take();
    await settle();
    expect(active()).toBe(editButton());
  });

  it("stays with whoever went elsewhere while it was saved", async () => {
    await open([ASKED, { ...ASKED, at: 2, id: "next" }]);
    const { take } = onItsWay();
    await enter(NEW_WORDS);
    await hit("Enter");
    const elsewhere = editButton("next");
    await focus(elsewhere);
    take();
    await settle();
    expect(field()).toBeNull();
    expect(active()).toBe(elsewhere);
  });

  it("stays lost for whoever went elsewhere, and lost it there, while it was saved", async () => {
    await open([ASKED, { ...ASKED, at: 2, id: "next" }]);
    const { take } = onItsWay();
    await enter(NEW_WORDS);
    await hit("Enter");
    await focus(editButton("next"));
    await focus(undefined);
    take();
    await settle();
    expect(field()).toBeNull();
    expect(active()).toBe(document.body);
  });

  it("goes to no one when the field came back with its row and nobody was in it", async () => {
    await open();
    await enter(NEW_WORDS);
    await act(async () => {
      root.render(<p />);
    });
    await drawn();
    expect(field()!.value).toBe(NEW_WORDS);
    expect(active()).not.toBe(field());
    await focus(undefined);
    await act(async () => {
      cancel()!.click();
    });
    expect(field()).toBeNull();
    expect(active()).toBe(document.body);
  });

  it("goes back to Edit in a thread, which stays open", async () => {
    const reply = { ...ASKED, at: 3, id: "reply", threadId: ASKED.id };
    await open([ASKED, reply]);
    await act(async () => {
      store.openThread(ASKED.id);
      await settled();
    });
    await focus(editButton("reply"));
    await hit("Enter");
    expect(active()).toBe(field());
    await hit("Escape");
    expect(active()).toBe(editButton("reply"));
    expect(document.querySelector(".side-panel--thread")).not.toBeNull();
  });
});

describe("save, refused", () => {
  it("has the focus again, and asks once more when it is pressed again", async () => {
    await open();
    const { refuse } = onItsWay();
    await enter(NEW_WORDS);
    await focus(save());
    await hit("Enter");
    refuse();
    await settle();
    expect(active()).toBe(save());
    await expect(holdOn("Enter")).resolves.toStrictEqual(TAKEN);
    expect(edit).toHaveBeenCalledOnce();
    expect(field()!.value).toBe(NEW_WORDS);
    await hit("Enter");
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it("leaves whoever went elsewhere meanwhile", async () => {
    await open();
    const { refuse } = onItsWay();
    await enter(NEW_WORDS);
    await focus(save());
    await hit("Enter");
    await focus(cancel());
    refuse();
    await settle();
    expect(active()).toBe(cancel());
  });
});
