// A message of mine changed again before the server answered for the first
// change. Nothing keeps two requests in the order they left, so the page sends
// one at a time, and the message ends with the last words saved. The app with
// its real store, and the server replaced at the RPC boundary: what is on its
// way to it arrives when the test says so.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OPENING_ROOM } from "../src/server/opening-room";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Message } from "../src/shared/types";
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
// What the browser keeps for this tab, through a reload.
const tab = new Map<string, string>();
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: Observer,
  Node: window.Node,
  ResizeObserver: Observer,
  addEventListener: window.addEventListener.bind(window),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
    clearTimeout(id);
  },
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
  sessionStorage: {
    getItem: (key: string) => tab.get(key) ?? null,
    removeItem: (key: string) => tab.delete(key),
    setItem: (key: string, value: string) => tab.set(key, value),
  },
  window,
});
const { active, focus, press } = keyboardOf({ document, window });
vi.mock(import("open-bot-avatar/dom"), async (original) => ({
  ...(await original()),
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const OLD = "Which seeds came in?";
const FIRST = "Which seeds came in today?";
const SECOND = "Which seeds came in this week?";
const THIRD = "Which seeds came in this month?";
const mine = (id: string, at: number): Message => ({
  at,
  author: { id: "ana", kind: "person" },
  conversationId: "seeds",
  id,
  text: OLD,
});

// The server's side: the messages as they are there, and what is on its way.
let messages: Message[] = [];
let you = "ana";
let emit: (e: CoreEvent) => void = noop;
const told = (message: Message): void => {
  messages = messages.map((m) => (m.id === message.id ? message : m));
  emit({ message, type: "message_changed" });
};
interface Asked {
  answer: () => void;
  // It gets there: done, and said to every page, before its answer. Or refused, when it can't be done any more.
  arrive: () => void;
  // Done, but its answer is lost on the way back.
  arriveUnheard: () => void;
  // The page hears that the network lost it, on the way there or back.
  lose: () => void;
  refuse: () => void;
}
let onItsWay: Asked[] = [];
let edits: { messageId: string; text: string }[] = [];
const ask = async (
  messageId: string,
  change: (message: Message) => Message
): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- answered when the test says so
  await new Promise<void>((resolve, reject) => {
    const arriveUnheard = (): void => {
      const message = messages.find((m) => m.id === messageId)!;
      if (message.deletedAt !== undefined) {
        reject(new Error("It was deleted"));
        return;
      }
      told(change(message));
    };
    onItsWay.push({
      answer: resolve,
      arrive: () => {
        arriveUnheard();
        resolve();
      },
      arriveUnheard,
      lose: () => {
        reject(new page.NoAnswer("No confirmation"));
      },
      refuse: () => {
        reject(new Error("Not now"));
      },
    });
  });
};
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
const answers: Answers = {
  deleteMessage: async ({ messageId }) => {
    await ask(messageId, (m) => ({ ...m, deletedAt: 9, text: "" }));
  },
  editMessage: async ({ messageId, text }) => {
    edits.push({ messageId, text });
    await ask(messageId, (m) => ({ ...m, editedAt: 5, text }));
  },
  markRead: async () => {
    await Promise.resolve();
  },
  snapshot: async () =>
    await Promise.resolve(
      postgresSnapshot(
        {
          agents: [],
          boardReplies: [],
          conversations: [
            { id: "seeds", kind: "channel", members: [], name: "seeds" },
          ],
          former: [],
          managesAgents: false,
          memories: [],
          messages,
          pendingDms: [],
          people: [
            { about: "", id: "ana", name: "Ana", role: "member" },
            { about: "", id: "bia", name: "Bia", role: "member" },
          ],
          you,
        },
        {
          installation: "Casa",
          methods: ["deleteMessage", "editMessage", "markRead"],
          name: "Ana",
          prefs: { language: "en" },
        }
      )
    ),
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
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));

setLang("en");
const { createRoot } = await import("react-dom/client");
// The page's own code, which a reload starts again from nothing.
const load = async () => {
  vi.resetModules();
  const store = await import("../src/renderer/src/store");
  const { App } = await import("../src/renderer/src/App");
  const { closeWithAccess } = await import("../src/renderer/src/signed-out");
  const { NoAnswer } = await import("../src/renderer/src/rpc-errors");
  return { App, NoAnswer, closeWithAccess, store };
};

let page: Awaited<ReturnType<typeof load>>;
let root: Root;
const settle = async (what: () => void = noop): Promise<void> => {
  await act(async () => {
    what();
    await settled();
  });
};
const open = async (): Promise<void> => {
  page = await load();
  root = createRoot(document.querySelector("#root")!);
  page.closeWithAccess(root);
  const { App, store } = page;
  await act(async () => {
    await store.start();
  });
  await settle(() => {
    store.navigate({ id: "seeds", kind: "conversation" });
    root.render(<App />);
  });
};
const close = async (): Promise<void> => {
  await focus(undefined);
  await settle(() => {
    root.unmount();
  });
};
const reload = async (): Promise<void> => {
  await close();
  onItsWay = [];
  await open();
};

const row = (id = "asked"): Element =>
  document.querySelector(`[data-id="${id}"]`)!;
const button = (label: string, within: Element): HTMLElement =>
  [...within.querySelectorAll<HTMLElement>("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label
  )!;
const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(".msg__edit textarea");
const isWaiting = (): boolean =>
  button(L("ui.ownMessage.save"), row()).hasAttribute("disabled");
const toasts = (): string[] =>
  page.store.getState().toasts.map(({ text }) => text);
const hit = async (key: string): Promise<void> => {
  await press(key);
  await settle();
};
const edit = async (id?: string): Promise<void> => {
  await focus(button(L("ui.ownMessage.edit"), row(id)));
  await hit("Enter");
  expect(active()).toBe(field());
};
const save = async (text: string, id?: string): Promise<void> => {
  await edit(id);
  await settle(() => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!.call(field(), text);
    field()!.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await hit("Enter");
};
// Saved, and the field left before the server answers.
const saveAndLeave = async (text: string, id?: string): Promise<void> => {
  await save(text, id);
  await hit("Escape");
  expect(field()).toBeNull();
};
const remove = async (): Promise<void> => {
  await settle(() => {
    button(L("ui.ownMessage.delete"), row()).click();
  });
  await settle(() => {
    button(L("ui.ownMessage.deleteConfirm"), document.body).click();
  });
};
// The last to leave arrives first, whatever is on its way together, until nothing is.
const arriveLastFirst = async (): Promise<void> => {
  const last = onItsWay.pop();
  if (last !== undefined) {
    await settle(last.arrive);
    await arriveLastFirst();
  }
};
const pass = async (ms: number): Promise<void> => {
  await settle(() => {
    vi.advanceTimersByTime(ms);
  });
};
const sent = (): string[] => edits.map(({ text }) => text);
const kept = (): string | undefined => tab.get("tucano-unsaved-edits");
const FAILED = L("ui.store.iCouldntEditTheMessage");

beforeEach(async () => {
  setLang("en");
  tab.clear();
  edits = [];
  onItsWay = [];
  messages = [mine("asked", 1), mine("other", 2)];
  you = "ana";
  await open();
});
afterEach(async () => {
  vi.useRealTimers();
  await close();
});

describe("a message changed again before the server answers", () => {
  it("ends with the last words saved, however late the first ones arrive", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await arriveLastFirst();
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    expect(messages[0]!.text).toBe(SECOND);
    expect(row().textContent).toContain(SECOND);
    expect(toasts()).toStrictEqual([]);
  });

  it("goes back to the words it had, too", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(OLD);
    await arriveLastFirst();
    expect(sent()).toStrictEqual([FIRST, OLD]);
    expect(messages[0]!.text).toBe(OLD);
  });

  it("opens with the last words saved, and its field waits for their answer", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await edit();
    expect(field()!.value).toBe(SECOND);
    // The same words again are not one more change.
    await hit("Enter");
    expect(field()).toBeNull();
    await save(THIRD);
    expect(isWaiting()).toBeTruthy();
    await settle(onItsWay[0]!.arrive);
    expect(field()!.value).toBe(THIRD);
    expect(isWaiting()).toBeTruthy();
    await settle(onItsWay[1]!.arrive);
    expect(field()).toBeNull();
  });

  it("sends only the last of those that waited", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await saveAndLeave(THIRD);
    expect(sent()).toStrictEqual([FIRST]);
    await settle(onItsWay[0]!.arrive);
    expect(sent()).toStrictEqual([FIRST, THIRD]);
    await settle(onItsWay[1]!.refuse);
    expect(toasts()).toStrictEqual([`${FAILED} Not now`]);
    await edit();
    expect(field()!.value).toBe(THIRD);
  });

  it("goes on when the first change is refused, which nobody has to act on any more", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await settle(onItsWay[0]!.refuse);
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    await settle(onItsWay[1]!.arrive);
    expect(row().textContent).toContain(SECOND);
    expect(toasts()).toStrictEqual([]);
  });

  it("holds no other message", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND, "other");
    expect(edits).toStrictEqual([
      { messageId: "asked", text: FIRST },
      { messageId: "other", text: SECOND },
    ]);
  });
});

describe("an answer that never comes", () => {
  // The page gives a request up after this long (src/server/index.ts), and the
  // server may hold one that arrived for as long as its room says.
  const MAY_ARRIVE = 120_000 + OPENING_ROOM.lineWaitMs;

  it("holds the next change while the first may still be made, and no longer", async () => {
    vi.useFakeTimers({ toFake: ["Date", "clearTimeout", "setTimeout"] });
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await pass(MAY_ARRIVE);
    expect(sent()).toStrictEqual([FIRST]);
    await settle(onItsWay[0]!.arriveUnheard);
    await pass(10_000);
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    await settle(onItsWay[1]!.arrive);
    expect(messages[0]!.text).toBe(SECOND);
    expect(toasts()).toStrictEqual([]);
    // It comes after all, for words that are not the last any more.
    await settle(onItsWay[0]!.refuse);
    expect(toasts()).toStrictEqual([]);
    expect(row().textContent).toContain(SECOND);
  });

  it("holds it too when the network lost the first, which may still be made", async () => {
    vi.useFakeTimers({ toFake: ["Date", "clearTimeout", "setTimeout"] });
    await saveAndLeave(FIRST);
    await pass(60_000);
    await saveAndLeave(SECOND);
    await settle(onItsWay[0]!.lose);
    await pass(MAY_ARRIVE - 60_000);
    expect(sent()).toStrictEqual([FIRST]);
    expect(kept()).toContain(SECOND);
    await settle(onItsWay[0]!.arriveUnheard);
    await pass(10_000);
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    await settle(onItsWay[1]!.arrive);
    expect(messages[0]!.text).toBe(SECOND);
    expect(toasts()).toStrictEqual([]);
  });

  it("is told at once when the network lost the only change", async () => {
    await save(FIRST);
    await settle(onItsWay[0]!.lose);
    expect(isWaiting()).toBeFalsy();
    expect(field()!.value).toBe(FIRST);
    expect(toasts()).toStrictEqual([`${FAILED} No confirmation`]);
  });

  it("gives the field back, and says so, with no other change waiting", async () => {
    vi.useFakeTimers({ toFake: ["Date", "clearTimeout", "setTimeout"] });
    await save(FIRST);
    await pass(MAY_ARRIVE);
    expect(isWaiting()).toBeTruthy();
    expect(toasts()).toStrictEqual([]);
    await pass(10_000);
    expect(isWaiting()).toBeFalsy();
    expect(field()!.value).toBe(FIRST);
    expect(toasts()).toStrictEqual([`${FAILED} ${L("ui.rpc.noConfirmation")}`]);
  });

  it("holds a change no longer when it is the deletion's", async () => {
    vi.useFakeTimers({ toFake: ["Date", "clearTimeout", "setTimeout"] });
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await remove();
    await settle(onItsWay[0]!.arrive);
    await pass(MAY_ARRIVE);
    expect(sent()).toStrictEqual([FIRST]);
    await pass(10_000);
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    expect(toasts()).toStrictEqual([
      `${L("ui.store.iCouldntDeleteTheMessage")} ${L("ui.rpc.noConfirmation")}`,
    ]);
  });
});

describe("deleted with a change waiting", () => {
  it.each([
    { first: 0, second: 1, what: "the change on its way arrives first" },
    { first: 1, second: 0, what: "the deletion arrives first" },
  ])(
    "has no more changes, and nothing to say of them: $what",
    async ({ first, second }) => {
      await saveAndLeave(FIRST);
      await saveAndLeave(SECOND);
      await remove();
      const [...asked] = onItsWay;
      await settle(asked[first]!.arrive);
      expect(sent()).toStrictEqual([FIRST]);
      await settle(asked[second]!.arrive);
      expect(sent()).toStrictEqual([FIRST]);
      expect(kept()).toBeUndefined();
      expect(row().textContent).toContain(L("ui.ownMessage.deleted"));
      expect(toasts()).toStrictEqual([]);
    }
  );

  it.each([
    { first: 0, second: 1, what: "the change on its way is answered first" },
    { first: 1, second: 0, what: "the deletion is refused first" },
  ])(
    "goes on with them when it could not be deleted: $what",
    async ({ first, second }) => {
      await saveAndLeave(FIRST);
      await saveAndLeave(SECOND);
      await remove();
      const { arrive } = onItsWay[0]!;
      const { refuse } = onItsWay[1]!;
      const asked = [arrive, refuse];
      await settle(asked[first]);
      expect(sent()).toStrictEqual([FIRST]);
      await settle(asked[second]);
      expect(sent()).toStrictEqual([FIRST, SECOND]);
      expect(toasts()).toStrictEqual([
        `${L("ui.store.iCouldntDeleteTheMessage")} Not now`,
      ]);
    }
  );

  it("leaves nothing in the tab of a change refused before", async () => {
    await saveAndLeave(FIRST);
    await settle(onItsWay[0]!.refuse);
    expect(kept()).toContain(FIRST);
    await remove();
    await settle(onItsWay[1]!.arrive);
    expect(kept()).toBeUndefined();
  });

  it("says nothing of the only change, refused because the message went", async () => {
    await saveAndLeave(FIRST);
    await remove();
    const [change, deletion] = onItsWay;
    await settle(deletion!.arriveUnheard);
    await settle(change!.arrive);
    expect(toasts()).toStrictEqual([]);
    await settle(deletion!.answer);
    expect(toasts()).toStrictEqual([]);
    expect(row().textContent).toContain(L("ui.ownMessage.deleted"));
  });
});

describe("the page goes with a change waiting", () => {
  it("has it in Edit after a reload, and says once that it was not made", async () => {
    await saveAndLeave(FIRST);
    expect(kept()).toBeUndefined();
    await saveAndLeave(SECOND);
    // The network goes, and the page starts over once it is back.
    await settle(onItsWay[0]!.lose);
    await reload();
    expect(toasts()).toStrictEqual([`${FAILED} ${L("ui.store.tryAgain")}`]);
    await reload();
    expect(toasts()).toStrictEqual([]);
    expect(sent()).toStrictEqual([FIRST]);
    await edit();
    expect(field()!.value).toBe(SECOND);
    expect(kept()).toBeUndefined();
    await hit("Enter");
    expect(sent()).toStrictEqual([FIRST, SECOND]);
    await settle(onItsWay[0]!.arrive);
    expect(field()).toBeNull();
    expect(row().textContent).toContain(SECOND);
  });

  it("has what was refused too, of which its person heard before", async () => {
    await saveAndLeave(FIRST);
    await settle(onItsWay[0]!.refuse);
    expect(toasts()).toStrictEqual([`${FAILED} Not now`]);
    await reload();
    expect(toasts()).toStrictEqual([]);
    await edit();
    expect(field()!.value).toBe(FIRST);
    await hit("Escape");
    await reload();
    await edit();
    expect(field()!.value).toBe(OLD);
  });

  it("says nothing of a message deleted since", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    messages = [{ ...mine("asked", 1), deletedAt: 9, text: "" }];
    await reload();
    expect(toasts()).toStrictEqual([]);
    expect(kept()).toBeUndefined();
  });

  it("keeps nothing in the tab once it was sent", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    expect(kept()).toContain(SECOND);
    await settle(onItsWay[0]!.arrive);
    expect(kept()).toBeUndefined();
    await reload();
    expect(toasts()).toStrictEqual([]);
  });

  it("gives it to nobody else", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    you = "bia";
    await reload();
    expect(toasts()).toStrictEqual([]);
    expect(kept()).toBeUndefined();
  });

  it("neither sends it nor keeps it once this device is signed out", async () => {
    await saveAndLeave(FIRST);
    await saveAndLeave(SECOND);
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    expect(kept()).toBeUndefined();
    await settle(onItsWay[0]!.arrive);
    expect(sent()).toStrictEqual([FIRST]);
    expect(toasts()).toStrictEqual([]);
    expect(kept()).toBeUndefined();
  });
});
