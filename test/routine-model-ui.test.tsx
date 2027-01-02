// The model of a routine in its window and in its history, on the PostgreSQL
// pages (src/renderer/src/components/RoutineModel.tsx): which ones it offers,
// what it says of one that wouldn't run, what goes to the server, and what each
// run that ended used. What the server does with it is in
// test/postgres-routine-model.test.ts, and the window as the page starts over in
// test/form-drafts-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { toAgent } from "../src/shared/agents";
import type { AiChoice, AiOptions } from "../src/shared/ai-providers";
import { L, setLang } from "../src/shared/lang";
import type {
  Conversation,
  Message,
  Routine,
  RoutineInput,
  RunModels,
} from "../src/shared/types";

setLang("en");
const noop = (): void => undefined;
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
  },
  cancelAnimationFrame: noop,
  document,
  innerHeight: 840,
  innerWidth: 1200,
  matchMedia: () => ({ matches: true }),
  requestAnimationFrame: () => 1,
  window,
});
Object.assign(document, { oninput: null });
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

const TERRA = "gpt-6.1-terra";
const LUNA = "gpt-6-luna";
const ACCOUNT = {
  answers: "everyone",
  id: "plan",
  mine: false,
  name: "Team plan",
  provider: "openai",
  state: "ready",
} as const;
const PLAN: AiChoice = { account: "plan", model: LUNA, provider: "openai" };
let options: AiOptions | undefined;
let saved: RoutineInput[] = [];
// The next save may have been done, for all the server says.
let isInDoubt = false;

// The page's line to the server, and the answers of this one.
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (asked: {
    id: number;
    method: string;
    params?: { routine?: RoutineInput };
  }): void => {
    const { id, method, params } = asked;
    if (params?.routine !== undefined) {
      saved.push(params.routine);
    }
    queueMicrotask(() => {
      if (method === "aiOptions") {
        port.onmessage({
          data:
            options === undefined
              ? { error: "Down", id }
              : { id, result: options },
        });
        return;
      }
      if (method === "listRoutines") {
        port.onmessage({ data: { id, result: state.routines } });
        return;
      }
      if (method === "saveRoutine" && isInDoubt) {
        isInDoubt = false;
        port.onmessage({ data: { code: "failed", error: "Failed", id } });
        return;
      }
      port.onmessage({
        data: {
          id,
          result: method === "openDm" ? "dm-cedar" : { id: "saved" },
        },
      });
    });
  },
};
Object.assign(window, {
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
  },
});

let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  getState: () => state,
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
const { createRoot } = await import("react-dom/client");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { MessageRow } =
  await import("../src/renderer/src/components/Conversation");
const { RoutinesPage } =
  await import("../src/renderer/src/components/Routines");
const real = await vi.importActual<typeof import("../src/renderer/src/store")>(
  "../src/renderer/src/store"
);

const agentOf = (id: string, ai?: AiChoice) =>
  toAgent(
    {
      ...(ai === undefined ? {} : { ai }),
      createdAt: 1,
      handle: id,
      id,
      instructions: "",
      name: id,
      updatedAt: 1,
      wiki: "none",
    },
    true
  );
const DM: Conversation = {
  id: "dm-cedar",
  kind: "dm",
  members: ["cedar"],
  name: "cedar",
  owner: "raven",
};
const CARE: Routine = {
  agentId: "cedar",
  conversationId: DM.id,
  createdAt: 1,
  enabled: true,
  id: "care",
  name: "Seeds",
  owner: "raven",
  prompt: "Review the garden log.",
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
  scope: "me",
};

let root: Root;
const settle = async (work: () => void = noop): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const find = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) {
    throw new Error(`nothing matches ${selector}`);
  }
  return found;
};
const click = async (target: Element): Promise<void> => {
  await settle(() => {
    target.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const button = (key: string): Element => {
  const label = L(`ui.routines.${key}`);
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("title") === label
  );
  if (found === undefined) {
    throw new Error(`no button ${key}`);
  }
  return found;
};
const render = async (patch: Partial<State> = {}): Promise<void> => {
  await settle(() => {
    state = { ...state, ...patch };
    root.render(<RoutinesPage />);
  });
};
const type = async (selector: string, value: string): Promise<void> => {
  await settle(() => {
    const field = find(selector);
    if (field.tagName === "INPUT") {
      field.setAttribute("type", "text");
    }
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const write = async (): Promise<void> => {
  await click(button("newRoutine"));
  await type(".routine-form input", "Watering");
  await type(".routine-form textarea", "Say what is dry.");
};
// The routine that is there, through its card on the calendar.
const open = async (
  how: "duplicate" | "edit",
  routine: Partial<Routine> = {}
): Promise<void> => {
  await render({ routines: [{ ...CARE, ...routine }] });
  await click(find(".cal__ev"));
  await click(button(how));
};
const picker = (): HTMLElement => find(".routine-form label.field select");
const offered = (): (string | null)[] =>
  [...picker().querySelectorAll("option")].map((o) => o.textContent);
const picked = (): string | null =>
  picker().querySelector("option[selected]")?.getAttribute("value") ?? null;
const pick = async (model: string): Promise<void> => {
  const select = picker();
  await settle(() => {
    Object.defineProperty(select, "value", {
      configurable: true,
      value: model,
    });
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
};
const formText = (): string => find(".routine-form").textContent ?? "";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Wednesday.
  vi.setSystemTime(new Date("2027-03-10T08:00:00Z"));
  options = { accounts: [ACCOUNT], default: PLAN, providers: ["anthropic"] };
  saved = [];
  isInDoubt = false;
  state = {
    ...real.getState(),
    agents: [agentOf("cedar", PLAN), agentOf("maple")],
    conversations: [DM],
    people: [{ about: "", id: "raven", name: "Raven", role: "admin" }],
    ready: true,
    routines: [],
    you: "raven",
  };
  setServed({
    postgres: {
      methods: ["aiOptions", "listRoutines", "openDm", "saveRoutine"],
    },
  });
  setAgentAccess({ manage: true, service: "available" });
  await connect(noop);
  root = createRoot(find("#root"));
});
afterEach(async () => {
  await settle(() => {
    root.unmount();
  });
  setServed({});
  setAgentAccess(undefined);
  vi.useRealTimers();
});

describe("the model in the window of a routine", () => {
  it("starts as its agent's, which it names, and asks for nothing of it", async () => {
    await render();
    await write();
    expect(offered()).toStrictEqual([
      L("ui.routineModel.inheritNamed", { model: "GPT-6 Luna" }),
      "GPT-6.2 Sol",
      "GPT-6.1 Terra",
      "GPT-6 Luna",
      "GPT-6.3 Astra",
    ]);
    await click(button("createRoutine"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("model");
  });

  it("is saved when another one is picked", async () => {
    await render();
    await write();
    await pick(TERRA);
    expect(formText()).toContain(L("ui.routineModel.own"));
    await click(button("createRoutine"));
    expect(saved).toMatchObject([{ model: TERRA }]);
  });

  it("goes back to its agent's", async () => {
    await open("edit", { model: TERRA });
    expect(picked()).toBe(TERRA);
    await pick("");
    await click(button("save"));
    expect(saved).toMatchObject([{ id: CARE.id, model: null }]);
  });

  it("isn't asked for when only something else changed, nor when it is turned off", async () => {
    await open("edit", { model: TERRA });
    await type(".routine-form textarea", "Say what is wet.");
    await click(button("save"));
    await click(find(".cal__ev"));
    await click(find(".cal-pop [role=switch]"));
    expect(saved).toHaveLength(2);
    expect(saved[0]).not.toHaveProperty("model");
    expect(saved[1]).not.toHaveProperty("model");
  });

  it.each([
    { picks: TERRA, puts: "", was: undefined },
    { picks: "", puts: TERRA, was: TERRA },
  ])(
    "is asked for as it was, once a save in doubt took another: $picks",
    async ({ picks, puts, was }) => {
      await open("edit", was === undefined ? {} : { model: was });
      await pick(picks);
      isInDoubt = true;
      await click(button("save"));
      await pick(puts);
      await click(button("save"));
      expect(saved.map(({ model }) => model)).toStrictEqual([
        picks || null,
        puts || null,
      ]);
      expect(document.querySelector(".routine-form")).toBeNull();
    }
  );

  it("isn't asked for when the save in doubt had the same one", async () => {
    await open("edit", { model: TERRA });
    await type(".routine-form input", "Watering");
    isInDoubt = true;
    await click(button("save"));
    await click(button("save"));
    expect(saved).toHaveLength(2);
    for (const routine of saved) {
      expect(routine).not.toHaveProperty("model");
    }
  });

  it("never offers an account or a provider that isn't the agent's", async () => {
    options = {
      accounts: [ACCOUNT, { ...ACCOUNT, id: "other", name: "Other plan" }],
      default: { model: "claude-opus-5-5", provider: "anthropic" },
      providers: ["anthropic", "openai"],
    };
    await render();
    await write();
    expect(formText()).not.toContain("Other plan");
    expect(offered().join(" ")).not.toContain("Claude");
  });

  it("offers what the installation answers through for an agent with no choice", async () => {
    await render({ agents: [agentOf("maple")] });
    await write();
    expect(offered()[0]).toBe(
      L("ui.routineModel.inheritNamed", { model: "GPT-6 Luna" })
    );
  });

  it("says before it is saved that its model is gone, and still has it", async () => {
    await open("edit", { model: "left-the-list" });
    expect(picked()).toBe("left-the-list");
    expect(formText()).toContain(
      L("ui.routineModel.gone", { agent: "cedar", model: "left-the-list" })
    );
    expect(find(".hint--warn")).toBeTruthy();
  });

  it.each([
    ["signed out", { state: "signed-out" }, "signedOut"],
    ["somebody else's", { answers: "owner" }, "private"],
    ["for nobody", { answers: "nobody", mine: true }, "private"],
  ] as const)("says that the account is %s", async (_, account, why) => {
    options = {
      accounts: [{ ...ACCOUNT, ...account }],
      default: null,
      providers: [],
    };
    await render();
    await write();
    expect(formText()).toContain(
      L(`ui.routineModel.${why}`, { account: ACCOUNT.name, agent: "cedar" })
    );
  });

  it("says that what the agent answers through isn't connected", async () => {
    options = { accounts: [], default: null, providers: ["anthropic"] };
    await render();
    await write();
    expect(formText()).toContain(
      L("ui.routineModel.notConnected", { agent: "cedar" })
    );
  });

  it("keeps what it has when the list can't be read", async () => {
    options = undefined;
    await open("edit", { model: TERRA });
    expect(formText()).toContain(L("ui.routineModel.failed"));
    await click(button("save"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("model");
  });

  it("goes along with a copy", async () => {
    await open("duplicate", { model: TERRA });
    await click(button("createRoutine"));
    expect(saved).toMatchObject([{ model: TERRA }]);
  });

  describe("for who doesn't manage agents", () => {
    beforeEach(() => {
      setAgentAccess({ manage: false, service: "available" });
    });

    it("isn't a choice, and it says whose it is", async () => {
      await render();
      await write();
      expect(
        document.querySelector(".routine-form label.field select")
      ).toBeNull();
      expect(formText()).toContain(L("ui.routineModel.managers"));
    });

    it("can only go back to the agent's", async () => {
      await open("edit", { model: TERRA });
      expect(offered()).toStrictEqual([
        L("ui.routineModel.inherit"),
        "GPT-6.1 Terra",
      ]);
      expect(formText()).toContain(L("ui.routineModel.notYours"));
      await pick("");
      await click(button("save"));
      expect(saved).toMatchObject([{ model: null }]);
    });

    it("doesn't go along with a copy", async () => {
      await open("duplicate", { model: TERRA });
      await click(button("createRoutine"));
      expect(saved).toHaveLength(1);
      expect(saved[0]).not.toHaveProperty("model");
    });
  });
});

describe("what a run used", () => {
  const AT = new Date("2027-03-10T07:00:00Z").getTime();
  const run = (ranWith?: RunModels): Message => ({
    at: AT,
    author: { id: CARE.id, kind: "routine" },
    conversationId: DM.id,
    id: "run",
    routine: { late: false, name: CARE.name, scheduledAt: AT },
    text: CARE.prompt,
    ...(ranWith === undefined ? {} : { ranWith }),
  });
  const shown = async (ranWith?: RunModels): Promise<string> => {
    await settle(() => {
      root.render(<MessageRow grouped={false} message={run(ranWith)} />);
    });
    return find(".msg__body").textContent ?? "";
  };
  const WORDS = [
    L("ui.routineModel.none"),
    L("ui.routineModel.unknown"),
    L("ui.routineModel.used", { models: "" }).trim(),
  ];

  it("names each model, in order, and the id of one this page doesn't know", async () => {
    await expect(
      shown({ models: [TERRA, "left-the-list"] })
    ).resolves.toContain(
      L("ui.routineModel.used", { models: "GPT-6.1 Terra, left-the-list" })
    );
  });

  it("names one model once when two providers have it", async () => {
    const models = ["claude-sonnet-5-6", "anthropic/claude-sonnet-5.6"];
    await expect(shown({ models })).resolves.toMatch(
      new RegExp(
        `${L("ui.routineModel.used", { models: "Claude Sonnet 5.6" })}$`,
        "u"
      )
    );
  });

  it("tells one that used none from one nobody kept it of", async () => {
    await expect(shown({ models: [] })).resolves.toContain(WORDS[0]);
    await expect(shown({ models: [], unknown: true })).resolves.toContain(
      WORDS[1]
    );
  });

  it("says nothing of one still going", async () => {
    const text = await shown();
    for (const words of WORDS) {
      expect(text).not.toContain(words);
    }
  });

  it("is in the card of the run, whatever the routine has now", async () => {
    await render({
      messages: { [DM.id]: [run({ models: [LUNA] })] },
      routines: [{ ...CARE, createdAt: AT - 1, model: TERRA }],
    });
    await click(find(".cal__ev"));
    expect(find(".cal-pop__model").textContent).toBe(
      L("ui.routineModel.used", { models: "GPT-6 Luna" })
    );
  });
});
