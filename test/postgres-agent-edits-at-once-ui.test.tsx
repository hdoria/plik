// Two people on the same agent, from the page of one of them
// (src/renderer/src/components/AgentChanged.tsx): what the other saved is shown
// before it is lost, what was typed stays, and a save whose answer was lost is
// nobody else's change. With the real store and the server's own rule.
import { parseHTML } from "linkedom";
import { act, useLayoutEffect } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentRead, goesOverUnread } from "../src/core/postgres/agent-read";
import { setServed } from "../src/renderer/src/served";
import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Agent } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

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
keepFocus({ HTMLElement: window.HTMLElement, document });

const DESK: Agent = toAgent(
  {
    createdAt: 1,
    handle: "desk",
    id: "desk",
    instructions: "Be kind",
    look: { color: "rose" },
    name: "Front desk",
    role: "Greets",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const BOOKS: Agent = { ...DESK, handle: "books", id: "books", name: "Books" };
const METHODS: Method[] = ["snapshot", "updateAgent"];

setLang("en");

// What the server has, and what happens to the next answers of a save: it
// `loses` one it wrote, `drops` one that never got there.
let desk = DESK;
let fate: ("drops" | "loses" | "refuses" | "waits")[] = [];
let waiting: (() => void)[] = [];
let sent: Record<string, unknown>[] = [];

interface Asked {
  id: number;
  method: string;
  params: Record<string, unknown>;
}
const update = ({ was, ...params }: Record<string, unknown>): object => {
  const next = { ...desk, ...params };
  // As the server does it.
  if (params.web === false) {
    Reflect.deleteProperty(next, "webSearch");
  }
  if (goesOverUnread(agentRead(was), fieldsOf(desk), fieldsOf(next))) {
    return { code: "changed", error: L("server.postgresAgents.changed") };
  }
  desk = next;
  return { result: desk };
};
const answerTo = ({ method, params }: Asked): object => {
  if (method === "updateAgent") {
    return update(params);
  }
  return {
    result:
      method === "snapshot"
        ? {
            agents: [DESK, BOOKS],
            approvals: [],
            artifacts: [],
            browsers: [],
            computers: [],
            connectors: [],
            conversations: [],
            memories: [],
            messages: [],
            people: [{ about: "", id: "fern", name: "Fern", role: "admin" }],
            postgres: { methods: METHODS },
            routines: [],
            settings: { language: "en", onboarding: { done: true } },
            skills: [],
            you: "fern",
          }
        : undefined,
  };
};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (asked: Asked): void => {
    const saves = asked.method === "updateAgent";
    const how = saves ? fate.shift() : undefined;
    if (saves) {
      sent.push(asked.params);
    }
    let said: object = {};
    if (how === "refuses") {
      said = { code: "taken", error: "Taken" };
    } else if (how !== "drops") {
      said = answerTo(asked);
    }
    const answer = how === "drops" || how === "loses" ? { transport: 0 } : said;
    const reply = (): void => {
      port.onmessage({ data: { id: asked.id, ...answer } });
    };
    if (how === "waits") {
      waiting.push(reply);
    } else {
      queueMicrotask(reply);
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
const { discardEdits, editAgent, editsOf, fieldsOf } =
  await import("../src/renderer/src/agent-edits");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { PostgresAgentPage } =
  await import("../src/renderer/src/components/PostgresAgentPage");
const { useSeen } = await import("../src/renderer/src/components/AgentChanged");
const { Toasts } = await import("../src/renderer/src/components/Toast");

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root: Root;
const Screen = (): ReactNode => {
  const view = store.useStore((s) => s.view);
  return (
    <>
      {view?.kind === "agent" && (
        <PostgresAgentPage id={view.id} key={view.id} />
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
// This page hears of what the server has.
const tellPage = async (): Promise<void> => {
  await hear({ agent: desk, type: "agent" });
};
// The answers that wait come now.
const answerAll = async (): Promise<void> => {
  await settle(() => {
    for (const answer of waiting) {
      answer();
    }
  });
};
// Someone else saves, and the page may not hear of it yet.
const otherSaves = async (
  change: Partial<Agent>,
  heard = true
): Promise<void> => {
  desk = { ...desk, ...change };
  if (heard) {
    await tellPage();
  }
};
// As long as it takes to read what changed, on a clock that only this moves: a
// busy machine takes longer than that between two clicks.
let clock = 0;
const read = (): void => {
  clock += 500;
};
const button = (label: string): HTMLButtonElement | undefined =>
  [...at.querySelectorAll<HTMLButtonElement>(".agent-page__save button")].find(
    (b) => b.textContent?.trim() === label
  );
const click = async (label: string): Promise<void> => {
  const found = button(label);
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  // A button that saves is disabled meanwhile, and one that goes takes its place
  // with it: neither keeps the keyboard.
  await settle(() => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const SAVE = L("ui.dialogs.save");
const OVER = L("ui.agentPage.saveOver");
const KEEP = L("ui.agentPage.keepTheirs");
const open = async (id: string): Promise<void> => {
  await settle(() => {
    store.navigate({ id, kind: "agent" });
  });
};
const edit = async (change: Parameters<typeof editAgent>[1]): Promise<void> => {
  await settle(() => {
    const shown = store.agentById(store.getState(), "desk");
    if (shown !== undefined) {
      editAgent(shown, change);
    }
  });
};
const alert = (): string | undefined =>
  at.querySelector('.agent-page__save [role="alert"]')?.textContent ??
  undefined;
const theirs = (): (string | null)[] =>
  [...at.querySelectorAll(".agent-page__changed blockquote")].map(
    (quote) => quote.textContent
  );
const role = (): string | null | undefined =>
  at
    .querySelector(`[aria-label="${L("ui.pages.role")}"]`)
    ?.getAttribute("value");
const meanwhile = (...fields: string[]): string =>
  L("ui.agentPage.changedMeanwhile", {
    fields: fields.map((field) => L(field)).join(", "),
  });
const ROLE = meanwhile("ui.pages.role");

describe("two people changing the same agent, on the page of one", () => {
  beforeEach(async () => {
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    desk = DESK;
    fate = [];
    waiting = [];
    sent = [];
    kept.clear();
    await store.start();
    setServed({ postgres: { methods: METHODS } });
    setAgentAccess({ manage: true, service: "available" });
    root = createRoot(at);
    await settle(() => {
      root.render(<Screen />);
    });
    await open("desk");
  });

  afterEach(async () => {
    await settle(() => {
      discardEdits("desk");
      for (const { id } of store.getState().toasts) {
        store.dismissToast(id);
      }
      root.unmount();
    });
    vi.restoreAllMocks();
  });

  it("shows what the other saved, keeps what was typed, and saves over it when they say so", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" });
    expect(alert()).toBe(ROLE);
    expect(theirs()).toStrictEqual(["Buys"]);
    expect(role()).toBe("Sells");
    read();
    await click(OVER);
    expect(sent).toStrictEqual([
      { id: "desk", role: "Sells", was: { role: "Buys" } },
    ]);
    expect(desk.role).toBe("Sells");
    expect(editsOf("desk")).toStrictEqual({});
    expect(alert()).toBeUndefined();
  });

  it("is refused when the page hadn't heard, shows it once it does, with the keyboard on it", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" }, false);
    await click(SAVE);
    expect(desk.role).toBe("Buys");
    expect(role()).toBe("Sells");
    expect(alert()).toBe(L("server.postgresAgents.changed"));
    expect(document.activeElement?.textContent).toBe(alert());
    // Sent again before the page hears, it still goes over nothing.
    await click(SAVE);
    expect(desk.role).toBe("Buys");
    await tellPage();
    expect(alert()).toBe(ROLE);
    expect(document.activeElement?.textContent).toBe(ROLE);
    read();
    await click(OVER);
    expect(desk.role).toBe("Sells");
  });

  it("goes over nothing with a click aimed at the page before it showed", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" });
    await click(OVER);
    expect(sent).toStrictEqual([]);
    read();
    // Changed again under the pointer: that one wasn't read either.
    await otherSaves({ role: "Counts" });
    await click(OVER);
    expect(sent).toStrictEqual([]);
    expect(theirs()).toStrictEqual(["Counts"]);
    expect(desk.role).toBe("Counts");
  });

  it("sends one save for two clicks", async () => {
    await edit({ role: "Sells" });
    fate = ["waits"];
    await click(SAVE);
    const saving = button(L("ui.pages.saving"));
    expect(saving?.hasAttribute("disabled")).toBeTruthy();
    await answerAll();
    expect(sent).toHaveLength(1);
  });

  it("lets theirs stay, field by field, and says so where the keyboard is", async () => {
    await edit({ instructions: "Be brief", role: "Sells" });
    await otherSaves({ instructions: "", role: "Buys" });
    expect(alert()).toBe(
      meanwhile("ui.pages.role", "ui.postgresAgents.instructions")
    );
    expect(theirs()).toStrictEqual(["Buys", L("ui.agentPage.blank")]);
    read();
    await click(KEEP);
    expect(role()).toBe("Buys");
    expect(editsOf("desk")).toStrictEqual({ instructions: "Be brief" });
    expect(document.activeElement?.textContent).toBe(
      L("ui.agentPage.keptTheirs", { field: L("ui.pages.role") })
    );
    read();
    await click(KEEP);
    expect(at.querySelector(".agent-page__save")).toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(sent).toStrictEqual([]);
  });

  it("erases nothing typed with a click aimed at the page before it showed", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" });
    clock += 499;
    await click(KEEP);
    expect(role()).toBe("Sells");
    clock += 1;
    // Changed again under the pointer: that one wasn't read either.
    await otherSaves({ role: "Counts" });
    await click(KEEP);
    expect(role()).toBe("Sells");
    expect(editsOf("desk")).toStrictEqual({ role: "Sells" });
    read();
    await click(KEEP);
    expect(role()).toBe("Counts");
    expect(editsOf("desk")).toStrictEqual({});
  });

  it("lets go of one field with a double click", async () => {
    await edit({ instructions: "Be brief", role: "Sells" });
    await otherSaves({ instructions: "Be quick", role: "Buys" });
    read();
    await click(KEEP);
    await click(KEEP);
    expect(editsOf("desk")).toStrictEqual({ instructions: "Be brief" });
    expect(theirs()).toStrictEqual(["Be quick"]);
    // Nor is the other gone over by a click on its way to the other button.
    await click(OVER);
    expect(sent).toStrictEqual([]);
  });

  it("says nothing of another field, nor of one they left the same", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ instructions: "Be brief", role: "Sells" });
    expect(alert()).toBeUndefined();
    await edit({ wiki: "read" });
    await click(SAVE);
    expect(desk).toMatchObject({
      instructions: "Be brief",
      role: "Sells",
      wiki: "read",
    });
  });

  it("takes its own save, whose answer was lost, for its own", async () => {
    await edit({ role: " Sells  more " });
    fate = ["loses"];
    await click(SAVE);
    // As the server writes it.
    desk = { ...desk, role: "Sells more" };
    await tellPage();
    expect(alert()).not.toBe(ROLE);
    await edit({ role: "Sells even more" });
    await click(SAVE);
    expect(desk.role).toBe("Sells even more");
  });

  it("repeats a save whose answer was lost before the page heard of it", async () => {
    await edit({ role: "Sells" });
    fate = ["loses"];
    await click(SAVE);
    await click(SAVE);
    expect(desk.role).toBe("Sells");
    expect(editsOf("desk")).toStrictEqual({});
    expect(alert()).toBeUndefined();
  });

  it("repeats a save that never got there", async () => {
    await edit({ role: "Sells" });
    fate = ["drops"];
    await click(SAVE);
    expect(desk.role).toBe("Greets");
    await click(SAVE);
    expect(desk.role).toBe("Sells");
  });

  it("shows what someone else made of it after a save whose answer was lost", async () => {
    await edit({ role: "Sells" });
    fate = ["loses"];
    await click(SAVE);
    await tellPage();
    // Even back to what it said when this person began.
    await otherSaves({ role: "Greets" });
    expect(alert()).toBe(ROLE);
    expect(theirs()).toStrictEqual(["Greets"]);
  });

  it("leaves the other agent's page and this one's edits apart", async () => {
    await edit({ role: "Sells" });
    await open("books");
    await otherSaves({ role: "Buys" });
    expect(alert()).toBeUndefined();
    await open("desk");
    expect(alert()).toBe(ROLE);
    expect(role()).toBe("Sells");
  });

  it("takes the note away with an agent that was deleted meanwhile", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" });
    await hear({ agent: { ...desk, deleted: true }, type: "agent" });
    expect(alert()).toBeUndefined();
    expect(button(OVER)).toBeUndefined();
    expect(sent).toStrictEqual([]);
  });

  it("offers nothing to save over to who may no longer change it", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" });
    await settle(() => {
      setAgentAccess({ manage: false, service: "available" });
    });
    await hear({ agent: { ...desk, instructions: "" }, type: "agent" });
    expect(button(OVER)).toBeUndefined();
    expect(sent).toStrictEqual([]);
  });

  it("stops saying that it changed once it hears that it was this person's own save", async () => {
    await edit({ role: "Sells" });
    fate = ["loses"];
    await click(SAVE);
    await edit({ role: "Sells more" });
    await click(SAVE);
    expect(alert()).toBe(L("server.postgresAgents.changed"));
    // Nothing heard of it yet.
    await hear({ agent: { ...DESK, instructions: "Be brief" }, type: "agent" });
    expect(alert()).toBe(L("server.postgresAgents.changed"));
    expect(document.activeElement?.textContent).toBe(alert());
    await tellPage();
    expect(alert()).toBeUndefined();
    expect(document.activeElement?.textContent).toBe(L("ui.agentPage.unsaved"));
    expect(role()).toBe("Sells more");
    await click(SAVE);
    expect(desk.role).toBe("Sells more");
  });

  it("sends it again when it heard of its own save before the refusal", async () => {
    await edit({ role: "Sells" });
    fate = ["loses", "waits"];
    await click(SAVE);
    await edit({ role: "Sells more" });
    await click(SAVE);
    await tellPage();
    await answerAll();
    expect(sent.map(({ was }) => was)).toStrictEqual([
      { role: "Greets" },
      { role: "Greets" },
      { role: "Sells" },
    ]);
    expect(desk.role).toBe("Sells more");
    expect(alert()).toBeUndefined();
  });

  it("sends nothing again over someone else's change heard before the refusal", async () => {
    await edit({ role: "Sells" });
    await otherSaves({ role: "Buys" }, false);
    fate = ["waits"];
    await click(SAVE);
    await tellPage();
    await answerAll();
    expect(sent).toHaveLength(1);
    expect(desk.role).toBe("Buys");
    expect(alert()).toBe(ROLE);
  });

  it("says that someone else turned off the web that was put back during a refused save", async () => {
    await otherSaves({ web: true });
    await edit({ role: "Sells", web: false });
    await otherSaves({ role: "Buys", web: false }, false);
    fate = ["waits"];
    await click(SAVE);
    await edit({ web: true });
    await tellPage();
    await answerAll();
    expect(alert()).toBe(meanwhile("ui.pages.role", "ui.agentPage.readWeb"));
    expect(theirs()).toStrictEqual(["Buys", L("ui.agentPage.off")]);
    // Nothing goes over it but their own choice, once it was read.
    await click(OVER);
    expect(sent).toHaveLength(1);
    expect(desk.web).toBeFalsy();
    read();
    await click(OVER);
    expect(sent.at(-1)).toStrictEqual({
      id: "desk",
      role: "Sells",
      was: { role: "Buys", web: false },
      web: true,
    });
    expect(desk).toMatchObject({ role: "Sells", web: true });
    expect(alert()).toBeUndefined();
  });

  it("takes for its own the web it turned off, heard of before the answer", async () => {
    await otherSaves({ web: true });
    await edit({ web: false });
    fate = ["waits"];
    await click(SAVE);
    await edit({ web: true });
    await tellPage();
    expect(alert()).toBeUndefined();
    await answerAll();
    expect(alert()).toBeUndefined();
    expect(editsOf("desk")).toStrictEqual({ web: true });
    await click(SAVE);
    expect(desk.web).toBeTruthy();
  });

  it("keeps the reason of a refusal over the search, which it lists nowhere", async () => {
    await otherSaves({ web: true });
    await edit({ web: false });
    await otherSaves({ webSearch: true }, false);
    await click(SAVE);
    expect(alert()).toBe(L("server.postgresAgents.changed"));
    await tellPage();
    expect(alert()).toBe(L("server.postgresAgents.changed"));
    expect(desk.web).toBeTruthy();
    await click(SAVE);
    expect(desk).toMatchObject({ web: false });
    expect(alert()).toBeUndefined();
  });

  it("keeps the reason of any other refusal, whatever it hears", async () => {
    await edit({ role: "Sells" });
    fate = ["loses", "refuses"];
    await click(SAVE);
    await edit({ role: "Sells more" });
    await click(SAVE);
    expect(alert()).toBe("Taken");
    await tellPage();
    expect(alert()).toBe("Taken");
  });

  it("calls a model that left the list by the name it came with", async () => {
    await edit({ ai: { model: "claude-sonnet-5-6", provider: "anthropic" } });
    await otherSaves({ ai: { model: "gone-1", provider: "openai" } });
    expect(theirs()).toStrictEqual(["gone-1"]);
    await otherSaves({ ai: { model: "gone-2", provider: "openai" } });
    await otherSaves({ ai: undefined });
    expect(theirs()).toStrictEqual([]);
  });

  it("counts from before what changed is on the screen", async () => {
    const answers: boolean[] = [];
    const Probe = ({ now }: { now: string }): ReactNode => {
      const seen = useSeen([{ field: "role", now }]);
      // As late as anything runs before the browser paints.
      useLayoutEffect(() => {
        answers.push(seen());
      });
      return null;
    };
    await settle(() => {
      root.render(<Probe now="Buys" />);
    });
    read();
    await settle(() => {
      root.render(<Probe now="Counts" />);
    });
    expect(answers).toStrictEqual([false, false]);
  });
});
