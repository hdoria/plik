// What is changed in a to-do of the board and not saved yet, as the page goes. A to-do's changes are saved one at a
// time, so the last title is the one that stays, and the one that waits its turn is only in the page, which may start
// over before that, also by itself, to reconnect. It is kept in the tab, and saved once the page is back: field by
// field, and never over what another device wrote meanwhile. The app with its real store, and the server replaced at
// the RPC boundary: what is on its way to it arrives when the test says so. In a browser, with a real reload, it is
// test/board-reload-browser.test.ts. Made-up people, agents and to-dos.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Task, TaskInput } from "../src/shared/types";
import { keyboardOf } from "./helpers/keyboard";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const place = { height: 40, left: 0, top: 100, width: 200, x: 0, y: 100 };
Object.assign(document, { elementFromPoint: () => null, oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  tucano: { onNavigate: noop, viewing: noop },
});
Object.assign(window.HTMLElement.prototype, {
  // What moves never gets there: only a drop waits for it, and it is saved before.
  animate: () => ({}),
  getBoundingClientRect: () => ({ ...place, bottom: 140, right: 200 }),
  scrollIntoView: noop,
  scrollTo: noop,
  setSelectionRange: noop,
});
class Observer {
  disconnect = noop;
  observe = noop;
  unobserve = noop;
}
// What the browser keeps for this tab, through a reload.
const KEY = "tucano-to-do-saves";
let tab = new Map<string, string>();
let isFull = false;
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
  getComputedStyle: () => ({ getPropertyValue: () => "", transform: "none" }),
  innerHeight: 800,
  innerWidth: 1280,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  location: { hash: "", pathname: "/" },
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
    setItem: (key: string, value: string) => {
      if (isFull) {
        throw new Error("The quota was exceeded");
      }
      tab.set(key, value);
    },
  },
  window,
});
const { focus } = keyboardOf({ document, window });
vi.mock(import("open-bot-avatar/dom"), async (original) => ({
  ...(await original()),
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const WAS = "Water the garden";
const DAY = new Date(2027, 0, 8, 12).getTime();
const taskOf = (id: string, title: string, position: number): Task => ({
  agentId: "cedar",
  createdAt: 1,
  id,
  notes: "Only the front.",
  owner: "ana",
  position,
  title,
});

// Who is in each channel.
const ROOMS: Record<string, string[]> = {
  garden: ["cedar"],
  shed: ["cedar"],
  terrace: ["cedar", "rowan"],
};

// The server's side: the to-dos as they are there, and what is on its way.
let tasks: Task[] = [];
let you = "ana";
let emit: (e: CoreEvent) => void = noop;
// What was asked to be saved, in the order it came.
let asked: TaskInput[] = [];
interface Asked {
  arrive: () => void;
  // Done, but its answer is lost on the way back.
  arriveUnheard: () => void;
  // The answer of one that arrived unheard gets here after all.
  hear: () => void;
  // The page hears that the network lost it, on the way there or back.
  lose: () => void;
}
let onItsWay: Asked[] = [];
let isHeld = false;
let refusal: string | undefined;
// Which of them it refuses.
let isRefused = (_to: TaskInput): boolean => true;
let isListLost = false;
// It deletes the to-do, and its answer is lost.
let isRemoveLost = false;
// It deletes the to-do, and the list gets here before its answer.
let removeAnswer: Promise<unknown> | undefined;
// A server from before a change could leave the title of a to-do out.
let isOlder = false;
// One whose data isn't on PostgreSQL.
let isSqlite = false;
// The to-dos that went to their agents, as they were by then.
let started: Task[] = [];
// Where each to-do that started went, as the server knows it, and the ones that it was asked about.
let startedIn = new Map<string, { conversationId?: string }>();
let askedOf: string[] = [];
let knowsStarted = true;
let isStartedLost = false;
// The page went: what it asks from then on gets nowhere.
let isGone = false;
const water = (): Task | undefined => tasks.find(({ id }) => id === "water");
const told = (): void => {
  emit({ for: "ana", type: "tasks" });
};
// Another device deletes it or, with where it went, starts it.
const goes = (id = "water", to?: { conversationId?: string }): void => {
  tasks = tasks.filter((t) => t.id !== id);
  if (to) {
    startedIn.set(id, to);
  }
};
const elsewhere = (words: Partial<Task>): void => {
  tasks = tasks.map((t) => (t.id === "water" ? { ...t, ...words } : t));
};
const save = (to: TaskInput): Task => {
  if (to.id === undefined && refusal === undefined) {
    const made = { ...taskOf("another", "", -1), ...to, id: "another" };
    tasks = [made, ...tasks];
    told();
    return made;
  }
  const before = tasks.find(({ id }) => id === to.id);
  if (!before) {
    throw new page.errors.RpcRejection("That task is gone");
  }
  if (isOlder && to.title === undefined) {
    throw new page.errors.RpcRejection("That request isn't valid.");
  }
  if (refusal !== undefined && isRefused(to)) {
    throw new page.errors.RpcRejection(refusal);
  }
  // With an agent and no channel, the to-do stays in the one it has here if the agent is in it (saveIn in
  // src/core/postgres/tasks.ts).
  const { conversationId = "" } = before;
  const staysThere =
    to.agentId !== undefined &&
    to.conversationId === "" &&
    ROOMS[conversationId]?.includes(to.agentId) === true;
  const after: Task = {
    ...before,
    ...to,
    id: before.id,
    ...(staysThere ? { conversationId } : {}),
  };
  tasks = tasks.map((t) => (t === before ? after : t));
  told();
  return after;
};
type Answers = { [M in Method]?: (params: Params<M>) => Promise<Result<M>> };
const answers: Answers = {
  removeTask: async ({ id }) => {
    tasks = tasks.filter((t) => t.id !== id);
    if (isRemoveLost) {
      throw new page.errors.NoAnswer("No answer");
    }
    told();
    await removeAnswer;
  },
  saveTask: async ({ task }) => {
    asked.push(task);
    await Promise.resolve();
    if (!isHeld) {
      return save(task);
    }
    // oxlint-disable-next-line promise/avoid-new -- answered when the test says so
    return await new Promise<Task>((resolve, reject) => {
      let kept: Task | undefined;
      onItsWay.push({
        arrive: () => {
          try {
            resolve(save(task));
          } catch (error) {
            reject(error instanceof Error ? error : new Error("No"));
          }
        },
        arriveUnheard: () => {
          kept = save(task);
        },
        hear: () => {
          resolve(kept!);
        },
        lose: () => {
          reject(new page.errors.NoAnswer("No confirmation"));
        },
      });
    });
  },
  snapshot: async () => {
    const opening = postgresSnapshot(
      {
        agents: ["Cedar", "Rowan"].map((name) =>
          toAgent(
            {
              createdAt: 1,
              handle: name.toLowerCase(),
              id: name.toLowerCase(),
              instructions: "",
              name,
              updatedAt: 1,
              wiki: "none",
            },
            false
          )
        ),
        boardReplies: [],
        conversations: Object.entries(ROOMS).map(([name, members]) => ({
          id: name,
          kind: "channel" as const,
          members,
          name,
        })),
        former: [],
        managesAgents: false,
        memories: [],
        messages: [],
        pendingDms: [],
        people: [
          { about: "", id: "ana", name: "Ana", role: "member" },
          { about: "", id: "bia", name: "Bia", role: "member" },
        ],
        you,
      },
      {
        agents: { manage: false, service: "available" },
        installation: "Casa",
        methods: [
          "removeTask",
          "saveTask",
          "startTask",
          "tasks",
          ...(knowsStarted ? (["startedTask"] as const) : []),
        ],
        name: "Ana",
        prefs: { language: "en" },
      }
    );
    if (isOlder) {
      Reflect.deleteProperty(opening.postgres!, "keepsTaskTitle");
    }
    if (isSqlite) {
      Reflect.deleteProperty(opening, "postgres");
    }
    return await Promise.resolve(opening);
  },
  startTask: async ({ id }) => {
    started.push(...tasks.filter((t) => t.id === id));
    tasks = tasks.filter((t) => t.id !== id);
    told();
    await Promise.resolve();
    return { conversationId: "dm" };
  },
  startedTask: async ({ id }) => {
    askedOf.push(id);
    await Promise.resolve();
    if (isStartedLost) {
      throw new page.errors.NoAnswer("No answer");
    }
    return startedIn.get(id) ?? null;
  },
  tasks: async () => {
    await Promise.resolve();
    if (isListLost) {
      throw new page.errors.NoAnswer("No answer");
    }
    return [...tasks];
  },
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    if (isGone) {
      // oxlint-disable-next-line promise/avoid-new -- nobody is there to be answered
      return await new Promise<Result<M>>(noop);
    }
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
  // Read by the app the first time that it opens.
  await import("../src/renderer/src/components/Board");
  const { closeWithAccess } = await import("../src/renderer/src/signed-out");
  const errors = await import("../src/renderer/src/rpc-errors");
  return { App, closeWithAccess, errors, store };
};

let page: Awaited<ReturnType<typeof load>>;
let root: Root;
const settle = async (what: () => void = noop): Promise<void> => {
  await act(async () => {
    what();
    await settled();
    await settled();
  });
};
const open = async (kind: "board" | "org" = "board"): Promise<void> => {
  page = await load();
  root = createRoot(document.querySelector("#root")!);
  page.closeWithAccess(root);
  const { App, store } = page;
  await act(async () => {
    await store.start();
  });
  await settle(() => {
    store.navigate({ kind });
    root.render(<App />);
  });
  await settle();
};
// The page goes at once, with nothing left of it but its tab.
const go = async (): Promise<void> => {
  isGone = true;
  const left = new Map(tab);
  await settle(() => {
    root.unmount();
  });
  await focus(undefined);
  tab = left;
  emit = noop;
  onItsWay = [];
  isHeld = false;
  isGone = false;
};
const startOver = async (
  kind?: "board" | "org",
  // What the next page sends waits too.
  held = false
): Promise<void> => {
  await settle(() => {
    window.dispatchEvent(new window.Event("tucano:reloading"));
  });
  await go();
  isHeld = held;
  await open(kind);
};

const card = (id = "water"): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-card="t:${id}"]`)!;
const panel = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(".bd-side");
const titleField = (): HTMLInputElement =>
  panel()!.querySelector<HTMLInputElement>(".title-in")!;
const notesField = (): HTMLTextAreaElement =>
  panel()!.querySelector("textarea")!;
const toasts = (): string[] =>
  page.store.getState().toasts.map(({ text }) => text);
const click = async (el: Element | null | undefined): Promise<void> => {
  await settle(() => {
    el!.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const openWater = async (): Promise<void> => {
  await click(card());
};
const startWater = async (): Promise<void> => {
  await click(card().querySelector(".bd-go"));
};
const inPanel = (words: string): HTMLElement =>
  [...panel()!.querySelectorAll("button")].find(
    (b) => b.textContent === words
  )!;
// Writes it, with the keyboard still in the field.
const type = async (
  field: HTMLInputElement | HTMLTextAreaElement,
  words: string,
  event = "input"
): Promise<void> => {
  if (field.tagName === "INPUT" && !field.hasAttribute("type")) {
    // What a browser takes a field without a type for, which linkedom doesn't say.
    field.setAttribute("type", "text");
  }
  await focus(field);
  await settle(() => {
    let proto: unknown = Object.getPrototypeOf(field);
    let value: PropertyDescriptor | undefined;
    while (value === undefined && proto !== null) {
      value = Object.getOwnPropertyDescriptor(proto, "value");
      proto = Object.getPrototypeOf(proto);
    }
    // Past what React keeps of the field, or it hears no change.
    value?.set?.call(field, words);
    field.dispatchEvent(new window.Event(event, { bubbles: true }));
  });
};
const write = async (
  field: HTMLInputElement | HTMLTextAreaElement,
  words: string
): Promise<void> => {
  await type(field, words);
  await focus(undefined);
  await settle();
};
const pointer = async (event: string, clientY: number): Promise<void> => {
  await settle(() => {
    const target = event === "pointerdown" ? card() : window;
    target.dispatchEvent(
      Object.assign(new window.Event(event, { bubbles: true }), {
        button: 0,
        clientX: 20,
        clientY,
      })
    );
  });
};

const pickPlace = async (id: string): Promise<void> => {
  const select = panel()!.querySelector("select")!;
  await settle(() => {
    for (const option of select.querySelectorAll("option")) {
      option.toggleAttribute("selected", option.getAttribute("value") === id);
    }
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};

const NOTES_FIRST = {
  make: async () => {
    await write(notesField(), "Both sides.");
  },
  saved: { notes: "Both sides." },
};
// What waits its turn, once something else of the to-do is on its way, and what another device makes of the same.
const CHANGES: {
  first: { make: () => Promise<void>; saved: Partial<Task> };
  make: () => Promise<void>;
  newer: Partial<Task>;
  to: Partial<Task>;
  what: string;
}[] = [
  {
    first: NOTES_FIRST,
    make: async () => {
      await write(titleField(), "Water it all");
    },
    newer: { title: "From the phone" },
    to: { title: "Water it all" },
    what: "its title",
  },
  {
    first: {
      make: async () => {
        await write(titleField(), "Water the lot");
      },
      saved: { title: "Water the lot" },
    },
    make: async () => {
      await write(notesField(), "Only the garden.");
    },
    newer: { notes: "The back yard too." },
    to: { notes: "Only the garden." },
    what: "its details",
  },
  {
    first: NOTES_FIRST,
    make: async () => {
      await click(
        [...panel()!.querySelectorAll(".bd-pick button")].find((b) =>
          b.textContent.includes("Rowan")
        )
      );
    },
    newer: { agentId: "" },
    to: { agentId: "rowan" },
    what: "who does it",
  },
  {
    first: NOTES_FIRST,
    make: async () => {
      await pickPlace("garden");
    },
    newer: { conversationId: "shed" },
    to: { conversationId: "garden" },
    what: "where it goes",
  },
  {
    first: NOTES_FIRST,
    make: async () => {
      await type(
        panel()!.querySelector<HTMLInputElement>('input[type="date"]')!,
        "2027-01-08",
        "change"
      );
    },
    newer: { dueAt: DAY + 86_400_000 },
    to: { dueAt: DAY },
    what: "when it is due",
  },
  {
    first: NOTES_FIRST,
    make: async () => {
      Object.assign(document, { elementFromPoint: () => card("buy") });
      await pointer("pointerdown", 180);
      await pointer("pointermove", 105);
      await pointer("pointerup", 105);
    },
    newer: { position: 7 },
    to: { position: -1 },
    what: "its place",
  },
];
const changeOf = (what: string): (typeof CHANGES)[number] =>
  CHANGES.find((change) => change.what === what)!;
const TITLE = changeOf("its title");
const WHO = changeOf("who does it");
const DUE = changeOf("when it is due");
const PLACE = changeOf("its place");
// The first change is on its way, and the second waits for it.
const makeBoth = async ({
  first,
  make,
}: Pick<(typeof CHANGES)[number], "first" | "make">): Promise<void> => {
  await openWater();
  isHeld = true;
  await first.make();
  expect(asked).toHaveLength(1);
  await make();
  expect(asked).toHaveLength(1);
};

// The save and the next list both went unanswered: the server may have it or not.
const loseWhatWent = async (arrived: boolean): Promise<void> => {
  isListLost = true;
  if (arrived) {
    await settle(onItsWay.at(-1)!.arriveUnheard);
  }
  await settle(onItsWay.at(-1)!.lose);
};

const leaveBoard = async (): Promise<void> => {
  await settle(() => {
    page.store.navigate({ kind: "org" });
  });
  // The other screen loads the first time that it opens, and the board stays until then.
  await vi.waitFor(async () => {
    await settle();
    expect(panel()).toBeNull();
  }, 10_000);
};

const backToWater = async (): Promise<void> => {
  await settle(() => {
    page.store.navigate({ kind: "board" });
  });
  await settle();
  await openWater();
};
const letGo = async (): Promise<void> => {
  await click(
    [...panel()!.querySelectorAll(".tb-clash button")].find(
      (b) => b.textContent === L("ui.conversation.discard")
    )
  );
};

describe("a to-do not saved yet, as the page goes", () => {
  beforeEach(async () => {
    setLang("en");
    tab.clear();
    isFull = false;
    tasks = [taskOf("buy", "Buy the seeds", 0), taskOf("water", WAS, 1)];
    asked = [];
    started = [];
    onItsWay = [];
    isHeld = false;
    isListLost = false;
    refusal = undefined;
    isRefused = () => true;
    you = "ana";
    await open();
  });

  afterEach(async () => {
    await go();
  });

  describe.each(CHANGES)("with $what waiting its turn", (change) => {
    it("saves it once the page is back, with what was on its way", async () => {
      await makeBoth(change);
      await startOver();
      expect(water()).toMatchObject({ ...change.first.saved, ...change.to });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("saves only it when what was on its way had been saved", async () => {
      await makeBoth(change);
      onItsWay[0]!.arriveUnheard();
      asked = [];
      await startOver();
      expect(water()).toMatchObject({ ...change.first.saved, ...change.to });
      expect(asked).toHaveLength(1);
      expect(toasts()).toStrictEqual([]);
    });

    it("leaves what another device made of it meanwhile, says so, and saves the rest", async () => {
      await makeBoth(change);
      elsewhere(change.newer);
      await startOver();
      expect(water()).toMatchObject({ ...change.first.saved, ...change.newer });
      expect(toasts()).toStrictEqual([
        L("ui.board.changedElsewhere", { title: change.newer.title ?? WAS }),
      ]);
    });
  });

  it.each([
    { field: titleField, to: { title: "Water it all" }, what: "title" },
    { field: notesField, to: { notes: "Only the garden." }, what: "details" },
  ])(
    "saves the $what being written, with the keyboard still in it",
    async ({ field, to }) => {
      await openWater();
      await type(field(), Object.values(to).join(""));
      expect(asked).toStrictEqual([]);
      await startOver();
      expect(water()).toMatchObject(to);
      expect(asked).toHaveLength(1);
      expect(tab.has(KEY)).toBeFalsy();
    }
  );

  it("saves it wherever the page comes back, and over a list that takes its time", async () => {
    await makeBoth(TITLE);
    isListLost = true;
    await startOver("org");
    expect(water()).toMatchObject({ title: WAS });
    expect(tab.has(KEY)).toBeTruthy();
    isListLost = false;
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    expect(water()).toMatchObject({
      notes: "Both sides.",
      title: "Water it all",
    });
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("saves once more what the network lost as the page went, and says nothing of it", async () => {
    await makeBoth(TITLE);
    isListLost = true;
    await settle(onItsWay[0]!.lose);
    await settle(onItsWay[1]!.lose);
    isListLost = false;
    await startOver();
    expect(water()).toMatchObject({
      notes: "Both sides.",
      title: "Water it all",
    });
    expect(toasts()).toStrictEqual([]);
  });

  it("saves once more a change with no words too, when the network lost it", async () => {
    await openWater();
    isHeld = true;
    await DUE.make();
    isListLost = true;
    await settle(onItsWay[0]!.lose);
    isListLost = false;
    await startOver();
    expect(water()).toMatchObject(DUE.to);
    expect(toasts()).toStrictEqual([]);
  });

  it("asks for nothing again once a list came after the network lost it", async () => {
    await openWater();
    isHeld = true;
    await DUE.make();
    await settle(onItsWay[0]!.lose);
    expect(toasts()).toStrictEqual(["No confirmation"]);
    expect(tab.has(KEY)).toBeFalsy();
    asked = [];
    await startOver();
    expect(asked).toStrictEqual([]);
    expect(water()?.dueAt).toBeUndefined();
  });

  it("keeps none of it once it is saved", async () => {
    await openWater();
    await write(titleField(), "Water it all");
    await DUE.make();
    expect(water()).toMatchObject({ dueAt: DAY, title: "Water it all" });
    expect(tab.has(KEY)).toBeFalsy();
    asked = [];
    await startOver();
    expect(asked).toStrictEqual([]);
  });

  it("asks for nothing that the server refused", async () => {
    await openWater();
    refusal = "Not today";
    await DUE.make();
    expect(toasts()).toStrictEqual(["Not today"]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("gives an agent out of the to-do's channel their DM, as on the board", async () => {
    elsewhere({ conversationId: "garden" });
    await settle(told);
    await makeBoth(WHO);
    await startOver();
    expect(water()).toMatchObject({ agentId: "rowan", conversationId: "" });
    expect(toasts()).toStrictEqual([]);
  });

  describe("with another channel from another device, before this page hears of it", () => {
    beforeEach(async () => {
      elsewhere({ conversationId: "garden" });
      await settle(told);
      await openWater();
      elsewhere({ conversationId: "terrace" });
    });

    it("stays there, and shows it, when it goes to an agent who is in it, until they pick the DM", async () => {
      expect(card().textContent).toContain("#garden");
      await WHO.make();
      expect(asked).toStrictEqual([
        { agentId: "rowan", conversationId: "", id: "water" },
      ]);
      expect(water()).toMatchObject({
        agentId: "rowan",
        conversationId: "terrace",
      });
      expect(card().textContent).toContain("#terrace");
      await pickPlace("");
      expect(asked.at(-1)).toStrictEqual({ conversationId: "", id: "water" });
      expect(water()).toMatchObject({ agentId: "rowan", conversationId: "" });
      expect(toasts()).toStrictEqual([]);
    });

    it("goes to the DM that they pick while the agent is on its way", async () => {
      isHeld = true;
      await WHO.make();
      await pickPlace("");
      await settle(onItsWay[0]!.arrive);
      expect(water()).toMatchObject({ conversationId: "terrace" });
      await settle(onItsWay[1]!.arrive);
      expect(water()).toMatchObject({ agentId: "rowan", conversationId: "" });
      expect(toasts()).toStrictEqual([]);
    });

    it("goes to the DM that they pick before the agent", async () => {
      isHeld = true;
      await pickPlace("");
      await WHO.make();
      await settle(onItsWay[0]!.arrive);
      await settle(onItsWay[1]!.arrive);
      expect(asked.at(-1)).toStrictEqual({ agentId: "rowan", id: "water" });
      expect(water()).toMatchObject({ agentId: "rowan", conversationId: "" });
    });

    it.each([
      { arrived: false, when: "never arrived" },
      { arrived: true, when: "had arrived" },
    ])(
      "stays there once the page is back, when the agent $when",
      async ({ arrived }) => {
        isHeld = true;
        await WHO.make();
        if (arrived) {
          onItsWay[0]!.arriveUnheard();
        }
        await startOver();
        expect(water()).toMatchObject({
          agentId: "rowan",
          conversationId: "terrace",
        });
        expect(toasts()).toStrictEqual([]);
        expect(tab.has(KEY)).toBeFalsy();
      }
    );

    it("says that it was changed there, once the page is back, when the DM was still waiting for the agent", async () => {
      isHeld = true;
      await WHO.make();
      await pickPlace("");
      onItsWay[0]!.arriveUnheard();
      await startOver();
      expect(water()).toMatchObject({
        agentId: "rowan",
        conversationId: "terrace",
      });
      expect(toasts()).toStrictEqual([
        L("ui.board.changedElsewhere", { title: WAS }),
      ]);
    });
  });

  it.each(CHANGES.filter(({ to }) => to.title === undefined))(
    "keeps the title that another device gave it, before this page hears of it, when $what changes",
    async ({ make, to }) => {
      await openWater();
      elsewhere({ title: "From the phone" });
      expect(card().textContent).toContain(WAS);
      await make();
      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toHaveProperty("title");
      expect(water()).toMatchObject({ ...to, title: "From the phone" });
      expect(card().textContent).toContain("From the phone");
    }
  );

  it("leaves the title that the server got, though its answer was lost, when something else changes", async () => {
    await openWater();
    isHeld = true;
    await write(titleField(), "Water it all");
    await loseWhatWent(true);
    await leaveBoard();
    await settle(onItsWay.at(-1)!.lose);
    isHeld = false;
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    await PLACE.make();
    expect(water()).toMatchObject({ ...PLACE.to, title: "Water it all" });
  });

  it("keeps the title that another device gave it meanwhile", async () => {
    await makeBoth(DUE);
    elsewhere({ title: "From the phone" });
    asked = [];
    await startOver();
    expect(water()).toMatchObject({ dueAt: DAY, title: "From the phone" });
    expect(asked.map(({ title }) => title)).toStrictEqual([
      undefined,
      undefined,
    ]);
    expect(toasts()).toStrictEqual([]);
  });

  describe("on a server that asks for the title in every save", () => {
    beforeEach(async () => {
      await go();
      isOlder = true;
      await open();
    });
    afterEach(() => {
      isOlder = false;
    });

    it.each(CHANGES)(
      "saves $what once the page is back, with what was on its way",
      async (change) => {
        await makeBoth(change);
        await startOver();
        expect(water()).toMatchObject({ ...change.first.saved, ...change.to });
        expect(toasts()).toStrictEqual([]);
        expect(tab.has(KEY)).toBeFalsy();
      }
    );

    it("goes with the title that another device gave it meanwhile", async () => {
      await makeBoth(DUE);
      elsewhere({ title: "From the phone" });
      await startOver();
      expect(water()).toMatchObject({ dueAt: DAY, title: "From the phone" });
      expect(toasts()).toStrictEqual([]);
    });
  });

  it("leaves a title that another device gave it while this one was being written, though it had arrived", async () => {
    await openWater();
    await type(titleField(), "Water it all");
    elsewhere({ title: "From the phone" });
    await settle(told);
    expect(titleField().value).toBe("Water it all");
    await startOver();
    expect(water()).toMatchObject({ title: "From the phone" });
    expect(toasts()).toHaveLength(1);
  });

  it("leaves it too when that device's title was here before this one went", async () => {
    await openWater();
    await type(titleField(), "Water it all");
    elsewhere({ title: "From the phone" });
    await settle(told);
    isHeld = true;
    await focus(undefined);
    await settle();
    expect(asked).toHaveLength(1);
    await startOver();
    expect(water()).toMatchObject({ title: "From the phone" });
    expect(toasts()).toHaveLength(1);
  });

  it("saves the rest when the server refuses one of them, and says why", async () => {
    await makeBoth(DUE);
    refusal = "Too long";
    isRefused = ({ notes }) => notes !== undefined;
    await startOver();
    expect(water()).toMatchObject({ dueAt: DAY, notes: "Only the front." });
    expect(toasts()).toStrictEqual([`“${WAS}”: Too long`]);
  });

  it.each([
    { field: titleField, to: "Water it all", was: WAS, what: "title" },
    {
      field: notesField,
      to: "Both sides.",
      was: "Only the front.",
      what: "notes",
    },
  ])(
    "leaves its $what as it was when it was put back with another on its way",
    async ({ field, to, was, what }) => {
      await openWater();
      isHeld = true;
      await write(field(), to);
      await type(field(), was);
      await settle(onItsWay[0]!.arriveUnheard);
      expect(water()).toMatchObject({ [what]: to });
      await startOver();
      expect(water()).toMatchObject({ [what]: was });
      expect(toasts()).toStrictEqual([]);
    }
  );

  describe.each([
    { arrived: false, when: "never arrived" },
    { arrived: true, when: "arrived all the same" },
  ])("when a save with no answer $when", ({ arrived }) => {
    it.each([
      { field: titleField, to: "Water it all", was: WAS, what: "title" },
      {
        field: notesField,
        to: "WRONG",
        was: "Only the front.",
        what: "details",
      },
      // With nothing but a space left in them, the details go empty.
      { field: notesField, to: " ", was: "Only the front.", what: "notes" },
    ])(
      "leaves the $what that was put back over “$to”",
      async ({ field, to, was }) => {
        await openWater();
        isHeld = true;
        await write(field(), to);
        await loseWhatWent(arrived);
        await type(field(), was);
        asked = [];
        isListLost = false;
        await startOver();
        expect(water()).toMatchObject({ notes: "Only the front.", title: WAS });
        expect(asked).toHaveLength(arrived ? 1 : 0);
        expect(toasts()).toStrictEqual([]);
        expect(tab.has(KEY)).toBeFalsy();
      }
    );

    it("leaves it too when saving what was put back had no answer either, and they went to another screen", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      await write(notesField(), "Only the front.");
      expect(asked).toHaveLength(2);
      await settle(onItsWay[1]!.lose);
      await leaveBoard();
      await settle(onItsWay[2]!.lose);
      isListLost = false;
      await startOver();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("leaves what was put back once a list had said what became of it", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      isListLost = false;
      await settle(told);
      await type(notesField(), "Only the front.");
      await startOver();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("leaves what was put back when a list came while it was on its way", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      await write(notesField(), "Only the front.");
      expect(asked).toHaveLength(2);
      isListLost = false;
      await settle(told);
      expect(notesField().value).toBe("Only the front.");
      await settle(onItsWay[1]!.lose);
      expect(notesField().value).toBe("Only the front.");
      await startOver();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("writes over nothing that another device wrote after they put it back", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      isListLost = false;
      isHeld = false;
      await settle(told);
      await write(notesField(), "Only the front.");
      expect(water()).toMatchObject({ notes: "Only the front." });
      elsewhere({ notes: "The back yard too." });
      await settle(told);
      expect(notesField().value).toBe("The back yard too.");
      asked = [];
      await startOver();
      expect(asked).toStrictEqual([]);
      expect(water()).toMatchObject({ notes: "The back yard too." });
    });

    it("leaves the to-do as it was when they let those words go", async () => {
      await openWater();
      await type(notesField(), "WRONG");
      await startOver("board", true);
      await loseWhatWent(arrived);
      await openWater();
      await letGo();
      expect(notesField().value).toBe("Only the front.");
      await settle(onItsWay.at(-1)!.arrive);
      isListLost = false;
      await startOver();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("sends nothing of what went before the words that they let go", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      await write(notesField(), "WORSE");
      await settle(onItsWay.at(-1)!.lose);
      await leaveBoard();
      await settle(onItsWay.at(-1)!.lose);
      await backToWater();
      await letGo();
      await settle(onItsWay.at(-1)!.lose);
      isListLost = false;
      await startOver();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(toasts()).toStrictEqual([]);
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("doesn't send it again by itself when the server refused what was put back", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      isHeld = false;
      refusal = "Not now";
      await write(notesField(), "Only the front.");
      expect(toasts()).toContain("Not now");
      await leaveBoard();
      refusal = undefined;
      asked = [];
      isListLost = false;
      await startOver();
      expect(asked).toStrictEqual([]);
      expect(water()).toMatchObject({
        notes: arrived ? "WRONG" : "Only the front.",
      });
    });

    it("saves what was put back once a list comes, with the keyboard still in it", async () => {
      await openWater();
      isHeld = true;
      await write(notesField(), "WRONG");
      await loseWhatWent(arrived);
      await type(notesField(), "Only the front.");
      isListLost = false;
      isHeld = false;
      await settle(told);
      expect(notesField().value).toBe("Only the front.");
      await focus(undefined);
      await settle();
      expect(water()).toMatchObject({ notes: "Only the front." });
      expect(tab.has(KEY)).toBeFalsy();
    });

    it("keeps the title there was when the one that went is erased", async () => {
      await openWater();
      isHeld = true;
      await write(titleField(), "Water it all");
      await loseWhatWent(arrived);
      await type(titleField(), "");
      isListLost = false;
      await startOver();
      expect(water()).toMatchObject({ title: WAS });
      expect(toasts()).toStrictEqual([]);
    });
  });

  it("gives way to what another device wrote over what was put back", async () => {
    await openWater();
    isHeld = true;
    await write(notesField(), "WRONG");
    await loseWhatWent(false);
    await type(notesField(), "Only the front.");
    elsewhere({ notes: "The back yard too." });
    isListLost = false;
    asked = [];
    await settle(told);
    expect(notesField().value).toBe("The back yard too.");
    await focus(undefined);
    await settle();
    expect(asked).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("asks what to do with words only once sending them again didn't work", async () => {
    await openWater();
    isHeld = true;
    await write(notesField(), "Both sides.");
    await loseWhatWent(false);
    await leaveBoard();
    await settle(onItsWay.at(-1)!.lose);
    isListLost = false;
    await startOver("board", true);
    await openWater();
    expect(panel()!.querySelector(".tb-clash")).toBeNull();
    isListLost = true;
    await settle(onItsWay.at(-1)!.lose);
    expect(panel()!.querySelector("blockquote")?.textContent).toBe(
      "Both sides."
    );
  });

  it("saves too what waited behind the words that the network lost", async () => {
    await makeBoth(WHO);
    await loseWhatWent(false);
    expect(asked).toHaveLength(1);
    isListLost = false;
    await startOver();
    expect(water()).toMatchObject({ agentId: "rowan", notes: "Both sides." });
  });

  it("leaves to the next page the list that comes as this one goes", async () => {
    await openWater();
    isHeld = true;
    await DUE.make();
    await loseWhatWent(false);
    isListLost = false;
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:reloading"));
    });
    await settle(told);
    await startOver();
    expect(water()).toMatchObject(DUE.to);
  });

  it("keeps nothing of a title put back once the server refused the other", async () => {
    await openWater();
    isHeld = true;
    await write(titleField(), "Water it all");
    await type(titleField(), WAS);
    refusal = "Too long";
    await settle(onItsWay[0]!.arrive);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("leaves a title that another device gave it between two saves of this one", async () => {
    await openWater();
    isHeld = true;
    await WHO.make();
    await write(notesField(), "Both sides.");
    await type(titleField(), "Water it all");
    elsewhere({ title: "From the phone" });
    await settle(told);
    refusal = "No";
    isRefused = ({ agentId }) => agentId !== undefined;
    await settle(onItsWay[0]!.arrive);
    expect(asked[1]).toStrictEqual({ id: "water", notes: "Both sides." });
    await startOver();
    expect(water()).toMatchObject({
      notes: "Both sides.",
      title: "From the phone",
    });
    expect(toasts()).toHaveLength(1);
  });

  it("starts only once all of it is saved, with it", async () => {
    await makeBoth(WHO);
    await startOver("board", true);
    await startWater();
    expect(started).toStrictEqual([]);
    isHeld = false;
    await settle(onItsWay[0]!.arrive);
    await settle();
    expect(started).toMatchObject([{ agentId: "rowan", notes: "Both sides." }]);
  });

  it("doesn't start until a save with a lost answer is confirmed", async () => {
    await openWater();
    isHeld = true;
    await DUE.make();
    await loseWhatWent(true);
    await startWater();
    expect(started).toStrictEqual([]);
    isListLost = false;
    await settle(told);
    await startWater();
    expect(started).toMatchObject([DUE.to]);
  });

  it("doesn't start when any of it is refused", async () => {
    await makeBoth(WHO);
    await startOver("board", true);
    await startWater();
    isHeld = false;
    refusal = "No";
    isRefused = ({ agentId }) => agentId !== undefined;
    await settle(onItsWay[0]!.arrive);
    await settle();
    expect(started).toStrictEqual([]);
    expect(toasts()).toStrictEqual([`“${WAS}”: No`]);
  });

  it("waits for the page to be in front to say what it left as it was", async () => {
    await makeBoth(DUE);
    elsewhere(DUE.newer);
    Object.assign(document, { visibilityState: "hidden" });
    await startOver();
    expect(toasts()).toStrictEqual([]);
    Object.assign(document, { visibilityState: "visible" });
    await settle(() => {
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
    expect(toasts()).toStrictEqual([
      L("ui.board.changedElsewhere", { title: WAS }),
    ]);
  });

  it("says nothing of it once the device was signed out", async () => {
    await makeBoth(DUE);
    elsewhere(DUE.newer);
    Object.assign(document, { visibilityState: "hidden" });
    await startOver();
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    Object.assign(document, { visibilityState: "visible" });
    await settle(() => {
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
    expect(toasts()).toStrictEqual([]);
  });

  it("asks for the DM by itself, after the agent", async () => {
    elsewhere({ conversationId: "garden" });
    await settle(told);
    await openWater();
    isHeld = true;
    await NOTES_FIRST.make();
    await pickPlace("");
    await WHO.make();
    asked = [];
    await startOver();
    expect(asked).toStrictEqual([
      { id: "water", notes: "Both sides." },
      { agentId: "rowan", conversationId: "", id: "water" },
      { conversationId: "", id: "water" },
    ]);
  });

  it("says which to-do is gone from the board, and doesn't make it again", async () => {
    await openWater();
    isHeld = true;
    await DUE.make();
    goes();
    asked = [];
    await startOver();
    expect(asked).toStrictEqual([]);
    expect(tasks).toHaveLength(1);
    expect(toasts()).toStrictEqual([L("ui.board.gone", { title: WAS })]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("never gives it to another account, and forgets it there", async () => {
    await makeBoth(TITLE);
    you = "bia";
    asked = [];
    await startOver();
    expect(asked).toStrictEqual([]);
    expect(toasts()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("never gives it to an account of the same name in another workspace", async () => {
    await makeBoth(TITLE);
    asked = [];
    Object.assign(window.tucano, {
      workspaces: {
        subscribe: () => noop,
        list: async () =>
          await Promise.resolve({ selected: "elsewhere", workspaces: [] }),
      },
    });
    await startOver();
    Reflect.deleteProperty(window.tucano, "workspaces");
    expect(asked).toStrictEqual([]);
    expect(toasts()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("forgets it when the device is signed out, and sends nothing more", async () => {
    await makeBoth(TITLE);
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    expect(tab.has(KEY)).toBeFalsy();
    await settle(onItsWay[0]!.arrive);
    expect(asked).toHaveLength(1);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it.each([
    "not JSON",
    '{"account":"[\\"\\",\\"ana\\"]","aside":7,"unsaved":{"water":null,"buy":{"wants":{"title":5}}}}',
    '{"account":"[\\"\\",\\"ana\\"]","unsaved":[]}',
  ])("opens as ever over %s", async (kept) => {
    await go();
    tab.set(KEY, kept);
    asked = [];
    await open();
    expect(asked).toStrictEqual([]);
    expect(toasts()).toStrictEqual([]);
    expect(card()).not.toBeNull();
  });

  it("saves no half of what was being written when the tab had no room for the rest", async () => {
    await openWater();
    await type(titleField(), "Water");
    expect(tab.has(KEY)).toBeTruthy();
    isFull = true;
    await type(titleField(), "Water it all");
    await startOver();
    expect(asked).toStrictEqual([]);
    expect(water()).toMatchObject({ title: WAS });
  });

  it("says nothing of an open to-do that goes with nothing written in it", async () => {
    await openWater();
    tasks = tasks.filter(({ id }) => id !== "water");
    await settle(told);
    expect(panel()).toBeNull();
    expect(toasts()).toStrictEqual([]);
  });

  it("says nothing of the to-do that they delete with words in it that the server refused", async () => {
    await openWater();
    refusal = "Too long";
    await write(titleField(), "Water it all");
    refusal = undefined;
    isHeld = true;
    await click(inPanel(L("ui.board.delete")));
    expect(card()).toBeNull();
    // The try at saving them, as the to-do closed, is answered after it went.
    await settle(onItsWay.at(-1)!.arrive);
    await settle(told);
    expect(toasts()).toStrictEqual(["Too long"]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("saves as ever when the tab keeps nothing more", async () => {
    isFull = true;
    await makeBoth(TITLE);
    isHeld = false;
    await settle(onItsWay[0]!.arrive);
    expect(water()).toMatchObject({
      notes: "Both sides.",
      title: "Water it all",
    });
  });
});

const box = (): HTMLElement | null =>
  panel()?.querySelector<HTMLElement>(".tb-clash") ?? null;
const inBox = (words: string): HTMLElement =>
  [...box()!.querySelectorAll("button")].find((b) => b.textContent === words)!;
const mark = L("ui.agentPage.unsaved");

// The words of the to-dos that went, over the columns.
const discard = L("ui.conversation.discard");
const wentBoxes = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".bd-top .bd-went"),
];
const wentBox = (): HTMLElement | undefined => wentBoxes()[0];
const quoted = (): (string | undefined)[] =>
  wentBoxes().map((el) => el.querySelector("blockquote")?.textContent);
const inWent = (words: string): HTMLElement | undefined =>
  [...(wentBox()?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === words
  );
const discardOf = (el: HTMLElement | undefined): HTMLElement | undefined =>
  [...(el?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === discard
  );
const became = (): string | undefined =>
  wentBox()?.querySelector('[role="status"]')?.textContent;
const toConversation = L("ui.board.openInTheConversation");
const another = L("ui.board.makeAnother");

describe("what was written in a to-do and couldn't be saved", () => {
  beforeEach(async () => {
    setLang("en");
    tab.clear();
    isFull = false;
    tasks = [taskOf("buy", "Buy the seeds", 0), taskOf("water", WAS, 1)];
    asked = [];
    isListLost = false;
    refusal = undefined;
    isRefused = () => true;
    you = "ana";
    await open();
    await openWater();
    await type(titleField(), "Water it all");
    elsewhere({ title: "From the phone" });
    await startOver();
    asked = [];
    started = [];
  });

  afterEach(async () => {
    await go();
  });

  it("is on the to-do, over what it says now, also after another reload", async () => {
    expect(card().textContent).toContain(mark);
    expect(card("buy").textContent).not.toContain(mark);
    await startOver();
    expect(toasts()).toStrictEqual([]);
    await openWater();
    expect(titleField().value).toBe("From the phone");
    expect(box()?.textContent).toContain(L("ui.board.leftWords"));
    expect(box()?.querySelector("blockquote")?.textContent).toBe(
      "Water it all"
    );
    expect(asked).toStrictEqual([]);
  });

  it("is saved over it when they say so", async () => {
    await openWater();
    await click(inBox(L("ui.teamBoard.keepMine")));
    expect(water()).toMatchObject({ title: "Water it all" });
    expect(box()).toBeNull();
    expect(card().textContent).not.toContain(mark);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("goes when they let it go, and the to-do stays as it is", async () => {
    await openWater();
    await click(inBox(L("ui.conversation.discard")));
    expect(box()).toBeNull();
    expect(titleField().value).toBe("From the phone");
    expect(asked).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("goes by itself once the to-do says the same", async () => {
    await openWater();
    elsewhere({ title: "Water it all" });
    await settle(told);
    expect(box()).toBeNull();
    expect(toasts().join(" ")).not.toContain("no longer");
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it.each([
    {
      act: async () => {
        await settle(told);
      },
      when: "with the page here",
    },
    {
      act: async () => {
        await startOver();
      },
      when: "with the page away",
    },
  ])("stays on the board when the to-do goes $when", async (went) => {
    goes();
    await went.act();
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(wentBox()?.textContent).toContain("From the phone");
    expect(toasts().join(" ")).not.toContain("no longer");
    expect(tab.has(KEY)).toBeTruthy();
  });

  it("goes without a word with the to-do that they delete", async () => {
    await openWater();
    await click(inPanel(L("ui.board.delete")));
    expect(card()).toBeNull();
    expect(toasts().join(" ")).not.toContain("no longer");
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("is for them to say before the to-do starts", async () => {
    await startWater();
    expect(started).toStrictEqual([]);
    expect(box()).not.toBeNull();
    await click(inPanel(L("ui.board.start")));
    expect(started).toStrictEqual([]);
    expect(document.activeElement).toBe(box());
    await click(inBox(L("ui.conversation.discard")));
    await click(inPanel(L("ui.board.start")));
    expect(started).toMatchObject([{ title: "From the phone" }]);
  });

  it("is what the server refused as the page came back, with its reason", async () => {
    await openWater();
    await click(inBox(L("ui.conversation.discard")));
    await type(notesField(), "Only the garden.");
    refusal = "Too long";
    await startOver();
    expect(toasts()).toStrictEqual(["“From the phone”: Too long"]);
    await openWater();
    expect(box()?.querySelector("blockquote")?.textContent).toBe(
      "Only the garden."
    );
  });
});

describe("a to-do left with the keyboard still in it, for another screen", () => {
  beforeEach(async () => {
    setLang("en");
    tab.clear();
    tasks = [taskOf("buy", "Buy the seeds", 0), taskOf("water", WAS, 1)];
    asked = [];
    refusal = undefined;
    isRefused = () => true;
    await open();
    await openWater();
    await type(titleField(), "Water it all");
  });

  afterEach(async () => {
    await go();
  });

  it("is saved", async () => {
    await leaveBoard();
    expect(water()).toMatchObject({ title: "Water it all" });
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("keeps the words that the server refused, for when it is open again", async () => {
    refusal = "Too long";
    await leaveBoard();
    expect(toasts()).toStrictEqual(["Too long"]);
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    await openWater();
    expect(box()?.querySelector("blockquote")?.textContent).toBe(
      "Water it all"
    );
  });

  it("leaves alone what is written since, once it is open again", async () => {
    isHeld = true;
    await leaveBoard();
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    await openWater();
    await type(notesField(), "Both sides.");
    await settle(onItsWay[0]!.arrive);
    await startOver();
    expect(water()).toMatchObject({
      notes: "Both sides.",
      title: "Water it all",
    });
  });

  it("keeps them on the board, and asks for nothing, when the to-do is what went", async () => {
    goes();
    await settle(told);
    expect(asked).toStrictEqual([]);
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(tab.has(KEY)).toBeTruthy();
  });
});

describe("what was being written in a to-do that another device deletes or starts", () => {
  beforeEach(async () => {
    setLang("en");
    tab.clear();
    isFull = false;
    tasks = [taskOf("buy", "Buy the seeds", 0), taskOf("water", WAS, 1)];
    asked = [];
    onItsWay = [];
    isHeld = false;
    isListLost = false;
    started = [];
    startedIn = new Map();
    askedOf = [];
    refusal = undefined;
    isRefused = () => true;
    you = "ana";
    await open();
    await openWater();
  });

  afterEach(async () => {
    await go();
    isSqlite = false;
    isRemoveLost = false;
    removeAnswer = undefined;
    isStartedLost = false;
    knowsStarted = true;
  });

  it("stays on the board, which says that it was deleted", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    expect(panel()).toBeNull();
    expect(wentBox()?.querySelector('[role="alert"]')?.textContent).toBe(
      L("ui.board.wentWords", { title: WAS })
    );
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(became()).toBe(L("ui.board.wentDeleted"));
    expect(inWent(toConversation)).toBeUndefined();
    expect(asked).toStrictEqual([]);
    expect(toasts()).toStrictEqual([]);
  });

  it("stays there too when it started, with the way to its conversation", async () => {
    await type(notesField(), "Both sides.");
    goes("water", { conversationId: "garden" });
    await settle(told);
    expect(quoted()).toStrictEqual(["Both sides."]);
    expect(became()).toBe(L("ui.board.wentStarted"));
    expect(askedOf).toStrictEqual(["water"]);
    await click(inWent(toConversation));
    expect(page.store.getState().view).toMatchObject({
      id: "garden",
      kind: "conversation",
    });
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    expect(quoted()).toStrictEqual(["Both sides."]);
  });

  it("offers no way to a conversation that they no longer read", async () => {
    await type(titleField(), "Water it all");
    goes("water", {});
    await settle(told);
    expect(became()).toBe(L("ui.board.wentStarted"));
    expect(inWent(toConversation)).toBeUndefined();
  });

  it("says that it was either when the server's answer is lost", async () => {
    isStartedLost = true;
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    expect(became()).toBe(L("ui.board.wentEither"));
    expect(quoted()).toStrictEqual(["Water it all"]);
  });

  it("says that it was either on a server that can't tell, and doesn't ask it", async () => {
    knowsStarted = false;
    await go();
    await open();
    await openWater();
    await type(titleField(), "Water it all");
    goes("water", { conversationId: "garden" });
    await settle(told);
    expect(became()).toBe(L("ui.board.wentEither"));
    expect(askedOf).toStrictEqual([]);
  });

  it("shows nothing when nothing was written in it, and the keyboard goes to the top of the board", async () => {
    await focus(titleField());
    goes("water", { conversationId: "garden" });
    await settle(told);
    expect(panel()).toBeNull();
    expect(wentBoxes()).toStrictEqual([]);
    expect(askedOf).toStrictEqual([]);
    expect(document.activeElement).toBe(document.querySelector(".bd-head h1"));
  });

  it("is there once the save on its way is refused", async () => {
    isHeld = true;
    await write(titleField(), "Water it all");
    await type(notesField(), "Both sides.");
    goes();
    await settle(told);
    expect(panel()).toBeNull();
    await settle(onItsWay[0]!.arrive);
    expect(quoted()).toStrictEqual(["Water it allBoth sides."]);
    expect(document.activeElement).toBe(wentBox());
  });

  it("is there once the save on its way has no answer", async () => {
    isHeld = true;
    await write(titleField(), "Water it all");
    goes();
    await settle(told);
    await settle(onItsWay[0]!.lose);
    expect(quoted()).toStrictEqual(["Water it all"]);
  });

  it("doesn't come back after they discard it, with the next list lost too", async () => {
    isHeld = true;
    await write(titleField(), "Water it all");
    goes();
    await settle(told);
    isListLost = true;
    await settle(onItsWay[0]!.lose);
    await click(inWent(discard));
    expect(tab.has(KEY)).toBeFalsy();
    isListLost = false;
    await startOver();
    expect(wentBoxes()).toStrictEqual([]);
    expect(toasts()).toStrictEqual([]);
  });

  it("doesn't take the keyboard from the words of another to-do that has to start", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    refusal = "Too long";
    await click(card("buy"));
    await type(titleField(), "Buy the lot");
    await leaveBoard();
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    expect(quoted()).toStrictEqual(["Water it all"]);
    await click(card("buy"));
    await click(inPanel(L("ui.board.start")));
    expect(started).toStrictEqual([]);
    expect(box()?.textContent).toContain("Buy the lot");
    expect(document.activeElement).toBe(box());
  });

  it("is only what was written since, when the save on its way had got there", async () => {
    isHeld = true;
    await write(titleField(), "Water it all");
    await type(notesField(), "Both sides.");
    await settle(() => {
      onItsWay[0]!.arriveUnheard();
      goes("water", { conversationId: "garden" });
      told();
    });
    await settle(onItsWay[0]!.hear);
    expect(quoted()).toStrictEqual(["Both sides."]);
  });

  it("is there after a reload, said once, until they discard it", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    await startOver("org");
    expect(toasts()).toStrictEqual([]);
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(became()).toBe(L("ui.board.wentDeleted"));
    await click(inWent(discard));
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("is there when it went while the page was away, and another screen says so", async () => {
    await type(titleField(), "Water it all");
    goes("water", { conversationId: "garden" });
    await startOver("org");
    expect(toasts()).toStrictEqual([
      L("ui.board.wordsOnBoard", { title: WAS }),
    ]);
    expect(asked).toStrictEqual([]);
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(became()).toBe(L("ui.board.wentStarted"));
  });

  it("becomes another to-do, with the title that it had when only the details were written", async () => {
    await type(notesField(), "Both sides.");
    goes();
    await settle(told);
    await click(inWent(another));
    expect(asked).toStrictEqual([{ notes: "Both sides.", title: WAS }]);
    expect(card("another")).not.toBeNull();
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("stays when the other to-do couldn't be made", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    refusal = "There are too many already";
    await click(inWent(another));
    expect(asked).toStrictEqual([{ title: "Water it all" }]);
    expect(quoted()).toStrictEqual(["Water it all"]);
    expect(tab.has(KEY)).toBeTruthy();
  });

  it("makes one other to-do from two presses, also on a server that can't tell them apart", async () => {
    isSqlite = true;
    await go();
    await open();
    await openWater();
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    isHeld = true;
    const button = inWent(another);
    await click(button);
    await click(button);
    expect(asked).toHaveLength(1);
  });

  it("can be copied", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
          await Promise.resolve();
        },
      },
    });
    isHeld = true;
    await write(titleField(), "Water it all");
    await type(notesField(), "Both sides.");
    goes();
    await settle(told);
    await settle(onItsWay[0]!.arrive);
    await click(inWent(L("ui.conversation.copy")));
    vi.unstubAllGlobals();
    expect(copied).toStrictEqual(["Water it all\n\nBoth sides."]);
    expect(inWent(L("ui.conversation.copied"))).toBeDefined();
  });

  it("has the keyboard once the to-do closes, then the next one, and then the board", async () => {
    await type(titleField(), "Water it all");
    await leaveBoard();
    expect(water()).toMatchObject({ title: "Water it all" });
    refusal = "Too long";
    await backToWater();
    await type(titleField(), "Water");
    await leaveBoard();
    await settle(() => {
      page.store.navigate({ kind: "board" });
    });
    await settle();
    await click(card("buy"));
    await type(titleField(), "Buy the lot");
    goes("buy");
    goes("water");
    await settle(told);
    expect(quoted()).toHaveLength(2);
    const bought = wentBoxes().find((el) =>
      el.textContent.includes("Buy the lot")
    );
    expect(document.activeElement).toBe(bought);
    await focus(discardOf(bought));
    await click(discardOf(bought));
    expect(document.activeElement).toBe(wentBox());
    // The second click of a double click falls on the one that came up.
    await settle(() => {
      discardOf(wentBox())?.dispatchEvent(
        Object.assign(new window.Event("click", { bubbles: true }), {
          detail: 2,
        })
      );
    });
    expect(quoted()).toHaveLength(1);
    await focus(discardOf(wentBox()));
    await click(discardOf(wentBox()));
    expect(document.activeElement).toBe(document.querySelector(".bd-head h1"));
  });

  it("goes with the account, and another one never sees it", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    you = "bia";
    await startOver();
    expect(wentBoxes()).toStrictEqual([]);
    expect(askedOf).toStrictEqual(["water"]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("is forgotten when the device is signed out", async () => {
    await type(titleField(), "Water it all");
    goes();
    await settle(told);
    expect(tab.get(KEY)).toContain("Water it all");
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("says nothing of one that they deleted here, also before the answer", async () => {
    refusal = "Too long";
    await write(titleField(), "Water it all");
    const answer = deferred<true>();
    removeAnswer = answer.promise;
    await click(inPanel(L("ui.board.delete")));
    expect(card()).toBeNull();
    expect(wentBoxes()).toStrictEqual([]);
    await settle(() => {
      answer.resolve(true);
    });
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("says nothing of one that they deleted here, also with the answer lost", async () => {
    refusal = "Too long";
    await write(titleField(), "Water it all");
    isRemoveLost = true;
    await click(inPanel(L("ui.board.delete")));
    await settle(told);
    expect(card()).toBeNull();
    expect(wentBoxes()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });
});

// Whether the browser would ask before the page goes.
const asks = (): boolean => {
  const closing = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
};

describe("closing the tab", () => {
  beforeEach(async () => {
    setLang("en");
    tab.clear();
    tasks = [taskOf("buy", "Buy the seeds", 0), taskOf("water", WAS, 1)];
    asked = [];
    refusal = undefined;
    isRefused = () => true;
    await open();
    // In a browser, from here on: how one starts is not what this checks.
    Object.assign(window, { __TUCANO_WEB__: true });
  });

  afterEach(async () => {
    await go();
    Reflect.deleteProperty(window, "__TUCANO_WEB__");
    Reflect.deleteProperty(window, "tucanoDesktop");
  });

  it("asks first only while something waits to be saved", async () => {
    await openWater();
    expect(asks()).toBeFalsy();
    await type(titleField(), "Water it all");
    expect(asks()).toBeTruthy();
    isHeld = true;
    await focus(undefined);
    await settle();
    expect(asks()).toBeTruthy();
    await settle(onItsWay[0]!.arrive);
    expect(asks()).toBeFalsy();
  });

  it("asks first with words left to say what to do with, too", async () => {
    await openWater();
    await type(titleField(), "Water it all");
    refusal = "Too long";
    await leaveBoard();
    expect(asks()).toBeTruthy();
  });

  it("never asks as the page starts over by itself", async () => {
    await makeBoth(TITLE);
    expect(asks()).toBeTruthy();
    window.dispatchEvent(new window.Event("tucano:reloading"));
    expect(asks()).toBeFalsy();
    // Nor with what they write until it goes.
    await type(notesField(), "Only the garden.");
    expect(asks()).toBeFalsy();
  });

  it("never asks in the app's own window, which would stay open without a word", async () => {
    Object.assign(window, { tucanoDesktop: {} });
    await makeBoth(TITLE);
    expect(asks()).toBeFalsy();
  });

  it("doesn't ask once the device was signed out", async () => {
    await makeBoth(TITLE);
    await settle(() => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    expect(asks()).toBeFalsy();
  });
});
