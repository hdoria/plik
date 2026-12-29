// A save an agent's page sent and its person didn't wait for
// (src/renderer/src/components/AgentProfile.tsx): what refuses it is said on the
// screen they went to, and is there when they come back. With the real store and
// a stand-in for the server.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setServed } from "../src/renderer/src/served";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Agent, Conversation, Person, Skill } from "../src/shared/types";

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
  location: { hash: "#/people", pathname: "/", search: "" },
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
Object.assign(document, { oninput: null });
// Linkedom keeps no focus: what has it here, as in a browser. What is gone has
// none.
const focus: { on?: Element } = {};
Object.defineProperty(window.HTMLElement.prototype, "focus", {
  value(this: HTMLElement) {
    focus.on = this;
  },
});
const focused = (): Element | undefined =>
  focus.on !== undefined && document.body.contains(focus.on)
    ? focus.on
    : undefined;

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
const MONEY: Conversation = {
  createdAt: 1,
  createdBy: "oak",
  id: "money",
  kind: "channel",
  members: [],
  name: "money",
  unread: 0,
};
const REPORT: Skill = {
  agents: ["books"],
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
  "listSkills",
  "saveSkill",
  "setChannelMembers",
  "snapshot",
  "updateAgent",
];
const NO = "Not yours to change";
const LOST = { transport: 0 };
const REFUSED = { error: NO };
const SAVED = {};
// What the server says to each save, by turn: with none left, it saves.
let verdicts: { code?: string; error?: string; transport?: number }[] = [];
let you = "fern";
// The answers to the saves, which wait for `arrive`.
let late: (() => void)[] | undefined;

interface Asked {
  id: number;
  method: string;
  params: { id?: string; skill?: Skill } & Partial<Agent>;
}
const resultOf = ({ method, params }: Asked): unknown => {
  if (method === "updateAgent") {
    return { ...(params.id === "desk" ? DESK : BOOKS), ...params };
  }
  if (method === "saveSkill") {
    return { ...REPORT, ...params.skill, updatedAt: 11 };
  }
  if (method === "listSkills") {
    return [REPORT];
  }
  return method === "snapshot"
    ? {
        agents: [DESK, BOOKS],
        approvals: [],
        artifacts: [],
        browsers: [],
        computers: [],
        connectors: [],
        conversations: [MONEY],
        memories: [],
        messages: [],
        people: [person("fern", "admin"), person("oak", "owner")],
        postgres: { methods: METHODS },
        routines: [],
        settings: { language: "en", onboarding: { done: true } },
        skills: [REPORT],
        you,
      }
    : undefined;
};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (asked: Asked): void => {
    const saves = asked.method !== "snapshot" && asked.method !== "listSkills";
    const verdict = saves ? verdicts.shift() : undefined;
    const answer = (): void => {
      port.onmessage({
        data: { id: asked.id, result: resultOf(asked), ...verdict },
      });
    };
    if (saves && late !== undefined) {
      late.push(answer);
    } else {
      queueMicrotask(answer);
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

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { discardEdits, dropOthersEdits, editAgent, editsOf } =
  await import("../src/renderer/src/agent-edits");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { PostgresAgentPage } =
  await import("../src/renderer/src/components/PostgresAgentPage");
const { Toasts } = await import("../src/renderer/src/components/Toast");

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root: Root;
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

const settle = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const hear = async (event: CoreEvent): Promise<void> => {
  await settle(() => {
    port.onmessage({ data: { event } });
  });
};
const click = async (label: string, nth = 0): Promise<void> => {
  const found = [...at.querySelectorAll<HTMLElement>("button")].filter(
    (b) => b.textContent?.trim() === label
  )[nth];
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  await settle(() => {
    found.focus();
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const open = async (id: string): Promise<void> => {
  await settle(() => {
    store.navigate({ id, kind: "agent" });
  });
};
const leave = async (): Promise<void> => {
  await settle(() => {
    store.navigate({ kind: "people" });
  });
};
const edit = async (
  agent: Agent,
  change: Parameters<typeof editAgent>[1]
): Promise<void> => {
  await settle(() => {
    editAgent(agent, change);
  });
};
// Saves what changed on the page of `agent` and goes to another screen before
// the server answers.
const saveAndLeave = async (
  agent: Agent,
  change: Parameters<typeof editAgent>[1]
): Promise<void> => {
  late ??= [];
  await open(agent.id);
  await edit(agent, change);
  await click(L("ui.dialogs.save"));
  await leave();
};
const arrive = async (): Promise<void> => {
  const answers = late ?? [];
  late = undefined;
  await settle(() => {
    for (const answer of answers) {
      answer();
    }
  });
};
const notes = (): (string | null)[] =>
  [...at.querySelectorAll(".toast:not(.is-leaving) .toast__text")].map(
    (t) => t.textContent
  );
const reason = (): Element | null =>
  at.querySelector(".agent-page__save .field__error");
const bar = (): string | null =>
  at.querySelector(".agent-page__save")?.textContent ?? null;
const back = (): string => L("ui.agentPage.backToAgent");
const stopped = (name: string): string =>
  L("ui.agentPage.saveStopped", { name });
const told = (name: string, why: string): string => `${stopped(name)} ${why}`;

describe("a save of an agent whose page was left before the answer", () => {
  beforeEach(async () => {
    you = "fern";
    verdicts = [];
    late = undefined;
    kept.clear();
    await store.start();
    setLang("en");
    setServed({ postgres: { methods: METHODS } });
    setAgentAccess({ manage: true, service: "available" });
    delete focus.on;
    await settle(nothing);
    root = createRoot(at);
    await settle(() => {
      root.render(<Screen />);
    });
  });

  afterEach(async () => {
    await settle(() => {
      discardEdits("desk");
      discardEdits("books");
      for (const { id } of store.getState().toasts) {
        store.dismissToast(id);
      }
      root.unmount();
    });
    // Until the notes are gone, and not only on their way out.
    await new Promise((resolve) => {
      setTimeout(resolve, 260);
    });
  });

  it.each([
    ["a name", { name: "Reception" }, REFUSED, NO],
    ["instructions", { instructions: "Be brief" }, REFUSED, NO],
    ["a channel", { "channel:money": true }, REFUSED, `#money: ${NO}`],
    ["a skill", { "skill:report": true }, REFUSED, `report: ${NO}`],
    ["a name", { name: "Reception" }, LOST, undefined],
    ["a channel", { "channel:money": true }, LOST, undefined],
  ])(
    "says on the other screen that %s wasn't saved, and why on the way back",
    async (what, change, verdict, why) => {
      const words =
        why ??
        `${what === "a channel" ? "#money: " : ""}${L("ui.rpc.changeNotConfirmed")}`;
      verdicts = [verdict];
      await saveAndLeave(DESK, change);
      expect(notes()).toStrictEqual([]);
      await arrive();
      expect(notes()).toStrictEqual([told("Front desk", words)]);
      expect(editsOf("desk")).toStrictEqual(change);
      await click(back());
      expect(store.getState().view).toStrictEqual({
        id: "desk",
        kind: "agent",
      });
      expect(reason()?.textContent).toBe(words);
      expect(focused()).toBe(reason());
      // The note already said it: here it is read because it has the focus.
      expect(reason()?.getAttribute("role")).toBe("status");
      expect(bar()).toContain(L("ui.dialogs.save"));
      expect(notes()).toStrictEqual([]);
    }
  );

  it("leaves the keyboard alone for who comes back by themselves", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { name: "Reception" });
    await arrive();
    await open("desk");
    expect(reason()?.textContent).toBe(NO);
    expect(focused()).toBeUndefined();
    // Their way in is still up: it takes them to the reason all the same.
    await click(back());
    expect(focused()).toBe(reason());
  });

  it("says it only on the page while the page is open, even left and opened again", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { name: "Reception" });
    await open("desk");
    await arrive();
    expect(notes()).toStrictEqual([]);
    expect(reason()?.getAttribute("role")).toBe("alert");
    expect(reason()?.textContent).toBe(NO);
  });

  it("says it on another agent's page too, and not in that one's bar", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { name: "Reception" });
    await open("books");
    await edit(BOOKS, { role: "Keeps the books" });
    await arrive();
    expect(notes()).toStrictEqual([told("Front desk", NO)]);
    expect(reason()).toBeNull();
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
  });

  it("says each of two refused agents, and each way back is its own", async () => {
    verdicts = [REFUSED, { error: "This name is taken" }];
    await saveAndLeave(DESK, { name: "Reception" });
    await saveAndLeave(BOOKS, { name: "Reception" });
    await arrive();
    expect(notes()).toStrictEqual([
      told("Front desk", NO),
      told("Bookkeeper", "This name is taken"),
    ]);
    // Without this, each new note has the ones before it read again.
    expect(at.querySelector(".toasts")?.getAttribute("aria-atomic")).toBe(
      "false"
    );
    await click(back(), 1);
    expect(reason()?.textContent).toBe("This name is taken");
    await click(back());
    expect(store.getState().view).toMatchObject({ id: "desk" });
    expect(reason()?.textContent).toBe(NO);
    expect(focused()).toBe(reason());
  });

  it("says what was refused of the channels and skills, and that the rest was saved", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { "channel:money": true, "skill:report": true });
    await arrive();
    expect(notes()).toStrictEqual([told("Front desk", `#money: ${NO}`)]);
    expect(editsOf("desk")).toStrictEqual({ "channel:money": true });
  });

  // The skills leave the page for a moment whenever they are read again.
  it("says it stopped when one never went, with nothing to say why", async () => {
    await saveAndLeave(DESK, { name: "Reception", "skill:report": true });
    await hear({ skill: { ...REPORT, state: "archived" }, type: "skill" });
    await arrive();
    expect(notes()).toStrictEqual([stopped("Front desk")]);
    await click(back());
    expect(reason()).toBeNull();
    expect(editsOf("desk")).toStrictEqual({ "skill:report": true });
  });

  it("calls the agent by the name it has now", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { role: "Greets" });
    await hear({ agent: { ...DESK, name: "Lobby" }, type: "agent" });
    await arrive();
    expect(notes()).toStrictEqual([told("Lobby", NO)]);
  });

  it("keeps the reason of a name left blank, which never went", async () => {
    await open("desk");
    await edit(DESK, { name: " " });
    await click(L("ui.dialogs.save"));
    expect(reason()?.getAttribute("role")).toBe("alert");
    await leave();
    await open("desk");
    expect(reason()?.textContent).toBe(L("ui.postgresAgents.nameNeeded"));
    expect(notes()).toStrictEqual([]);
  });

  it("drops the reason with what it refused: changed, discarded or saved again", async () => {
    const refuse = async (): Promise<void> => {
      verdicts = [REFUSED];
      await saveAndLeave(DESK, { name: "Reception" });
      await arrive();
      await open("desk");
      expect(reason()?.textContent).toBe(NO);
    };
    await refuse();
    await edit(DESK, { name: "Lobby" });
    await leave();
    await open("desk");
    expect(reason()).toBeNull();
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
    await refuse();
    await click(L("ui.teams.discard"));
    await leave();
    await open("desk");
    expect(bar()).toBeNull();
    await refuse();
    late = [];
    await click(L("ui.dialogs.save"));
    expect(reason()).toBeNull();
    await leave();
    await arrive();
    await open("desk");
    expect(bar()).toBeNull();
  });

  it("takes the reason away with an agent that left this person", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { name: "Reception" });
    await arrive();
    await hear({ id: "desk", type: "agent_removed" });
    await hear({ agent: DESK, type: "agent" });
    await open("desk");
    expect(reason()).toBeNull();
    expect(bar()).toContain(L("ui.agentPage.unsaved"));
  });

  it.each<[string, () => Promise<void>]>([
    [
      "no longer sees",
      async () => {
        await hear({ id: "desk", type: "agent_removed" });
      },
    ],
    [
      "no longer has, as it was deleted,",
      async () => {
        await hear({ agent: { ...DESK, deleted: true }, type: "agent" });
      },
    ],
    [
      "may no longer manage",
      async () => {
        await settle(() => {
          setAgentAccess({ manage: false, service: "available" });
        });
      },
    ],
  ])(
    "doesn't name an agent this person %s, nor lead to it",
    async (_what, lose) => {
      verdicts = [{ error: "Front desk is the only one there" }];
      await saveAndLeave(DESK, { name: "Reception" });
      await lose();
      await arrive();
      expect(notes()).toStrictEqual([
        `${L("ui.agentPage.saveStoppedUnnamed")} ${L("ui.agentPage.goneWhy")}`,
      ]);
      expect(at.textContent).not.toContain("Front desk");
      expect(at.querySelector(".toast__action")).toBeNull();
    }
  );

  it.each(["not-found", "not-allowed"])(
    "doesn't name an agent that the server says is closed to them (%s) before the page hears",
    async (code) => {
      verdicts = [{ code, error: "The server's words" }];
      await saveAndLeave(DESK, { name: "Reception" });
      await arrive();
      expect(notes()).toStrictEqual([
        `${L("ui.agentPage.saveStoppedUnnamed")} ${L("ui.agentPage.goneWhy")}`,
      ]);
      expect(at.querySelector(".toast__action")).toBeNull();
    }
  );

  it("names one archived meanwhile, which is still theirs to see", async () => {
    verdicts = [{ code: "not-found", error: "There is no such agent" }];
    await saveAndLeave(DESK, { name: "Reception" });
    await hear({ agent: { ...DESK, archived: true }, type: "agent" });
    await arrive();
    expect(notes()).toStrictEqual([
      told("Front desk", "There is no such agent"),
    ]);
    // Its page has no bar. Once it is back, nobody asked for the focus.
    await click(back());
    expect(bar()).toBeNull();
    await hear({ agent: DESK, type: "agent" });
    expect(reason()?.textContent).toBe("There is no such agent");
    expect(focused()).not.toBe(reason());
  });

  it("names it when only the web is not theirs to change", async () => {
    verdicts = [{ code: "not-allowed", error: "You can't change this" }];
    await saveAndLeave(DESK, { name: "Reception", web: true });
    await arrive();
    expect(notes()).toStrictEqual([
      told("Front desk", "You can't change this"),
    ]);
    await click(back());
    expect(reason()?.textContent).toBe("You can't change this");
  });

  it.each([
    ["refused", REFUSED],
    ["unanswered", LOST],
    ["saved", SAVED],
  ])(
    "tells the next person nothing of a save that ends %s",
    async (_end, verdict) => {
      verdicts = [verdict];
      await saveAndLeave(DESK, { name: "Reception" });
      you = "oak";
      await store.start();
      setAgentAccess({ manage: true, service: "available" });
      await settle(dropOthersEdits);
      await arrive();
      expect(notes()).toStrictEqual([]);
      await open("desk");
      expect(bar()).toBeNull();
    }
  );

  it("shows the next person no reason that was there before them", async () => {
    verdicts = [REFUSED];
    await saveAndLeave(DESK, { name: "Reception" });
    await arrive();
    you = "oak";
    await store.start();
    setAgentAccess({ manage: true, service: "available" });
    await settle(nothing);
    // The note goes by itself: here the app stays, and outside a test another
    // account opens it anew.
    await open("desk");
    expect(bar()).toBeNull();
    // Nor is it back for who had it.
    you = "fern";
    await store.start();
    setAgentAccess({ manage: true, service: "available" });
    await settle(nothing);
    expect(reason()).toBeNull();
  });
});
