// What someone is writing in the window of a skill or of a routine as the page
// starts over, which it also does by itself when its line to the server comes
// back (src/renderer/src/form-drafts.ts). With the whole app and a stand-in for
// the server, which cleans and keeps what it saves as src/core/postgres does. In
// Chromium, with the server going down, it is in
// test/postgres-web-form-drafts-ui.test.ts. And what may close that window with
// the page still open, or start its form again: news of the team, and the answer
// to a save, of its own or of an earlier one.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { routineAsked } from "../src/core/postgres/routine-rules";
import { skillRecipe } from "../src/core/postgres/skills";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type {
  Conversation,
  Person,
  Routine,
  RoutineInput,
  Skill,
  SkillInput,
} from "../src/shared/types";

const KEY = "tucano-form-drafts";
const noop = (): void => undefined;
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
// What the browser keeps for this tab, through a reload.
const DESKTOP_KEY = "popos.drafts.forms.draft";
const disk = new Map<string, string>();
const tab = new Map<string, string>();
let isFull = false;
let localWorkspace = false;
const location = { hash: "", pathname: "/", search: "" };
Object.assign(document, { oninput: null });
Object.assign(window, {
  __TUCANO_WEB__: true,
  tucano: { onNavigate: noop, viewing: noop },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
    unobserve = noop;
  },
  cancelAnimationFrame: noop,
  document,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  history: {
    replaceState: (_state: unknown, _title: string, to: string) => {
      location.hash = to.slice(to.indexOf("#"));
    },
  },
  innerHeight: 840,
  innerWidth: 1200,
  localStorage: {
    getItem: (key: string) => disk.get(key) ?? null,
    removeItem: (key: string) => disk.delete(key),
    setItem: (key: string, value: string) => disk.set(key, value),
  },
  location,
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: () => 1,
  sessionStorage: {
    getItem: (key: string) => tab.get(key) ?? null,
    removeItem: (key: string) => tab.delete(key),
    setItem: (key: string, value: string) => {
      if (isFull) {
        throw new DOMException("No room", "QuotaExceededError");
      }
      tab.set(key, value);
    },
  },
  window,
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const agentOf = (id: string, name: string) =>
  toAgent(
    {
      createdAt: 1,
      handle: id,
      id,
      instructions: "",
      name,
      updatedAt: 1,
      wiki: "none",
    },
    false
  );
const person = (id: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name: `Person ${id}`,
  role,
});
const GARDEN: Conversation = {
  createdAt: 1,
  createdBy: "oak",
  id: "garden",
  kind: "channel",
  members: ["desk", "books"],
  name: "garden",
  unread: 0,
};
const DM: Conversation = {
  ...GARDEN,
  id: "dm-desk",
  kind: "dm",
  members: ["desk"],
  name: "desk",
  owner: "fern",
};
const WEEKLY: Skill = {
  agents: [],
  body: "List what was done.",
  createdAt: 1,
  description: "At the end of the week",
  id: "weekly",
  name: "weekly",
  state: "active",
  updatedAt: 10,
};
const SEEDS: Routine = {
  agentId: "desk",
  conversationId: DM.id,
  createdAt: 1,
  enabled: true,
  id: "seeds",
  name: "Seeds",
  owner: "fern",
  prompt: "Review the garden log.",
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
  scope: "me",
};

// The server's side, as it is by now.
let you = "fern";
let role: Person["role"] = "admin";
let skills: Skill[] = [];
let routines: Routine[] = [];
// What each new one was asked with, and what it made (made-once.ts).
let made = new Map<string, { content: string; id: string }>();
let clock = 100;
interface Asked {
  agentId?: string;
  clientId?: string;
  expectedAt?: number;
  id?: string;
  on?: boolean;
  routine?: RoutineInput;
  skill?: SkillInput;
}
// What the page asked to be saved, in the order it came.
let asked: [string, Asked][] = [];
// What happens to a save whose answer never comes: it gets there or not, or it
// does and the page gives up waiting ("unsaid"). Or the answer is only late, and
// comes with `answerLate`.
let lost: "done" | "late" | "never" | "unsaid" | undefined;
let answerLate: () => void = noop;
// How it says which routines or skills there are: at once, once `sayLists` is
// called, or failing (the routines).
let lists: "failing" | "later" | "now" = "now";
let sayLists: () => void = noop;
// Whether the page hears that something changed before the answer to its save.
let isTold = true;
// How the opening of an agent's DM ends for the page, when not well: with no
// answer. And why the server refuses a save.
let isDmLost = false;
let refusal: string | Error | undefined;
// How it says what a save made: at once, once `say` is called, never, or not at
// all, as one from before that question.
let says: "later" | "never" | "not yet" | "now" = "now";
let say: () => void = noop;
// What the server tells the page that is open.
let hears: (event: CoreEvent) => void = noop;

const tick = (): number => {
  clock += 1;
  return clock;
};
const skillChanges = (id: string, to: Partial<Skill>): void => {
  skills = skills.map((k) =>
    k.id === id ? { ...k, ...to, updatedAt: tick() } : k
  );
};
const routineChanges = (id: string, to: Partial<Routine>): void => {
  routines = routines.map((r) => (r.id === id ? { ...r, ...to } : r));
};
const madeBefore = (clientId: string, input: unknown): string | undefined => {
  const before = made.get(clientId);
  if (before !== undefined && before.content !== JSON.stringify(input)) {
    throw new Error("This id was for another one");
  }
  return before?.id;
};
const saveSkill = (
  input: SkillInput,
  expectedAt?: number,
  clientId = ""
): Skill | undefined => {
  const { id } = input;
  const recipe = skillRecipe(input);
  if (id !== undefined) {
    if (skills.find((k) => k.id === id)?.updatedAt !== expectedAt) {
      throw new Error("This page changed");
    }
    skillChanges(id, { ...recipe, state: "active" });
    return skills.find((k) => k.id === id);
  }
  const before = madeBefore(clientId, recipe);
  if (before === undefined) {
    if (skills.some((k) => k.name === recipe.name)) {
      throw new Error("There is one with this name");
    }
    const at = tick();
    made.set(clientId, { content: JSON.stringify(recipe), id: `skill-${at}` });
    skills = [
      ...skills,
      {
        ...recipe,
        createdAt: at,
        id: `skill-${at}`,
        state: "active",
        updatedAt: at,
      },
    ];
  }
  return skills.find((k) => k.id === made.get(clientId)?.id);
};
const saveRoutine = (
  routine: RoutineInput,
  clientId = ""
): Routine | undefined => {
  const {
    id,
    wasEnabled: _on,
    wasSchedule: _times,
    ...input
  } = localWorkspace ? routine : routineAsked(routine);
  if (id !== undefined) {
    routineChanges(id, input);
    return routines.find((r) => r.id === id);
  }
  if (madeBefore(clientId, input) === undefined) {
    const at = tick();
    made.set(clientId, { content: JSON.stringify(input), id: `routine-${at}` });
    routines = [
      ...routines,
      { ...input, createdAt: at, id: `routine-${at}`, owner: you },
    ];
  }
  return routines.find((r) => r.id === made.get(clientId)?.id);
};
// Only the id of what is still there for this person.
const madeOf = (method: string, clientId = ""): string | null => {
  const id = made.get(clientId)?.id;
  if (id === "later") {
    return id;
  }
  if (method === "routineMade") {
    return routines.find((r) => r.id === id)?.id ?? null;
  }
  if (role !== "admin") {
    throw new Error("Only an administrator");
  }
  return skills.find((k) => k.id === id)?.id ?? null;
};
const METHODS: Method[] = [
  "beginFormSave",
  "listRoutines",
  "listSkills",
  "openDm",
  "routineMade",
  "saveRoutine",
  "saveSkill",
  "skillMade",
  "snapshot",
  "watchRoutine",
];
const snapshot = () => ({
  ...postgresSnapshot(
    {
      agents: [agentOf("desk", "Desk"), agentOf("books", "Books")],
      boardReplies: [],
      conversations: [GARDEN, { ...DM, owner: you }],
      former: [],
      managesAgents: false,
      messages: [],
      pendingDms: [],
      people: [person(you, role), person("oak", "owner")],
      you,
    },
    {
      agents: { manage: false, service: "available" },
      installation: "Team",
      methods: METHODS,
      name: "Fern",
      prefs: { language: "en" },
    }
  ),
  now: Date.now(),
  routines,
  skills,
});
const answer = (method: string, params: Asked): unknown => {
  const { clientId, expectedAt, routine, skill } = params;
  if (method === "beginFormSave") {
    return `form1:${Date.now()}:${crypto.randomUUID()}`;
  }
  if (method === "snapshot") {
    const snap = snapshot();
    const { postgres: _postgres, ...local } = snap;
    if (!localWorkspace) {
      return snap;
    }
    const tools = [{ name: "list", cls: "read", enabled: true }];
    return {
      ...local,
      connectors: [{ id: "private-connector", name: "Garden", tools }],
    };
  }
  if (method === "listSkills") {
    return skills;
  }
  if (method === "listRoutines") {
    if (lists === "failing") {
      throw new Error("Unavailable");
    }
    return routines;
  }
  if (method.endsWith("Made")) {
    return madeOf(method, clientId);
  }
  if (skill !== undefined) {
    return saveSkill(skill, expectedAt, clientId);
  }
  return routine && saveRoutine(routine, clientId);
};
const replied = async (method: string, params: Asked): Promise<unknown> => {
  try {
    return answer(method, params);
  } catch (error) {
    const { RpcRejection } = await import("../src/renderer/src/rpc-errors");
    throw new RpcRejection(error instanceof Error ? error.message : "Refused");
  }
};
const refused = async (reason: string | Error): Promise<Error> => {
  if (reason instanceof Error) {
    return reason;
  }
  const { Refused, RpcRejection } =
    await import("../src/renderer/src/rpc-errors");
  return reason === "form-expired"
    ? new Refused(reason, reason)
    : new RpcRejection(reason);
};
const call = async (method: string, params: Asked = {}): Promise<unknown> => {
  await Promise.resolve();
  const { agentId = "" } = params;
  if (method.startsWith("save") || method === "watchRoutine") {
    asked.push([method, params]);
  }
  // As the page's own code has them by now, which a reload starts again.
  if (method === "openDm") {
    if (isDmLost) {
      const { NoAnswer } = await import("../src/renderer/src/rpc-errors");
      throw new NoAnswer("No answer");
    }
    return `dm-${agentId}`;
  }
  if (lost === "late" && method.startsWith("save")) {
    lost = undefined;
    await new Promise<void>((resolve) => {
      answerLate = resolve;
    });
  }
  if (refusal !== undefined && method.startsWith("save")) {
    throw await refused(refusal);
  }
  if (lost !== undefined && method.startsWith("save")) {
    if (lost !== "never") {
      answer(method, params);
    }
    if (lost === "unsaid") {
      throw new Error("No confirmation");
    }
    return await new Promise(noop);
  }
  const said = await replied(method, params);
  if (method.startsWith("list") && lists === "later") {
    await new Promise<void>((resolve) => {
      const before = sayLists;
      sayLists = () => {
        before();
        resolve();
      };
    });
  } else if (!isTold) {
    return said;
  } else if (method === "saveRoutine") {
    hears({ type: "routines_changed" });
  } else if (method === "saveSkill") {
    hears({ type: "skills_changed" });
  }
  return said;
};
const callWithTimeout = async (
  ms: number | undefined,
  method: string,
  params?: Asked
): Promise<unknown> => {
  if (method.endsWith("Made") && says !== "now") {
    if (says === "not yet") {
      throw new Error("Not on this server yet");
    }
    if (says === "later") {
      await new Promise<void>((resolve) => {
        const before = say;
        say = () => {
          before();
          resolve();
        };
      });
    } else if (ms === undefined) {
      await new Promise(noop);
    } else {
      throw new Error("No answer");
    }
  }
  return await call(method, params);
};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: call as never,
  // oxlint-disable-next-line no-unsafe-type-assertion -- the same server
  callWithTimeout: callWithTimeout as never,
  connect: async (apply: (event: CoreEvent) => void) => {
    await Promise.resolve();
    hears = apply;
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const at = document.querySelector<HTMLElement>("#root")!;
let root: Root;
let store: typeof import("../src/renderer/src/store");
// What the page listens to goes with it.
let heeding: [string, EventListener][] = [];
const listen = window.addEventListener.bind(window);
Object.assign(window, {
  addEventListener: (
    type: string,
    heed: EventListener,
    options?: AddEventListenerOptions
  ) => {
    heeding.push([type, heed]);
    listen(type, heed, options);
  },
});
const settle = async (work: () => void = noop): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const hear = async (name: string): Promise<void> => {
  await settle(() => {
    window.dispatchEvent(new window.Event(name));
  });
};
// The page's own code, which a reload starts again from nothing.
const start = async (): Promise<void> => {
  vi.resetModules();
  store = await import("../src/renderer/src/store");
  const { App } = await import("../src/renderer/src/App");
  const { closeWithAccess } = await import("../src/renderer/src/signed-out");
  // The pages of the app that come on their own.
  await import("../src/renderer/src/components/Skills");
  root = createRoot(at);
  closeWithAccess(root);
  await settle(() => {
    root.render(<App />);
  });
  await act(store.start);
  await settle();
  await settle();
};
// The page goes, with nothing left of it but its tab.
const leave = async (): Promise<void> => {
  await hear("tucano:reloading");
  await hear("pagehide");
  const left = new Map(tab);
  for (const [type, heed] of heeding) {
    window.removeEventListener(type, heed);
  }
  heeding = [];
  await settle(() => {
    root.unmount();
  });
  tab.clear();
  for (const [key, value] of left) {
    tab.set(key, value);
  }
  lost = undefined;
  say = noop;
};
const reload = async (meanwhile: () => void = noop): Promise<void> => {
  await leave();
  meanwhile();
  await start();
};

const form = (): HTMLElement | null => at.querySelector(".agent-form");
const formText = (): string => form()?.textContent ?? "";
// A field for lines that React has just drawn has its words only as the ones it
// starts with, here.
const valueOf = (field: HTMLInputElement): string =>
  field.value === "" ? (field.defaultValue ?? "") : field.value;
const fields = (): string[] =>
  [
    ...(form()?.querySelectorAll<HTMLInputElement>("input, textarea") ?? []),
  ].map(valueOf);
const click = async (label: string, within: Element = at): Promise<void> => {
  const found = [...within.querySelectorAll<HTMLElement>("button")].find(
    (b) =>
      b.textContent?.trim() === label ||
      b.getAttribute("title") === label ||
      b.getAttribute("aria-label") === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  await settle(() => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const press = (selector: string, value: string): void => {
  const field = form()?.querySelector<HTMLInputElement>(selector);
  if (!field) {
    throw new Error(`no field ${selector}`);
  }
  if (field.tagName === "INPUT" && !field.hasAttribute("type")) {
    field.setAttribute("type", "text");
  }
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(field),
    "value"
  )!.set!.call(field, value);
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
};
const type = async (selector: string, value: string): Promise<void> => {
  await settle(() => {
    press(selector, value);
  });
};
const go = async (kind: "routines" | "skills"): Promise<void> => {
  await settle(() => {
    store.navigate({ kind });
  });
  await settle();
};
const last = (): Asked | undefined => asked.at(-1)?.[1];
setLang("en");

// With what the server takes out: the line at the end, and the name's capital.
const NEW_SKILL = ["Meeting notes", "After a meeting", "List the decisions.\n"];
const writeSkill = async (): Promise<void> => {
  await click(L("ui.skills.newSkill"));
  await type(".grid2 .field:nth-child(1) input", NEW_SKILL[0]!);
  await type(".grid2 .field:nth-child(2) input", NEW_SKILL[1]!);
  await type("textarea", NEW_SKILL[2]!);
};
const openSkill = async (body?: string): Promise<void> => {
  await settle(() => {
    at.querySelector(".skill-line")!.dispatchEvent(
      new window.Event("click", { bubbles: true })
    );
  });
  await click(L("ui.skills.skillPage.edit"));
  if (body !== undefined) {
    await type("textarea", body);
  }
};
const createSkill = async (): Promise<void> => {
  await click(L("ui.skills.skillForm.createSkill"));
};
const saveOpenSkill = async (): Promise<void> => {
  await click(L("ui.skills.skillForm.save"));
};
const SKILL_CHANGED = L("ui.skills.changedSinceOpened");

const NEW_ROUTINE = ["Watering", "Say what is dry.\n"];
const writeRoutine = async (): Promise<void> => {
  await click(L("ui.routines.newRoutine"));
  await type(".form-title", NEW_ROUTINE[0]!);
  await type("textarea", NEW_ROUTINE[1]!);
};
const openRoutine = async (act_ = "edit"): Promise<void> => {
  await click(L("ui.routines.list"));
  await settle(() => {
    at.querySelector(".rt-row .rt-open, .rt-open")!.dispatchEvent(
      new window.Event("click", { bubbles: true })
    );
  });
  await click(L(`ui.routines.${act_}`));
};
const createRoutine = async (): Promise<void> => {
  await click(L("ui.routines.createRoutine"));
};
const setupRequired = (): void => {
  expect(formText()).toContain(L("ui.routines.pickATool"));
  expect(
    form()?.querySelector(".form-foot .btn--primary")?.hasAttribute("disabled")
  ).toBeTruthy();
  expect(
    form()?.querySelector(".routine-test button")?.hasAttribute("disabled")
  ).toBeTruthy();
};

const ROUTINE_CHANGED = L("ui.routines.changedSinceOpened");
const NOT_SAVED = L("ui.routines.notSaved");
const MAYBE_SAVED = L("ui.rpc.changeNotConfirmed");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Wednesday.
  vi.setSystemTime(new Date("2027-03-10T12:00:00Z"));
  tab.clear();
  disk.clear();
  Reflect.deleteProperty(window, "tucanoDesktop");
  isFull = false;
  localWorkspace = false;
  lost = undefined;
  lists = "now";
  sayLists = noop;
  isTold = true;
  isDmLost = false;
  refusal = undefined;
  says = "now";
  you = "fern";
  role = "admin";
  skills = [WEEKLY];
  routines = [SEEDS];
  made = new Map();
  asked = [];
});
afterEach(async () => {
  vi.useRealTimers();
  await leave();
});

describe.each([
  { page: "skills", write: writeSkill, create: createSkill },
  { page: "routines", write: writeRoutine, create: createRoutine },
])("recovering a save in the open $page editor", ({ page, write, create }) => {
  beforeEach(async () => {
    location.hash = `#/${page}`;
    await start();
    await write();
  });

  it("waits for the list and converts later typing into an edit", async () => {
    lost = "unsaid";
    lists = "later";
    await create();
    expect(last()?.clientId).toMatch(/^form1:\d{13}:/u);
    expect(form()).not.toBeNull();
    await type("textarea", "Keep these changes.");
    lost = undefined;
    lists = "now";
    await settle(sayLists);
    expect(asked).toHaveLength(1);
    expect(fields()).toContain("Keep these changes.");
    await click(L("ui.routines.save"));
    expect(last()?.clientId).toBeUndefined();
    expect(last()).toMatchObject(
      page === "skills"
        ? {
            expectedAt: skills[1]!.createdAt,
            skill: { id: skills[1]!.id },
          }
        : { routine: { id: routines[1]!.id } }
    );
    expect(form()).toBeNull();
  });

  it("retains a conflict after recovering a changed creation twice", async () => {
    lost = "done";
    await create();
    await type("textarea", "My later text");
    await reload(() => {
      if (page === "skills") {
        skillChanges(skills[1]!.id, { body: "A different version" });
      } else {
        routineChanges(routines[1]!.id, { prompt: "A different version" });
      }
    });
    const warning = page === "skills" ? SKILL_CHANGED : ROUTINE_CHANGED;
    expect(formText()).toContain(warning);
    await reload();
    expect(fields()).toContain("My later text");
    expect(formText()).toContain(warning);
  });

  it("cannot start another creation when a receipt precedes the row", async () => {
    lost = "never";
    await create();
    const first = last()!;
    const id = "later";
    made.set(first.clientId!, { content: "", id });
    await reload();
    await type("textarea", "More detail");
    expect(formText()).not.toContain(L("ui.formDrafts.another"));
    expect(formText()).not.toContain(L("ui.formDrafts.retry"));
    made.clear();
    await reload();
    expect(formText()).not.toContain(L("ui.formDrafts.another"));
    if (page === "skills") {
      skills = [...skills, { ...WEEKLY, ...first.skill, id }];
    } else {
      routines = [...routines, { ...SEEDS, ...first.routine, id }];
    }
    await click(L("ui.formDrafts.check"));
    expect(asked).toHaveLength(1);
    expect(fields()).toContain("More detail");
    await click(L("ui.routines.save"));
    expect(last()?.skill?.id ?? last()?.routine?.id).toBe(id);
    expect(last()?.clientId).toBeUndefined();
  });

  it("keeps the original id if a retry cannot reach the local port", async () => {
    lost = "never";
    await create();
    const id = last()?.clientId;
    await reload();
    const rpc = await vi.importActual<typeof import("../src/renderer/src/rpc")>(
      "../src/renderer/src/rpc"
    );
    const { RpcRejection } = await import("../src/renderer/src/rpc-errors");
    try {
      await rpc.call("saveRoutine", { routine: SEEDS });
    } catch (error) {
      if (error instanceof RpcRejection) {
        refusal = error;
      }
    }
    expect(refusal).toBeInstanceOf(RpcRejection);
    await click(L("ui.formDrafts.retry"));
    refusal = undefined;
    await reload();
    expect(formText()).toContain(L("ui.formDrafts.retry"));
    await click(L("ui.formDrafts.retry"));
    expect(asked).toHaveLength(3);
    expect(last()?.clientId).toBe(id);
  });

  it("keeps the original uncertain when the server expires a retry", async () => {
    lost = "never";
    await create();
    await reload();
    refusal = "form-expired";
    await click(L("ui.formDrafts.retry"));
    expect(formText()).toContain(L("ui.formDrafts.duplicate"));
    refusal = undefined;
    await reload();
    expect(formText()).toContain(L("ui.formDrafts.another"));
    expect(asked).toHaveLength(2);
  });

  it("finishes a confirmed creation without another click", async () => {
    lost = "unsaid";
    await create();
    expect(form()).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("uses a fresh id after a definitive refusal", async () => {
    refusal = "Not now";
    await create();
    expect(formText()).toContain(refusal);
    const first = last()?.clientId;
    refusal = undefined;
    await create();
    expect(last()?.clientId).not.toBe(first);
  });

  it("retries unchanged words only by explicit choice and within seven days", async () => {
    lost = "never";
    await create();
    const first = last()?.clientId;
    await reload();
    expect(formText()).toContain(L("ui.formDrafts.retry"));
    await click(L("ui.formDrafts.retry"));
    expect(last()?.clientId).toBe(first);
    expect(asked).toHaveLength(2);
    expect(form()).toBeNull();
  });

  it("retains expired words across navigation until explicitly discarded", async () => {
    lost = "never";
    await create();
    await reload(() => {
      vi.setSystemTime(Date.now() + 604_800_001);
    });
    const before = fields();
    await go(page === "skills" ? "routines" : "skills");
    await go(page === "skills" ? "skills" : "routines");
    expect(fields()).toStrictEqual(before);
    expect(formText()).toContain(L("ui.formDrafts.another"));
    await click(L("ui.routines.cancel"));
    await reload();
    expect(form()).toBeNull();
  });

  it("keeps expired words and requires a separate creation", async () => {
    lost = "never";
    await create();
    const first = last()?.clientId;
    await reload(() => {
      vi.setSystemTime(Date.now() + 604_800_000);
    });
    expect(formText()).toContain(L("ui.formDrafts.duplicate"));
    expect(formText()).not.toContain(L("ui.formDrafts.retry"));
    await click(L("ui.formDrafts.another"));
    expect(last()?.clientId).not.toBe(first);
    expect(form()).toBeNull();
  });
});

describe("desktop recovery", () => {
  beforeEach(async () => {
    Object.assign(window, { tucanoDesktop: {} });
    location.hash = "#/skills";
    await start();
  });

  it("keeps only form fields and purges a waiting draft after access loss", async () => {
    await writeSkill();
    expect(disk.get(DESKTOP_KEY)).toContain("List the decisions");
    expect(tab.has(KEY)).toBeFalsy();
    lost = "never";
    await createSkill();
    expect(disk.get(DESKTOP_KEY)).toContain(last()?.clientId);
    await leave();
    location.hash = "#/routines";
    await start();
    role = "member";
    await settle(() => {
      hears({ former: [], people: [person(you, role)], type: "people" });
    });
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
    role = "admin";
    await reload();
    await go("skills");
    expect(form()).toBeNull();
  });

  it("keeps a moved draft until its newly opened DM is announced and removed", async () => {
    await go("routines");
    await writeRoutine();
    await click("Books", form()!);
    lost = "never";
    await createRoutine();
    await reload();
    await click("Desk", form()!);
    expect(form()).not.toBeNull();
    expect(disk.get(DESKTOP_KEY)).toContain("Watering");
    await settle(() => {
      hears({
        conversation: {
          ...DM,
          id: "dm-books",
          name: "books",
          members: ["books"],
          owner: you,
        },
        type: "conversation",
      });
    });
    expect(form()).not.toBeNull();
    expect(disk.get(DESKTOP_KEY)).toContain("Watering");
    expect(disk.get(DESKTOP_KEY)).not.toContain("unlistedDm");
    await settle(() => {
      hears({ id: "dm-books", type: "conversation_removed" });
    });
    expect(form()).toBeNull();
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
  });

  it.each(["agent", "channel", "role"])(
    "clears a moved pending draft after losing the original %s",
    async (loss) => {
      await go("routines");
      await writeRoutine();
      if (loss !== "agent") {
        await click(L("ui.routines.channels"));
      }
      lost = "never";
      await createRoutine();
      await reload();
      if (loss !== "agent") {
        await click(L("ui.routines.justForMe"));
      }
      await click("Books", form()!);
      expect(form()).not.toBeNull();
      lists = "later";
      await settle(() => {
        if (loss === "agent") {
          hears({ id: SEEDS.agentId, type: "agent_removed" });
        } else if (loss === "channel") {
          hears({ id: GARDEN.id, type: "conversation_removed" });
        } else {
          role = "member";
          hears({ former: [], people: [person(you, role)], type: "people" });
        }
      });
      expect(form()).toBeNull();
      expect(disk.has(DESKTOP_KEY)).toBeFalsy();
    }
  );

  it.each(["whenAServiceCalls", "whenItGoesQuiet", "whenSomethingNewShowsUp"])(
    "restores the local trigger mode %s without silently scheduling a clock",
    async (key) => {
      await go("routines");
      localWorkspace = true;
      await reload();
      await writeRoutine();
      const label = L(`ui.routines.${key}`);
      await click(label);
      await reload();
      const chosen = [
        ...form()!.querySelectorAll('[role="radio"][aria-checked="true"]'),
      ].map((item) => item.textContent);
      expect(chosen).toContain(label);
      expect(
        form()!
          .querySelector(".form-foot .btn--primary")
          ?.hasAttribute("disabled")
      ).toBe(key !== "whenItGoesQuiet");
    }
  );

  it("suggests a late connector when changing a new poll interval", async () => {
    await go("routines");
    localWorkspace = true;
    await reload();
    await writeRoutine();
    const connector = store.getState().connectors[0]!;
    await settle(() => {
      hears({ id: connector.id, type: "connector_removed" });
    });
    await click(L("ui.routines.whenSomethingNewShowsUp"));
    await settle(() => {
      hears({ connector, type: "connector" });
    });
    await click("5 min", form()!);
    await click("15 min", document.body);
    await createRoutine();
    expect(last()?.routine?.trigger).toMatchObject({
      connectorId: connector.id,
      everyMinutes: 15,
      tool: "list",
    });
  });

  describe("a local poll after restart", () => {
    beforeEach(async () => {
      localWorkspace = true;
      routineChanges(SEEDS.id, {
        trigger: {
          kind: "poll",
          connectorId: "private-connector",
          tool: "list",
          everyMinutes: 30,
          args: { label: "private-filter" },
        },
      });
      await go("routines");
      await reload();
      await openRoutine();
    });

    it("closes an untouched editor", async () => {
      expect(form()).not.toBeNull();
      await reload();
      expect(form()).toBeNull();
    });

    it("closes an edit reverted to its original arguments", async () => {
      await type("textarea.mono", '{"label":"different"}');
      await type("textarea.mono", '{"label":"private-filter"}');
      await reload();
      expect(form()).toBeNull();
    });

    it("requires setup when a legacy draft has no poll comparison data", async () => {
      await type("textarea.mono", '{"label":"different"}');
      await reload(() => {
        const old = disk.get(DESKTOP_KEY)!;
        disk.set(
          DESKTOP_KEY,
          old
            .replace('"needsPollSetup":false,', "")
            .replace(/,"revision":"[\da-f-]+"/u, "")
        );
      });
      expect(
        form()
          ?.querySelector(".form-foot .btn--primary")
          ?.hasAttribute("disabled")
      ).toBeTruthy();
    });

    it("closes a saved edit whose reply was lost", async () => {
      await type("textarea", "Check the garden.");
      lost = "done";
      await click(L("ui.routines.save"));
      expect(routines[0]?.prompt).toBe("Check the garden.");
      expect(disk.get(DESKTOP_KEY)).not.toContain("private-filter");
      expect(disk.get(DESKTOP_KEY)).not.toContain("private-connector");
      await reload();
      expect(form()).toBeNull();
      expect(asked).toHaveLength(1);
    });

    it("requires setup again for unsaved arguments without storing them", async () => {
      await type("textarea.mono", '{"label":"local-filter"}');
      expect(disk.get(DESKTOP_KEY)).not.toContain("local-filter");
      await reload();
      expect(form()).not.toBeNull();
      expect(
        form()
          ?.querySelector(".form-foot .btn--primary")
          ?.hasAttribute("disabled")
      ).toBeTruthy();
      expect(formText()).not.toContain(ROUTINE_CHANGED);
    });

    it("keeps an incomplete poll unconfigured when the interval changes", async () => {
      await type("textarea.mono", '{"label":"different"}');
      await reload();
      await click("5 min", form()!);
      await click("15 min", document.body);
      expect(formText()).toContain("15 min");
      expect(formText()).toContain(L("ui.routines.pickAConnector"));
      setupRequired();
      expect(asked).toHaveLength(0);
    });

    it("keeps an incomplete poll unconfigured when returning from another mode", async () => {
      await type("textarea.mono", '{"label":"different"}');
      await reload();
      await click(L("ui.routines.whenItGoesQuiet"));
      await click(L("ui.routines.whenSomethingNewShowsUp"));
      expect(formText()).toContain(L("ui.routines.pickAConnector"));
      setupRequired();
    });

    it.each(["navigate", "restart"])(
      "keeps an incomplete poll unconfigured after leaving in quiet mode (%s)",
      async (action) => {
        await type("textarea.mono", '{"label":"different"}');
        await reload();
        await click(L("ui.routines.whenItGoesQuiet"));
        if (action === "restart") {
          await reload();
        } else {
          await settle(() => {
            store.navigate({ kind: "conversation", id: GARDEN.id });
          });
          await go("routines");
        }
        await click(L("ui.routines.whenSomethingNewShowsUp"));
        expect(formText()).toContain(L("ui.routines.pickAConnector"));
        setupRequired();
      }
    );

    it("requires an explicit tool after choosing the restored poll connector", async () => {
      await type("textarea.mono", '{"label":"different"}');
      await reload();
      await click(L("ui.routines.pickAConnector"), form()!);
      await click("Garden", document.body);
      setupRequired();
      await click("5 min", form()!);
      await click("15 min", document.body);
      setupRequired();
      await click(L("ui.routines.pickATool"), form()!);
      await click("list", document.body);
      await type("textarea.mono", '{"label":"chosen"}');
      await click(L("ui.routines.save"));
      expect(last()?.routine?.trigger).toMatchObject({
        connectorId: "private-connector",
        tool: "list",
        everyMinutes: 15,
        args: { label: "chosen" },
      });
    });

    it("recognizes a saved change to the arguments alone", async () => {
      await type("textarea.mono", '{"label":"new-filter"}');
      lost = "done";
      await click(L("ui.routines.save"));
      expect(routines[0]?.trigger).toMatchObject({
        args: { label: "new-filter" },
      });
      expect(disk.get(DESKTOP_KEY)).not.toContain("new-filter");
      await reload();
      expect(form()).toBeNull();
    });

    it("never combines new text with old arguments after a lost send", async () => {
      await type(".form-title", "New name");
      await type("textarea.mono", '{"label":"new-filter"}');
      lost = "never";
      await click(L("ui.routines.save"));
      await reload();
      expect(fields()).toContain("New name");
      expect(
        form()
          ?.querySelector(".form-foot .btn--primary")
          ?.hasAttribute("disabled")
      ).toBeTruthy();
      expect(formText()).not.toContain(ROUTINE_CHANGED);
    });

    it.each([true, false])(
      "warns about a changed poll only with local edits (edited: %s)",
      async (edited) => {
        if (edited) {
          await type(".form-title", "New name");
        }
        await reload(() => {
          const trigger = routines[0]?.trigger;
          if (trigger?.kind === "poll") {
            routineChanges(SEEDS.id, {
              trigger: {
                ...trigger,
                revision: crypto.randomUUID(),
                everyMinutes: 10,
              },
            });
          }
        });
        expect(form() !== null).toBe(edited);
        expect(fields().includes("New name")).toBe(edited);
        expect(formText().includes(ROUTINE_CHANGED)).toBe(edited);
      }
    );

    it("keeps later text and warns only about a real outside edit", async () => {
      await type("textarea", "Check the garden.");
      lost = "done";
      await click(L("ui.routines.save"));
      await type("textarea", "Check for frost.");
      await reload();
      expect(fields()).toContain("Check for frost.");
      expect(formText()).not.toContain(ROUTINE_CHANGED);
      await reload(() => {
        routineChanges(SEEDS.id, { prompt: "Someone else's" });
      });
      expect(fields()).toContain("Check for frost.");
      expect(formText()).toContain(ROUTINE_CHANGED);
    });
  });

  it("keeps an unsent desktop draft through navigation until discarded", async () => {
    await writeSkill();
    await go("routines");
    expect(disk.get(DESKTOP_KEY)).toContain("List the decisions");
    await go("skills");
    expect(fields()).toStrictEqual(NEW_SKILL);
    await click(L("ui.skills.skillForm.cancel"));
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
  });

  it("erases an inactive routine when its agent is removed", async () => {
    await go("routines");
    await openRoutine();
    await type("textarea", "Keep this private.");
    await leave();
    location.hash = "#/skills";
    await start();
    expect(disk.get(DESKTOP_KEY)).toContain("Keep this private.");
    lists = "later";
    await settle(() => {
      hears({ id: SEEDS.agentId, type: "agent_removed" });
    });
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
  });

  it("discards the previous server's text even for the same person", async () => {
    await writeSkill();
    await reload(() => {
      location.pathname = "/another/";
    });
    expect(form()).toBeNull();
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
    location.pathname = "/";
  });

  it("purges a detached reference after role loss without an editor", async () => {
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await type("textarea", "Other text");
    await click(L("ui.formDrafts.another"));
    expect(disk.get(DESKTOP_KEY)).toContain("form1:");
    await go("routines");
    role = "member";
    await settle(() => {
      hears({ former: [], people: [person(you, role)], type: "people" });
    });
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
  });

  it("removes a detached reference at sign-out", async () => {
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await type("textarea", "Other text");
    await click(L("ui.formDrafts.another"));
    expect(disk.get(DESKTOP_KEY)).toContain("form1:");
    expect(disk.get(DESKTOP_KEY)).not.toContain("Other text");
    await hear("tucano:signed-out");
    await hear("pagehide");
    expect(disk.has(DESKTOP_KEY)).toBeFalsy();
  });
});

describe("a skill being written as the page starts over", () => {
  beforeEach(async () => {
    location.hash = "#/skills";
    await start();
  });

  it("comes back in its window, with who follows it, and is saved from there", async () => {
    await writeSkill();
    await click(L("ui.skills.skillPeople.selectedAgents"));
    await reload();
    expect(fields()).toStrictEqual(NEW_SKILL);
    // Out of the tab as soon as the page knows who it is.
    expect(tab.has(KEY)).toBeFalsy();
    await reload();
    expect(fields()).toStrictEqual(NEW_SKILL);
    await createSkill();
    expect(form()).toBeNull();
    expect(last()?.skill).toMatchObject({ name: NEW_SKILL[0] });
    expect(last()?.skill?.agents).toStrictEqual(["desk", "books"]);
    await reload();
    expect(form()).toBeNull();
  });

  it("comes back over the one it changes", async () => {
    await openSkill("List what is late.");
    await reload();
    expect(formText()).toContain("Edit weekly");
    expect(fields()[2]).toBe("List what is late.");
    expect(formText()).not.toContain(SKILL_CHANGED);
    await saveOpenSkill();
    expect(form()).toBeNull();
    expect(last()).toMatchObject({ expectedAt: 10, skill: { id: "weekly" } });
    expect(last()?.clientId).toBeUndefined();
  });

  it("waits for its own page when the tab opens on another one", async () => {
    await writeSkill();
    await leave();
    location.hash = "#/routines";
    await start();
    expect(form()).toBeNull();
    await reload();
    expect(form()).toBeNull();
    await go("skills");
    expect(fields()).toStrictEqual(NEW_SKILL);
  });

  it("doesn't come back once its window is closed, also while the line is down", async () => {
    await writeSkill();
    await click(L("ui.skills.skillForm.cancel"));
    await reload();
    expect(form()).toBeNull();
    await writeSkill();
    await hear("tucano:reloading");
    expect(tab.get(KEY)).toContain("List the decisions.");
    await click(L("ui.skills.skillForm.cancel"));
    await reload();
    expect(form()).toBeNull();
  });

  it("doesn't come back once the person went to another page", async () => {
    await writeSkill();
    await go("routines");
    await go("skills");
    expect(form()).toBeNull();
  });

  it("doesn't come back when nothing was typed", async () => {
    await click(L("ui.skills.newSkill"));
    await reload();
    expect(form()).toBeNull();
    await openSkill();
    await reload(() => {
      skillChanges("weekly", { body: "Someone else's" });
    });
    expect(form()).toBeNull();
  });

  it("doesn't come back when it was saved and the answer was lost", async () => {
    await writeSkill();
    lost = "done";
    await createSkill();
    await reload();
    expect(form()).toBeNull();
    expect(skills).toHaveLength(2);
    await openSkill("List what is late.");
    lost = "done";
    await saveOpenSkill();
    await reload();
    expect(form()).toBeNull();
    expect(skills).toHaveLength(2);
  });

  it.each([{ body: "Someone else's" }, { state: "archived" }] as const)(
    "doesn't come back over what someone else did to what its save made: %o",
    async (to) => {
      await writeSkill();
      lost = "done";
      await createSkill();
      await reload(() => {
        skillChanges(skills[1]!.id, to);
      });
      expect(form()).toBeNull();
      expect(skills[1]).toMatchObject(to);
    }
  );

  it("doesn't take what its save made out of the archive with what was typed since", async () => {
    await writeSkill();
    lost = "done";
    await createSkill();
    await type("textarea", "List only the doubts.");
    await reload(() => {
      skillChanges(skills[1]!.id, { state: "archived" });
    });
    expect(fields()[2]).toBe("List only the doubts.");
    await saveOpenSkill();
    expect(formText()).toContain("This page changed");
    expect(skills).toHaveLength(2);
    expect(skills[1]).toMatchObject({
      body: "List the decisions.",
      state: "archived",
    });
  });

  it("comes back when the save never got there, and goes with the same id", async () => {
    await writeSkill();
    lost = "never";
    await createSkill();
    const first = last()?.clientId;
    await reload();
    expect(fields()).toStrictEqual(NEW_SKILL);
    // It gets there after all, a moment after the page read what there was.
    saveSkill(last()!.skill!, undefined, first);
    await click(L("ui.formDrafts.retry"));
    expect(asked).toHaveLength(1);
    expect(first).toMatch(/^form1:/u);
    expect(last()?.clientId).toBe(first);
    expect(form()).toBeNull();
    expect(skills).toHaveLength(2);
  });

  it("makes no other one of what was typed after a save whose answer was lost", async () => {
    await writeSkill();
    lost = "done";
    await createSkill();
    await type("textarea", "List the decisions and the doubts.");
    await reload();
    expect(formText()).toContain("Edit Meeting notes");
    expect(formText()).not.toContain(SKILL_CHANGED);
    // The answer to a change is lost too, with more typed since.
    lost = "done";
    await saveOpenSkill();
    await type("textarea", "List only the doubts.");
    await reload();
    expect(formText()).not.toContain(SKILL_CHANGED);
    await saveOpenSkill();
    expect(form()).toBeNull();
    expect(skills.map((k) => k.body)).toStrictEqual([
      WEEKLY.body,
      "List only the doubts.",
    ]);
  });

  it("is still a new one when an older one has the same words", async () => {
    await click(L("ui.skills.newSkill"));
    await type(".grid2 .field:nth-child(1) input", WEEKLY.name);
    await type(".grid2 .field:nth-child(2) input", WEEKLY.description);
    await type("textarea", WEEKLY.body);
    await createSkill();
    expect(formText()).toContain("There is one with this name");
    await type(".grid2 .field:nth-child(1) input", "monthly");
    await reload();
    expect(formText()).toContain("New skill");
    await createSkill();
    expect(form()).toBeNull();
    expect(skills.map((k) => k.name)).toStrictEqual(["weekly", "monthly"]);
  });

  it("is never taken for one just like it that another administrator made", async () => {
    await writeSkill();
    lost = "never";
    await createSkill();
    await type("textarea", "List the decisions and the doubts.");
    const theirs = last()!.skill!;
    await reload(() => {
      saveSkill(theirs, undefined, "from-their-page");
    });
    expect(formText()).toContain("New skill");
    expect(fields()[2]).toBe("List the decisions and the doubts.");
    await click(L("ui.formDrafts.another"));
    expect(formText()).toContain("There is one with this name");
    await type(".grid2 .field:nth-child(1) input", "Our notes");
    await createSkill();
    expect(form()).toBeNull();
    expect(skills.map((k) => k.body)).toStrictEqual([
      WEEKLY.body,
      "List the decisions.",
      "List the decisions and the doubts.",
    ]);
  });

  it.each(["never", "not yet"] as const)(
    "comes back as a new one when the server says %s what its save made",
    async (then) => {
      says = then;
      await writeSkill();
      lost = "done";
      await createSkill();
      await reload();
      expect(fields()).toStrictEqual(NEW_SKILL);
      // The same words go with the same id, and make nothing.
      await click(L("ui.formDrafts.retry"));
      expect(form()).toBeNull();
      expect(skills).toHaveLength(2);
    }
  );

  it("waits to know what its save made, through another reload too", async () => {
    says = "later";
    await writeSkill();
    lost = "done";
    await createSkill();
    await type("textarea", "List only the doubts.");
    await reload();
    expect(form()).toBeNull();
    await reload();
    expect(form()).toBeNull();
    await settle(say);
    expect(formText()).toContain("Edit Meeting notes");
    expect(fields()[2]).toBe("List only the doubts.");
    await saveOpenSkill();
    expect(form()).toBeNull();
    expect(skills.map((k) => k.body)).toStrictEqual([
      WEEKLY.body,
      "List only the doubts.",
    ]);
  });

  it("tracks the first receipt independently after an explicit second creation", async () => {
    await writeSkill();
    lost = "never";
    await createSkill();
    const first = last()!;
    await reload();
    await type(".grid2 .field:nth-child(1) input", "Our notes");
    await click(L("ui.formDrafts.another"));
    expect(last()?.clientId).not.toBe(first.clientId);
    expect(form()).toBeNull();
    await reload(() => {
      expect(tab.get(KEY)).toContain(first.clientId);
      expect(tab.get(KEY)).not.toContain("List the decisions");
    });
    saveSkill(first.skill!, undefined, first.clientId);
    await settle(() => {
      hears({ type: "skills_changed" });
    });
    const notices = () =>
      store
        .getState()
        .toasts.filter((t) => t.text === L("ui.formDrafts.foundSkill"));
    expect(notices()).toHaveLength(1);
    await settle(() => {
      hears({ type: "skills_changed" });
    });
    expect(notices()).toHaveLength(1);
    await settle(() => {
      notices()[0]?.action?.run();
    });
    expect(store.getState().view).toMatchObject({
      kind: "skills",
      id: skills[2]!.id,
    });
    expect(form()).toBeNull();
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("waits for the window that was opened meanwhile to close", async () => {
    says = "later";
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await openSkill("List what is late.");
    await settle(say);
    expect(fields()[2]).toBe("List what is late.");
    await saveOpenSkill();
    expect(skills.map((k) => k.body)).toStrictEqual(["List what is late."]);
    expect(formText()).toContain("New skill");
    expect(fields()).toStrictEqual(NEW_SKILL);
    // Closed, it is gone.
    await click(L("ui.skills.skillForm.cancel"));
    expect(form()).toBeNull();
    await go("routines");
    await go("skills");
    expect(form()).toBeNull();
  });

  it("comes back after another window that a second reload caught open", async () => {
    says = "later";
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await openSkill("List what is late.");
    await reload();
    await settle(say);
    await reload();
    expect(fields()[2]).toBe("List what is late.");
    await saveOpenSkill();
    expect(form()).toBeNull();
    // Nothing typed in this one, which leaves nothing to come back.
    await click(L("ui.skills.newSkill"));
    await reload();
    expect(form()).toBeNull();
    await settle(say);
    expect(fields()).toStrictEqual(NEW_SKILL);
  });

  it("comes back after another one that has nothing left to save", async () => {
    says = "later";
    await writeSkill();
    await type(".grid2 .field:nth-child(1) input", "Our notes");
    lost = "never";
    await createSkill();
    await reload();
    await writeSkill();
    lost = "done";
    await createSkill();
    await reload();
    await click(L("ui.skills.newSkill"));
    await settle(say);
    expect(fields()).toStrictEqual(["", "", ""]);
    await click(L("ui.skills.skillForm.cancel"));
    expect(fields()).toStrictEqual(["Our notes", ...NEW_SKILL.slice(1)]);
  });

  it("isn't shown to who came, or once signed out, before what its save made is known", async () => {
    says = "later";
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    you = "ivy";
    await act(store.start);
    await settle(say);
    expect(form()).toBeNull();
    you = "fern";
    await act(store.start);
    await settle();
    expect(form()).toBeNull();
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await hear("tucano:signed-out");
    await settle(say);
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("says that someone else changed it meanwhile, and only then goes over it", async () => {
    await openSkill("List what is late.");
    await reload(() => {
      skillChanges("weekly", { body: "Someone else's" });
    });
    expect(fields()[2]).toBe("List what is late.");
    expect(formText()).toContain(SKILL_CHANGED);
    await reload();
    expect(formText()).toContain(SKILL_CHANGED);
    // One that they make now is refused, as in any open window.
    skillChanges("weekly", { body: "Someone else's again" });
    await saveOpenSkill();
    expect(skills[0]?.body).toBe("Someone else's again");
    expect(formText()).toContain("This page changed");
    await reload();
    await saveOpenSkill();
    expect(form()).toBeNull();
    expect(skills[0]?.body).toBe("List what is late.");
  });

  it("doesn't take one that was archived meanwhile out of the archive", async () => {
    await openSkill("List what is late.");
    await reload(() => {
      skillChanges("weekly", { state: "archived" });
    });
    expect(fields()[2]).toBe("List what is late.");
    expect(formText()).not.toContain(SKILL_CHANGED);
    await saveOpenSkill();
    expect(formText()).toContain("This page changed");
    expect(skills[0]).toMatchObject({ body: WEEKLY.body, state: "archived" });
  });

  it("is never shown to another account, nor kept for it", async () => {
    await writeSkill();
    await reload(() => {
      expect(tab.get(KEY)).toContain("List the decisions.");
      you = "ivy";
    });
    expect(form()).toBeNull();
    expect(tab.has(KEY)).toBeFalsy();
    await go("routines");
    await go("skills");
    expect(form()).toBeNull();
    await reload(() => {
      you = "fern";
    });
    expect(form()).toBeNull();
  });

  it("closes for another account that takes over the same page", async () => {
    await writeSkill();
    you = "ivy";
    await act(store.start);
    await settle();
    expect(form()).toBeNull();
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("stays nowhere once this device is signed out", async () => {
    await writeSkill();
    await hear("tucano:reloading");
    expect(tab.get(KEY)).toContain("List the decisions.");
    await hear("tucano:signed-out");
    expect(tab.has(KEY)).toBeFalsy();
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
    await reload();
    expect(form()).toBeNull();
  });

  it("is gone for someone who can't write skills any more", async () => {
    await openSkill("List what is late.");
    await reload(() => {
      role = "member";
    });
    expect(form()).toBeNull();
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();

    role = "admin";
    await reload();
    await openSkill("List what is late.");
    role = "member";
    const hearsPeople = (): void => {
      const people = [person(you, role), person("oak", "owner")];
      hears({ former: [], people, type: "people" });
    };
    await settle(hearsPeople);
    expect(form()).toBeNull();
    await hear("tucano:reloading");
    expect(tab.has(KEY)).toBeFalsy();
    role = "admin";
    await settle(hearsPeople);
    expect(form()).toBeNull();
  });

  it("leaves the page as it was when the tab has no room, or something else in it", async () => {
    await writeSkill();
    isFull = true;
    await hear("tucano:reloading");
    expect(fields()).toStrictEqual(NEW_SKILL);
    await reload();
    expect(form()).toBeNull();
    isFull = false;
    const account = JSON.stringify(["", "fern"]);
    for (const kept of [
      "not JSON",
      "null",
      JSON.stringify({ account }),
      JSON.stringify({ account, routine: 3, skill: { input: "text" } }),
      JSON.stringify({ account, routine: [3], skill: [{ input: "text" }] }),
      JSON.stringify({
        account,
        routine: [{ input: { ...SEEDS, prompt: "Changed", schedule: {} } }],
        skill: [
          { input: { body: "Text", description: "When", name: "A name" } },
        ],
      }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      await reload(() => {
        tab.set(KEY, kept);
      });
      expect(form()).toBeNull();
      expect(at.querySelector(".skill-line")).toBeTruthy();
      expect(tab.has(KEY)).toBeFalsy();
    }
  });
});

describe("a routine being written as the page starts over", () => {
  beforeEach(async () => {
    location.hash = "#/routines";
    await start();
  });

  it("comes back in its window, with when it runs, and is saved from there", async () => {
    await writeRoutine();
    await click(L("ui.routines.monthly"));
    await type("input[type=time]", "10:30");
    await reload();
    expect(fields().slice(0, 2)).toStrictEqual(NEW_ROUTINE);
    expect(tab.has(KEY)).toBeFalsy();
    await createRoutine();
    expect(form()).toBeNull();
    expect(last()?.routine).toMatchObject({
      conversationId: DM.id,
      name: NEW_ROUTINE[0],
      schedule: { monthDay: 10, time: "10:30" },
    });
  });

  it("comes back over the one it changes, as it was when it was opened", async () => {
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await reload(() => {
      // It ran, and someone turned it off.
      routineChanges("seeds", { enabled: false, lastAt: 5 });
    });
    expect(formText()).not.toContain(ROUTINE_CHANGED);
    expect(fields()[1]).toBe("Say what is dry.");
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(last()?.routine).toStrictEqual({
      agentId: "desk",
      conversationId: DM.id,
      enabled: true,
      id: "seeds",
      name: "Seeds",
      prompt: "Say what is dry.",
      schedule: { days: [1, 2, 3, 4, 5], time: "09:00", times: ["09:00"] },
      scope: "me",
      wasEnabled: true,
      wasSchedule: SEEDS.schedule,
    });
  });

  it("comes back with its model put back to the agent's, and asks for that alone", async () => {
    routines = [{ ...SEEDS, model: "gpt-6-luna" }];
    await reload();
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await reload();
    await settle(() => {
      const picker = form()!.querySelector("label.field select")!;
      Object.defineProperty(picker, "value", { value: "" });
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await reload();
    await click(L("ui.routines.save"));
    expect(last()?.routine).toMatchObject({ id: "seeds", model: null });
  });

  it("comes back without asking for the model it had", async () => {
    routines = [{ ...SEEDS, model: "gpt-6-luna" }];
    await reload();
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await reload();
    await click(L("ui.routines.save"));
    expect(last()?.routine).toMatchObject({ prompt: "Say what is dry." });
    expect(last()?.routine).not.toHaveProperty("model");
  });

  // The server leaves it on or off as it is by then.
  it("still lets another request be saved to one whose date passed meanwhile", async () => {
    const schedule = {
      date: "2027-03-10",
      days: [3],
      once: true,
      time: "23:00",
    };
    await reload(() => {
      routineChanges("seeds", { schedule });
    });
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await reload(() => {
      vi.setSystemTime(new Date("2027-03-12T12:00:00Z"));
    });
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines[0]?.prompt).toBe("Say what is dry.");
  });

  it("comes back as a copy, and not once the one it copies is out of reach", async () => {
    await openRoutine("duplicate");
    await type("textarea", "Say what is dry.");
    await reload();
    expect(fields()[1]).toBe("Say what is dry.");
    await reload(() => {
      routines = [];
      location.hash = "#/skills";
    });
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
    await go("routines");
    expect(form()).toBeNull();
  });

  it("doesn't come back when it was closed, or nothing was typed", async () => {
    await writeRoutine();
    await click(L("ui.routines.cancel"));
    await reload();
    expect(form()).toBeNull();
    await click(L("ui.routines.newRoutine"));
    await reload();
    expect(form()).toBeNull();
    await openRoutine();
    await reload(() => {
      routineChanges("seeds", { prompt: "Someone else's" });
    });
    expect(form()).toBeNull();
    // Another agent, and back to the one it had.
    await openRoutine();
    await click("Books", form()!);
    await click("Desk", form()!);
    await reload();
    expect(form()).toBeNull();
  });

  it("is a new one when the one its save made was deleted", async () => {
    await writeRoutine();
    lost = "done";
    await createRoutine();
    await reload(() => {
      routines = [SEEDS];
    });
    expect(formText()).toContain(L("ui.formDrafts.retry"));
    expect(fields().slice(0, 2)).toStrictEqual(NEW_ROUTINE);
  });

  it("doesn't come back when it was saved and the answer was lost, also if it ran since", async () => {
    await writeRoutine();
    await click(L("ui.routines.once"));
    lost = "done";
    await createRoutine();
    await reload(() => {
      routines = routines.map((r) =>
        r.id === "seeds" ? r : { ...r, enabled: false, lastAt: 5 }
      );
    });
    expect(form()).toBeNull();
    expect(routines).toHaveLength(2);
    expect(asked).toHaveLength(1);
  });

  it("comes back when the save never got there, and goes with the same id", async () => {
    await writeRoutine();
    lost = "never";
    await createRoutine();
    const first = last()?.clientId;
    await reload();
    expect(fields().slice(0, 2)).toStrictEqual(NEW_ROUTINE);
    saveRoutine(last()!.routine!, first);
    await click(L("ui.formDrafts.retry"));
    expect(asked).toHaveLength(1);
    expect(first).toMatch(/^form1:/u);
    expect(last()?.clientId).toBe(first);
    expect(form()).toBeNull();
    expect(routines).toHaveLength(2);
  });

  it("may have been saved, for all it says, once a save got no answer before the page started over", async () => {
    await writeRoutine();
    await click("Books", form()!);
    refusal = "Not now";
    await createRoutine();
    expect(formText()).toContain("Not now");
    refusal = undefined;
    isDmLost = true;
    // Refused each time, it wasn't.
    await reload();
    await createRoutine();
    expect(formText()).toContain(NOT_SAVED);
    expect(formText()).not.toContain(MAYBE_SAVED);
    isDmLost = false;
    lost = "never";
    await createRoutine();
    isDmLost = true;
    await reload();
    await click(L("ui.formDrafts.retry"));
    expect(formText()).toContain(MAYBE_SAVED);
    expect(formText()).not.toContain(NOT_SAVED);
    isDmLost = false;
    await click(L("ui.formDrafts.retry"));
    expect(form()).toBeNull();
    expect(routines).toHaveLength(2);
  });

  // Left out by an earlier version of the page, or something else in its place.
  it.each(["", '"unanswered":"all",', '"unanswered":[1],'])(
    "may have been saved when the tab doesn't say what was refused: %s",
    async (instead) => {
      await writeRoutine();
      await click("Books", form()!);
      lost = "never";
      await createRoutine();

      isDmLost = true;
      await reload(() => {
        const kept = tab.get(KEY)!;
        expect(kept).toContain('"unanswered":[');
        tab.set(KEY, kept.replace('"unanswered":[', `${instead}"other":[`));
      });
      expect(fields().slice(0, 2)).toStrictEqual(NEW_ROUTINE);
      await click(L("ui.formDrafts.retry"));
      expect(formText()).toContain(MAYBE_SAVED);
      expect(formText()).not.toContain(NOT_SAVED);
    }
  );

  it("makes no other one of what was typed after a save whose answer was lost", async () => {
    await writeRoutine();
    // The days as they were picked, which the server puts in order.
    const monday = form()!.querySelector(".days button:nth-child(2)")!;
    for (const day of [monday, monday]) {
      // oxlint-disable-next-line no-await-in-loop -- one click after another
      await settle(() => {
        day.dispatchEvent(new window.Event("click", { bubbles: true }));
      });
    }
    lost = "done";
    await createRoutine();
    await type("textarea", "Say what is dry, and where.");
    await reload();
    expect(formText()).not.toContain(ROUTINE_CHANGED);
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.prompt)).toStrictEqual([
      SEEDS.prompt,
      "Say what is dry, and where.",
    ]);
  });

  it("is still a new one when an older one has the same words", async () => {
    await writeRoutine();
    await createRoutine();
    expect(routines).toHaveLength(2);
    // The page has it by now.
    await reload();
    expect(form()).toBeNull();
    await writeRoutine();
    lost = "never";
    await createRoutine();
    await reload();
    expect(formText()).toContain(L("ui.formDrafts.retry"));
    await type("textarea", "Say what is wet.");
    await reload();
    await click(L("ui.formDrafts.another"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.prompt)).toStrictEqual([
      SEEDS.prompt,
      "Say what is dry.",
      "Say what is wet.",
    ]);
  });

  it("is never taken for a newer one just like it that another tab made", async () => {
    await writeRoutine();
    lost = "done";
    await createRoutine();
    await type("textarea", "Say what is dry, and where.");
    const same = last()!.routine!;
    await reload(() => {
      saveRoutine(same, "from-the-other-tab");
    });
    expect(formText()).not.toContain(ROUTINE_CHANGED);
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.prompt)).toStrictEqual([
      SEEDS.prompt,
      "Say what is dry, and where.",
      "Say what is dry.",
    ]);

    await writeRoutine();
    await click(L("ui.routines.channels"));
    await click(L("ui.routines.letMeKnow"));
    lost = "never";
    await createRoutine();
    await type("textarea", "Say what is wet.");
    const channels = last()!.routine!;
    asked = [];
    await reload(() => {
      saveRoutine(channels, "from-the-other-tab-again");
    });
    expect(asked).toStrictEqual([]);
    expect(formText()).toContain(L("ui.formDrafts.duplicate"));
    await click(L("ui.formDrafts.another"));
    expect(form()).toBeNull();
    expect(routines.slice(3).map((r) => r.prompt)).toStrictEqual([
      "Say what is dry.",
      "Say what is wet.",
    ]);
    expect(last()).toStrictEqual({ id: routines[4]?.id, on: true });
  });

  it("checks the first creation before creating another and preserves later words", async () => {
    await writeRoutine();
    lost = "never";
    await createRoutine();
    const first = last()!;
    await reload();
    await type("textarea", "Say what is wet.");
    saveRoutine(first.routine!, first.clientId);
    await click(L("ui.formDrafts.another"));
    expect(asked).toHaveLength(1);
    expect(fields()[1]).toBe("Say what is wet.");
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.prompt)).toStrictEqual([
      SEEDS.prompt,
      "Say what is wet.",
    ]);
  });

  it("asks to be told of its runs when only that was left of a save", async () => {
    await writeRoutine();
    await click(L("ui.routines.channels"));
    lost = "done";
    await createRoutine();
    await reload();
    expect(form()).toBeNull();
    // Not asked for.
    expect(asked.map(([method]) => method)).toStrictEqual(["saveRoutine"]);

    asked = [];
    await click(L("ui.routines.newRoutine"));
    await type(".form-title", "Watering with a notice");
    await type("textarea", NEW_ROUTINE[1]!);
    await click(L("ui.routines.channels"));
    await click(L("ui.routines.letMeKnow"));
    await reload();
    expect(
      form()?.querySelector("[role=switch]")?.getAttribute("aria-checked")
    ).toBe("true");
    lost = "done";
    await createRoutine();
    await reload();
    expect(form()).toBeNull();
    expect(asked.map(([method]) => method)).toStrictEqual([
      "saveRoutine",
      "watchRoutine",
    ]);
    expect(last()).toStrictEqual({ id: routines[2]?.id, on: true });
  });

  it("asks for nothing while someone else has the page", async () => {
    says = "later";
    await writeRoutine();
    await click(L("ui.routines.channels"));
    await click(L("ui.routines.letMeKnow"));
    lost = "done";
    await createRoutine();
    await reload();
    asked = [];
    you = "ivy";
    await act(store.start);
    await settle(say);
    expect(asked).toStrictEqual([]);
    you = "fern";
    await act(store.start);
    await settle();
    expect(form()).toBeNull();
    expect(asked).toStrictEqual([]);
  });

  it("doesn't come back over what someone else did to what its save made", async () => {
    await writeRoutine();
    lost = "done";
    await createRoutine();
    await reload(() => {
      routineChanges(routines[1]!.id, { prompt: "Someone else's" });
    });
    expect(form()).toBeNull();
    expect(routines[1]?.prompt).toBe("Someone else's");
  });

  it("creates the channel copy by choice when the personal receipt arrives", async () => {
    await writeRoutine();
    lost = "never";
    await createRoutine();
    const first = last()!;
    await reload();
    await click(L("ui.routines.channels"));
    saveRoutine(first.routine!, first.clientId);
    await click(L("ui.formDrafts.another"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.scope)).toStrictEqual(["me", "me", "channel"]);
    expect(last()?.clientId).not.toBe(first.clientId);
    expect(last()?.routine?.id).toBeUndefined();
  });

  it("requires a separate choice to create for the team after a personal attempt", async () => {
    await writeRoutine();
    lost = "never";
    await createRoutine();
    await reload();
    await click(L("ui.routines.channels"));
    expect(formText()).toContain(L("ui.formDrafts.duplicate"));
    await click(L("ui.formDrafts.another"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.scope)).toStrictEqual(["me", "channel"]);
  });

  it("says that someone else changed it meanwhile", async () => {
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await reload(() => {
      routineChanges("seeds", { prompt: "Someone else's" });
    });
    expect(fields()[1]).toBe("Say what is dry.");
    expect(formText()).toContain(ROUTINE_CHANGED);
    await reload();
    expect(formText()).toContain(ROUTINE_CHANGED);
    lost = "done";
    await click(L("ui.routines.save"));
    await type("textarea", "Say what is wet.");
    await reload();
    expect(formText()).not.toContain(ROUTINE_CHANGED);
  });

  // One that is called has a secret address. Only the desktop app, without
  // PostgreSQL, shows those, so the window is a stand-in here.
  it("stores only form fields on the web and desktop, including for a webhook", async () => {
    await reload(() => {
      routineChanges("seeds", { lastMessageId: "not-in-the-form" });
    });
    await openRoutine();
    await type("textarea", "Say what is dry.");
    await hear("tucano:reloading");
    expect(tab.get(KEY)).toContain("Say what is dry.");
    expect(tab.get(KEY)).not.toContain("not-in-the-form");
    await click(L("ui.routines.cancel"));

    const { stashFormDrafts, useFormDraft, openedRoutine, wordsOfRoutine } =
      await import("../src/renderer/src/form-drafts");
    let write: ReturnType<typeof useFormDraft<"routine">>[1] = noop;
    const Called = (): null => {
      [, write] = useFormDraft("routine");
      return null;
    };
    await settle(() => {
      root.render(<Called />);
    });
    const open = async (trigger?: Routine["trigger"]): Promise<void> => {
      const input = { ...SEEDS, prompt: "Say what is dry." };
      await settle(() => {
        write({
          input: trigger === undefined ? input : { ...input, trigger },
          key: 1,
          sent: new Map(),
          unanswered: new Set(),
          was: "",
        });
      });
      stashFormDrafts();
    };
    await open({ kind: "webhook", token: "a-secret" });
    expect(tab.get(KEY)).toContain("Say what is dry.");
    expect([...tab.values()].join("")).not.toContain("a-secret");
    tab.clear();
    const { setServed } = await import("../src/renderer/src/served");
    setServed({});
    await open();
    expect(tab.has(KEY)).toBeFalsy();
    Object.assign(window, { tucanoDesktop: {} });
    await open({ kind: "webhook", token: "a-secret" });
    expect(disk.get(DESKTOP_KEY)).toContain("Say what is dry.");
    expect(disk.get(DESKTOP_KEY)).not.toContain("a-secret");
    const poll = openedRoutine({
      ...SEEDS,
      trigger: {
        kind: "poll",
        connectorId: "private-connector",
        tool: "list",
        everyMinutes: 5,
        args: { filter: "private-filter" },
      },
    });
    const words = wordsOfRoutine(poll.input);
    poll.sent.set(words, "old-id");
    poll.sent.original = { id: SEEDS.id, words };
    poll.unanswered.add(words);
    await settle(() => {
      write(poll);
    });
    stashFormDrafts();
    expect(disk.get(DESKTOP_KEY)).toContain("old-id");
    expect(disk.get(DESKTOP_KEY)).not.toContain("private-filter");
    expect(disk.get(DESKTOP_KEY)).not.toContain("private-connector");
  });

  it("is never shown to another account", async () => {
    await writeRoutine();
    await reload(() => {
      expect(tab.get(KEY)).toContain("Say what is dry.");
      you = "ivy";
    });
    expect(form()).toBeNull();
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("stays nowhere once this device is signed out", async () => {
    await writeRoutine();
    await hear("tucano:reloading");
    await hear("tucano:signed-out");
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });
});

// A change of what this person may see comes with no routine: the page takes the
// ones it has away, and asks which are still theirs.
const hearPeople = (): void => {
  const people = [
    person(you, role),
    person("oak", "owner"),
    person("ivy", "member"),
  ];
  hears({ former: [], people, type: "people" });
};
const rows = (): number => at.querySelectorAll(".rt-row").length;

// With the page's clock in the test's hands.
const later = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

// What takes the routines off the page until the server says which are theirs.
const NEWS: [string, () => void][] = [
  ["someone comes in", hearPeople],
  [
    "the agents' service changes",
    () => {
      const access = { manage: false, service: "available" } as const;
      hears({ access, type: "agent_access" });
    },
  ],
  [
    "the conversation it runs in changes",
    () => {
      const conversation = { ...DM, archived: true, owner: you };
      hears({ conversation, type: "conversation" });
    },
  ],
];

describe("a routine being written as someone comes into the team", () => {
  beforeEach(async () => {
    location.hash = "#/routines";
    await start();
  });

  it.each(
    NEWS.flatMap(([what, news]) => [
      { how: "edit", news, what },
      { how: "duplicate", news, what },
    ])
  )("stays in its window when $what ($how)", async ({ how, news }) => {
    await openRoutine(how);
    await type("textarea", "Say what is dry.");
    lists = "later";
    await settle(news);
    // The list isn't on the page until it is known to be theirs.
    expect(rows()).toBe(0);
    expect(fields()[1]).toBe("Say what is dry.");
    await settle(sayLists);
    expect(rows()).toBe(1);
    expect(fields()[1]).toBe("Say what is dry.");
  });

  it("is saved from there while the page still asks which routines are theirs", async () => {
    await openRoutine();
    await type("textarea", "Say what is dry.");
    lists = "later";
    await settle(hearPeople);
    refusal = "This routine isn't yours any more";
    await click(L("ui.routines.save"));
    expect(formText()).toContain(refusal);
    refusal = undefined;
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines[0]?.prompt).toBe("Say what is dry.");
  });

  it.each(["edit", "duplicate"])(
    "closes once the server says that it isn't theirs any more (%s)",
    async (how) => {
      await openRoutine(how);
      await type("textarea", "Say what is dry.");
      routines = [];
      await settle(hearPeople);
      expect(form()).toBeNull();
      await hear("tucano:reloading");
      expect(tab.has(KEY)).toBeFalsy();
    }
  );

  it.each([
    { event: { id: DM.id, type: "conversation_removed" }, how: "edit" },
    { event: { id: DM.id, type: "conversation_removed" }, how: "duplicate" },
    { event: { id: SEEDS.agentId, type: "agent_removed" }, how: "edit" },
    { event: { id: SEEDS.agentId, type: "agent_removed" }, how: "duplicate" },
    {
      event: {
        agent: { ...agentOf("desk", "Desk"), archived: true },
        type: "agent",
      },
      how: "duplicate",
    },
  ] satisfies { event: CoreEvent; how: string }[])(
    "takes the form away on $event.type while the list is still waiting ($how)",
    async ({ event, how }) => {
      await openRoutine(how);
      await type("textarea", "Say what is dry.");
      if (how === "duplicate") {
        await click("Books", form()!);
        await click(L("ui.routines.channels"));
      }
      expect(form()?.querySelector(".agent-face.is-on")?.textContent).toBe(
        how === "duplicate" ? "Books" : "Desk"
      );
      expect(formText().includes("#garden")).toBe(how === "duplicate");
      lists = "later";
      await settle(hearPeople);
      expect(rows()).toBe(0);
      expect(fields()[1]).toBe("Say what is dry.");
      await settle(() => {
        hears(event);
      });
      expect(form()).toBeNull();
      await hear("tucano:reloading");
      expect(tab.has(KEY)).toBeFalsy();
    }
  );

  it("stays in its window when the page can't read which are theirs, and closes if a later read has it no more", async () => {
    await openRoutine();
    await type("textarea", "Say what is dry.");
    lists = "failing";
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["Date", "clearTimeout", "setTimeout"],
    });
    hearPeople();
    await later(0);
    expect(rows()).toBe(0);
    expect(fields()[1]).toBe("Say what is dry.");
    // It asks again by itself, waiting longer each time.
    await later(2000);
    lists = "now";
    await later(3999);
    expect(rows()).toBe(0);
    await later(1);
    expect(rows()).toBe(1);
    expect(fields()[1]).toBe("Say what is dry.");

    lists = "failing";
    hearPeople();
    await later(0);
    expect(fields()[1]).toBe("Say what is dry.");
    lists = "now";
    routines = [];
    await later(2000);
    expect(form()).toBeNull();
  });

  it("closes when the page is brought up to date without it, after a read that failed", async () => {
    await openRoutine();
    await type("textarea", "Say what is dry.");
    lists = "failing";
    await settle(hearPeople);
    expect(fields()[1]).toBe("Say what is dry.");
    routines = [];
    await act(store.start);
    await settle();
    expect(form()).toBeNull();
  });

  it("comes back after a reload once the page knows which are theirs, over the one its save made", async () => {
    says = "later";
    await openRoutine("duplicate");
    await type("textarea", "Say what is dry.");
    lost = "done";
    await createRoutine();
    await type("textarea", "Say what is late.");
    await reload();
    lists = "later";
    await settle(hearPeople);
    vi.useFakeTimers({
      now: Date.now(),
      toFake: ["Date", "clearTimeout", "setTimeout"],
    });
    say();
    await later(0);
    // Longer than it waits for the list to have what its save made.
    await later(10_000);
    expect(form()).toBeNull();
    vi.useRealTimers();
    await settle(sayLists);
    expect(fields()[1]).toBe("Say what is late.");
    await click(L("ui.routines.save"));
    expect(form()).toBeNull();
    expect(routines.map((r) => r.prompt)).toStrictEqual([
      SEEDS.prompt,
      "Say what is late.",
    ]);
  });
});

describe("a window opened while an earlier one waits for its answer", () => {
  const FORMS = {
    routines: {
      cancel: L("ui.routines.cancel"),
      create: createRoutine,
      open: L("ui.routines.newRoutine"),
      saved: () => routines.length,
      write: writeRoutine,
    },
    skills: {
      cancel: L("ui.skills.skillForm.cancel"),
      create: createSkill,
      open: L("ui.skills.newSkill"),
      saved: () => skills.length,
      write: writeSkill,
    },
  };
  const NO = "Not now";

  it.each([
    ["routines", undefined],
    ["routines", NO],
    ["skills", undefined],
    ["skills", NO],
  ] as const)(
    "stays open, with what is written in it (%s, refused: %s)",
    async (page, no) => {
      const { cancel, create, open, saved, write } = FORMS[page];
      location.hash = `#/${page}`;
      await start();
      await write();
      lost = "late";
      await create();
      await click(cancel);
      expect(form()).toBeNull();
      await click(open);
      await type("textarea", "Another one.");
      refusal = no;
      await settle(answerLate);
      expect(saved()).toBe(no === undefined ? 2 : 1);
      expect(fields()).toContain("Another one.");
      expect(formText()).not.toContain(NO);
      await reload();
      expect(fields()).toContain("Another one.");
      // Its own answer still closes it.
      refusal = undefined;
      lost = "late";
      await click(cancel);
      await click(open);
      await type("input:not([type=time])", "Another name");
      if (page === "skills") {
        await type(".grid2 .field:nth-child(2) input", "At times");
      }
      await type("textarea", "Another one.");
      await create();
      expect(fields()).toContain("Another one.");
      await settle(answerLate);
      expect(form()).toBeNull();
    }
  );

  it("stays open when it is the one that waited for the page to come back", async () => {
    location.hash = "#/skills";
    await start();
    says = "later";
    await writeSkill();
    lost = "never";
    await createSkill();
    await reload();
    await openSkill("List what is late.");
    lost = "late";
    await saveOpenSkill();
    await click(L("ui.skills.skillForm.cancel"));
    await settle(say);
    expect(fields()).toStrictEqual(NEW_SKILL);
    await settle(answerLate);
    expect(skills[0]?.body).toBe("List what is late.");
    expect(fields()).toStrictEqual(NEW_SKILL);
  });
});

// The field they write in. Were its form started again, it would be another one,
// and the keyboard would be on the name.
const box = (): Element | null | undefined => form()?.querySelector("textarea");
const SAVE = L("ui.routines.save");
const TYPED = "Say what is late.";
const texts = (): string[] =>
  location.hash === "#/routines"
    ? routines.map((r) => r.prompt)
    : skills.map((k) => k.body);

const changeRoutine = async (): Promise<void> => {
  await openRoutine();
  await type("textarea", "Say what is dry.");
};
const copyRoutine = async (): Promise<void> => {
  await openRoutine("duplicate");
};
const changeSkill = async (): Promise<void> => {
  await openSkill("List what was late.");
};
// Saved, with its answer on the way.
const save = async (): Promise<void> => {
  lost = "late";
  await click(form()!.querySelector(".btn--primary")!.textContent.trim());
};
const begin = async (open: () => Promise<void>): Promise<void> => {
  const isSkill = open === writeSkill || open === changeSkill;
  location.hash = isSkill ? "#/skills" : "#/routines";
  await start();
  await open();
};
const send = async (open: () => Promise<void>): Promise<void> => {
  await begin(open);
  await save();
};
// The answer comes, and the list that the save changed only after it.
const answered = async (): Promise<void> => {
  lists = "later";
  await settle(answerLate);
};
// With the last key right after it, before React draws by itself.
const answeredMidWord = async (): Promise<void> => {
  await type("textarea", "Say what is");
  lists = "later";
  await act(async () => {
    answerLate();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    press("textarea", TYPED);
  });
};
const listed = async (): Promise<void> => {
  lists = "now";
  await settle(sayLists);
};
const typedSince = async (open: () => Promise<void>): Promise<void> => {
  await send(open);
  await type("textarea", TYPED);
  await answered();
  await listed();
  expect(fields()).toContain(TYPED);
};

describe("what is typed after a save goes, before its answer", () => {
  const LUNA = "gpt-6-luna";
  const TERRA = "gpt-6.1-terra";
  const WAYS = [
    { left: [SEEDS.prompt, TYPED], open: writeRoutine, what: "a routine" },
    { left: [SEEDS.prompt, TYPED], open: copyRoutine, what: "a copy of one" },
    { left: [TYPED], open: changeRoutine, what: "a change to a routine" },
    { left: [WEEKLY.body, TYPED], open: writeSkill, what: "a skill" },
    { left: [TYPED], open: changeSkill, what: "a change to a skill" },
  ];

  it.each(WAYS)(
    "stays in the window, as a change to what was saved: $what",
    async ({ left, open }) => {
      await send(open);
      const before = box();
      await answeredMidWord();
      expect(texts()).toHaveLength(left.length);
      expect(texts()).not.toContain(TYPED);
      expect(fields()).toContain(TYPED);
      await listed();
      expect(fields()).toContain(TYPED);
      expect(box()).toBe(before);
      await click(SAVE);
      expect(form()).toBeNull();
      expect(texts()).toStrictEqual(left);
    }
  );

  it.each(WAYS)(
    "comes back after a reload too, over what was saved: $what",
    async ({ left, open }) => {
      await typedSince(open);
      await reload();
      expect(fields()).toContain(TYPED);
      await click(SAVE);
      expect(form()).toBeNull();
      expect(texts()).toStrictEqual(left);
    }
  );

  it.each(WAYS)(
    "doesn't open again a window that was closed meanwhile: $what",
    async ({ open }) => {
      await send(open);
      await type("textarea", TYPED);
      await click(L("ui.routines.cancel"));
      await answered();
      await listed();
      expect(form()).toBeNull();
      expect(texts()).not.toContain(TYPED);
    }
  );

  it("doesn't keep the window for what the server cleans", async () => {
    await send(writeSkill);
    await type(".grid2 .field:nth-child(1) input", "meeting notes ");
    await type("textarea", "List the decisions.\n\n");
    await answered();
    expect(form()).toBeNull();
    await leave();
    await send(changeRoutine);
    await type("textarea", "Say what is dry. ");
    await answered();
    expect(form()).toBeNull();
  });

  it("is a change to the routine as it was saved, which may run meanwhile", async () => {
    const schedule = {
      date: "2027-03-10",
      days: [3],
      once: true,
      time: "23:00",
    };
    routineChanges("seeds", { schedule });
    await typedSince(changeRoutine);
    vi.setSystemTime(new Date("2027-03-12T12:00:00Z"));
    await type("textarea", "Say what is wet.");
    await click(SAVE);
    expect(form()).toBeNull();
    expect(last()?.routine).toMatchObject({
      prompt: "Say what is wet.",
      wasEnabled: true,
      wasSchedule: schedule,
    });
  });

  it.each([
    { open: changeRoutine, says_: ROUTINE_CHANGED, what: "a routine" },
    { open: changeSkill, says_: SKILL_CHANGED, what: "a skill" },
  ])(
    "no longer says that someone else changed $what, once saved over that",
    async ({ open, says_ }) => {
      await begin(open);
      await reload(() => {
        routineChanges("seeds", { prompt: "Someone else's" });
        skillChanges("weekly", { body: "Someone else's" });
      });
      expect(formText()).toContain(says_);
      await save();
      await answeredMidWord();
      await listed();
      expect(fields()).toContain(TYPED);
      expect(formText()).not.toContain(says_);
    }
  );

  it("stays when the page had asked for its routines before the save", async () => {
    await send(writeRoutine);
    await type("textarea", TYPED);
    lists = "later";
    await settle(hearPeople);
    isTold = false;
    await answered();
    await listed();
    expect(fields()).toContain(TYPED);
  });

  it("closes with the place of the copy, and not with the place of what it copied", async () => {
    await typedSince(async () => {
      await copyRoutine();
      await click("Books", form()!);
      await click(L("ui.routines.channels"));
    });
    await settle(() => {
      hears({ id: DM.id, type: "conversation_removed" });
    });
    expect(fields()).toContain(TYPED);
    lists = "later";
    await settle(() => {
      hears({ id: GARDEN.id, type: "conversation_removed" });
    });
    expect(form()).toBeNull();
  });

  it.each([
    { left: LUNA, now: null, saved: LUNA, sent: null, what: "another's pick" },
    { left: TERRA, now: TERRA, saved: LUNA, sent: null, what: "a pick since" },
    { left: null, now: null, saved: LUNA, sent: LUNA, what: "one taken away" },
  ])(
    "goes on from the model it was saved with: $what",
    async ({ left, now, saved, sent }) => {
      await start();
      const { leftOfRoutine, openedRoutine } =
        await import("../src/renderer/src/form-drafts");
      expect(
        leftOfRoutine(
          openedRoutine({ ...SEEDS, model: now, prompt: TYPED }),
          { ...SEEDS, model: sent },
          { ...SEEDS, model: saved }
        )?.input
      ).toMatchObject({ model: left, prompt: TYPED, wasModel: saved });
    }
  );

  // Only the desktop app, without PostgreSQL, has routines that a call starts.
  it.each([
    { connectorId: "another" },
    { tool: "search" },
    { everyMinutes: 30 },
    { args: { label: "new" } },
  ])(
    "keeps a changed poll configuration during recovery %j",
    async (change) => {
      await start();
      const { setServed } = await import("../src/renderer/src/served");
      const { leftOfRoutine, openedRoutine, settledRoutine, wordsOfRoutine } =
        await import("../src/renderer/src/form-drafts");
      setServed({});
      const trigger = {
        kind: "poll" as const,
        args: { label: "initial" },
        connectorId: "first",
        everyMinutes: 5,
        tool: "list",
      };
      const saved = { ...SEEDS, trigger };
      routines = [saved];
      await settle(hearPeople);
      const local = { ...trigger, ...change };
      const draft = openedRoutine(saved);
      const sent = wordsOfRoutine(saved);
      draft.sent.set(sent, undefined);
      draft.input = { ...saved, trigger: local };
      expect(wordsOfRoutine(draft.input)).not.toBe(sent);
      expect(leftOfRoutine(draft, saved, saved)?.input.trigger).toStrictEqual(
        local
      );
      expect(settledRoutine(draft, new Map())?.input.trigger).toStrictEqual(
        local
      );
    }
  );

  it("keeps the address that a routine was given as it was saved", async () => {
    await start();
    const { setServed } = await import("../src/renderer/src/served");
    const { leftOfRoutine, openedRoutine } =
      await import("../src/renderer/src/form-drafts");
    setServed({});
    const trigger = { kind: "webhook", token: "" } as const;
    const sent = { ...SEEDS, trigger };
    const saved = { ...SEEDS, trigger: { ...trigger, token: "an-address" } };
    const quiet = { kind: "quiet", minutes: 30 } as const;
    const leftOf = (typed: Partial<Routine>) =>
      leftOfRoutine(openedRoutine({ ...sent, ...typed }), sent, saved)?.input;
    expect(leftOf({ prompt: TYPED })?.trigger).toStrictEqual(saved.trigger);
    expect(leftOf({ prompt: TYPED, trigger: quiet })?.trigger).toBe(quiet);
  });

  it("closes once the routine it made isn't theirs any more", async () => {
    await typedSince(writeRoutine);
    routines = [SEEDS];
    await settle(hearPeople);
    expect(form()).toBeNull();
  });

  const channels = L("ui.routines.channels");

  it("disables a ready personal routine while the server is reopening", async () => {
    await begin(writeRoutine);
    const submit = form()!.querySelector(".btn--primary")!;
    expect(submit.hasAttribute("disabled")).toBeFalsy();
    await hear("tucano:reloading");
    expect(submit.hasAttribute("disabled")).toBeTruthy();
  });

  it("drops a personal routine reply when the server starts reopening", async () => {
    await send(writeRoutine);
    await type("textarea", TYPED);
    lists = "later";
    await hear("tucano:reloading");
    await answered();
    expect(
      store.getState().routines.some((r) => r.id === routines[1]!.id)
    ).toBeFalsy();
  });

  it.each([
    "the form closes",
    "the channel is removed",
    "tucano:reloading",
    "tucano:signed-out",
    "admin access is lost",
    "admin access is lost and then restored",
  ])(
    "does not keep a late channel save or change its notice when %s",
    async (how) => {
      await send(async () => {
        await writeRoutine();
        await click(channels);
      });
      await click(L("ui.routines.letMeKnow"));
      await type("textarea", TYPED);
      lists = "later";
      if (how === "the form closes") {
        await click(L("ui.routines.cancel"));
      } else if (how.startsWith("tucano:")) {
        await hear(how);
      } else if (how === "the channel is removed") {
        await settle(() => {
          hears({ id: GARDEN.id, type: "conversation_removed" });
        });
      } else {
        role = "member";
        await settle(hearPeople);
        if (how === "admin access is lost and then restored") {
          role = "admin";
          await settle(hearPeople);
        }
      }
      expect(store.reportAdmin(store.getState())).toBe(
        how !== "admin access is lost"
      );
      await answered();
      const { id } = routines[1]!;
      expect({
        kept: store.getState().routines.some((r) => r.id === id),
        watched: asked.some(([method]) => method === "watchRoutine"),
      }).toStrictEqual({ kept: false, watched: false });
    }
  );

  it.each(["", TYPED])(
    "asks to be told of the runs when that was picked meanwhile, with %o typed too",
    async (typed) => {
      await send(async () => {
        await writeRoutine();
        await click(channels);
      });
      await click(L("ui.routines.letMeKnow"));
      if (typed !== "") {
        await type("textarea", typed);
      }
      await answered();
      expect(form() === null).toBe(typed === "");
      const { id } = routines[1]!;
      expect(asked.at(-1)).toStrictEqual(["watchRoutine", { id, on: true }]);
    }
  );

  // For the team, it would be another routine.
  it("doesn't change who a new routine is for, unless it is refused", async () => {
    await send(writeRoutine);
    await click(channels);
    await type("textarea", TYPED);
    await answered();
    await listed();
    await click(SAVE);
    expect(routines.map((r) => r.scope)).toStrictEqual(["me", "me"]);

    await writeRoutine();
    refusal = "Not now";
    await createRoutine();
    refusal = undefined;
    await click(channels);
    await createRoutine();
    expect(routines.map((r) => r.scope)).toStrictEqual(["me", "me", "channel"]);
  });

  it("wasn't saved, for all it says, when what is typed since isn't", async () => {
    await typedSince(writeRoutine);
    await click("Books", form()!);
    isDmLost = true;
    await click(SAVE);
    expect(formText()).toContain(NOT_SAVED);
    expect(formText()).not.toContain(MAYBE_SAVED);
  });
});

describe("a skill being changed as someone comes into the team", () => {
  beforeEach(async () => {
    location.hash = "#/skills";
    await start();
    await openSkill(TYPED);
  });

  it("stays as it was, with the keyboard in it and why it was refused", async () => {
    refusal = "Not now";
    await saveOpenSkill();
    const before = box();
    lists = "later";
    await settle(hearPeople);
    // The recipes aren't on the page until they are known to be for this person.
    expect(at.textContent).not.toContain(WEEKLY.body);
    expect(fields()[2]).toBe(TYPED);
    expect(formText()).toContain(refusal);
    expect(box()).toBe(before);
    lists = "now";
    await settle(sayLists);
    expect(at.textContent).toContain(WEEKLY.body);
    expect(formText()).toContain(refusal);
    expect(box()).toBe(before);
  });

  it("goes at once for who isn't an administrator any more", async () => {
    role = "member";
    lists = "later";
    await settle(hearPeople);
    expect(form()).toBeNull();
    await hear("tucano:reloading");
    expect(tab.has(KEY)).toBeFalsy();
  });
});
