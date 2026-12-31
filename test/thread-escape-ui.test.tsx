// Esc in an open thread. It closes what is over the thread, or in it, and only a
// new press closes the thread, however long the first one is held: the browser
// repeats it once what it closed is gone. One that only gives up on a character
// being composed closes nothing. The conversation with its real store, and the
// server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ReactNode } from "react";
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
class Observer {
  disconnect = noop;
  observe = noop;
  unobserve = noop;
}
Object.assign(globalThis, {
  Element: window.Element,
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
// Not in the conversation with Cedar.
const DALIA: Agent = { ...CEDAR, handle: "dalia", id: "dalia", name: "Dalia" };
const ASKED: Message = {
  at: 1,
  author: { id: "ana", kind: "person" },
  conversationId: "seeds",
  id: "asked",
  text: "Which seeds came in?",
};
const ASKED_CEDAR: Message = {
  ...ASKED,
  conversationId: "cedar-dm",
  id: "asked-cedar",
};
const REPLY: Message = { ...ASKED, at: 2, id: "reply", threadId: ASKED.id };
const FAILED: Message = {
  ...REPLY,
  at: 3,
  author: { id: "cedar", kind: "agent" },
  id: "failed",
  run: {
    status: "failed",
    steps: [],
  },
  text: "",
};
const WORKING: Message = {
  ...FAILED,
  at: 4,
  id: "working",
  run: { ...FAILED.run!, status: "working" },
};
const METHODS: Method[] = [
  "deleteMessage",
  "editMessage",
  "markRead",
  "retryAgentReply",
  "sendMessage",
  "threadMessages",
];
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
const sent = vi.fn<(text: string) => void>();
const answers: Answers = {
  markRead: async () => {
    await Promise.resolve();
  },
  sendMessage: async ({ text }) => {
    sent(text);
    await Promise.resolve();
  },
  snapshot: async () =>
    await Promise.resolve(
      postgresSnapshot(
        {
          agents: [CEDAR, DALIA],
          boardReplies: [],
          conversations: [
            {
              id: "seeds",
              kind: "channel",
              members: ["cedar"],
              name: "seeds",
              threads: true,
            },
            {
              id: "cedar-dm",
              kind: "dm",
              members: ["cedar"],
              name: "cedar",
              owner: "ana",
              threads: true,
            },
          ],
          former: [],
          managesAgents: false,
          memories: [],
          messages: [ASKED, REPLY, FAILED, WORKING, ASKED_CEDAR],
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
      )
    ),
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
const { ConversationView } =
  await import("../src/renderer/src/components/Conversation");
const { ContextMenu } = await import("../src/renderer/src/components/Dialogs");
const { AgentCardLayer, closeAgentCard, openAgentCard } =
  await import("../src/renderer/src/components/AgentCard");
const { Lightbox } = await import("../src/renderer/src/components/Lightbox");
const { Modal } = await import("../src/renderer/src/components/Modal");
const { GroupTalk } =
  await import("../src/renderer/src/components/leve/team/Group");

function Page({ id = "seeds" }: { id?: string }): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <ConversationView id={id} />
      <button
        type="button"
        id="opens-menu"
        aria-label="Menu"
        onClick={() => {
          setIsOpen(true);
        }}
      />
      <ContextMenu
        menu={
          isOpen
            ? { items: [{ label: "Copy", onClick: noop }], x: 1, y: 1 }
            : null
        }
        onClose={() => {
          setIsOpen(false);
        }}
      />
      <Lightbox />
      <AgentCardLayer />
    </>
  );
}

// A menu that a window opens over, drawn again as it does, with another `onClose` each time.
const COPY = { items: [{ label: "Copy", onClick: noop }], x: 1, y: 1 };
function Covered(): ReactNode {
  const [menu, setMenu] = useState<typeof COPY | null>(COPY);
  const [isCovered, setIsCovered] = useState(false);
  return (
    <>
      <button
        type="button"
        id="opens-window"
        aria-label="Window"
        onClick={() => {
          setIsCovered(true);
        }}
      />
      <ContextMenu
        menu={menu}
        onClose={() => {
          setMenu(null);
        }}
      />
      {isCovered && (
        <Modal
          title="Shortcuts"
          onClose={() => {
            setIsCovered(false);
          }}
        >
          <p>Esc</p>
        </Modal>
      )}
    </>
  );
}

const stillOpen = (): string[] =>
  [".modal", ".lightbox", ".agent-card", ".menu"].filter(
    (one) => document.querySelector(one) !== null
  );

let root: Root;
const doing = async (act_: () => void): Promise<void> => {
  await act(async () => {
    act_();
    await settled();
  });
};
const find = (selector: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.side-panel--thread ${selector}`);
const button = (id: string, label: string): HTMLElement =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `.side-panel--thread [data-id="${id}"] button`
    ),
  ].find((el) => el.getAttribute("aria-label") === label)!;
const composer = (): HTMLTextAreaElement =>
  document.querySelector<HTMLTextAreaElement>(
    ".side-panel--thread .composer textarea"
  )!;
// Who is in the list of who to mention: someone it can pick, or only agents from
// outside.
const listed = (): "outsiders" | "someone" | undefined => {
  const list = document.querySelector(".mention-menu");
  if (list === null) {
    return undefined;
  }
  return list.querySelector(".mention-menu__item") === null
    ? "outsiders"
    : "someone";
};
// How the thread is.
const thread = (): "closed" | "open" | "whole page" => {
  if (find("*") === null) {
    return "closed";
  }
  return store.getState().panelWide ? "whole page" : "open";
};
const esc = async (repeat = false): Promise<void> => {
  await press("Escape", { repeat });
  await doing(noop);
};
const holdOn = async (): Promise<void> => {
  await esc(true);
  await esc(true);
  await esc(true);
};
// Esc on a character being composed. The page doesn't take it: the keyboard needs
// it, to undo the character.
const giveUp = async (): Promise<void> => {
  await expect(press("Escape", { isComposing: true })).resolves.toBeFalsy();
  await doing(noop);
};
const write = async (field: Element, text: string): Promise<void> => {
  await focus(field);
  await doing(() => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(field, text);
    Object.assign(field, {
      selectionEnd: text.length,
      selectionStart: text.length,
    });
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

beforeEach(async () => {
  sent.mockClear();
  setLang("en");
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    await store.start();
  });
  await doing(() => {
    root.render(<Page />);
  });
  await doing(() => {
    store.openThread(ASKED.id);
  });
});
afterEach(async () => {
  await focus(undefined);
  await doing(() => {
    store.closeLightbox();
    closeAgentCard();
    store.widenPanel(false);
    store.openPanel(null);
  });
  await act(async () => {
    root.unmount();
  });
});

const OVER: {
  // Someone writes in it, or under it.
  isWritten?: true;
  open: () => Promise<void>;
  shown: string;
  // It hears the key before the thread does, and is gone by then.
  takesKey?: true;
  what: string;
}[] = [
  {
    isWritten: true,
    open: async () => {
      await doing(() => {
        button(REPLY.id, L("ui.ownMessage.edit")).click();
      });
    },
    shown: ".msg__edit",
    what: "a message open to be changed",
  },
  {
    isWritten: true,
    open: async () => {
      // Not what another test left written there.
      await write(composer(), "");
      await write(composer(), "@");
    },
    shown: ".mention-menu",
    takesKey: true,
    what: "the list of who to mention",
  },
  {
    isWritten: true,
    open: async () => {
      await doing(() => {
        button(FAILED.id, L("ui.conversation.tryWithInstructions")).click();
      });
      await focus(find(".retry-note textarea")!);
    },
    shown: ".retry-note",
    takesKey: true,
    what: "instructions for another try",
  },
  {
    isWritten: true,
    open: async () => {
      await doing(() => {
        find(".steps__steer-pill")!.click();
      });
      await focus(find(".steps__steer textarea")!);
    },
    shown: ".steps__steer",
    takesKey: true,
    what: "instructions for an answer at work",
  },
  {
    // Over the message field, which keeps the keyboard.
    isWritten: true,
    open: async () => {
      await focus(composer());
      await doing(() => {
        document.querySelector<HTMLElement>("#opens-menu")!.click();
      });
    },
    shown: ".menu",
    takesKey: true,
    what: "a menu",
  },
  {
    open: async () => {
      await doing(() => {
        button(REPLY.id, L("ui.ownMessage.delete")).click();
      });
    },
    shown: ".modal",
    what: "a window",
  },
  {
    open: async () => {
      await doing(() => {
        store.openLightbox([{ title: "Seeds", url: "data:," }], 0);
      });
    },
    shown: ".lightbox",
    what: "a picture",
  },
];

describe("the Esc that closes something over a thread", () => {
  it.each(OVER)("leaves the thread open, held too: $what", async (over) => {
    await over.open();
    expect(document.querySelector(over.shown)).not.toBeNull();
    await esc();
    expect(document.querySelector(over.shown)).toBeNull();
    expect(thread()).toBe("open");
    await holdOn();
    expect(thread()).toBe("open");
    await esc();
    expect(thread()).toBe("closed");
  });

  it.each(OVER)("leaves it over the whole page: $what", async (over) => {
    await doing(() => {
      store.widenPanel(true);
    });
    await over.open();
    expect(document.querySelector(over.shown)).not.toBeNull();
    await esc();
    await holdOn();
    expect(document.querySelector(over.shown)).toBeNull();
    expect(thread()).toBe("whole page");
    await esc();
    expect(thread()).toBe("open");
  });

  it.each(OVER.filter((over) => over.takesKey))(
    "is taken by it: $what",
    async ({ open }) => {
      await open();
      await expect(press("Escape")).resolves.toBeTruthy();
    }
  );
});

const openMenu = async (): Promise<void> => {
  await doing(() => {
    document.querySelector<HTMLElement>("#opens-menu")!.click();
  });
};
const openCard = async (): Promise<void> => {
  await doing(() => {
    openAgentCard(CEDAR.id, composer());
  });
};
const openPicture = async (): Promise<void> => {
  await doing(() => {
    store.openLightbox([{ title: "Seeds", url: "data:," }], 0);
  });
};

describe("esc with a menu and something else open", () => {
  it.each([
    { opens: [openMenu, openPicture], over: ".lightbox", what: "a picture" },
    { opens: [openMenu, openCard], over: ".agent-card", what: "a card" },
    {
      opens: [openCard, openMenu],
      over: ".agent-card",
      what: "a card that was there before the menu",
    },
  ])("closes $what, and then the menu", async ({ opens, over }) => {
    const [first, second] = opens;
    await first!();
    await second!();
    expect(stillOpen()).toStrictEqual([over, ".menu"]);
    await esc();
    expect(stillOpen()).toStrictEqual([".menu"]);
    await esc();
    expect(stillOpen()).toStrictEqual([]);
    expect(thread()).toBe("open");
  });

  it("closes the menu first when it opened over a window", async () => {
    await doing(() => {
      root.render(
        <>
          <div className="modal" />
          <Covered />
        </>
      );
    });
    expect(stillOpen()).toStrictEqual([".modal", ".menu"]);
    await esc();
    expect(stillOpen()).toStrictEqual([".modal"]);
  });

  it("closes a window that opened over the menu, and then the menu", async () => {
    await doing(() => {
      root.render(<Covered />);
    });
    await doing(() => {
      document.querySelector<HTMLElement>("#opens-window")!.click();
    });
    expect(stillOpen()).toStrictEqual([".modal", ".menu"]);
    await esc();
    expect(stillOpen()).toStrictEqual([".menu"]);
    await esc();
    expect(stillOpen()).toStrictEqual([]);
  });
});

describe("esc with nothing over the thread", () => {
  it.each([
    { from: "the page", to: () => document.body },
    { from: "its message field", to: composer },
    { from: "a button in it", to: () => find(".side-panel__head button")! },
  ])("closes it at one press, from $from", async ({ to }) => {
    await focus(to());
    expect(active()).toBe(to());
    expect(thread()).toBe("open");
    await esc();
    expect(thread()).toBe("closed");
  });

  it("brings the conversation back from the whole page, and closes it only when pressed again", async () => {
    await doing(() => {
      store.widenPanel(true);
    });
    await esc();
    expect(thread()).toBe("open");
    await holdOn();
    expect(thread()).toBe("open");
    await esc();
    expect(thread()).toBe("closed");
  });
});

describe("a character being composed", () => {
  it("leaves the thread open as it is given up on, held too, from its message field", async () => {
    await doing(() => {
      store.widenPanel(true);
    });
    await focus(composer());
    await giveUp();
    await holdOn();
    expect(thread()).toBe("whole page");
    await esc();
    expect(thread()).toBe("open");
    await giveUp();
    await holdOn();
    expect(thread()).toBe("open");
    await esc();
    expect(thread()).toBe("closed");
  });

  it.each(OVER.filter((over) => over.isWritten))(
    "leaves the field and the thread as they are, given up on: $what",
    async ({ open, shown }) => {
      await doing(() => {
        store.widenPanel(true);
      });
      await open();
      await giveUp();
      expect(document.querySelector(shown)).not.toBeNull();
      expect(thread()).toBe("whole page");
      await esc();
      expect(document.querySelector(shown)).toBeNull();
      expect(thread()).toBe("whole page");
    }
  );

  it.each(OVER.filter((over) => over.isWritten))(
    "closes nothing given up on with Esc held down: $what",
    async ({ open, shown }) => {
      await open();
      await giveUp();
      await holdOn();
      expect(document.querySelector(shown)).not.toBeNull();
      expect(thread()).toBe("open");
      await esc();
      expect(document.querySelector(shown)).toBeNull();
      expect(thread()).toBe("open");
    }
  );

  it.each(OVER.filter((over) => over.what.startsWith("instructions")))(
    "is not sent halfway: $what",
    async ({ open, shown }) => {
      await open();
      await write(find(`${shown} textarea`)!, "Only the tomatoes");
      await press("Enter", { ctrlKey: true, isComposing: true });
      expect(document.querySelector(shown)).not.toBeNull();
      await press("Enter", { ctrlKey: true });
      expect(document.querySelector(shown)).toBeNull();
    }
  );
});

describe("a list of who to mention with only agents from outside", () => {
  beforeEach(async () => {
    await doing(() => {
      root.render(<Page id="cedar-dm" />);
      store.openThread(ASKED_CEDAR.id);
    });
    // Not what another test left written there.
    await write(composer(), "");
    await write(composer(), "@da");
  });

  it.each(["open", "whole page"] as const)(
    "closes with Esc, and nothing else does, held too: thread %s",
    async (how) => {
      await doing(() => {
        store.widenPanel(how === "whole page");
      });
      expect(listed()).toBe("outsiders");
      await expect(press("Escape")).resolves.toBeTruthy();
      expect(listed()).toBeUndefined();
      await holdOn();
      expect(thread()).toBe(how);
      expect(composer().value).toBe("@da");
    }
  );

  it("stays as a character is given up on, held too", async () => {
    await giveUp();
    await holdOn();
    expect(listed()).toBe("outsiders");
    expect(thread()).toBe("open");
  });

  it.each([
    { key: "ArrowDown" },
    { key: "ArrowUp" },
    { key: "Tab" },
    { key: "Tab", repeat: true },
    { key: "Enter", shiftKey: true },
    { key: "Enter", repeat: true, shiftKey: true },
  ])("leaves the other keys to the field: $key", async ({ key, ...held }) => {
    expect(listed()).toBe("outsiders");
    await expect(press(key, held)).resolves.toBeFalsy();
  });

  it("sends with Enter", async () => {
    expect(listed()).toBe("outsiders");
    await expect(press("Enter")).resolves.toBeTruthy();
    await doing(noop);
    expect(sent).toHaveBeenCalledExactlyOnceWith("@da");
  });
});

const replies = (): Element | null =>
  document.querySelector(".lvt-replies textarea");
describe("the replies at the side of a group in Leve", () => {
  it("stay as a character is given up on, held too, and close with another Esc", async () => {
    await doing(() => {
      root.render(<GroupTalk id="seeds" />);
    });
    await focus(replies()!);
    await giveUp();
    await holdOn();
    expect(replies()).not.toBeNull();
    await esc();
    expect(replies()).toBeNull();
  });
});
