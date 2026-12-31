// The channels, skills and connected services an agent's page changes
// (src/renderer/src/components/AgentPicks.tsx), with the real store and a
// stand-in for the server that keeps its rules: the revision a skill is saved
// over, and who may change what.
import { parseHTML } from "linkedom";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { NoAnswer } from "../src/renderer/src/rpc-errors";
import { setServed } from "../src/renderer/src/served";
import { toAgent } from "../src/shared/agents";
import { afterChange } from "../src/shared/channel-change";
import type { AddRemove } from "../src/shared/channel-change";
import type {
  ConnectionLevel,
  ConnectionView,
} from "../src/shared/connections";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import { lastFollowerError } from "../src/shared/types";
import type { Agent, Conversation, Person, Skill } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
const kept = new Map<string, string>();
const nothing = (): void => undefined;
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  history: { replaceState: nothing },
  localStorage: { getItem: () => null, removeItem: nothing, setItem: nothing },
  location: { hash: "#/agent/desk", pathname: "/", search: "" },
  matchMedia: () => ({
    addEventListener: nothing,
    matches: false,
    removeEventListener: nothing,
  }),
  sessionStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    removeItem: (key: string) => kept.delete(key),
    setItem: (key: string, value: string) => kept.set(key, value),
  },
  window,
});
Object.assign(document, { hasFocus: () => true, oninput: null });
// Linkedom keeps no focus: what has it here, as in a browser. What is gone, or a
// button that is off, has none.
const focus: { on?: Element } = {};
Object.defineProperty(window.HTMLElement.prototype, "focus", {
  value(this: HTMLElement) {
    focus.on = this;
    this.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  },
});
Object.defineProperty(document, "activeElement", {
  configurable: true,
  get: () => {
    if (focus.on?.hasAttribute("disabled") === true) {
      delete focus.on;
    }
    return focus.on !== undefined && document.body.contains(focus.on)
      ? focus.on
      : document.body;
  },
});
focusShows(window, () => document.activeElement === document.body);

const agentOf = (id: string, more: Partial<Agent> = {}): Agent => ({
  ...toAgent(
    {
      createdAt: 1,
      handle: id,
      id,
      instructions: "",
      name: `Agent ${id}`,
      updatedAt: 1,
      wiki: "none",
    },
    true
  ),
  ...more,
});
const channel = (
  id: string,
  members: string[],
  more: Partial<Conversation> = {}
): Conversation => ({
  createdAt: 1,
  createdBy: "oak",
  id,
  kind: "channel",
  members,
  name: id,
  unread: 0,
  ...more,
});
const skill = (
  id: string,
  agents: string[],
  more: Partial<Skill> = {}
): Skill => ({
  agents,
  body: `Steps of ${id}`,
  createdAt: 1,
  description: `When ${id}`,
  id,
  name: id,
  state: "active",
  updatedAt: 10,
  ...more,
});
const service = (
  name: string,
  given: Record<string, "read" | "write">,
  more: Partial<ConnectionView> = {}
): ConnectionView => ({
  access: Object.entries(given).map(([agentId, level]) => ({
    agentId,
    level,
  })),
  auth: "none",
  checkedAt: 1,
  id: name.toLowerCase(),
  leftOut: 0,
  name,
  origin: `https://${name.toLowerCase()}.example`,
  reads: 1,
  state: "ready",
  writes: 1,
  ...more,
});
const person = (id: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name: `Person ${id}`,
  role,
});

const METHODS: Method[] = [
  "snapshot",
  "connections",
  "listSkills",
  "saveSkill",
  "setChannelMembers",
  "setConnectionAccess",
  "updateAgent",
];
const start = () => ({
  agents: [agentOf("desk"), agentOf("books")],
  channels: [
    channel("buying", ["desk"]),
    channel("money", ["books"]),
    channel("aside", ["books"], { archived: true }),
    channel("two", [], { pair: true, people: [{ id: "fern", since: 1 }] }),
    // Closed, and looked after by someone else: not even an administrator
    // changes it.
    channel("board", ["books"], {
      people: [
        { id: "fern", since: 1 },
        { id: "oak", since: 1 },
      ],
    }),
  ],
  services: [
    service("Bank", { books: "write" }),
    service("CRM", { desk: "write" }),
    service("Mail", { books: "write", desk: "read" }, { state: "signin" }),
    service("Shop", {}),
  ],
  skills: [
    skill("greet", []),
    skill("report", ["books"]),
    skill("shared", ["books", "desk"]),
    skill("only", ["desk"]),
    skill("old", ["books"], { state: "archived" }),
  ],
});
let db = start();
let lost = new Set<string>();
let refused = new Map<string, string>();
// What the server saves without the page hearing of it, nor of its answer.
let unheard = new Set<string>();
// Runs right before the server takes the call, as another person's change.
let before: () => void = nothing;
// The answers to one method that wait for `arrive`, with what the server says
// before them, while the page has none.
let onTheWay: { late: (() => void)[]; of: string } | undefined;
const hold = (of: string): void => {
  onTheWay = { late: [], of };
};
const sent: [string, unknown][] = [];

interface Asked {
  id: number;
  method: string;
  params: never;
}
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (_asked: Asked): void => undefined,
};
const emit = (event: CoreEvent): void => {
  port.onmessage({ data: { event } });
};
Object.assign(window, {
  __TUCANO_WEB__: true,
  tucano: {
    connect: () => {
      const event = new window.Event("message");
      Object.assign(event, {
        data: "core:port",
        ports: [port],
        source: window,
      });
      window.dispatchEvent(event);
    },
    onNavigate: nothing,
    viewing: nothing,
  },
});

const takes = (id: string): void => {
  if (lost.has(id)) {
    throw new NoAnswer();
  }
  const why = refused.get(id);
  if (why !== undefined) {
    throw new Error(why);
  }
};
const heard = (id: string): void => {
  if (unheard.has(id)) {
    throw new NoAnswer();
  }
};
const saveSkill = (p: { expectedAt?: number; skill: Skill }): Skill => {
  takes(p.skill.id);
  const old = db.skills.find((k) => k.id === p.skill.id);
  if (old === undefined || old.updatedAt !== p.expectedAt) {
    throw new Error(L("core.wiki.thisPageChangedSinceItWas"));
  }
  const saved = { ...old, ...p.skill, updatedAt: old.updatedAt + 1 };
  db.skills = db.skills.map((k) => (k.id === saved.id ? saved : k));
  heard(saved.id);
  return structuredClone(saved);
};
const setMembers = (p: AddRemove & { id: string }): void => {
  takes(p.id);
  db.channels = db.channels.map((c) => {
    if (c.id !== p.id) {
      return c;
    }
    const { lead, ...rest } = c;
    const members = afterChange(c.members, p, () => true);
    // Without its lead, only who is mentioned answers.
    return lead !== undefined && !members.includes(lead)
      ? { ...rest, answers: "mention" as const, members }
      : { ...c, members };
  });
  heard(p.id);
  const now = db.channels.find((c) => c.id === p.id);
  if (now !== undefined) {
    const conversation = structuredClone(now);
    const say = (): void => {
      emit({ conversation, type: "conversation" });
    };
    if (onTheWay?.of === "setChannelMembers") {
      onTheWay.late.push(say);
    } else {
      say();
    }
  }
};
const servicesChanged = (): void => {
  emit({ type: "connections" });
};
const setAccess = (p: {
  agentId: string;
  id: string;
  level: ConnectionLevel;
}): void => {
  takes(p.id);
  const { agentId, level } = p;
  db.services = db.services.map((c) => {
    const others = c.access.filter((a) => a.agentId !== agentId);
    const access = level === "none" ? others : [...others, { agentId, level }];
    return c.id === p.id ? { ...c, access } : c;
  });
  heard(p.id);
  if (onTheWay?.of === "setConnectionAccess") {
    onTheWay.late.push(servicesChanged);
  } else {
    servicesChanged();
  }
};
// How many times the page asked what is connected.
let reads = 0;
const connections = (): object => {
  reads += 1;
  takes("connections");
  return {
    callback: "",
    connections: structuredClone(db.services),
    destinations: { domains: [], restricted: false, revision: 0 },
    refused: [],
    signedIn: [],
  };
};
const snapshot = () => ({
  agents: db.agents,
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: db.channels,
  memories: [],
  messages: [],
  people: [person("fern", "admin"), person("oak", "owner")],
  postgres: { methods: METHODS },
  routines: [],
  settings: { language: "en", onboarding: { done: true } },
  skills: db.skills,
  you: "fern",
});
const answers: Record<string, (params: never) => unknown> = {
  connections,
  listSkills: () => structuredClone(db.skills),
  saveSkill,
  setChannelMembers: setMembers,
  setConnectionAccess: setAccess,
  snapshot,
  updateAgent: (params: Partial<Agent>) => {
    takes("desk");
    return { ...agentOf("desk"), ...params };
  },
};
const READS = new Set(["connections", "listSkills", "snapshot"]);
const answerTo = ({ method, params }: Asked): object => {
  if (!READS.has(method)) {
    sent.push([method, params]);
    before();
  }
  try {
    return { result: answers[method]?.(params) };
  } catch (error) {
    return error instanceof NoAnswer
      ? { transport: 0 }
      : { error: error instanceof Error ? error.message : "" };
  }
};
port.postMessage = (asked) => {
  const reply = answerTo(asked);
  const answer = (): void => {
    port.onmessage({ data: { id: asked.id, ...reply } });
  };
  if (onTheWay?.of === asked.method) {
    onTheWay.late.push(answer);
  } else {
    queueMicrotask(answer);
  }
};

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { discardEdits, editAgent, editsOf } =
  await import("../src/renderer/src/agent-edits");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { PostgresAgentPage } =
  await import("../src/renderer/src/components/PostgresAgentPage");

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root = createRoot(at);
const text = (): string => at.textContent ?? "";
const settle = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const button = (label: string, within: ParentNode = document): HTMLElement => {
  const found = [...within.querySelectorAll<HTMLElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
};
const press = async (target: HTMLElement): Promise<void> => {
  await settle(() => {
    target.focus();
    target.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const click = async (label: string): Promise<void> => {
  await press(button(label));
};
const switchOf = (name: string): HTMLElement => {
  const found = at.querySelector<HTMLElement>(
    `[role="switch"][aria-label="${name}"]`
  );
  if (found === null) {
    throw new Error(`no switch ${name}`);
  }
  return found;
};
const flip = async (name: string): Promise<void> => {
  await press(switchOf(name));
};
// Each switch on the page, by name, on or off.
const switches = (): Record<string, boolean> =>
  Object.fromEntries(
    [...at.querySelectorAll('[role="switch"]')].map((s) => [
      s.getAttribute("aria-label") ?? "",
      s.getAttribute("aria-checked") === "true",
    ])
  );
const why = (): string | null | undefined =>
  at.querySelector('.agent-page__save [role="alert"]')?.textContent;
const unsaved = (): boolean => at.querySelector(".agent-page__save") !== null;
const saidSaved = (): boolean =>
  store
    .getState()
    .toasts.some((t) => t.leaving !== true && t.text === L("ui.pages.saved"));
const save = async (): Promise<void> => {
  await click(L("ui.dialogs.save"));
};
const others = async (): Promise<void> => {
  await click(L("ui.agentPage.otherChannels"));
  await click(L("ui.agentPage.otherSkills"));
};
const hear = async (event: CoreEvent): Promise<void> => {
  await settle(() => {
    emit(event);
  });
};
const arrive = async (): Promise<void> => {
  const late = onTheWay?.late ?? [];
  onTheWay = undefined;
  await settle(() => {
    for (const answer of late) {
      answer();
    }
  });
};
// What someone else's change makes this page hear.
const skillNow = async (id: string, change: Partial<Skill>): Promise<void> => {
  db.skills = db.skills.map((k) =>
    k.id === id ? { ...k, updatedAt: k.updatedAt + 1, ...change } : k
  );
  await hear({ type: "skills_changed" });
};
const membersNow = async (id: string, members: string[]): Promise<void> => {
  await hear({ conversation: channel(id, members), type: "conversation" });
};
const as = async (role: Person["role"]): Promise<void> => {
  await hear({
    people: [person("fern", role), person("oak", "owner")],
    type: "people",
  });
};

const recipe = (id: string, agents: string[]) => ({
  expectedAt: 10,
  skill: {
    agents,
    body: `Steps of ${id}`,
    description: `When ${id}`,
    id,
    name: id,
  },
});

// Each switch, the call that saves it, and what it is turned to first.
const SENT = [
  ["#money", "setChannelMembers", true],
  ["#buying", "setChannelMembers", false],
  ["report", "saveSkill", true],
  ["shared", "saveSkill", false],
] as const;
// Whether the server has the agent there.
const has = (name: string): boolean =>
  name.startsWith("#")
    ? db.channels.some(
        (c) => `#${c.name}` === name && c.members.includes("desk")
      )
    : db.skills.some((k) => k.name === name && k.agents.includes("desk"));

// The connected services, each with a level.
const serviceOf = (name: string): HTMLElement => {
  const select = at.querySelector<HTMLElement>(`select[aria-label="${name}"]`);
  if (select === null) {
    throw new Error(`no service ${name}`);
  }
  return select;
};
// What each service on the page says the agent may do.
const levels = (): Record<string, string | null | undefined> =>
  Object.fromEntries(
    [...at.querySelectorAll("select")].map((select) => [
      select.getAttribute("aria-label") ?? "",
      select.querySelector("option[selected]")?.getAttribute("value"),
    ])
  );
// What is said of one besides its level.
const saidOf = (name: string): string | null | undefined =>
  document.querySelector(
    `[id="${serviceOf(name).getAttribute("aria-describedby")}"]`
  )?.textContent;
const pick = async (name: string, level: ConnectionLevel): Promise<void> => {
  const select = serviceOf(name);
  const option = select.querySelector<HTMLOptionElement>(
    `option[value="${level}"]`
  );
  if (option === null) {
    throw new Error(`no level ${level}`);
  }
  await settle(() => {
    option.selected = true;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
// What the server lets an agent do with one.
const given = (id: string, agentId = "desk"): ConnectionLevel =>
  db.services
    .find((c) => c.id === id)
    ?.access.find((a) => a.agentId === agentId)?.level ?? "none";
// What someone else's change makes this page hear.
const servicesNow = async (...changed: ConnectionView[]): Promise<void> => {
  db.services = db.services.map((c) => changed.find((n) => n.id === c.id) ?? c);
  await hear({ type: "connections" });
};
const tab = async (id: string): Promise<void> => {
  await settle(() => {
    store.setTab("agent", id);
  });
};
const reopen = async (): Promise<void> => {
  await settle(() => {
    root.unmount();
  });
  root = createRoot(at);
  await settle(() => {
    root.render(<PostgresAgentPage id="desk" />);
  });
};
const gives = (id: string, level: string) => [
  "setConnectionAccess",
  { agentId: "desk", id, level },
];
const nowIs = (level: string): string => L("ui.agentPage.levelNow", { level });

const openTab = (): Element | null =>
  at.querySelector('[role="tab"][aria-selected="true"]');
const inBar = (): boolean =>
  document.activeElement?.closest(".agent-page__save") !== null;
// A save on its way, asked for from the keyboard.
const saving = async (): Promise<void> => {
  await others();
  await flip("shared");
  hold("saveSkill");
  await save();
  expect(document.activeElement).toBe(document.body);
};

// What the page says under the channels it is turned off in.
const warning = (name: string): string =>
  L("ui.agentPage.nobodyAnswers", { channel: name });
const warned = (): string[] =>
  [...at.querySelectorAll(".agent-page__pick-warning")]
    .map((p) => p.textContent ?? "")
    .filter((said) => said !== "");
// Each channel as the server has it from here on.
const channelsNow = async (...now: Conversation[]): Promise<void> => {
  db.channels = [
    ...db.channels.filter((c) => !now.some((n) => n.id === c.id)),
    ...now,
  ];
  await settle(() => {
    for (const conversation of now) {
      emit({ conversation, type: "conversation" });
    }
  });
};
const led = (id: string, lead: string): Conversation =>
  channel(id, ["books", "desk"], { answers: "lead", lead });

describe("the channels and skills on an agent's page", () => {
  beforeAll(async () => {
    await store.start();
  });

  beforeEach(async () => {
    setLang("en");
    setServed({ postgres: { methods: METHODS } });
    setAgentAccess({ manage: true, service: "available" });
    db = start();
    lost = new Set();
    refused = new Map();
    unheard = new Set();
    before = nothing;
    onTheWay = undefined;
    for (const { id } of store.getState().toasts) {
      store.dismissToast(id);
    }
    delete focus.on;
    store.setTab("agent", "canais");
    await settle(() => {
      emit({ for: "fern", id: "mine", type: "conversation_removed" });
      for (const agent of db.agents) {
        emit({ agent, type: "agent" });
      }
      for (const conversation of db.channels) {
        emit({ conversation, type: "conversation" });
      }
    });
    await as("admin");
    root = createRoot(at);
    await settle(() => {
      root.render(
        <>
          <PostgresAgentPage id="desk" />
          <Dialogs />
        </>
      );
    });
    sent.length = 0;
  });

  afterEach(async () => {
    discardEdits("desk");
    await settle(() => {
      root.unmount();
    });
  });

  it("offers an administrator what the channel's window and the Skills page would", async () => {
    // The skill everyone has is not one agent's to lose.
    expect(switches()).toStrictEqual({
      "#buying": true,
      only: true,
      shared: true,
    });
    expect(text()).toContain(`greet${L("ui.docs.docAccess.allAgents")}`);
    await others();
    expect(switches()).toStrictEqual({
      "#buying": true,
      "#money": false,
      only: true,
      report: false,
      shared: true,
    });
    // The closed channel someone else looks after isn't offered.
    expect(text()).not.toContain("board");
  });

  it("gives and takes with the page's save, each skill whole and over the revision seen", async () => {
    await others();
    await flip("#money");
    await flip("#buying");
    await flip("report");
    await flip("shared");
    expect(sent).toStrictEqual([]);
    expect(unsaved()).toBeTruthy();
    await save();
    expect(sent).toStrictEqual([
      ["setChannelMembers", { add: ["desk"], id: "money" }],
      ["setChannelMembers", { id: "buying", remove: ["desk"] }],
      ["saveSkill", recipe("report", ["books", "desk"])],
      ["saveSkill", recipe("shared", ["books"])],
    ]);
    // Before the list is read again, the page shows what the server saved.
    expect(switches()).toStrictEqual({
      "#buying": false,
      "#money": true,
      only: true,
      report: true,
      shared: false,
    });
    expect(editsOf("desk")).toStrictEqual({});
    expect(unsaved()).toBeFalsy();
    expect(saidSaved()).toBeTruthy();
  });

  it("sends the agent's own fields apart from its channels and skills", async () => {
    await settle(() => {
      editAgent(agentOf("desk"), { "channel:buying": false, wiki: "read" });
    });
    await save();
    expect(sent).toStrictEqual([
      ["updateAgent", { id: "desk", was: { wiki: "none" }, wiki: "read" }],
      ["setChannelMembers", { id: "buying", remove: ["desk"] }],
    ]);
  });

  it("holds no edit of a switch turned back", async () => {
    await flip("#buying");
    await flip("#buying");
    expect(editsOf("desk")).toStrictEqual({});
    expect(unsaved()).toBeFalsy();
  });

  it("never opens a skill to every agent by taking its last one", async () => {
    expect(text()).toContain(L("ui.agentPage.onlyIt", { name: "Agent desk" }));
    await flip("only");
    expect(document.body.textContent).toContain(
      lastFollowerError("Agent desk", "only")
    );
    expect(switches().only).toBeTruthy();
    expect(editsOf("desk")).toStrictEqual({});
    const dialog = document.querySelector('[role="dialog"]') ?? document;
    await press(button(L("ui.agentPage.open", { place: "Skills" }), dialog));
    expect(store.getState().view).toStrictEqual({ id: "only", kind: "skills" });
    expect(sent).toStrictEqual([]);
  });

  it("counts an agent that was deleted as no one", async () => {
    await hear({
      agent: agentOf("gone", { archived: true, deleted: true }),
      type: "agent",
    });
    await skillNow("shared", { agents: ["gone", "desk"] });
    await flip("shared");
    expect(editsOf("desk")).toStrictEqual({});
    expect(document.body.textContent).toContain(
      lastFollowerError("Agent desk", "shared")
    );
    await click(L("ui.dialogs.cancel"));
    expect(switches().shared).toBeTruthy();
    expect(editsOf("desk")).toStrictEqual({});
  });

  it("keeps the last one when the others left after the switch was turned off", async () => {
    await flip("shared");
    await skillNow("shared", { agents: ["desk"] });
    await save();
    expect(sent).toStrictEqual([]);
    expect(why()).toBe(`shared: ${lastFollowerError("Agent desk", "shared")}`);
    expect(db.skills.find((k) => k.id === "shared")?.agents).toStrictEqual([
      "desk",
    ]);
  });

  it("leaves a skill alone once it was opened to every agent", async () => {
    await flip("shared");
    await skillNow("shared", { agents: [] });
    expect(unsaved()).toBeFalsy();
    expect(Object.keys(switches())).toStrictEqual(["#buying", "only"]);
  });

  it("refuses to save over what someone else changed, says so, and goes over theirs next", async () => {
    await others();
    await flip("report");
    // Another administrator's save gets to the server first.
    before = () => {
      before = nothing;
      db.skills = db.skills.map((k) =>
        k.id === "report" ? { ...k, body: "New steps", updatedAt: 20 } : k
      );
    };
    await save();
    expect(why()).toBe(`report: ${L("core.wiki.thisPageChangedSinceItWas")}`);
    expect(db.skills.find((k) => k.id === "report")).toMatchObject({
      agents: ["books"],
      body: "New steps",
    });
    // What was picked is still there to save again.
    expect(switches().report).toBeTruthy();
    await hear({ type: "skills_changed" });
    await save();
    expect(db.skills.find((k) => k.id === "report")).toMatchObject({
      agents: ["books", "desk"],
      body: "New steps",
    });
    expect(unsaved()).toBeFalsy();
  });

  it("keeps the agent someone else put in the channel after the switch", async () => {
    await others();
    await flip("#money");
    await membersNow("money", ["books", "third"]);
    await save();
    expect(sent).toStrictEqual([
      ["setChannelMembers", { add: ["desk"], id: "money" }],
    ]);
  });

  it("keeps the agent someone else put in the channel while the save was on its way", async () => {
    await others();
    await flip("#money");
    before = () => {
      db.channels = db.channels.map((c) =>
        c.id === "money" ? { ...c, members: ["books", "third"] } : c
      );
    };
    await save();
    expect(db.channels.find((c) => c.id === "money")?.members).toStrictEqual([
      "books",
      "third",
      "desk",
    ]);
  });

  it("drops what someone else already settled", async () => {
    await others();
    await flip("#money");
    await membersNow("money", ["books", "desk"]);
    expect(unsaved()).toBeFalsy();
    expect(switches()["#money"]).toBeTruthy();
    // And it doesn't come back when they change their mind.
    await membersNow("money", ["books"]);
    expect(switches()["#money"]).toBeFalsy();
    expect(unsaved()).toBeFalsy();
  });

  it("keeps a skill that wasn't there when its turn came, and doesn't say it was saved", async () => {
    await others();
    await settle(() => {
      editAgent(agentOf("desk"), { role: "Sales", "skill:report": true });
    });
    // Any change among the people takes the skills away until they are read again.
    hold("listSkills");
    before = () => {
      before = nothing;
      emit({ people: snapshot().people, type: "people" });
    };
    await save();
    expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
    expect(saidSaved()).toBeFalsy();
    await arrive();
    expect(switches().report).toBeTruthy();
    expect(editsOf("desk")).toStrictEqual({ "skill:report": true });
    expect(unsaved()).toBeTruthy();
    await save();
    expect(db.skills.find((k) => k.id === "report")?.agents).toStrictEqual([
      "books",
      "desk",
    ]);
    expect(saidSaved()).toBeTruthy();
  });

  it("doesn't say it saved what this person may no longer change", async () => {
    await flip("shared");
    before = () => {
      emit({ people: [person("fern", "member")], type: "people" });
    };
    await settle(() => {
      editAgent(agentOf("desk"), { role: "Sales" });
    });
    await save();
    expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
    expect(saidSaved()).toBeFalsy();
  });

  it("saves the others when one is refused, and names it", async () => {
    refused.set("buying", "Not yours to change");
    await others();
    await flip("#buying");
    await flip("report");
    await save();
    expect(why()).toBe("#buying: Not yours to change");
    expect(editsOf("desk")).toStrictEqual({ "channel:buying": false });
    expect(switches()).toMatchObject({ "#buying": false, report: true });
  });

  it("keeps what was picked when the network goes, and sends no more", async () => {
    lost.add("money");
    await others();
    await flip("#buying");
    await flip("#money");
    await flip("report");
    await save();
    expect(sent.map(([method]) => method)).toStrictEqual([
      "setChannelMembers",
      "setChannelMembers",
    ]);
    expect(why()).toBe(`#money: ${L("ui.rpc.changeNotConfirmed")}`);
    expect(editsOf("desk")).toStrictEqual({
      "channel:money": true,
      "skill:report": true,
    });
    lost.clear();
    await save();
    expect(switches()).toMatchObject({ "#money": true, report: true });
    expect(editsOf("desk")).toStrictEqual({});
  });

  it("says why one was refused, too, when the network goes at the next", async () => {
    refused.set("buying", "Not yours to change");
    lost.add("money");
    await others();
    await flip("#buying");
    await flip("#money");
    await flip("report");
    await save();
    const both = `#buying: Not yours to change #money: ${L("ui.rpc.changeNotConfirmed")}`;
    expect(why()).toBe(both);
    expect(editsOf("desk")).toStrictEqual({
      "channel:buying": false,
      "channel:money": true,
      "skill:report": true,
    });
    // Whatever else the page hears.
    await skillNow("shared", { body: "New steps" });
    expect(why()).toBe(both);
  });

  it("keeps the reason on screen when what it refused left the page", async () => {
    refused.set("buying", "Not yours to change");
    before = () => {
      emit({ for: "fern", id: "buying", type: "conversation_removed" });
    };
    await flip("#buying");
    await save();
    expect(switches()["#buying"]).toBeUndefined();
    expect(why()).toContain("Not yours to change");
    await click(L("ui.teams.discard"));
    expect(unsaved()).toBeFalsy();
  });

  it.each(SENT)(
    "keeps %s turned back while its save was on its way, and saves it next",
    async (name, method, on) => {
      await others();
      await flip(name);
      hold(method);
      await save();
      await flip(name);
      // The server still has what the switch says, and is about to change it.
      expect(switches()[name]).toBe(!on);
      expect(unsaved()).toBeTruthy();
      await arrive();
      expect(has(name)).toBe(on);
      expect(switches()[name]).toBe(!on);
      expect(text()).toContain(L("ui.agentPage.unsaved"));
      expect(saidSaved()).toBeFalsy();
      await save();
      expect(has(name)).toBe(!on);
      expect(switches()[name]).toBe(!on);
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeTruthy();
    }
  );

  // The server says the skills changed before it answers the save.
  it.each(SENT.slice(2))(
    "keeps %s turned back when the list comes before the answer",
    async (name, method, on) => {
      await others();
      await flip(name);
      hold(method);
      await save();
      await flip(name);
      await hear({ type: "skills_changed" });
      expect(switches()[name]).toBe(!on);
      expect(unsaved()).toBeTruthy();
      await arrive();
      expect(switches()[name]).toBe(!on);
      expect(unsaved()).toBeTruthy();
      expect(saidSaved()).toBeFalsy();
      await save();
      expect(has(name)).toBe(!on);
      expect(unsaved()).toBeFalsy();
    }
  );

  it.each(SENT)(
    "is done with %s turned back when its save is refused, and says why",
    async (name, method, on) => {
      refused.set(name.replace("#", ""), "Not yours to change");
      await others();
      await flip(name);
      hold(method);
      await save();
      await flip(name);
      await arrive();
      expect(switches()[name]).toBe(!on);
      expect(editsOf("desk")).toStrictEqual({});
      expect(why()).toBe(`${name}: Not yours to change`);
      // Nothing is left to save, only the reason to read.
      await click(L("ui.teams.discard"));
      expect(why()).toBeUndefined();
      expect(unsaved()).toBeFalsy();
    }
  );

  it("doesn't bring an old reason back with a switch turned twice", async () => {
    refused.set("money", "Not yours to change");
    await others();
    await flip("#money");
    hold("setChannelMembers");
    await save();
    await flip("#money");
    await arrive();
    expect(why()).toBe("#money: Not yours to change");
    await flip("shared");
    expect(why()).toBeUndefined();
    await flip("shared");
    expect(why()).toBeUndefined();
    expect(unsaved()).toBeFalsy();
  });

  it.each(SENT)(
    "sends %s turned back again when no answer says whether it was saved",
    async (name, method, on) => {
      const id = name.replace("#", "");
      lost.add(id);
      await others();
      await flip(name);
      hold(method);
      await save();
      await flip(name);
      await arrive();
      expect(why()).toBe(`${name}: ${L("ui.rpc.changeNotConfirmed")}`);
      expect(saidSaved()).toBeFalsy();
      expect(switches()[name]).toBe(!on);
      // Without the network it is still to save, and doesn't pass for saved.
      await save();
      expect(why()).toBe(`${name}: ${L("ui.rpc.changeNotConfirmed")}`);
      lost.clear();
      await save();
      expect(sent.map(([asked]) => asked)).toStrictEqual([
        method,
        method,
        method,
      ]);
      expect(has(name)).toBe(!on);
      expect(editsOf("desk")).toStrictEqual({});
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeTruthy();
    }
  );

  it.each(SENT.slice(0, 2))(
    "undoes the save of %s that the page never heard of",
    async (name, _method, on) => {
      unheard.add(name.replace("#", ""));
      await others();
      await flip(name);
      await save();
      expect(has(name)).toBe(on);
      expect(why()).toBe(`${name}: ${L("ui.rpc.changeNotConfirmed")}`);
      await flip(name);
      expect(unsaved()).toBeTruthy();
      unheard.clear();
      await save();
      expect(has(name)).toBe(!on);
      expect(unsaved()).toBeFalsy();
    }
  );

  it.each(SENT.slice(2))(
    "keeps %s turned back until the page hears of the save it undoes",
    async (name, _method, on) => {
      unheard.add(name);
      await others();
      await flip(name);
      await save();
      await flip(name);
      unheard.clear();
      // Over the revision from before that save, so the server refuses it.
      await save();
      expect(why()).toBe(
        `${name}: ${L("core.wiki.thisPageChangedSinceItWas")}`
      );
      expect(has(name)).toBe(on);
      await hear({ type: "skills_changed" });
      expect(switches()[name]).toBe(!on);
      expect(unsaved()).toBeTruthy();
      await save();
      expect(has(name)).toBe(!on);
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeTruthy();
    }
  );

  it("is done with a pick that got no answer once the page hears it was saved", async () => {
    lost.add("money");
    await others();
    await flip("#money");
    await save();
    expect(unsaved()).toBeTruthy();
    await membersNow("money", ["books", "desk"]);
    expect(editsOf("desk")).toStrictEqual({});
    expect(unsaved()).toBeFalsy();
    // And is an edit like any other from there on.
    await flip("#money");
    await flip("#money");
    expect(unsaved()).toBeFalsy();
  });

  it("is done with a pick turned back when someone else undid its save", async () => {
    await others();
    await flip("#money");
    hold("setChannelMembers");
    await save();
    await flip("#money");
    onTheWay?.late.splice(1, 0, () => {
      emit({ conversation: channel("money", ["books"]), type: "conversation" });
    });
    await arrive();
    expect(editsOf("desk")).toStrictEqual({});
    expect(unsaved()).toBeFalsy();
    // It doesn't come back when they change their mind.
    await membersNow("money", ["books", "desk"]);
    expect(switches()["#money"]).toBeTruthy();
    expect(unsaved()).toBeFalsy();
  });

  it("sends no channel or skill when the agent's own fields are refused", async () => {
    refused.set("desk", "Another agent has this name");
    await others();
    await settle(() => {
      editAgent(agentOf("desk"), { name: "Front" });
    });
    await flip("#money");
    await flip("report");
    await save();
    expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
    expect(why()).toBe("Another agent has this name");
    expect(saidSaved()).toBeFalsy();
    expect(editsOf("desk")).toStrictEqual({
      "channel:money": true,
      name: "Front",
      "skill:report": true,
    });
  });

  it("says it stopped when the network goes halfway, and what was turned back is done", async () => {
    lost.add("desk");
    await others();
    await settle(() => {
      editAgent(agentOf("desk"), { name: "Front" });
    });
    await flip("#money");
    await flip("report");
    hold("updateAgent");
    await save();
    // None of the channels or skills had left.
    await flip("report");
    await arrive();
    expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
    expect(why()).toBe(L("ui.rpc.changeNotConfirmed"));
    expect(saidSaved()).toBeFalsy();
    expect(editsOf("desk")).toStrictEqual({
      "channel:money": true,
      name: "Front",
    });
  });

  it("never puts a late answer about a skill over a newer one", async () => {
    await others();
    await flip("report");
    hold("saveSkill");
    await save();
    await skillNow("report", { agents: ["books"], body: "New steps" });
    await arrive();
    expect(switches().report).toBeFalsy();
    expect(
      store.getState().skills.find((k) => k.id === "report")
    ).toMatchObject({ agents: ["books"], body: "New steps", updatedAt: 12 });
    // The next save goes over the newer one.
    await flip("report");
    await save();
    expect(why()).toBeUndefined();
    expect(db.skills.find((k) => k.id === "report")).toMatchObject({
      agents: ["books", "desk"],
      body: "New steps",
    });
  });

  it("takes the old reason off the screen when it is saved again", async () => {
    refused.set("buying", "Not yours to change");
    await flip("#buying");
    await save();
    expect(why()).toContain("Not yours to change");
    refused.clear();
    hold("setChannelMembers");
    await save();
    expect(why()).toBeUndefined();
    expect(text()).toContain(L("ui.pages.saving"));
    await arrive();
    expect(unsaved()).toBeFalsy();
    expect(saidSaved()).toBeTruthy();
  });

  it("offers a member who manages agents only the channels they look after", async () => {
    await as("member");
    await hear({
      conversation: channel("mine", ["books"], { createdBy: "fern" }),
      type: "conversation",
    });
    expect(switches()).toStrictEqual({});
    expect(text()).toContain("#buying");
    expect(text()).toContain("shared");
    expect(text()).not.toContain(L("ui.agentPage.otherSkills"));
    await click(L("ui.agentPage.otherChannels"));
    expect(switches()).toStrictEqual({ "#mine": false });
    // A channel they don't see leaves nothing behind, not even the way to it.
    await hear({ for: "fern", id: "mine", type: "conversation_removed" });
    expect(text()).not.toContain("mine");
    expect(text()).not.toContain(L("ui.agentPage.otherChannels"));
  });

  it("drops what this person may no longer change", async () => {
    await flip("shared");
    await as("member");
    expect(unsaved()).toBeFalsy();
    expect(switches()).toStrictEqual({});
  });

  it("puts an agent in test in no channel, and gives it only skills that name agents", async () => {
    await hear({ agent: agentOf("desk", { testing: true }), type: "agent" });
    await click(L("ui.agentPage.otherSkills"));
    expect(switches()).toStrictEqual({
      only: true,
      report: false,
      shared: true,
    });
    expect(text()).not.toContain("greet");
    expect(text()).not.toContain(L("ui.agentPage.otherChannels"));
  });

  describe("a channel where it is the one that answers", () => {
    afterEach(async () => {
      await settle(() => {
        for (const id of ["ours", "sales", "theirs"]) {
          emit({ for: "fern", id, type: "conversation_removed" });
        }
      });
    });

    it("says before the save that no agent will answer there, in each one, until it is turned back", async () => {
      await channelsNow(led("ours", "desk"), led("sales", "desk"));
      expect(warned()).toStrictEqual([]);
      await flip("#ours");
      expect(warned()).toStrictEqual([warning("#ours")]);
      await flip("#sales");
      expect(warned()).toStrictEqual([warning("#ours"), warning("#sales")]);
      await flip("#ours");
      expect(warned()).toStrictEqual([warning("#sales")]);
      expect(sent).toStrictEqual([]);
      await click(L("ui.teams.discard"));
      expect(warned()).toStrictEqual([]);
    });

    it("says nothing where another agent answers, or none does", async () => {
      await channelsNow(
        led("theirs", "books"),
        channel("ours", ["desk"], { answers: "mention" }),
        channel("sales", ["books", "desk"])
      );
      await flip("#theirs");
      await flip("#ours");
      await flip("#sales");
      await flip("#buying");
      expect(unsaved()).toBeTruthy();
      expect(warned()).toStrictEqual([]);
    });

    it("says it where the AI had only this one to choose, for whoever sees every agent", async () => {
      const auto = { answers: "auto", createdBy: "fern" } as const;
      await channelsNow(
        channel("ours", ["desk"], auto),
        channel("sales", ["books", "desk"], auto)
      );
      await flip("#ours");
      await flip("#sales");
      expect(warned()).toStrictEqual([warning("#ours")]);
      // To a member, there may be one there that the page isn't told of.
      await as("member");
      expect(editsOf("desk")).toMatchObject({ "channel:ours": false });
      expect(warned()).toStrictEqual([]);
    });

    it("says nothing under a channel it isn't in, even one with no agent", async () => {
      await channelsNow(channel("ours", [], { answers: "auto" }));
      await others();
      expect(switches()).toHaveProperty("#ours", false);
      expect(warned()).toStrictEqual([]);
      // Put in and out again before the save, it was never there.
      await flip("#ours");
      await flip("#ours");
      expect(warned()).toStrictEqual([]);
    });

    it("says it to someone alone, whose only agent there answers though nobody chose it", async () => {
      await settle(() => {
        emit({ people: [person("fern", "owner")], type: "people" });
      });
      await flip("#buying");
      expect(warned()).toStrictEqual([warning("#buying")]);
      // Another one there: neither answers by itself.
      await channelsNow(channel("buying", ["books", "desk"]));
      expect(warned()).toStrictEqual([]);
    });

    it("reaches a screen reader, on the page before its words and with the switch", async () => {
      await channelsNow(led("ours", "desk"));
      const place = at.querySelector(".agent-page__pick-warning");
      expect(place?.getAttribute("role")).toBe("status");
      expect(switchOf("#ours").hasAttribute("aria-describedby")).toBeFalsy();
      await flip("#ours");
      expect(place?.textContent).toBe(warning("#ours"));
      expect(at.contains(place)).toBeTruthy();
      expect(switchOf("#ours").getAttribute("aria-describedby")).toBe(
        place?.getAttribute("id")
      );
    });

    it("lets the save go, and is gone with it", async () => {
      await channelsNow(led("ours", "desk"));
      await flip("#ours");
      await save();
      expect(sent).toStrictEqual([
        ["setChannelMembers", { id: "ours", remove: ["desk"] }],
      ]);
      expect(unsaved()).toBeFalsy();
      expect(warned()).toStrictEqual([]);
      // It comes back as any other agent, and not as the lead.
      await click(L("ui.agentPage.otherChannels"));
      await flip("#ours");
      await save();
      await flip("#ours");
      expect(warned()).toStrictEqual([]);
    });

    it("stays while a refused change is still to save", async () => {
      await channelsNow(led("ours", "desk"));
      refused.set("ours", "Not now");
      await flip("#ours");
      await save();
      expect(why()).toBe("#ours: Not now");
      expect(warned()).toStrictEqual([warning("#ours")]);
    });

    it("goes when someone else has another one answer meanwhile", async () => {
      await channelsNow(led("ours", "desk"));
      await flip("#ours");
      await channelsNow(led("ours", "books"));
      expect(unsaved()).toBeTruthy();
      expect(warned()).toStrictEqual([]);
    });
  });

  it("changes nothing of an archived agent", async () => {
    await flip("shared");
    await hear({ agent: agentOf("desk", { archived: true }), type: "agent" });
    expect(switches()).toStrictEqual({});
    expect(text()).toContain("shared");
    expect(text()).not.toContain(L("ui.agentPage.otherSkills"));
    expect(unsaved()).toBeFalsy();
  });

  it("keeps the keyboard at the row that moved, and in the list when it went", async () => {
    await others();
    switchOf("#money").focus();
    await membersNow("money", ["books", "desk"]);
    expect(document.activeElement).toBe(switchOf("#money"));
    await hear({ for: "fern", id: "money", type: "conversation_removed" });
    expect(document.activeElement?.textContent).toBe("#buying");
  });

  it("gives the keyboard back when the list returns, unless they went on", async () => {
    switchOf("shared").focus();
    hold("listSkills");
    await as("admin");
    expect(document.activeElement).toBe(document.body);
    await arrive();
    expect(document.activeElement).toBe(switchOf("shared"));
    hold("listSkills");
    await as("admin");
    // To something out of the list, and then to nothing.
    button(L("ui.agentPage.open", { place: "Skills" })).focus();
    delete focus.on;
    await arrive();
    expect(document.activeElement).toBe(document.body);
  });

  describe("to who uses the keyboard, once nothing is left to save", () => {
    it("gives the open tab, and says that it was saved", async () => {
      await flip("shared");
      await save();
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeTruthy();
      expect(openTab()?.textContent).toBe(L("ui.pages.channelsAndSkills"));
      expect(document.activeElement).toBe(openTab());
    });

    it("gives the open tab when it is discarded, a refusal too", async () => {
      await flip("shared");
      await click(L("ui.teams.discard"));
      expect(document.activeElement).toBe(openTab());
      refused.set("shared", "Not yours to change");
      await flip("shared");
      await save();
      await click(L("ui.teams.discard"));
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(openTab());
    });

    it.each(["refused", "lost"])(
      "stays in the bar, on the reason, when one is %s and the other saved",
      async (ends) => {
        if (ends === "lost") {
          lost.add("shared");
        } else {
          refused.set("shared", "Not yours to change");
        }
        await others();
        await flip("report");
        await flip("shared");
        await save();
        expect(has("report")).toBeTruthy();
        expect(why()).toContain("shared: ");
        expect(document.activeElement?.textContent).toBe(why());
      }
    );

    it("gives the open tab when what never went is no longer theirs to change", async () => {
      store.setTab("agent", "ferramentas");
      await reopen();
      await pick("Shop", "read");
      await settle(() => {
        editAgent(agentOf("desk"), { role: "Sales" });
      });
      // No longer an administrator, by the time the service's turn comes.
      before = () => {
        emit({ people: [person("fern", "member")], type: "people" });
      };
      await save();
      expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeFalsy();
      expect(document.activeElement).toBe(openTab());
    });

    it("stays where they changed it again meanwhile, and the bar too", async () => {
      await saving();
      await flip("shared");
      await arrive();
      expect(unsaved()).toBeTruthy();
      expect(document.activeElement).toBe(switchOf("shared"));
    });

    it("stays on what they went on to meanwhile", async () => {
      await saving();
      switchOf("#buying").focus();
      await arrive();
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(switchOf("#buying"));
    });

    it("stays on the tab they opened meanwhile", async () => {
      await saving();
      await click(L("ui.agentPage.toolsAndDocuments"));
      const opened = document.activeElement;
      await arrive();
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(opened);
      expect(opened).toBe(openTab());
    });

    it("goes to nothing behind a window, though a click on its words left it nowhere", async () => {
      await saving();
      setServed({ postgres: { methods: [...METHODS, "archiveAgent"] } });
      await settle(() => {
        store.openDialog({ agentId: "desk", kind: "agent-archive" });
      });
      expect(document.querySelector(".modal")).not.toBeNull();
      delete focus.on;
      await arrive();
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(document.body);
      await settle(() => {
        store.openDialog(null);
      });
    });

    it("goes nowhere for who left the page and came back before the answer", async () => {
      await saving();
      await reopen();
      expect(unsaved()).toBeTruthy();
      await arrive();
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(document.body);
    });

    // Someone else settled what was picked, or archived the agent.
    const GOES = {
      archived: async () => {
        await hear({
          agent: agentOf("desk", { archived: true }),
          type: "agent",
        });
      },
      settled: async () => {
        await membersNow("money", ["books", "desk"]);
      },
    };

    it.each(["archived", "settled"] as const)(
      "goes to the open tab only from the bar when it goes by itself: %s",
      async (how) => {
        await others();
        await flip("#money");
        // To something out of the list, and then to nothing.
        button(L("ui.agentPage.open", { place: "Skills" })).focus();
        delete focus.on;
        await GOES[how]();
        expect(unsaved()).toBeFalsy();
        expect(document.activeElement).toBe(document.body);

        await hear({ agent: agentOf("desk"), type: "agent" });
        await membersNow("money", ["books"]);
        await settle(() => {
          editAgent(agentOf("desk"), { "channel:money": true });
        });
        button(L("ui.dialogs.save")).focus();
        await GOES[how]();
        expect(unsaved()).toBeFalsy();
        expect(document.activeElement).toBe(openTab());
      }
    );

    it("goes nowhere when it goes by itself after a save that was refused", async () => {
      refused.set("money", "Not yours to change");
      await others();
      await flip("#money");
      await save();
      expect(inBar()).toBeTruthy();
      delete focus.on;
      await hear({ agent: agentOf("desk", { archived: true }), type: "agent" });
      expect(unsaved()).toBeFalsy();
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe("its connected services", () => {
    beforeEach(async () => {
      await tab("ferramentas");
    });

    it("shows an administrator all that is connected, with what the agent may do", () => {
      expect(levels()).toStrictEqual({
        Bank: "none",
        CRM: "write",
        Mail: "read",
        Shop: "none",
      });
      expect(
        [...serviceOf("CRM").querySelectorAll("option")].map(
          (o) => o.textContent
        )
      ).toStrictEqual([
        L("ui.connections.levelNone"),
        L("ui.connections.levelRead"),
        L("ui.connections.levelWrite"),
      ]);
      expect(saidOf("Mail")).toBe(L("ui.agentPage.stopped"));
      expect(saidOf("CRM")).toBeUndefined();
    });

    it("saves with the page only the services that changed, for this agent alone", async () => {
      await pick("CRM", "read");
      await pick("Mail", "none");
      await pick("Shop", "write");
      expect(sent).toStrictEqual([]);
      expect(unsaved()).toBeTruthy();
      await save();
      expect(sent).toStrictEqual([
        gives("crm", "read"),
        gives("mail", "none"),
        gives("shop", "write"),
      ]);
      expect(levels()).toStrictEqual({
        Bank: "none",
        CRM: "read",
        Mail: "none",
        Shop: "write",
      });
      expect(given("mail", "books")).toBe("write");
      expect(editsOf("desk")).toStrictEqual({});
      expect(unsaved()).toBeFalsy();
      expect(saidSaved()).toBeTruthy();
    });

    it("holds no edit of a level put back", async () => {
      await pick("CRM", "none");
      await pick("CRM", "write");
      expect(editsOf("desk")).toStrictEqual({});
      expect(unsaved()).toBeFalsy();
    });

    it("shows what was saved while the list is still to be read again", async () => {
      await pick("Shop", "read");
      hold("connections");
      await save();
      expect(levels().Shop).toBe("read");
      expect(unsaved()).toBeFalsy();
      await arrive();
      expect(levels().Shop).toBe("read");
    });

    it("saves the others when one is refused, and names it", async () => {
      refused.set("crm", "Not yours to change");
      await pick("CRM", "none");
      await pick("Shop", "read");
      await save();
      expect(why()).toBe("CRM: Not yours to change");
      expect(saidSaved()).toBeFalsy();
      expect(editsOf("desk")).toStrictEqual({ "service:crm": "none" });
      expect(levels()).toMatchObject({ CRM: "none", Shop: "read" });
      expect(saidOf("CRM")).toBe(nowIs(L("ui.connections.levelWrite")));
      expect(given("crm")).toBe("write");
    });

    it("keeps what was picked when the network goes, and sends no more", async () => {
      lost.add("crm");
      await pick("CRM", "none");
      await pick("Shop", "read");
      await save();
      expect(sent).toStrictEqual([gives("crm", "none")]);
      expect(why()).toBe(`CRM: ${L("ui.rpc.changeNotConfirmed")}`);
      expect(editsOf("desk")).toStrictEqual({
        "service:crm": "none",
        "service:shop": "read",
      });
      lost.clear();
      await save();
      expect(given("crm")).toBe("none");
      expect(given("shop")).toBe("read");
      expect(unsaved()).toBeFalsy();
    });

    it("undoes a save that the page never heard of", async () => {
      unheard.add("shop");
      await pick("Shop", "write");
      await save();
      expect(given("shop")).toBe("write");
      await pick("Shop", "none");
      expect(unsaved()).toBeTruthy();
      unheard.clear();
      await save();
      expect(given("shop")).toBe("none");
      expect(unsaved()).toBeFalsy();
    });

    it.each(["none", "read"] as const)(
      "keeps the level picked while another was on its way: %s",
      async (level) => {
        await pick("Shop", "write");
        hold("setConnectionAccess");
        await save();
        await pick("Shop", level);
        expect(unsaved()).toBeTruthy();
        await arrive();
        expect(given("shop")).toBe("write");
        expect(levels().Shop).toBe(level);
        expect(unsaved()).toBeTruthy();
        expect(saidSaved()).toBeFalsy();
        await save();
        expect(given("shop")).toBe(level);
        expect(unsaved()).toBeFalsy();
      }
    );

    it("knows by the list that a second save it never heard of went through", async () => {
      lost.add("shop");
      await pick("Shop", "write");
      await save();
      lost.clear();
      unheard.add("shop");
      await pick("Shop", "read");
      await save();
      expect(given("shop")).toBe("read");
      expect(unsaved()).toBeTruthy();
      unheard.clear();
      await hear({ type: "connections" });
      expect(levels().Shop).toBe("read");
      expect(unsaved()).toBeFalsy();
    });

    it("doesn't take what it showed before a lost save as the answer to it", async () => {
      unheard.add("shop");
      await pick("Shop", "write");
      await save();
      unheard.clear();
      lost.add("shop");
      await pick("Shop", "none");
      await save();
      // The page still shows none, and the server has write.
      expect(given("shop")).toBe("write");
      expect(levels().Shop).toBe("none");
      expect(unsaved()).toBeTruthy();
      lost.clear();
      await save();
      expect(given("shop")).toBe("none");
      expect(unsaved()).toBeFalsy();
    });

    it("never puts an older list over a newer one", async () => {
      hold("connections");
      await servicesNow(service("Shop", { desk: "read" }));
      await servicesNow(service("Shop", { desk: "write" }));
      const [older, newer] = onTheWay?.late ?? [];
      onTheWay = undefined;
      await settle(() => {
        newer?.();
      });
      expect(levels().Shop).toBe("write");
      await settle(() => {
        older?.();
      });
      expect(levels().Shop).toBe("write");
    });

    it("never puts a late answer over a list that came before it", async () => {
      await pick("Shop", "write");
      hold("setConnectionAccess");
      await save();
      await servicesNow(service("Shop", { desk: "read" }));
      // The server tells of the change, and only then answers.
      for (const step of onTheWay?.late ?? []) {
        onTheWay = undefined;
        // oxlint-disable-next-line no-await-in-loop -- each list comes before the next step
        await settle(step);
      }
      expect(levels().Shop).toBe("read");
      expect(unsaved()).toBeFalsy();
    });

    it("says what someone else set meanwhile, and keeps what was picked", async () => {
      await pick("Shop", "write");
      expect(saidOf("Shop")).toBe(nowIs(L("ui.connections.levelNone")));
      await servicesNow(service("Shop", { desk: "read" }));
      expect(levels().Shop).toBe("write");
      expect(saidOf("Shop")).toBe(nowIs(L("ui.connections.levelRead")));
      expect(unsaved()).toBeTruthy();
      await save();
      expect(sent).toStrictEqual([gives("shop", "write")]);
    });

    it("drops what someone else already settled", async () => {
      await pick("Shop", "read");
      await servicesNow(service("Shop", { desk: "read" }));
      expect(unsaved()).toBeFalsy();
      // And it doesn't come back when they change their mind.
      await servicesNow(service("Shop", {}));
      expect(levels().Shop).toBe("none");
      expect(unsaved()).toBeFalsy();
    });

    it("saves from any tab what was picked in this one", async () => {
      await pick("Shop", "read");
      await tab("perfil");
      expect(unsaved()).toBeTruthy();
      await save();
      expect(sent).toStrictEqual([gives("shop", "read")]);
      expect(saidSaved()).toBeTruthy();
    });

    it("says there is something to save before the list comes, and when it never does", async () => {
      await pick("Shop", "read");
      hold("connections");
      await reopen();
      expect(levels()).toStrictEqual({});
      expect(unsaved()).toBeTruthy();
      await arrive();
      expect(levels().Shop).toBe("read");

      lost.add("connections");
      await reopen();
      expect(text()).toContain(L("ui.agentPage.couldntLoad"));
      expect(unsaved()).toBeTruthy();
      refused.set("shop", "Not yours to change");
      await save();
      // Its name didn't come either.
      expect(why()).toBe("Not yours to change");
      refused.clear();
      await save();
      expect(given("shop")).toBe("read");
      expect(unsaved()).toBeFalsy();
    });

    it("keeps the list in sight when it couldn't be read again", async () => {
      await pick("Shop", "read");
      lost.add("connections");
      await hear({ type: "connections" });
      expect(text()).toContain(L("ui.agentPage.couldntLoad"));
      expect(levels().Shop).toBe("read");
      lost.clear();
      await click(L("ui.peopleRoles.tryAgain"));
      expect(text()).not.toContain(L("ui.agentPage.couldntLoad"));
      expect(levels().Shop).toBe("read");
    });

    it("shows none of it to a member who manages agents, and sends nothing for them", async () => {
      await pick("Shop", "read");
      await as("member");
      expect(levels()).toStrictEqual({});
      expect(text()).not.toContain("CRM");
      expect(unsaved()).toBeFalsy();
      expect(store.getState().services).toBeNull();
      reads = 0;
      await hear({ type: "connections" });
      await reopen();
      expect(reads).toBe(0);
      await settle(() => {
        editAgent(agentOf("desk"), { role: "Sales" });
      });
      await save();
      expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
    });

    it("doesn't send, nor say it saved, once this person is no longer an administrator", async () => {
      await pick("Shop", "read");
      before = () => {
        emit({ people: [person("fern", "member")], type: "people" });
      };
      await settle(() => {
        editAgent(agentOf("desk"), { role: "Sales" });
      });
      await save();
      expect(sent.map(([method]) => method)).toStrictEqual(["updateAgent"]);
      expect(given("shop")).toBe("none");
      expect(saidSaved()).toBeFalsy();
    });

    it("only shows what an archived agent has", async () => {
      await pick("Shop", "read");
      await hear({ agent: agentOf("desk", { archived: true }), type: "agent" });
      expect(levels()).toStrictEqual({});
      expect(text()).toContain(`CRM${L("ui.connections.levelWrite")}`);
      expect(text()).toContain(
        `Mail${L("ui.connections.levelRead")} · ${L("ui.agentPage.stopped")}`
      );
      expect(text()).not.toContain("Shop");
      expect(unsaved()).toBeFalsy();
      // Brought back, it finds what was not saved.
      await hear({ agent: agentOf("desk"), type: "agent" });
      expect(levels().Shop).toBe("read");
      expect(unsaved()).toBeTruthy();
    });

    it("gives services to an agent in test", async () => {
      await hear({ agent: agentOf("desk", { testing: true }), type: "agent" });
      await pick("Shop", "read");
      await save();
      expect(given("shop")).toBe("read");
    });

    it("says that one the team's destinations leave out is stopped", async () => {
      await servicesNow(
        service("Shop", {}, { blocked: ["shop.example"] }),
        // Works until its sign-in has to be renewed.
        service("CRM", { desk: "write" }, { blocked: ["login.example"] })
      );
      expect(saidOf("Shop")).toBe(L("ui.agentPage.stopped"));
      expect(saidOf("CRM")).toBeUndefined();
    });

    it("lets go of one that was removed, and keeps the keyboard in the list", async () => {
      await pick("Shop", "read");
      serviceOf("Shop").focus();
      db.services = db.services.filter((c) => c.id !== "shop");
      await hear({ type: "connections" });
      expect(levels()).toStrictEqual({
        Bank: "none",
        CRM: "write",
        Mail: "read",
      });
      expect(unsaved()).toBeFalsy();
      // Nor does it wait in the browser for the next time the page opens.
      expect(editsOf("desk")).toStrictEqual({});
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        L("ui.connections.title")
      );
      db.services = [];
      await hear({ type: "connections" });
      expect(text()).toContain(L("ui.connections.empty"));
    });

    it("leaves the reason to be read when the refused one is gone from the list", async () => {
      await pick("Shop", "read");
      refused.set("shop", "Not connected any more");
      before = () => {
        db.services = db.services.filter((c) => c.id !== "shop");
      };
      await save();
      await hear({ type: "connections" });
      expect(levels()).not.toHaveProperty("Shop");
      expect(why()).toContain("Not connected any more");
      await click(L("ui.teams.discard"));
      expect(why()).toBeUndefined();
      expect(editsOf("desk")).toStrictEqual({});
    });
  });
});
