// Enter held down as a question of a mini app closes. The page of the app is a
// document of its own: its keys never reach the window, so nothing there refuses
// an Enter that repeats. Back in the page too soon, it presses the button that
// asked, and the same question opens again. What a real iframe does with the key
// isn't proved here: linkedom has no focus and no pages in a page.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLang } from "../src/shared/lang";
import type { MiniApp } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";

const { document, window } = parseHTML(
  '<!doctype html><html><body><input id="field"><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});

// linkedom keeps no focus: what has it here, as in a browser.
let focused: Element | undefined;
const focusOn = (el: Element): void => {
  if (el.matches("button, iframe, input") && !el.hasAttribute("disabled")) {
    focused = el;
  }
};
Object.assign(window.HTMLElement.prototype, {
  focus(this: HTMLElement) {
    focusOn(this);
  },
});
const active = (): Element =>
  focused?.isConnected === true && !focused.hasAttribute("disabled")
    ? focused
    : document.body;
Object.defineProperty(document, "activeElement", { get: active });
focusShows(window);

const openExternal = vi.fn<(url: string) => void>();
const sent = vi.fn<() => void>();
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  // The core asks for the yes first, and sends only with it.
  miniAppCall: async (_app, _name, _args, isConfirmed) => {
    if (isConfirmed === true) {
      sent();
      return await Promise.resolve({ ok: true, result: "sent" });
    }
    return await Promise.resolve({ confirm: true, error: "", ok: false });
  },
  openExternal,
}));

const { createRoot } = await import("react-dom/client");
const { CONFIRM_SETTLE, MiniAppFrame } =
  await import("../src/renderer/src/components/MiniApp");
const SETTLE = CONFIRM_SETTLE.ms;

const app: MiniApp = {
  agentId: "fin",
  conversationId: "dm",
  createdAt: 1,
  id: "ap1",
  messageId: "m1",
  title: "Cobranças",
  tools: [
    {
      connectorId: "asaas",
      name: "asaas__send_reminder",
      tool: "send_reminder",
      write: true,
    },
  ],
  updatedAt: 1,
  version: 1,
  versionId: "11111111-1111-1111-1111-111111111111",
};
const CALL = { args: {}, kind: "call", name: "asaas__send_reminder" };
const LINK = { kind: "open", url: "https://a.example/" };

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    // What the page asks goes to the core and comes back before it is shown.
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const frame = (): HTMLIFrameElement => document.querySelector("iframe")!;
const questions = (): (string | null)[] =>
  [...document.querySelectorAll('[role="dialog"]')].map((one) =>
    one.getAttribute("aria-label")
  );
const button = (label: string): Element =>
  [...document.querySelectorAll("button")].find(
    (one) => one.textContent.trim() === label || one.title === label
  )!;

// The page of the app: a button that has its focus and asks for `asks`, and
// what it does with each answer.
let asks: object[] = [];
let onAnswer: (() => void) | undefined;
let id = 0;
const page = {
  postMessage: (): void => {
    onAnswer?.();
  },
};
const say = (what: object): void => {
  id += 1;
  window.dispatchEvent(
    Object.assign(new window.Event("message"), {
      data: { ...what, id, tucano: 1 },
      source: page,
    })
  );
};
const pressInPage = async (): Promise<void> => {
  await doing(() => {
    for (const what of asks) {
      say(what);
    }
  });
};

// A key goes to the page that has the focus, and the window hears only its own.
const key = async (
  type: "keydown" | "keyup",
  name: string,
  isHeld = false
): Promise<boolean> => {
  const event = Object.assign(
    new window.Event(type, { bubbles: true, cancelable: true }),
    { key: name, repeat: isHeld }
  );
  await doing(() => {
    window.dispatchEvent(event);
  });
  return !event.defaultPrevented;
};
const click = async (label: string): Promise<void> => {
  const pressed = button(label);
  await doing(() => {
    pressed.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const enter = async (isHeld = false): Promise<void> => {
  if (active() === frame()) {
    await pressInPage();
    return;
  }
  const isAllowed = await key("keydown", "Enter", isHeld);
  const here = active();
  if (isAllowed && here.matches("button")) {
    await doing(() => {
      here.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  }
};
// Not a number that opens and closes a question and looks as if nothing was.
const holdOn = async (): Promise<void> => {
  await enter(true);
  await enter(true);
  await enter(true);
};
const letGo = async (): Promise<void> => {
  if (active() !== frame()) {
    await key("keyup", "Enter");
  }
};
const answerWithEnter = async (label: string): Promise<void> => {
  focusOn(button(label));
  await enter();
};

beforeEach(async () => {
  setLang("pt");
  focused = undefined;
  onAnswer = undefined;
  root = createRoot(document.querySelector("#root")!);
  await doing(() => {
    root.render(<MiniAppFrame app={app} />);
  });
  Object.defineProperty(frame(), "contentWindow", { value: page });
  focusOn(frame());
});
afterEach(async () => {
  await key("keyup", "Enter");
  await doing(() => {
    root.unmount();
  });
  CONFIRM_SETTLE.ms = SETTLE;
  vi.clearAllMocks();
});

const WANTS_TO_SEND = "“Cobranças” quer enviar isto";
const WANTS_TO_OPEN = "“Cobranças” quer abrir um link";

describe.each([
  { ask: CALL, done: sent, title: WANTS_TO_SEND, yes: "Confirmar" },
  { ask: LINK, done: openExternal, title: WANTS_TO_OPEN, yes: "Abrir" },
])("the question $title", ({ ask, done, title, yes }) => {
  beforeEach(async () => {
    asks = [ask];
    await enter();
    await letGo();
  });

  it.each(["Cancelar", "Fechar"])(
    "refused with Enter in %s, isn't asked again while it is held down",
    async (no) => {
      expect(questions()).toStrictEqual([title]);
      await answerWithEnter(no);
      expect(questions()).toHaveLength(0);
      await holdOn();
      expect(questions()).toHaveLength(0);
      expect(done).not.toHaveBeenCalled();
      await letGo();
      expect(active()).toBe(frame());
      // The page is as it was: a new press asks again.
      await enter();
      expect(questions()).toStrictEqual([title]);
    }
  );

  it("answered yes with Enter, isn't asked again while it is held down", async () => {
    await answerWithEnter("Cancelar");
    await letGo();
    // Without the wait before the yes, which has its own test.
    CONFIRM_SETTLE.ms = 0;
    await enter();
    expect(active()).toBe(button(yes));
    await letGo();
    await enter();
    await holdOn();
    expect(questions()).toHaveLength(0);
    expect(done).toHaveBeenCalledOnce();
    await letGo();
    expect(active()).toBe(frame());
  });

  it("leaves the focus where the person took it before letting Enter go", async () => {
    await answerWithEnter("Cancelar");
    const field = document.querySelector("#field")!;
    focusOn(field);
    await letGo();
    expect(active()).toBe(field);
  });

  it("gives the focus back when Enter was let go in another program", async () => {
    await answerWithEnter("Cancelar");
    expect(active()).toBe(document.body);
    await doing(() => {
      window.dispatchEvent(new window.Event("focus"));
    });
    expect(active()).toBe(frame());
  });

  it("gives the focus back at once with the mouse and with Esc", async () => {
    await click("Cancelar");
    expect(active()).toBe(frame());
    await enter();
    expect(questions()).toStrictEqual([title]);
    await key("keydown", "Escape");
    expect(questions()).toHaveLength(0);
    expect(active()).toBe(frame());
  });

  it("gives the focus back after another one that opens before Enter is let go", async () => {
    // The page hears the no and asks for something else at once.
    onAnswer = () => {
      onAnswer = undefined;
      say(LINK);
    };
    await answerWithEnter("Cancelar");
    expect(questions()).toStrictEqual([WANTS_TO_OPEN]);
    await holdOn();
    expect(openExternal).not.toHaveBeenCalled();
    await letGo();
    expect(questions()).toStrictEqual([WANTS_TO_OPEN]);
    expect(active()).not.toBe(frame());
    await answerWithEnter("Cancelar");
    await letGo();
    expect(active()).toBe(frame());
  });
});

describe("two questions asked at once", () => {
  it("give the focus back after the second, once Enter is let go", async () => {
    asks = [CALL, LINK];
    await enter();
    expect(questions()).toStrictEqual([WANTS_TO_SEND]);
    await letGo();
    await answerWithEnter("Cancelar");
    expect(questions()).toStrictEqual([WANTS_TO_OPEN]);
    await holdOn();
    expect(questions()).toStrictEqual([WANTS_TO_OPEN]);
    await letGo();
    await answerWithEnter("Cancelar");
    await holdOn();
    expect(questions()).toHaveLength(0);
    await letGo();
    expect(active()).toBe(frame());
  });
});
