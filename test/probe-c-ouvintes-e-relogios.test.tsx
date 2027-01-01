/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/ban-ts-comment, typescript/no-unsafe-argument, unicorn/text-encoding-identifier-case, eslint/no-console, unicorn/numeric-separators-style, unicorn/import-style, typescript/strict-void-return, promise/param-names, eslint/no-promise-executor-return, typescript/prefer-for-of, typescript/no-confusing-void-expression, eslint/prefer-named-capture-group, eslint/no-inline-comments, eslint/no-await-in-loop -- a probe for #1878, never to be merged */
// @ts-nocheck
// A probe for #1878, never to be merged.
// A save of an agent's page that was on its way, or was refused, as the page
// started over, which it also does by itself when its line to the server comes
// back (src/renderer/src/agent-edits.ts). What the server has by then is not
// said to be missing, and the rest is said once, on whatever screen the page
// opens. With the real store and a stand-in for the server, which keeps what it
// saves. In Chromium, with the server going down, it is in
// test/postgres-web-agent-edits-at-once-ui.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { identityOf } from "../src/core/postgres/agent-identity";
import type { AgentEdits } from "../src/renderer/src/agent-edits";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import { cleanName } from "../src/shared/names";
import { FAILED } from "../src/shared/rpc";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Agent, Conversation, Person, Skill } from "../src/shared/types";

class PageMarker1878 {
  n;
  constructor(n) {
    this.n = n;
  }
}
const KEY = "tucano-agent-edits";
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
// What the browser keeps for this tab, through a reload.
const tab = new Map<string, string>();
let isFull = false;
let visibility = "visible";
const nothing = (): void => undefined;
const location = { hash: "", pathname: "/", search: "" };
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  history: {
    replaceState: (_state: unknown, _title: string, to: string) => {
      location.hash = to.slice(to.indexOf("#"));
    },
  },
  localStorage: { getItem: () => null, removeItem: nothing, setItem: nothing },
  location,
  matchMedia: () => ({
    addEventListener: nothing,
    matches: false,
    removeEventListener: nothing,
  }),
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
Object.assign(document, { oninput: null });
Object.defineProperty(document, "visibilityState", { get: () => visibility });
// What a page listens to goes with it. One that the window still called would
// keep all of that page's code in memory until the end of this file.
let heeding: [EventTarget, string, EventListener][] = [];
const tellWhatListens = (target: EventTarget): void => {
  const listen = target.addEventListener.bind(target);
  Object.assign(target, {
    addEventListener: (
      type: string,
      heed: EventListener,
      options?: AddEventListenerOptions
    ) => {
      heeding.push([target, type, heed]);
      listen(type, heed, options);
    },
  });
};
tellWhatListens(document);
tellWhatListens(window);

const agentOf = (id: string, name: string): Agent =>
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
    true
  );
const DESK = agentOf("desk", "Front desk");
const BOOKS = agentOf("books", "Bookkeeper");
const channel = (name: string): Conversation => ({
  createdAt: 1,
  createdBy: "oak",
  id: name,
  kind: "channel",
  members: members.has(name) ? ["desk"] : [],
  name,
  unread: 0,
});
const REPORT: Skill = {
  agents: [],
  body: "Steps",
  createdAt: 1,
  description: "When",
  id: "report",
  name: "report",
  state: "active",
  updatedAt: 10,
};
const person = (id: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name: `Person ${id}`,
  role,
});
const METHODS: Method[] = [
  "connections",
  // Or an agent's page doesn't open again from its address.
  "createAgent",
  "listSkills",
  "saveSkill",
  "setChannelMembers",
  "setConnectionAccess",
  "snapshot",
  "updateAgent",
];
const NO = "Not yours to change";

// The server's side, as it is by now.
let agents: Agent[] = [];
// The channels that the front desk is in.
let members = new Set<string>();
let followers: string[] = [];
let level = "none";
let manage = true;
// What the one who starts on the page is in the team.
let role: Person["role"] = "admin";
let you = "fern";
let isListLost = false;
let areSkillsLost = false;

interface Asked {
  id: number;
  method: string;
  params: {
    add?: string[];
    level?: string;
    remove?: string[];
    skill?: Skill;
    was?: unknown;
  } & Partial<Agent>;
}
// As the server writes it (src/core/postgres/agents.ts).
const written = (was: Agent, to: Partial<Agent>): Agent => ({
  ...was,
  ...to,
  ...(to.name === undefined ? {} : { name: cleanName(to.name) }),
  ...(to.handle === undefined
    ? {}
    : { handle: to.handle.trim().replace(/^@/u, "").toLowerCase() }),
  ...(to.role === undefined ? {} : { role: identityOf(to).role }),
  ...(to.instructions === undefined
    ? {}
    : { instructions: identityOf(to).instructions }),
  // The search goes with the web.
  ...(to.web === false ? { webSearch: undefined } : {}),
});
const elsewhere = (id: string, to: Partial<Agent>): void => {
  agents = agents.map((a) => (a.id === id ? written(a, to) : a));
};
const save = ({ method, params }: Asked): unknown => {
  if (method === "updateAgent") {
    const { id = "", was: _was, ...to } = params;
    elsewhere(id, to);
    return agents.find((a) => a.id === id);
  }
  if (method === "saveSkill") {
    followers = params.skill?.agents ?? [];
    return { ...REPORT, agents: followers, updatedAt: 11 };
  }
  if (method === "setChannelMembers") {
    if (params.remove === undefined) {
      members.add(params.id ?? "");
    } else {
      members.delete(params.id ?? "");
    }
  }
  if (method === "setConnectionAccess") {
    level = params.level ?? "none";
  }
  return undefined;
};
const read = (method: string): unknown => {
  const access = level === "none" ? [] : [{ agentId: "desk", level }];
  const mail = { access, id: "mail", name: "Mail" };
  const skills = [{ ...REPORT, agents: followers }];
  if (method === "listSkills") {
    return skills;
  }
  return method === "connections"
    ? {
        connections: [
          { ...mail, origin: "https://mail.example", state: "ready" },
        ],
      }
    : {
        agents,
        approvals: [],
        artifacts: [],
        browsers: [],
        computers: [],
        connectors: [],
        conversations: [channel("money"), channel("sales")],
        memories: [],
        messages: [],
        people: [person("fern", role), person("oak", "owner")],
        postgres: {
          agents: { manage, service: "available" },
          methods: METHODS,
        },
        routines: [],
        settings: { language: "en", onboarding: { done: true } },
        skills,
        you,
      };
};
type Verdict = { code?: string; error: string } | { transport: number };
// What the page asked to be saved, in the order it came, and what the server
// says to each, by turn: with nothing to say, it saves.
let asked: Asked[] = [];
let verdicts: Verdict[] = [];
// The answers that wait for the test: to a save, and to what is connected.
let late: (() => void)[] | undefined;
let lists: (() => void)[] | undefined;
// How many times the page asked what is connected.
let listed = 0;
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (ask: Asked): void => {
    const { onmessage } = port;
    const say = (words: object): void => {
      onmessage({ data: { id: ask.id, ...words } });
    };
    const isList = ask.method === "connections";
    const isRead =
      isList || ask.method === "listSkills" || ask.method === "snapshot";
    const verdict = isRead ? undefined : verdicts.shift();
    const answer = (): void => {
      if (isList && you === "fern" && role === "member") {
        say({ error: NO });
      } else if (isRead) {
        const isLost =
          (isList && isListLost) ||
          (ask.method === "listSkills" && areSkillsLost);
        say(isLost ? { transport: 0 } : { result: read(ask.method) });
      } else {
        say(verdict ?? { result: save(ask) });
      }
    };
    if (isList) {
      listed += 1;
    }
    if (!isRead) {
      asked.push(ask);
    }
    const waiting = isList ? lists : late;
    if (waiting === undefined || (isRead && !isList)) {
      queueMicrotask(answer);
    } else {
      waiting.push(answer);
    }
  },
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

setLang("en");
const { createRoot } = await import("react-dom/client");
// The page's own code, which a reload starts again from nothing.
const load = async () => {
  vi.resetModules();
  const store = await import("../src/renderer/src/store");
  const edits = await import("../src/renderer/src/agent-edits");
  globalThis.pages1878 ??= [];
  Object.assign(store.start, {
    marker: new PageMarker1878(globalThis.pages1878.length + 1),
  });
  globalThis.pages1878.push(new WeakRef(store.start));
  const { PostgresAgentPage } =
    await import("../src/renderer/src/components/PostgresAgentPage");
  const { Toasts } = await import("../src/renderer/src/components/Toast");
  // As the app shows it (App.tsx): one screen at a time, over the notes.
  const Screen = (): ReactNode => {
    const view = store.useStore((s) => s.view);
    return (
      <>
        {view?.kind === "agent" && (
          <PostgresAgentPage key={view.id} id={view.id} />
        )}
        <Toasts />
      </>
    );
  };
  return { Screen, edits, store };
};

const at = document.querySelector<HTMLElement>("#root")!;
let page: Awaited<ReturnType<typeof load>>;
let root: Root;
const realSet = globalThis.setTimeout;
const realEvery = globalThis.setInterval;
const realClear = globalThis.clearTimeout;
let ticking = [];
globalThis.setTimeout = Object.assign((...a) => {
  const t = realSet(...a);
  ticking.push(t);
  return t;
}, realSet);
globalThis.setInterval = (...a) => {
  const t = realEvery(...a);
  ticking.push(t);
  return t;
};
const settle = async (work: () => void = nothing): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const start = async (): Promise<void> => {
  page = await load();
  await act(async () => {
    await page.store.start();
  });
  root = createRoot(at);
  await settle(() => {
    root.render(<page.Screen />);
  });
};
// The page goes, with nothing left of it but its tab.
const leave = async (): Promise<void> => {
  const left = new Map(tab);
  Object.assign(port, { onmessage: nothing });
  for (const [target, type, heed] of heeding) {
    target.removeEventListener(type, heed);
  }
  heeding = [];
  await settle(() => {
    root.unmount();
  });
  // Nor do its timers write in the tab any more, as when a note's time is over.
  page.edits.forgetAgentEdits();
  for (const t of ticking) {
    realClear(t);
  }
  ticking = [];
  tab.clear();
  for (const [key, value] of left) {
    tab.set(key, value);
  }
  late = undefined;
};
const startOver = async (): Promise<void> => {
  await leave();
  await start();
};
// Another account, with no reload: the page gets everything anew.
const comes = async (who: string): Promise<void> => {
  you = who;
  await act(async () => {
    await page.store.start();
  });
  await settle();
};
const hear = async (event: CoreEvent): Promise<void> => {
  await settle(() => {
    port.onmessage({ data: { event } });
  });
};
const arrive = async (waiting: (() => void)[] | undefined): Promise<void> => {
  late = undefined;
  lists = undefined;
  await settle(() => {
    for (const answer of waiting ?? []) {
      answer();
    }
  });
};
const look = async (to: "hidden" | "visible"): Promise<void> => {
  visibility = to;
  await settle(() => {
    document.dispatchEvent(new window.Event("visibilitychange"));
  });
};
const click = async (label: string): Promise<void> => {
  const found = [...at.querySelectorAll<HTMLElement>("button")].find(
    (b) => b.textContent?.trim() === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  await settle(() => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const open = async (id: string): Promise<void> => {
  await settle(() => {
    page.store.navigate({ id, kind: "agent" });
  });
};
const away = async (): Promise<void> => {
  await settle(() => {
    page.store.navigate({ kind: "people" });
  });
};
const edit = async (id: string, change: AgentEdits): Promise<void> => {
  const agent = page.store.agentById(page.store.getState(), id)!;
  await settle(() => {
    page.edits.editAgent(agent, change);
  });
};
// Saves it on its page, and the answer never comes: the line is gone.
const saveUnheard = async (id: string, change: AgentEdits): Promise<void> => {
  late = [];
  await open(id);
  await edit(id, change);
  await click(L("ui.dialogs.save"));
};
// Saves it, and is told how it went there or on another screen.
const saveHeard = async (
  verdict: Verdict | Verdict[],
  change: AgentEdits,
  isAway = false
): Promise<void> => {
  verdicts = [verdict].flat();
  await saveUnheard("desk", change);
  if (isAway) {
    await away();
  }
  await arrive(late);
};
// Saves it, and puts it back before the answer, which never comes.
const undone = async (
  change: AgentEdits,
  before: AgentEdits
): Promise<void> => {
  await saveUnheard("desk", change);
  await edit("desk", before);
};
const heard = async (): Promise<void> => {
  await hear({ agent: agents[0]!, type: "agent" });
};
// The server was still at the first save as the page came back.
const writeLate = async (): Promise<void> => {
  save(asked[0]!);
  await heard();
};
// Every channel, skill and connector, as the server has them by now.
const hearPicks = async (): Promise<void> => {
  await hear({ conversation: channel("money"), type: "conversation" });
  await hear({ type: "skills_changed" });
  await hear({ type: "connections" });
};
const writePickLate = async (): Promise<void> => {
  save(asked[0]!);
  await hearPicks();
};
const notes = (): (string | null)[] =>
  [...at.querySelectorAll(".toast:not(.is-leaving) .toast__text")].map(
    (t) => t.textContent
  );
const closeNotes = async (): Promise<void> => {
  await settle(() => {
    for (const { id } of page.store.getState().toasts) {
      page.store.dismissToast(id);
    }
  });
};
const reason = (): Element | null =>
  at.querySelector(".agent-page__save-row .field__error");
const bar = (): string | null =>
  at.querySelector(".agent-page__save")?.textContent ?? null;
const kept = (): Record<string, unknown> => {
  const whole: unknown = JSON.parse(tab.get(KEY) ?? "{}");
  return { ...(typeof whole === "object" ? whole : {}) };
};
const editsOf = (id = "desk"): AgentEdits => page.edits.editsOf(id);
const UNSURE = L("ui.rpc.changeNotConfirmed");
const told = (name: string, why = UNSURE): string =>
  `${L("ui.agentPage.saveStopped", { name })} ${why}`;
const UNNAMED = `${L("ui.agentPage.saveStoppedUnnamed")} ${L("ui.agentPage.goneWhy")}`;

describe("an agent's save as the page starts over", () => {
  beforeEach(async () => {
    agents = [DESK, BOOKS];
    members = new Set();
    followers = ["books"];
    level = "none";
    manage = true;
    role = "admin";
    you = "fern";
    isListLost = false;
    areSkillsLost = false;
    isFull = false;
    late = undefined;
    lists = undefined;
    verdicts = [];
    asked = [];
    listed = 0;
    visibility = "visible";
    location.hash = "#/people";
    tab.clear();
    await start();
  });

  afterEach(async () => {
    await closeNotes();
    await leave();
  });

  it.each<[string, AgentEdits]>([
    ["a name", { name: "Reception" }],
    ["a channel", { "channel:money": true }],
    ["a skill", { "skill:report": true }],
    ["a connector", { "service:mail": "read" }],
  ])(
    "says on another screen that %s on its way may not be saved, and leads back",
    async (_what, change) => {
      await saveUnheard("desk", change);
      await away();
      await startOver();
      expect(notes()).toStrictEqual([told("Front desk")]);
      expect(editsOf()).toStrictEqual(change);
      await click(L("ui.agentPage.backToAgent"));
      expect(page.store.getState().view).toStrictEqual({
        id: "desk",
        kind: "agent",
      });
      expect(reason()?.textContent).toBe(UNSURE);
      expect(reason()?.getAttribute("role")).toBe("status");
      expect(bar()).toContain(L("ui.dialogs.save"));
      // Only the person sends it again.
      expect(asked).toHaveLength(1);
    }
  );

  it("says it in the bar, and in no note, when the page opens on the agent", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await startOver();
    expect(page.store.getState().view).toMatchObject({ id: "desk" });
    expect(notes()).toStrictEqual([]);
    expect(reason()?.textContent).toBe(UNSURE);
    // Nothing had said it before.
    expect(reason()?.getAttribute("role")).toBe("alert");
    // Said, it is said no more on another screen.
    await away();
    await startOver();
    expect(notes()).toStrictEqual([]);
    await open("desk");
    expect(reason()?.getAttribute("role")).toBe("status");
    await click(L("ui.dialogs.save"));
    expect(bar()).toBeNull();
    expect(agents[0]?.name).toBe("Reception");
  });

  it.each<[string, AgentEdits]>([
    ["as it was typed", { name: "Reception", role: "Greets" }],
    [
      "written its own way",
      {
        handle: " @Reception ",
        instructions: "Be brief \n",
        name: " The\u00AD \uFB01rst  desk",
        role: "Greets\tand  sells ",
      },
    ],
    ["with the @ left blank", { handle: " ", name: "Reception" }],
    ["with nothing but the @ left blank", { handle: "" }],
  ])("says nothing of a save that the server had, %s", async (_how, change) => {
    await saveUnheard("desk", change);
    save(asked[0]!);
    await startOver();
    expect(bar()).toBeNull();
    expect(notes()).toStrictEqual([]);
    expect(editsOf()).toStrictEqual({});
    expect(tab.size).toBe(0);
  });

  it.each<[string, AgentEdits]>([
    ["a channel", { "channel:money": true }],
    ["a skill", { "skill:report": true }],
    ["a connector", { "service:mail": "read" }],
  ])("says nothing of %s that the server had", async (_what, change) => {
    await saveUnheard("desk", change);
    save(asked[0]!);
    await away();
    await startOver();
    expect(notes()).toStrictEqual([]);
    expect(editsOf()).toStrictEqual({});
    expect(tab.size).toBe(0);
  });

  it("keeps only what is missing of a save that got halfway", async () => {
    await saveUnheard("desk", { "channel:money": true, name: "Reception" });
    save(asked[0]!);
    await startOver();
    expect(editsOf()).toStrictEqual({ "channel:money": true });
    expect(reason()?.textContent).toBe(UNSURE);
    members.add("money");
    await startOver();
    expect(bar()).toBeNull();
    expect(tab.size).toBe(0);
  });

  it.each<[string, Verdict[], AgentEdits, AgentEdits, string]>([
    [
      "that never left",
      [{ transport: 0 }],
      { "channel:money": true, "channel:sales": true },
      { "channel:sales": true },
      UNSURE,
    ],
    [
      "that was refused",
      [{ error: NO }, { transport: 0 }],
      { "skill:report": true, "channel:money": true },
      { "skill:report": true },
      `report: ${NO}`,
    ],
  ])(
    "gives the reason of what is missing, and not of the rest: one %s",
    async (_how, said, change, left, why) => {
      await saveHeard(said, change);
      expect(reason()?.textContent).toContain(`#money: ${UNSURE}`);
      members.add("money");
      await startOver();
      expect(editsOf()).toStrictEqual(left);
      expect(reason()?.textContent).toBe(why);
      await startOver();
      expect(reason()?.textContent).toBe(why);
    }
  );

  it("lets go of what the server was still writing as the page came back", async () => {
    await saveUnheard("desk", { "channel:money": true, name: "Reception" });
    await startOver();
    expect(reason()?.textContent).toBe(UNSURE);
    await hear({ agent: { ...DESK, name: "Reception" }, type: "agent" });
    expect(editsOf()).toStrictEqual({ "channel:money": true });
    expect(reason()?.textContent).toBe(UNSURE);
    members.add("money");
    await hear({ conversation: channel("money"), type: "conversation" });
    expect(bar()).toBeNull();
    expect(tab.size).toBe(0);
  });

  it("goes on with its note when a part came late, and says it once", async () => {
    await saveUnheard("desk", { "channel:money": true, name: "Reception" });
    await away();
    await startOver();
    expect(notes()).toStrictEqual([told("Front desk")]);
    await hear({ agent: { ...DESK, name: "Reception" }, type: "agent" });
    expect(editsOf()).toStrictEqual({ "channel:money": true });
    expect(notes()).toStrictEqual([told("Front desk")]);
    await closeNotes();
    agents = [{ ...DESK, name: "Reception" }, BOOKS];
    await startOver();
    expect(notes()).toStrictEqual([]);
    await open("desk");
    expect(reason()?.textContent).toBe(UNSURE);
  });

  it.each<[string, AgentEdits]>([
    ["in the same field", { name: "Reception desk" }],
    ["in another field", { role: "Greets" }],
  ])(
    "doesn't blame the save for what was typed after it %s",
    async (_where, typed) => {
      await saveUnheard("desk", { name: "Reception" });
      await edit("desk", typed);
      save(asked[0]!);
      await startOver();
      expect(notes()).toStrictEqual([]);
      expect(reason()).toBeNull();
      expect(bar()).toContain(L("ui.agentPage.unsaved"));
      expect(editsOf()).toStrictEqual(typed);
    }
  );

  it.each([
    ["never got there", false, {}],
    ["got there", true, { wiki: "none" }],
  ])(
    "doesn't miss a change put back on its way, when the save %s",
    async (_how, isSaved, left) => {
      await saveUnheard("desk", { wiki: "read" });
      await edit("desk", { wiki: "none" });
      if (isSaved) {
        save(asked[0]!);
      }
      await away();
      await startOver();
      expect(notes()).toStrictEqual([]);
      expect(editsOf()).toStrictEqual(left);
    }
  );

  it("shows a change put back as not saved once the server writes the save late", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    // Nothing differs yet.
    expect(editsOf()).toStrictEqual({});
    expect(bar()).toBeNull();
    await writeLate();
    expect(editsOf()).toStrictEqual({ name: "Front desk" });
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
    expect(reason()).toBeNull();
    // It was their own save, and no one else's.
    expect(at.querySelector(".agent-page__changed")).toBeNull();
    // Only the person sends it again, over what they were shown.
    expect(asked).toHaveLength(1);
    await click(L("ui.dialogs.save"));
    expect(asked[1]?.params).toStrictEqual({
      id: "desk",
      name: "Front desk",
      was: { name: "Reception" },
    });
    expect(bar()).toBeNull();
    expect(tab.size).toBe(0);
  });

  it.each<[string, AgentEdits, AgentEdits]>([
    [
      "a model",
      { ai: { model: "claude-opus-5-6", provider: "anthropic" } },
      { ai: null },
    ],
    ["a switch", { wiki: "read" }, { wiki: "none" }],
    [
      "words the server writes its own way",
      { instructions: "Be brief \n" },
      { instructions: "" },
    ],
  ])("does so with %s", async (_what, change, before) => {
    await undone(change, before);
    await startOver();
    expect(editsOf()).toStrictEqual({});
    await writeLate();
    expect(editsOf()).toStrictEqual(before);
    expect(at.querySelector(".agent-page__changed")).toBeNull();
  });

  it("does so when the page starts over once more, and the server wrote it meanwhile", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    await startOver();
    expect(editsOf()).toStrictEqual({});
    save(asked[0]!);
    await startOver();
    expect(editsOf()).toStrictEqual({ name: "Front desk" });
    expect(at.querySelector(".agent-page__changed")).toBeNull();
    expect(notes()).toStrictEqual([]);
  });

  it.each([
    ["before the page starts over", false],
    ["after it", true],
  ])(
    "does so with one put back once its answer was lost, %s",
    async (_when, isAfter) => {
      await saveHeard({ transport: 0 }, { name: "Reception" });
      if (isAfter) {
        await startOver();
      }
      expect(reason()?.textContent).toBe(UNSURE);
      await edit("desk", { name: "Front desk" });
      expect(bar()).toBeNull();
      save(asked[0]!);
      await startOver();
      expect(editsOf()).toStrictEqual({ name: "Front desk" });
      expect(at.querySelector(".agent-page__changed")).toBeNull();
    }
  );

  describe("with the web put back, which took the search with it", () => {
    const both = { web: true, webSearch: true } as const;
    beforeEach(async () => {
      elsewhere("desk", both);
      await heard();
    });

    it.each<[string, () => Promise<void>]>([
      [
        "before the page starts over, and the server writes it after",
        async () => {
          await undone({ web: false }, { web: true });
          await startOver();
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
      ],
      [
        "before the page starts over, and the server wrote it meanwhile",
        async () => {
          await undone({ web: false }, { web: true });
          save(asked[0]!);
          await startOver();
        },
      ],
      [
        "before it starts over twice, and the server wrote it in between",
        async () => {
          await undone({ web: false }, { web: true });
          await startOver();
          save(asked[0]!);
          await startOver();
        },
      ],
      [
        "after the page started over",
        async () => {
          await saveUnheard("desk", { web: false });
          await startOver();
          await edit("desk", { web: true });
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
      ],
      [
        "before the answer was lost, on the same page",
        async () => {
          verdicts = [{ transport: 0 }];
          await undone({ web: false }, { web: true });
          await arrive(late);
          await writeLate();
        },
      ],
      [
        "with the search turned off and on too, before the answer was lost",
        async () => {
          verdicts = [{ transport: 0 }];
          await undone({ web: false }, { web: true });
          await edit("desk", { webSearch: false });
          await edit("desk", { webSearch: true });
          await arrive(late);
          await writeLate();
        },
      ],
      [
        "with the search turned off before the server writes it, and on after",
        async () => {
          await undone({ web: false }, { web: true });
          await startOver();
          await edit("desk", { webSearch: false });
          await writeLate();
          await edit("desk", { webSearch: true });
        },
      ],
      [
        "once the answer was lost, on the same page",
        async () => {
          await saveHeard({ transport: 0 }, { web: false });
          await edit("desk", { web: true });
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
      ],
      [
        "once the page heard of the save whose answer was lost",
        async () => {
          await saveHeard({ transport: 0 }, { web: false });
          await writeLate();
          expect(editsOf()).toStrictEqual({ web: false });
          await edit("desk", { web: true });
        },
      ],
      [
        "once the answer was lost, of a save that the page had heard of",
        async () => {
          verdicts = [{ transport: 0 }];
          await saveUnheard("desk", { web: false });
          await writeLate();
          await arrive(late);
          await edit("desk", { web: true });
        },
      ],
      [
        "before the server stopped halfway",
        async () => {
          verdicts = [{ code: FAILED, error: "It stopped" }];
          await undone({ web: false }, { web: true });
          await arrive(late);
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
      ],
    ])("shows both as not saved, %s", async (_when, goes) => {
      await goes();
      expect(editsOf()).toStrictEqual(both);
      expect(bar()).toContain(L("ui.dialogs.save"));
      expect(at.querySelector(".agent-page__changed")).toBeNull();
      expect(asked).toHaveLength(1);
      await click(L("ui.dialogs.save"));
      expect(asked[1]?.params).toStrictEqual({
        id: "desk",
        was: { web: false, webSearch: false },
        ...both,
      });
      expect(agents[0]).toMatchObject(both);
      expect(bar()).toBeNull();
      expect(tab.size).toBe(0);
    });

    it.each<[string, () => Promise<void>, AgentEdits]>([
      [
        "the web wasn't put back",
        async () => {
          await saveUnheard("desk", { web: false });
          await startOver();
          await writeLate();
        },
        {},
      ],
      [
        "both were turned off by hand",
        async () => {
          await undone({ web: false, webSearch: false }, { web: true });
          await startOver();
          await writeLate();
        },
        { web: true },
      ],
      [
        "both were turned off by hand, after a save that took the search",
        async () => {
          await saveHeard([], { web: false });
          await heard();
          await saveHeard([], both);
          await heard();
          asked = [];
          await undone({ web: false, webSearch: false }, { web: true });
          await startOver();
          await writeLate();
        },
        { web: true },
      ],
      [
        "the search was turned off before the page started over",
        async () => {
          await undone({ web: false }, { web: true });
          await edit("desk", { webSearch: false });
          await startOver();
          await writeLate();
        },
        { web: true, webSearch: false },
      ],
      [
        "the search was turned off after it",
        async () => {
          await undone({ web: false }, { web: true });
          await startOver();
          await edit("desk", { webSearch: false });
          await writeLate();
        },
        { web: true, webSearch: false },
      ],
      [
        "it was turned off between two times that the page started over",
        async () => {
          await undone(
            { web: false, "service:mail": "read" },
            { web: true, "service:mail": "none" }
          );
          save(asked[0]!);
          lists = [];
          await startOver();
          expect(editsOf()).toMatchObject(both);
          await edit("desk", { webSearch: false });
          await startOver();
        },
        { "service:mail": "none", web: true },
      ],
      [
        "all of it was discarded once the answer was lost",
        async () => {
          verdicts = [{ transport: 0 }];
          await undone({ web: false }, { web: true });
          await arrive(late);
          await settle(() => {
            page.edits.discardEdits("desk");
          });
          await writeLate();
        },
        {},
      ],
      [
        "a lost save had turned off only the search, which was put back",
        async () => {
          await saveHeard({ transport: 0 }, { webSearch: false });
          await edit("desk", { webSearch: true });
          expect(editsOf()).toStrictEqual({});
          await saveUnheard("desk", { web: false });
          save(asked[1]!);
          await heard();
          await arrive(late);
        },
        {},
      ],
      [
        "someone else turned both on and off again after the save",
        async () => {
          await saveHeard({ transport: 0 }, { web: false });
          await writeLate();
          elsewhere("desk", both);
          await heard();
          elsewhere("desk", { web: false });
          await heard();
          await edit("desk", { web: true });
        },
        { web: true },
      ],
      [
        "someone else turned the search off meanwhile",
        async () => {
          await undone({ web: false }, { web: true });
          elsewhere("desk", { webSearch: undefined });
          await startOver();
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
        { web: true },
      ],
      [
        "someone else turned the search off after it",
        async () => {
          await undone({ web: false }, { web: true });
          await startOver();
          elsewhere("desk", { webSearch: undefined });
          await heard();
          expect(editsOf()).toStrictEqual({});
          await writeLate();
        },
        { web: true },
      ],
      [
        "a page from before this one left the save",
        async () => {
          await undone({ web: false }, { web: true });
          await leave();
          const { searched: _new, ...older } = kept();
          tab.set(KEY, JSON.stringify(older));
          await start();
          await writeLate();
        },
        { web: true },
      ],
    ])("has no search to turn on when %s", async (_when, goes, left) => {
      await goes();
      expect(editsOf()).toStrictEqual(left);
      expect(at.querySelector(".agent-page__changed")).toBeNull();
    });

    it("waits as long as for the web, from when the answer was lost", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        verdicts = [{ transport: 0 }];
        await undone({ web: false }, { web: true });
        vi.setSystemTime(Date.now() + 100_000);
        await arrive(late);
        vi.setSystemTime(Date.now() + 100_000);
        await writeLate();
        expect(editsOf()).toStrictEqual(both);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["of a save that could still come", 0, both],
      ["but not of one from long before", 121_000, { web: true }],
    ])("and from when the server is back, %s", async (_what, before, left) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        verdicts = [{ transport: 0 }];
        await undone({ web: false }, { web: true });
        await arrive(late);
        vi.setSystemTime(Date.now() + before);
        await settle(() => {
          window.dispatchEvent(new window.Event("tucano:reloading"));
        });
        vi.setSystemTime(Date.now() + 600_000);
        save(asked[0]!);
        await startOver();
        expect(editsOf()).toStrictEqual(left);
      } finally {
        vi.useRealTimers();
      }
    });

    it("doesn't wait longer for a save of the web on that was lost too", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        verdicts = [{ transport: 0 }, { transport: 0 }];
        await undone({ web: false }, { web: true });
        await arrive(late);
        vi.setSystemTime(Date.now() + 100_000);
        await click(L("ui.dialogs.save"));
        expect(asked).toHaveLength(2);
        vi.setSystemTime(Date.now() + 100_000);
        elsewhere("desk", { web: false });
        await heard();
        expect(editsOf()).toStrictEqual({ web: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it("still shows off a search whose lost save turned it on, with the web saved off after", async () => {
      elsewhere("desk", { webSearch: undefined });
      await heard();
      await saveHeard({ transport: 0 }, { webSearch: true });
      await edit("desk", { webSearch: false });
      expect(editsOf()).toStrictEqual({});
      await saveUnheard("desk", { web: false });
      await writeLate();
      expect(editsOf()).toStrictEqual({ web: false, webSearch: false });
    });

    it("doesn't take it so either when the web is put back only then", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await saveHeard({ transport: 0 }, { web: false });
        vi.setSystemTime(Date.now() + 121_000);
        elsewhere("desk", { web: false });
        await heard();
        await edit("desk", { web: true });
        expect(editsOf()).toStrictEqual({ web: true });
      } finally {
        vi.useRealTimers();
      }
    });

    // The web was put back before its answer was lost, so it is still to save.
    it.each(["an elapsed timer", "a sleeping tab"] as const)(
      "doesn't take someone else's change for its own save long after, with %s",
      async (pause) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          verdicts = [{ transport: 0 }];
          await undone({ web: false }, { web: true });
          await arrive(late);
          expect(editsOf()).toStrictEqual({ web: true });
          if (pause === "an elapsed timer") {
            await vi.advanceTimersByTimeAsync(121_000);
          } else {
            vi.setSystemTime(Date.now() + 121_000);
          }
          elsewhere("desk", { web: false });
          await heard();
          expect(editsOf()).toStrictEqual({ web: true });
          // Nor with the web turned off and on once more.
          await edit("desk", { web: false });
          await edit("desk", { web: true });
          expect(editsOf()).toStrictEqual({ web: true });
        } finally {
          vi.useRealTimers();
        }
      }
    );
  });

  describe("with a channel, a skill or a connector put back", () => {
    const CHANNEL = "channel:money";
    const SKILL = "skill:report";
    const MAIL = "service:mail";
    const PICKS: [string, AgentEdits, AgentEdits][] = [
      ["a channel", { [CHANNEL]: true }, { [CHANNEL]: false }],
      ["a skill", { [SKILL]: true }, { [SKILL]: false }],
      ["a connector", { [MAIL]: "write" }, { [MAIL]: "none" }],
    ];
    const STOPPED = { code: FAILED, error: "It went wrong" };
    // The other way around: the agent has them, and the save takes one away.
    const givesAll = async (): Promise<void> => {
      members = new Set(["money"]);
      followers = ["books", "desk"];
      level = "write";
      await startOver();
    };

    it.each(PICKS)(
      "shows %s as not saved once the server writes the save late",
      async (_what, change, before) => {
        await undone(change, before);
        await startOver();
        // Nothing differs yet.
        expect(editsOf()).toStrictEqual({});
        expect(bar()).toBeNull();
        await writePickLate();
        expect(editsOf()).toStrictEqual(before);
        expect(bar()).toContain(L("ui.agentPage.unsaved"));
        expect(reason()).toBeNull();
        expect(notes()).toStrictEqual([]);
        // Only the person sends it again.
        expect(asked).toHaveLength(1);
        await click(L("ui.dialogs.save"));
        expect(asked).toHaveLength(2);
        expect([...members, ...followers, level]).toStrictEqual([
          "books",
          "none",
        ]);
        expect(bar()).toBeNull();
        expect(tab.size).toBe(0);
      }
    );

    it.each<[string, AgentEdits, AgentEdits]>([
      ["a channel", { [CHANNEL]: false }, { [CHANNEL]: true }],
      ["a skill", { [SKILL]: false }, { [SKILL]: true }],
      ["a connector", { [MAIL]: "read" }, { [MAIL]: "write" }],
    ])(
      "does so with %s that the save took away",
      async (_what, change, before) => {
        await givesAll();
        await undone(change, before);
        await startOver();
        expect(editsOf()).toStrictEqual({});
        await writePickLate();
        expect(editsOf()).toStrictEqual(before);
      }
    );

    it.each(PICKS)(
      "does so with %s when the page starts over once more, and the server wrote it meanwhile",
      async (_what, change, before) => {
        await undone(change, before);
        await startOver();
        await startOver();
        expect(editsOf()).toStrictEqual({});
        save(asked[0]!);
        await startOver();
        expect(editsOf()).toStrictEqual(before);
        expect(notes()).toStrictEqual([]);
      }
    );

    describe.each<[string, Verdict]>([
      ["got no answer", { transport: 0 }],
      ["stopped halfway", STOPPED],
    ])("after the save %s", (_how, verdict) => {
      it.each(PICKS)(
        "does so with %s put back before the page starts over",
        async (_what, change, before) => {
          await saveHeard(verdict, change);
          await edit("desk", before);
          await startOver();
          expect(editsOf()).toStrictEqual({});
          await writePickLate();
          expect(editsOf()).toStrictEqual(before);
        }
      );

      it.each(PICKS)(
        "does so with %s put back once the page is there again",
        async (_what, change, before) => {
          await saveHeard(verdict, change);
          await startOver();
          expect(editsOf()).toStrictEqual(change);
          expect(reason()).not.toBeNull();
          await edit("desk", before);
          expect(editsOf()).toStrictEqual({});
          await writePickLate();
          expect(editsOf()).toStrictEqual(before);
        }
      );
    });

    it.each(PICKS)(
      "does so with %s on a page that never went, when the server stopped halfway",
      async (_what, change, before) => {
        verdicts = [STOPPED];
        await undone(change, before);
        await arrive(late);
        expect(editsOf()).toStrictEqual({});
        await writePickLate();
        expect(editsOf()).toStrictEqual(before);
      }
    );

    it("does so with one that stopped halfway before the network went with another", async () => {
      verdicts = [STOPPED, { transport: 0 }];
      late = [];
      await open("desk");
      await edit("desk", { [CHANNEL]: true, "channel:sales": true });
      await click(L("ui.dialogs.save"));
      await edit("desk", { [CHANNEL]: false, "channel:sales": false });
      const first = late;
      late = [];
      await settle(() => {
        for (const answer of first) {
          answer();
        }
      });
      await arrive(late);
      await startOver();
      expect(editsOf()).toStrictEqual({});
      await writePickLate();
      expect(editsOf()).toStrictEqual({ [CHANNEL]: false });
    });

    it.each([
      ["was lost too", false],
      ["was on its way", true],
    ])(
      "does so though the save that put it back %s",
      async (_how, isOnItsWay) => {
        await saveHeard({ transport: 0 }, { [CHANNEL]: true });
        await edit("desk", { [CHANNEL]: false });
        verdicts = [{ transport: 0 }];
        late = isOnItsWay ? [] : undefined;
        await click(L("ui.dialogs.save"));
        expect(asked).toHaveLength(2);
        await startOver();
        expect(editsOf()).toStrictEqual({});
        await writePickLate();
        expect(editsOf()).toStrictEqual({ [CHANNEL]: false });
      }
    );

    it("does so with a connector on another screen, where nothing else asks for it", async () => {
      await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
      await startOver();
      await away();
      const before = listed;
      await hear({ type: "connections" });
      expect(listed).toBe(before + 1);
      expect(editsOf()).toStrictEqual({});
      await writePickLate();
      expect(editsOf()).toStrictEqual({ [MAIL]: "none" });
      // Nothing of it is awaited any more.
      const after = listed;
      await hear({ type: "connections" });
      expect(listed).toBe(after);
      await open("desk");
      expect(bar()).toContain(L("ui.agentPage.unsaved"));
    });

    it.each([false, true])(
      "drops a background list of connectors after losing administration, even if it is restored: %s",
      async (restored) => {
        await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
        isListLost = true;
        await startOver();
        await away();
        expect(page.store.getState().services).toBeNull();
        isListLost = false;
        lists = [];
        await hear({ type: "connections" });
        expect(lists).toHaveLength(1);
        await hear({
          people: [person("fern", "member"), person("oak", "owner")],
          type: "people",
        });
        if (restored) {
          await hear({
            people: [person("fern", "admin"), person("oak", "owner")],
            type: "people",
          });
        }
        // The server had already read the answer while the person was an administrator.
        await arrive(lists);
        expect(page.store.getState().services).toBeNull();
      }
    );

    it("does so with a connector that the server wrote while the page was gone, opened on another screen", async () => {
      await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
      await startOver();
      await away();
      save(asked[0]!);
      await startOver();
      expect(page.store.getState().view?.kind).not.toBe("agent");
      expect(editsOf()).toStrictEqual({ [MAIL]: "none" });
    });

    it("does not reconcile a save from a connector read made before losing administration", async () => {
      await saveUnheard("desk", { [MAIL]: "write" });
      await away();
      lists = [];
      await startOver();
      expect(lists).toHaveLength(1);
      await hear({
        people: [person("fern", "member"), person("oak", "owner")],
        type: "people",
      });
      await hear({
        people: [person("fern", "admin"), person("oak", "owner")],
        type: "people",
      });
      await arrive(lists);
      expect(page.store.getState().services).toBeNull();
      expect(notes()).toStrictEqual([]);
    });

    it.each<[string, string, AgentEdits]>([
      ["never wrote the save", "none", {}],
      ["wrote it between the two", "write", { [MAIL]: "none" }],
    ])(
      "goes by the list of connectors that came, though it is asked for again: the server %s",
      async (_what, by, left) => {
        await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
        await away();
        lists = [];
        await startOver();
        await hear({ type: "connections" });
        const [first, second] = lists;
        expect(lists).toHaveLength(2);
        await settle(first);
        expect(notes()).toStrictEqual([]);
        expect(editsOf()).toStrictEqual({});
        level = by;
        await settle(second);
        expect(notes()).toStrictEqual([]);
        expect(editsOf()).toStrictEqual(left);
      }
    );

    it("goes by the newer list when the one asked for first is lost", async () => {
      await saveUnheard("desk", { [MAIL]: "write" });
      await away();
      lists = [];
      await startOver();
      level = "write";
      await hear({ type: "connections" });
      const [first, second] = lists;
      await settle(second);
      isListLost = true;
      await settle(first);
      expect(notes()).toStrictEqual([]);
      expect(editsOf()).toStrictEqual({});
    });

    it("keeps a skill put back to save though the skills left the page before the connectors came", async () => {
      await undone({ [MAIL]: "write", [SKILL]: true }, { [SKILL]: false });
      await away();
      lists = [];
      await startOver();
      followers = ["books", "desk"];
      await hear({ type: "skills_changed" });
      areSkillsLost = true;
      await hear({ id: "books", type: "agent_removed" });
      expect(page.store.getState().skills).toStrictEqual([]);
      await arrive(lists);
      expect(editsOf()).toStrictEqual({ [MAIL]: "write", [SKILL]: false });
    });

    it("keeps it to save when the page settles its picks by what was there before", async () => {
      await undone({ [CHANNEL]: true }, { [CHANNEL]: false });
      await startOver();
      const { agentById, getState } = page.store;
      const { channelRows } = await import("../src/renderer/src/agent-picks");
      const before = channelRows(getState(), agentById(getState(), "desk")!);
      await writePickLate();
      await settle(() => {
        page.edits.dropSettled("desk", before);
      });
      expect(editsOf()).toStrictEqual({ [CHANNEL]: false });
    });

    it("leaves it to the agent's page to ask what is connected while it is open", async () => {
      await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
      await startOver();
      const before = listed;
      await hear({ type: "connections" });
      expect(listed).toBe(before + 1);
    });

    it.each(PICKS)(
      "says nothing of %s while the server never writes the save",
      async (_what, change, before) => {
        await undone(change, before);
        await startOver();
        members.add("sales");
        await hear({ conversation: channel("sales"), type: "conversation" });
        await hearPicks();
        await heard();
        await startOver();
        expect(editsOf()).toStrictEqual({});
        expect(bar()).toBeNull();
        expect(notes()).toStrictEqual([]);
        expect(asked).toHaveLength(1);
      }
    );

    it("doesn't take the skills for gone while their list is read again", async () => {
      await givesAll();
      await undone({ [SKILL]: false }, { [SKILL]: true });
      await startOver();
      areSkillsLost = true;
      await hear({ id: "books", type: "agent_removed" });
      expect(page.store.getState().skills).toStrictEqual([]);
      expect(editsOf()).toStrictEqual({});
      areSkillsLost = false;
      await hearPicks();
      expect(editsOf()).toStrictEqual({});
      await writePickLate();
      expect(editsOf()).toStrictEqual({ [SKILL]: true });
    });

    describe.each([
      ["still their own save", 110_000],
      ["someone else's", 121_000],
    ])("that comes so late that it is %s", (_whose, ms) => {
      it.each(PICKS)("knows whose %s is", async (_what, change, before) => {
        const left = ms < 120_000 ? before : {};
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          await undone(change, before);
          await startOver();
          await vi.advanceTimersByTimeAsync(ms);
          expect(tab.size).toBe(Object.keys(left).length);
          await writePickLate();
          expect(editsOf()).toStrictEqual(left);
          expect(bar() === null).toBe(ms > 120_000);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it("lets go of a connector once someone else set another level", async () => {
      await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
      await startOver();
      level = "read";
      await hearPicks();
      expect(editsOf()).toStrictEqual({});
      expect(tab.size).toBe(0);
      await writePickLate();
      expect(editsOf()).toStrictEqual({});
      expect(bar()).toBeNull();
    });

    it.each(PICKS)(
      "lets go of %s once it is discarded",
      async (_what, change, before) => {
        await saveHeard({ transport: 0 }, change);
        await edit("desk", before);
        // While the page is there it says so, as the save may have gone through.
        expect(editsOf()).toStrictEqual(before);
        await click(L("ui.teams.discard"));
        expect(tab.size).toBe(0);
        await writePickLate();
        await startOver();
        expect(editsOf()).toStrictEqual({});
      }
    );

    it.each(PICKS)(
      "lets go of %s given up while it was on its way",
      async (_what, change) => {
        await saveUnheard("desk", change);
        await settle(() => {
          page.edits.discardEdits("desk");
        });
        await startOver();
        expect(tab.size).toBe(0);
        await writePickLate();
        expect(editsOf()).toStrictEqual({});
      }
    );

    it.each(PICKS)(
      "lets go of %s once it is saved at the second try",
      async (_what, change) => {
        await saveHeard({ transport: 0 }, change);
        await click(L("ui.dialogs.save"));
        expect(asked).toHaveLength(2);
        expect(bar()).toBeNull();
        expect(tab.size).toBe(0);
      }
    );

    it.each(PICKS)(
      "says nothing of %s that they want again by the time it comes",
      async (_what, change, before) => {
        await undone(change, before);
        await startOver();
        await edit("desk", change);
        expect(editsOf()).toStrictEqual(change);
        await edit("desk", before);
        expect(editsOf()).toStrictEqual({});
        await edit("desk", change);
        await writePickLate();
        expect(editsOf()).toStrictEqual({});
        expect(bar()).toBeNull();
        expect(tab.size).toBe(0);
      }
    );

    it.each<[string, () => Promise<void>]>([
      ["before the page is there again", startOver],
      [
        "while the page is there",
        async () => {
          const people = [person("fern", role), person("oak", "owner")];
          await hear({ people, type: "people" });
        },
      ],
    ])(
      "says nothing of a connector to who stopped being an administrator %s",
      async (_when, hears) => {
        await undone({ [MAIL]: "write" }, { [MAIL]: "none" });
        await startOver();
        await away();
        role = "member";
        const before = listed;
        await hears();
        await writePickLate();
        expect(listed).toBe(before);
        expect(page.store.getState().services).toBeNull();
        expect(editsOf()).toStrictEqual({});
        await open("desk");
        expect(listed).toBe(before);
        expect(editsOf()).toStrictEqual({});
        expect(bar()).toBeNull();
        expect(notes()).toStrictEqual([]);
      }
    );

    it.each([
      ["on the agent's page", false],
      ["on another screen", true],
    ])(
      "says nothing of a connector on its way to who is no administrator by then, %s",
      async (_where, isAway) => {
        await saveUnheard("desk", { [MAIL]: "write", [CHANNEL]: true });
        if (isAway) {
          await away();
        }
        role = "member";
        const before = listed;
        members.add("money");
        await startOver();
        expect(listed).toBe(before);
        expect(notes()).toStrictEqual([]);
        await open("desk");
        expect(bar()).toBeNull();
        expect(listed).toBe(before);
      }
    );

    it("names no connector among the reasons to who is no administrator any more", async () => {
      await saveHeard([STOPPED, STOPPED], { [CHANNEL]: true, [MAIL]: "write" });
      expect(reason()?.textContent).toContain("Mail");
      role = "member";
      await startOver();
      expect(reason()?.textContent).toBe(`#money: ${STOPPED.error}`);
    });

    describe.each<[string, () => Promise<void>]>([
      [
        "on the same page",
        async () => {
          await comes("oak");
        },
      ],
      [
        "in this tab",
        async () => {
          you = "oak";
          await startOver();
        },
      ],
    ])("with the next person %s", (_where, takesOver) => {
      it.each(PICKS)(
        "leaves them nothing of %s",
        async (_what, change, before) => {
          await undone(change, before);
          await startOver();
          expect(tab.size).toBe(1);
          await takesOver();
          expect(tab.size).toBe(0);
          await writePickLate();
          expect(editsOf()).toStrictEqual({});
          expect(bar()).toBeNull();
          // Nor is it back for who had it.
          you = "fern";
          await startOver();
          expect(editsOf()).toStrictEqual({});
        }
      );
    });

    it.each(PICKS)(
      "keeps nothing of %s once this device was signed out",
      async (_what, change, before) => {
        await undone(change, before);
        await startOver();
        await settle(() => {
          page.edits.forgetAgentEdits();
        });
        expect(tab.size).toBe(0);
        await writePickLate();
        expect(tab.size).toBe(0);
        expect(bar()).toBeNull();
      }
    );
  });

  it("says nothing of a change put back while the server never writes the save", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    elsewhere("desk", { role: "Greets" });
    await hear({ agent: agents[0]!, type: "agent" });
    await startOver();
    expect(editsOf()).toStrictEqual({});
    expect(bar()).toBeNull();
    expect(notes()).toStrictEqual([]);
    expect(asked).toHaveLength(1);
  });

  it.each<[string, number, AgentEdits]>([
    ["still their own save", 110_000, { wiki: "none" }],
    ["someone else's", 121_000, {}],
  ])(
    "takes the same value for %s, by how late it comes to a page that is back",
    async (_whose, ms, left) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await undone({ wiki: "read" }, { wiki: "none" });
        await startOver();
        await vi.advanceTimersByTimeAsync(ms);
        expect(tab.size).toBe(Object.keys(left).length);
        await writeLate();
        expect(editsOf()).toStrictEqual(left);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it.each<[string, number, AgentEdits, number]>([
    ["still their own save", 110_000, { wiki: "none" }, 0],
    ["someone else's", 121_000, {}, 1],
  ])(
    "takes the same value for %s, by how late it comes to a page that never went",
    async (_whose, ms, left, changed) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await saveHeard(
          { transport: 504 },
          { name: "Reception", wiki: "read" }
        );
        await edit("desk", { name: "Front desk", wiki: "none" });
        expect(bar()).toBeNull();
        await vi.advanceTimersByTimeAsync(ms);
        // Typed again, over what they may know or not.
        await edit("desk", { name: "Lobby" });
        await writeLate();
        expect(editsOf()).toStrictEqual({ ...left, name: "Lobby" });
        expect(at.querySelectorAll(".agent-page__changed li")).toHaveLength(
          changed
        );
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it.each(["elapsed timer", "sleeping tab"] as const)(
    "doesn't renew a live save after expiry and reload: %s",
    async (clock) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await saveHeard({ transport: 504 }, { wiki: "read" });
        await edit("desk", { wiki: "none" });
        expect(tab.size).toBe(1);
        if (clock === "sleeping tab") {
          // The elapsed time is visible before a suspended timer can clean up.
          vi.setSystemTime(Date.now() + 121_000);
        } else {
          await vi.advanceTimersByTimeAsync(121_000);
        }
        await startOver();
        elsewhere("desk", { wiki: "read" });
        await hear({ agent: agents[0]!, type: "agent" });
        expect(editsOf()).toStrictEqual({});
        expect(bar()).toBeNull();
        expect(tab.size).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("waits for a save lost later as long as for the first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await undone({ wiki: "read" }, { wiki: "none" });
      await startOver();
      await vi.advanceTimersByTimeAsync(100_000);
      await saveHeard({ transport: 0 }, { name: "Reception" });
      await edit("desk", { name: "Front desk" });
      // The bridge can wait for the server for a long time before reloading.
      await settle(() => {
        window.dispatchEvent(new window.Event("tucano:reloading"));
      });
      await vi.advanceTimersByTimeAsync(600_000);
      save(asked[1]!);
      await startOver();
      expect(editsOf()).toStrictEqual({ name: "Front desk" });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["before the answer", true, false],
    ["after it", false, false],
    ["before the answer, with the page starting over", true, true],
    ["after it, with the page starting over", false, true],
  ])(
    "does so with one put back %s, when the server stopped halfway",
    async (_when, isBefore, isGone) => {
      const stopped = { code: FAILED, error: "It went wrong" };
      if (isBefore) {
        verdicts = [stopped];
        await undone({ name: "Reception" }, { name: "Front desk" });
        await arrive(late);
      } else {
        await saveHeard(stopped, { name: "Reception" });
        await edit("desk", { name: "Front desk" });
      }
      if (isGone) {
        await startOver();
      }
      expect(editsOf()).toStrictEqual({});
      await writeLate();
      expect(editsOf()).toStrictEqual({ name: "Front desk" });
      expect(at.querySelector(".agent-page__changed")).toBeNull();
    }
  );

  it("does so with one put back while the page asks what is connected", async () => {
    await saveUnheard("desk", { name: "Reception", "service:mail": "write" });
    lists = [];
    await startOver();
    await edit("desk", { name: "Front desk" });
    await arrive(lists);
    expect(editsOf()).toStrictEqual({ "service:mail": "write" });
    await writeLate();
    expect(editsOf()).toStrictEqual({
      name: "Front desk",
      "service:mail": "write",
    });
    expect(reason()?.textContent).toBe(UNSURE);
  });

  it("goes on with what is missing of a save that also had a change put back", async () => {
    await undone(
      { "channel:money": true, name: "Reception", role: "Greets" },
      { name: "Front desk" }
    );
    await startOver();
    expect(editsOf()).toStrictEqual({ "channel:money": true, role: "Greets" });
    expect(reason()?.textContent).toBe(UNSURE);
    await writeLate();
    expect(editsOf()).toStrictEqual({
      "channel:money": true,
      name: "Front desk",
    });
    expect(reason()?.textContent).toBe(UNSURE);
    await startOver();
    expect(editsOf()).toStrictEqual({
      "channel:money": true,
      name: "Front desk",
    });
    expect(reason()?.textContent).toBe(UNSURE);
  });

  it("keeps what was typed again over a change put back, and knows the save for their own", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    await edit("desk", { name: "Lobby" });
    await writeLate();
    expect(editsOf()).toStrictEqual({ name: "Lobby" });
    expect(at.querySelector(".agent-page__changed")).toBeNull();
    // Settled by now: the next one is not that save.
    await edit("desk", { name: "Reception" });
    expect(editsOf()).toStrictEqual({});
    await hear({ agent: DESK, type: "agent" });
    await writeLate();
    expect(editsOf()).toStrictEqual({});
  });

  it("still knows one typed again and put back once more", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    await edit("desk", { name: "Lobby" });
    await edit("desk", { name: "Front desk" });
    expect(bar()).toBeNull();
    await writeLate();
    expect(editsOf()).toStrictEqual({ name: "Front desk" });
  });

  it("lets go of a change put back when the rest of the save is discarded", async () => {
    await undone({ name: "Reception", role: "Greets" }, { name: "Front desk" });
    await startOver();
    await click(L("ui.teams.discard"));
    expect(tab.size).toBe(0);
    await writeLate();
    expect(editsOf()).toStrictEqual({});
    expect(bar()).toBeNull();
  });

  it("lets go of a change put back once someone else changed the field", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    await hear({ agent: { ...DESK, name: "Lobby" }, type: "agent" });
    expect(tab.size).toBe(0);
    await writeLate();
    expect(editsOf()).toStrictEqual({});
  });

  it("doesn't wait for a save that was refused as going over someone else's change", async () => {
    elsewhere("desk", { name: "Lobby" });
    await saveHeard(
      { code: "changed", error: "Someone changed it" },
      { name: "Reception" }
    );
    await startOver();
    // As they left it, typed back over what was refused.
    await edit("desk", { name: "Lobby" });
    expect(editsOf()).toStrictEqual({});
    expect(tab.size).toBe(0);
    await writeLate();
    expect(editsOf()).toStrictEqual({});
  });

  it("doesn't bring back what someone else had made of a field, once it was kept", async () => {
    await saveUnheard("desk", { name: "Reception" });
    elsewhere("desk", { name: "Lobby" });
    await startOver();
    expect(at.querySelector(".agent-page__changed")).not.toBeNull();
    await settle(() => {
      page.edits.dropEdit("desk", "name");
    });
    expect(tab.size).toBe(0);
    await writeLate();
    expect(editsOf()).toStrictEqual({});
  });

  it("doesn't bring back what was there before a save that went at the second try", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await startOver();
    late = [];
    await click(L("ui.dialogs.save"));
    await arrive(late);
    await hear({ agent: agents[0]!, type: "agent" });
    expect(agents[0]?.name).toBe("Reception");
    expect(editsOf()).toStrictEqual({});
    expect(tab.size).toBe(0);
  });

  it.each<[string, () => void, () => void]>([
    [
      "left them",
      () => {
        agents = [BOOKS];
      },
      () => {
        agents = [DESK, BOOKS];
      },
    ],
    [
      "was no longer theirs to manage",
      () => {
        manage = false;
      },
      () => {
        manage = true;
      },
    ],
  ])(
    "keeps no name put back of an agent that %s",
    async (_how, lose, regain) => {
      await undone({ name: "Reception" }, { name: "Front desk" });
      await startOver();
      expect(tab.get(KEY)).toContain("Front desk");
      lose();
      await startOver();
      expect(tab.size).toBe(0);
      regain();
      await startOver();
      await writeLate();
      expect(editsOf()).toStrictEqual({});
    }
  );

  it.each<[string, () => Promise<void>]>([
    [
      "on the same page",
      async () => {
        await comes("oak");
      },
    ],
    [
      "in this tab",
      async () => {
        you = "oak";
        await startOver();
      },
    ],
  ])(
    "leaves nothing of a change put back to the next person %s",
    async (_where, takesOver) => {
      await undone({ name: "Reception" }, { name: "Front desk" });
      await startOver();
      expect(tab.size).toBe(1);
      await takesOver();
      expect(tab.size).toBe(0);
      await writeLate();
      expect(editsOf()).toStrictEqual({});
      expect(bar()).toBeNull();
      // Nor is it back for who had it.
      you = "fern";
      await startOver();
      expect(editsOf()).toStrictEqual({});
    }
  );

  it("keeps nothing of a change put back once this device was signed out", async () => {
    await undone({ name: "Reception" }, { name: "Front desk" });
    await startOver();
    await settle(() => {
      page.edits.forgetAgentEdits();
    });
    expect(tab.size).toBe(0);
    await writeLate();
    expect(tab.size).toBe(0);
    expect(bar()).toBeNull();
  });

  it("lets go of a field given up while it was on its way", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await settle(() => {
      page.edits.dropEdit("desk", "name");
    });
    await away();
    await startOver();
    expect(notes()).toStrictEqual([]);
    expect(tab.size).toBe(0);
  });

  it("asks what is connected before it says anything of a connector", async () => {
    await saveUnheard("desk", { name: "Reception", "service:mail": "write" });
    save(asked[0]!);
    await away();
    lists = [];
    await startOver();
    expect(notes()).toStrictEqual([]);
    // Once more before that came: it is still to be told.
    await startOver();
    expect(notes()).toStrictEqual([]);
    await arrive(lists);
    expect(notes()).toStrictEqual([told("Reception")]);
    expect(editsOf()).toStrictEqual({ "service:mail": "write" });
  });

  it("can't tell of a connector when nobody says what is connected", async () => {
    level = "write";
    await saveUnheard("desk", { "service:mail": "none" });
    await away();
    isListLost = true;
    await startOver();
    expect(notes()).toStrictEqual([told("Front desk")]);
    expect(editsOf()).toStrictEqual({ "service:mail": "none" });
  });

  it("keeps a skill to save though the skills left the page before the list came", async () => {
    followers = ["books", "desk"];
    await startOver();
    const change = { "service:mail": "write", "skill:report": false } as const;
    await saveUnheard("desk", change);
    await away();
    lists = [];
    await startOver();
    areSkillsLost = true;
    await hear({ id: "books", type: "agent_removed" });
    expect(page.store.getState().skills).toStrictEqual([]);
    await arrive(lists);
    expect(editsOf()).toStrictEqual(change);
    expect(notes()).toStrictEqual([told("Front desk")]);
  });

  it("says nothing of a connector discarded before the list came", async () => {
    await saveUnheard("desk", { "service:mail": "write" });
    lists = [];
    await startOver();
    await click(L("ui.teams.discard"));
    await arrive(lists);
    expect(bar()).toBeNull();
    expect(notes()).toStrictEqual([]);
    expect(tab.size).toBe(0);
  });

  it("doesn't miss what was discarded, and typed again, before the list came", async () => {
    await saveUnheard("desk", { name: "Reception", "service:mail": "write" });
    lists = [];
    await startOver();
    await click(L("ui.teams.discard"));
    await edit("desk", { name: "Reception" });
    await arrive(lists);
    expect(reason()).toBeNull();
    expect(notes()).toStrictEqual([]);
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
  });

  it("leaves a connector saved again before the list came to that save", async () => {
    await saveUnheard("desk", { "service:mail": "write" });
    lists = [];
    await startOver();
    late = [];
    await click(L("ui.dialogs.save"));
    const answers = late;
    await arrive(lists);
    expect(reason()).toBeNull();
    expect(bar()).toContain(L("ui.pages.saving"));
    await arrive(answers);
    expect(bar()).toBeNull();
    expect(level).toBe("write");
  });

  it.each([
    ["on its page", false],
    ["on another screen", true],
  ])(
    "keeps the reason of a refusal said %s, and doesn't say it again",
    async (_where, isAway) => {
      await saveHeard({ error: NO }, { name: "Reception" }, isAway);
      expect(notes()).toStrictEqual(isAway ? [told("Front desk", NO)] : []);
      await closeNotes();
      await away();
      await startOver();
      expect(notes()).toStrictEqual([]);
      await startOver();
      expect(notes()).toStrictEqual([]);
      await open("desk");
      expect(reason()?.textContent).toBe(NO);
      expect(reason()?.getAttribute("role")).toBe("status");
      expect(editsOf()).toStrictEqual({ name: "Reception" });
      // Until something is done about it.
      await edit("desk", { name: "Lobby" });
      await startOver();
      expect(reason()).toBeNull();
      expect(bar()).toContain(L("ui.agentPage.unsaved"));
    }
  );

  it("says again what a note was still saying as the page went", async () => {
    await saveHeard({ error: NO }, { name: "Reception" }, true);
    await startOver();
    expect(notes()).toStrictEqual([told("Front desk", NO)]);
    await closeNotes();
    await startOver();
    expect(notes()).toStrictEqual([]);
  });

  it("says again one that other notes pushed out before it was read", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await away();
    await startOver();
    await settle(() => {
      for (const other of ["One", "Two", "Three"]) {
        page.store.toast(other);
      }
    });
    expect(notes()).toStrictEqual(["One", "Two", "Three"]);
    await startOver();
    expect(notes()).toStrictEqual([told("Front desk")]);
  });

  it.each<[string, Verdict, AgentEdits, string]>([
    ["lost", { transport: 0 }, { name: "Reception" }, UNSURE],
    [
      "lost, of a channel,",
      { transport: 0 },
      { "channel:money": true },
      `#money: ${UNSURE}`,
    ],
    [
      "that it stopped halfway",
      { code: FAILED, error: "It went wrong" },
      { name: "Reception" },
      "It went wrong",
    ],
    [
      "that it stopped halfway, of a channel,",
      { code: FAILED, error: "It went wrong" },
      { "channel:money": true },
      "#money: It went wrong",
    ],
  ])(
    "drops the reason of an answer %s once the server has it, and not before",
    async (_how, verdict, change, why) => {
      await saveHeard(verdict, change);
      expect(reason()?.textContent).toBe(why);
      await startOver();
      expect(reason()?.textContent).toBe(why);
      save(asked[0]!);
      await startOver();
      expect(bar()).toBeNull();
      expect(tab.size).toBe(0);
    }
  );

  it("waits for someone to be there to read the note, and says it once", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await away();
    visibility = "hidden";
    await startOver();
    expect(notes()).toStrictEqual([]);
    // Once more before anyone came.
    await startOver();
    await look("hidden");
    expect(notes()).toStrictEqual([]);
    await look("visible");
    expect(notes()).toStrictEqual([told("Front desk")]);
    await closeNotes();
    await look("hidden");
    await look("visible");
    expect(notes()).toStrictEqual([]);
    await startOver();
    expect(notes()).toStrictEqual([]);
    await open("desk");
    expect(reason()?.textContent).toBe(UNSURE);
  });

  it("calls the agent by the name it has once someone is there", async () => {
    await saveUnheard("desk", { role: "Greets" });
    await away();
    visibility = "hidden";
    await startOver();
    await hear({ agent: { ...DESK, name: "Lobby" }, type: "agent" });
    await look("visible");
    expect(notes()).toStrictEqual([told("Lobby")]);
  });

  it("tells each of two agents its own", async () => {
    await saveUnheard("books", { name: "Reception" });
    await saveUnheard("desk", { name: "Lobby" });
    await startOver();
    expect(notes()).toStrictEqual([told("Bookkeeper")]);
    expect(reason()?.textContent).toBe(UNSURE);
    expect(editsOf()).toStrictEqual({ name: "Lobby" });
    await click(L("ui.agentPage.backToAgent"));
    expect(page.store.getState().view).toMatchObject({ id: "books" });
    expect(reason()?.textContent).toBe(UNSURE);
    expect(editsOf("books")).toStrictEqual({ name: "Reception" });
  });

  it.each<[string, () => void]>([
    [
      "no longer sees",
      () => {
        agents = [BOOKS];
      },
    ],
    [
      "no longer has, as it was deleted,",
      () => {
        agents = [{ ...DESK, archived: true, deleted: true }, BOOKS];
      },
    ],
    [
      "may no longer manage",
      () => {
        manage = false;
      },
    ],
  ])(
    "doesn't name an agent this person %s, and keeps no reason of it",
    async (_how, lose) => {
      await saveUnheard("desk", { role: "Greets" });
      await away();
      lose();
      await startOver();
      expect(notes()).toStrictEqual([UNNAMED]);
      expect(at.querySelector(".toast__action")).toBeNull();
      expect(at.textContent).not.toContain("Front desk");
      // Back again, it is one more agent with something to save.
      agents = [DESK, BOOKS];
      manage = true;
      await startOver();
      expect(notes()).toStrictEqual([]);
      await open("desk");
      expect(reason()).toBeNull();
      expect(bar()).toContain(L("ui.agentPage.unsaved"));
    }
  );

  it.each<[string, () => void]>([
    [
      "left them",
      () => {
        agents = [BOOKS];
      },
    ],
    [
      "is no longer theirs to manage",
      () => {
        manage = false;
      },
    ],
  ])(
    "keeps no refusal, whose words may name it, of an agent that %s",
    async (_how, lose) => {
      await saveHeard({ error: "Front desk is alone" }, { role: "Greets" });
      await away();
      expect(tab.get(KEY)).toContain("Front desk is alone");
      lose();
      await startOver();
      expect(notes()).toStrictEqual([]);
      expect(tab.get(KEY)).not.toContain("Front desk");
    }
  );

  it("names one that was archived, whose page has no bar", async () => {
    await saveUnheard("desk", { name: "Reception" });
    agents = [{ ...DESK, archived: true }, BOOKS];
    await startOver();
    expect(page.store.getState().view).toMatchObject({ id: "desk" });
    expect(notes()).toStrictEqual([told("Front desk")]);
  });

  it.each<[string, () => Promise<void>]>([
    [
      "on its way",
      async () => {
        await saveUnheard("desk", { name: "Reception" });
      },
    ],
    [
      "refused",
      async () => {
        await saveHeard({ error: NO }, { name: "Reception" }, true);
      },
    ],
  ])(
    "tells the next person in this tab nothing of a save %s",
    async (_how, saves) => {
      await saves();
      expect(tab.get(KEY)).toContain("Reception");
      you = "oak";
      await startOver();
      expect(notes()).toStrictEqual([]);
      expect(tab.size).toBe(0);
      await open("desk");
      expect(bar()).toBeNull();
      // Nor is it back for who had it.
      you = "fern";
      await startOver();
      expect(notes()).toStrictEqual([]);
      expect(bar()).toBeNull();
    }
  );

  it("doesn't tell the next person on the same page what was held back", async () => {
    await saveUnheard("desk", { name: "Reception" });
    await away();
    visibility = "hidden";
    await startOver();
    expect(kept().untold).toStrictEqual(["desk"]);
    await comes("oak");
    expect(tab.size).toBe(0);
    await edit("books", { role: "Counts" });
    expect(tab.get(KEY)).not.toContain("desk");
    await look("visible");
    expect(notes()).toStrictEqual([]);
    await open("desk");
    expect(bar()).toBeNull();
  });

  it("doesn't take what the next person on the same page wants for a save of who was there", async () => {
    await saveUnheard("desk", { "service:mail": "write" });
    await away();
    lists = [];
    await startOver();
    expect(kept().sent).toStrictEqual({ desk: { "service:mail": "write" } });
    await comes("oak");
    expect(tab.size).toBe(0);
    await edit("books", { role: "Counts" });
    expect(tab.get(KEY)).not.toContain("desk");
    await edit("desk", { "service:mail": "write" });
    await arrive(lists);
    expect(notes()).toStrictEqual([]);
    await open("desk");
    expect(reason()).toBeNull();
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
  });

  it.each<[string, Verdict[], string]>([
    ["refused", [{ error: NO }], "Reception"],
    ["unanswered", [{ transport: 0 }], "Reception"],
    ["that never went, with no name,", [], ""],
  ])(
    "keeps nothing of a save %s once this device was signed out",
    async (_how, says, name) => {
      await open("desk");
      await edit("desk", { name });
      expect(tab.size).toBe(1);
      page.edits.forgetAgentEdits();
      // The bar is still there for a moment.
      verdicts = says;
      await click(L("ui.dialogs.save"));
      expect(reason()).not.toBeNull();
      expect(tab.size).toBe(0);
    }
  );

  it.each<[string, AgentEdits]>([
    ["until someone came", { name: "Reception" }],
    ["until what is connected came", { "service:mail": "write" }],
  ])(
    "says nothing of one held back %s, once this device was signed out",
    async (_what, change) => {
      await saveUnheard("desk", change);
      await away();
      visibility = "hidden";
      lists = [];
      await startOver();
      await settle(() => {
        page.edits.forgetAgentEdits();
      });
      expect(tab.size).toBe(0);
      await arrive(lists);
      await look("visible");
      expect(notes()).toStrictEqual([]);
      expect(tab.size).toBe(0);
    }
  );

  it("shows what someone else made of it, and not the reason beside it", async () => {
    elsewhere("desk", { name: "Lobby" });
    await saveHeard(
      { code: "changed", error: "Someone changed it" },
      { name: "Reception" }
    );
    expect(reason()?.textContent).toBe("Someone changed it");
    await startOver();
    expect(
      at.querySelector(".agent-page__changed blockquote")?.textContent
    ).toBe("Lobby");
    expect(reason()).toBeNull();
    // They left it as this person wants it.
    elsewhere("desk", { name: "Reception" });
    await startOver();
    expect(bar()).toBeNull();
  });

  it("reads what a page from before this left, and leaves what that one reads", async () => {
    await saveUnheard("desk", { name: "Reception" });
    const { account, edits, known } = kept();
    expect({ edits, known }).toStrictEqual({
      edits: { desk: { name: "Reception" } },
      known: { desk: { name: ["Front desk", "Reception"] } },
    });
    await leave();
    tab.set(KEY, JSON.stringify({ account, edits, known }));
    await start();
    expect(notes()).toStrictEqual([]);
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
  });

  it.each([
    [
      "of another kind",
      { awaited: "desk", refusals: 3, sent: "desk", untold: { desk: true } },
    ],
    [
      "of nothing it knows",
      {
        awaited: { books: 5, desk: { sent: [], was: { name: "Lobby" } } },
        refusals: {
          books: null,
          desk: { changed: 1, each: 2, lost: [], why: 4 },
        },
        sent: { books: 5, desk: null },
        untold: [7, null],
      },
    ],
  ])("opens over what was left there %s", async (_what, odd) => {
    await saveUnheard("desk", { name: "Reception" });
    const whole = kept();
    await leave();
    tab.set(KEY, JSON.stringify({ ...whole, ...odd }));
    await start();
    expect(editsOf()).toStrictEqual({ name: "Reception" });
    expect(notes()).toStrictEqual([]);
    expect(reason()).toBeNull();
  });

  it("goes on with nowhere to keep it", async () => {
    isFull = true;
    await saveHeard({ error: NO }, { name: "Reception" });
    expect(reason()?.textContent).toBe(NO);
  });
});
