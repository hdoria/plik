// What agents keep, as a page shows it (src/renderer/src/components/
// AgentMemories.tsx), over a server of the test's own. Who may read or change
// each one is the server's to say: test/postgres-agent-memories.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentMemoryView } from "../src/shared/agent-memories";
import { L } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(window, { tucano: { onNavigate() {}, viewing() {} } });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});

const calls: [Method, unknown][] = [];
let answers: { [M in Method]?: () => Promise<Result<M>> | Result<M> } = {};
async function fakeCall<M extends Method>(
  method: M,
  ...[p]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  calls.push([method, p]);
  const answer: (typeof answers)[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  return await Promise.resolve(answer());
}
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  connect: async () => {
    await Promise.resolve();
  },
  disconnect() {},
}));
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: vi.fn<() => { destroy: () => void; update: () => void }>(() => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  })),
}));

const { createRoot } = await import("react-dom/client");
const { MemoriesOfAgents } =
  await import("../src/renderer/src/components/AgentMemories");
const { NoAnswer, Refused } = await import("../src/renderer/src/rpc-errors");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const memory = (
  id: string,
  text: string,
  more: Partial<AgentMemoryView> = {}
): AgentMemoryView => ({
  agentId: "lia",
  canEdit: true,
  conversationId: "dm",
  id,
  keptAt: 1,
  keptBy: "ana",
  text,
  used: true,
  ...more,
});

let root: Root;
let kept: AgentMemoryView[] = [];
const settle = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// The section with `words` searched for; `found`: the person's own notes have them.
const show = async (words = "", found = false): Promise<void> => {
  await settle(() => {
    root.render(
      <MemoriesOfAgents
        found={found}
        hit={(m) => m.text.includes(words)}
        shown
        words={words}
      />
    );
  });
};
const text = (): string => document.querySelector("#root")?.textContent ?? "";
const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  if (button === undefined) {
    throw new Error(`No button "${label}"`);
  }
  await settle(() => {
    button.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const field = (): HTMLTextAreaElement => {
  const found = document.querySelector("textarea");
  if (found === null) {
    throw new Error("Nothing is being changed");
  }
  return found;
};
const isField = (v: unknown): v is { onChange: (e: unknown) => void } =>
  typeof v === "object" &&
  v !== null &&
  "onChange" in v &&
  typeof v.onChange === "function";
// The test's own document tells React of no typing: what the field does with it is called instead.
const write = async (words: string): Promise<void> => {
  const at = field();
  const key = Object.keys(at).find((k) => k.startsWith("__reactProps"));
  const props: unknown = Reflect.get(at, key ?? "");
  if (!isField(props)) {
    throw new Error("The field takes no words");
  }
  await settle(() => {
    props.onChange({ target: { value: words } });
  });
};
const save = async (): Promise<void> => {
  await settle(() => {
    document
      .querySelector("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
  });
};
// The server's no, once `now` is what someone else made of it.
const changedTo = (now: string, by: string) => (): never => {
  kept = [memory("m1", now, { editedAt: 2, editedBy: by })];
  throw new Refused("Someone was first", "changed");
};
// What a screen reader is told of it as it comes.
const heard = (): string =>
  document.querySelector("blockquote")?.closest('[role="alert"]')
    ?.textContent ?? "";
// The one voice of the lists, and the time it takes to say that they came.
const voice = (): string =>
  document.querySelector('[role="status"]')?.textContent ?? "";
const wait = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
};
const sent = (wanted: Method): unknown[] =>
  calls.filter(([method]) => method === wanted).map(([, p]) => p);
const NOWHERE = L("ui.memory.noMemoryWith");
const TITLE = L("ui.agentMemories.title");

describe("what agents keep, on the Memory page", () => {
  beforeEach(() => {
    calls.length = 0;
    kept = [memory("m1", "Invoices leave on the 5th")];
    answers = {
      agentMemories: () => ({ memories: kept, more: false }),
      removeAgentMemory: () => {
        kept = [];
      },
    };
    setServed({ postgres: { methods: ["agentMemories"] } });
    Object.assign(getState(), {
      people: [{ id: "bia", name: "Bia" }],
      you: "ana",
    });
    const place = document.querySelector("#root");
    if (place === null) {
      throw new Error("The page has no root");
    }
    root = createRoot(place);
  });
  afterEach(async () => {
    await settle(() => {
      root.unmount();
    });
  });

  it("says that a search found nothing only when nothing did, and once", async () => {
    await show("Invoices");
    expect(text()).toContain("Invoices leave on the 5th");
    expect(text()).not.toContain(NOWHERE);

    await show("colors");
    expect(text()).toBe(`${NOWHERE} “colors”.`);

    // Only in the person's own notes: this section goes, and says nothing of them.
    await show("colors", true);
    expect(text()).toBe("");
    expect(document.querySelector(`[aria-label="${TITLE}"]`)).toBeNull();

    await show();
    expect(text()).toContain(TITLE);
    expect(text()).toContain("Invoices leave on the 5th");
  });

  it("says how a first one comes while there is none, and leaves a search to the page where they are not served", async () => {
    kept = [];
    await show();
    expect(text()).toContain(TITLE);
    expect(text()).toContain(L("ui.agentMemories.none"));

    setServed({ postgres: { methods: [] } });
    await show("colors");
    expect(text()).toBe(`${NOWHERE} “colors”.`);
    await show();
    expect(text()).toBe("");
  });

  it("keeps the keyboard at what came in place of the button, and has a screen reader say so", async () => {
    // Time also goes by on its own: `settle` waits for it.
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      const { agentMemories } = answers;
      answers.agentMemories = () => {
        throw new Error("no");
      };
      await show();
      const again = document.querySelector<HTMLElement>(
        '[role="alert"] button'
      );
      const region = document.querySelector('[role="status"]');
      expect(region?.textContent).toBe("");
      again?.focus();
      expect(document.activeElement).toBe(again);

      // No answer again: the same words, put there again to be heard.
      const words = again?.parentElement?.firstChild;
      await press(L("ui.peopleRoles.tryAgain"));
      expect(words?.isConnected).toBeFalsy();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        L("ui.agentPage.couldntLoad")
      );
      expect(document.activeElement).toBe(again);

      if (agentMemories !== undefined) {
        answers.agentMemories = agentMemories;
      }
      await press(L("ui.peopleRoles.tryAgain"));
      expect(document.activeElement?.getAttribute("aria-label")).toBe(TITLE);
      expect(document.activeElement?.textContent).toContain("Invoices");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(document.querySelector('[role="status"]')).toBe(region);
      expect(region?.textContent).toBe(
        L("ui.agentPage.loaded", { names: TITLE })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks before it deletes one, and offers no change to who may not", async () => {
    await show();
    await press(L("ui.agentMemories.remove"));
    expect(calls.map(([method]) => method)).not.toContain("removeAgentMemory");
    await press(L("ui.agentMemories.removeNow"));
    expect(calls).toContainEqual([
      "removeAgentMemory",
      { id: "m1", was: "Invoices leave on the 5th" },
    ]);
    expect(text()).not.toContain("Invoices");

    kept = [memory("m2", "Colors are set", { canEdit: false, used: false })];
    await settle(() => {
      root.render(null);
    });
    await show();
    expect(text()).toContain("Colors are set");
    expect(text()).toContain(L("ui.agentMemories.unused"));
    expect(text()).not.toContain(L("ui.agentMemories.unusedEdit"));
    expect(text()).not.toContain(L("ui.agentMemories.remove"));
  });

  it("shows what someone else changed, keeps what was written, and saves over it only then", async () => {
    await show();
    await press(L("ui.memory.edit"));
    await write("On the 7th");
    answers.editAgentMemory = changedTo("On the 6th", "bia");
    await save();
    expect(text()).toContain(L("ui.agentMemories.changedEdit"));
    expect(document.querySelector("blockquote")?.textContent).toBe(
      "On the 6th"
    );
    expect(field().value).toBe("On the 7th");

    // Changed again meanwhile: told again, of the newer one.
    answers.editAgentMemory = changedTo("On the 8th", "bia");
    await save();
    expect(document.querySelector("blockquote")?.textContent).toBe(
      "On the 8th"
    );
    answers.editAgentMemory = () => {
      kept = [memory("m1", "On the 7th")];
    };
    await save();
    expect(sent("editAgentMemory")).toStrictEqual(
      ["Invoices leave on the 5th", "On the 6th", "On the 8th"].map((was) => ({
        id: "m1",
        text: "On the 7th",
        was,
      }))
    );
    expect(document.querySelector("textarea")).toBeNull();
    expect(text()).toContain("On the 7th");
  });

  it("says aloud who changed it and what it says now, and gives the keyboard its place back", async () => {
    await show();
    await press(L("ui.memory.edit"));
    answers.editAgentMemory = changedTo("On the 6th", "bia");
    await save();
    expect(heard()).toContain(L("ui.agentMemories.changedEdit"));
    expect(heard()).toContain("On the 6th");
    expect(heard()).toContain(L("ui.agentMemories.editedBy", { who: "Bia" }));
    expect(document.activeElement).toBe(field());

    // Whoever went on to something else meanwhile stays there.
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    answers.editAgentMemory = changedTo("On the 8th", "bia");
    await save();
    expect(document.activeElement).toBe(elsewhere);

    await press(L("ui.memory.cancel"));
    elsewhere.remove();
    await press(L("ui.agentMemories.remove"));
    answers.removeAgentMemory = changedTo("On the 9th", "bia");
    await press(L("ui.agentMemories.removeNow"));
    expect(heard()).toContain(L("ui.agentMemories.changedRemove"));
    expect(heard()).toContain(L("ui.agentMemories.editedBy", { who: "Bia" }));
    // Not on the button that deletes: its words were not read yet.
    expect(document.activeElement?.textContent).toBe(L("ui.memory.cancel"));
  });

  it("gives the keyboard's place back from the list around it, where a click may have left it", async () => {
    await show();
    await press(L("ui.memory.edit"));
    document.querySelector<HTMLElement>(`[aria-label="${TITLE}"]`)?.focus();
    answers.editAgentMemory = changedTo("On the 6th", "bia");
    await save();
    expect(document.activeElement).toBe(field());
  });

  it("keeps what is being written while the list is read again, and when that fails", async () => {
    kept = ["m1", "m2", "m3"].map((id) => memory(id, `words of ${id}`));
    const { agentMemories } = answers;
    const removed = (id: string) => (): void => {
      kept = kept.filter((m) => m.id !== id);
    };
    await show();
    await press(L("ui.memory.edit"));
    await write("On the 7th");
    answers.removeAgentMemory = removed("m2");
    await press(L("ui.agentMemories.remove"));
    await press(L("ui.agentMemories.removeNow"));
    expect(text()).not.toContain("words of m2");
    expect(field().value).toBe("On the 7th");

    answers.removeAgentMemory = removed("m3");
    answers.agentMemories = () => {
      throw new NoAnswer("No answer");
    };
    await press(L("ui.agentMemories.remove"));
    await press(L("ui.agentMemories.removeNow"));
    expect(text()).toContain(L("ui.agentPage.couldntLoad"));
    expect(field().value).toBe("On the 7th");

    if (agentMemories !== undefined) {
      answers.agentMemories = agentMemories;
    }
    await press(L("ui.peopleRoles.tryAgain"));
    expect(text()).not.toContain("words of m3");
    expect(field().value).toBe("On the 7th");
  });

  it("says a change of someone else's once, and nothing of the list behind it", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    try {
      await show();
      await wait();
      const loaded = L("ui.agentPage.loaded", { names: TITLE });
      expect(voice()).toBe(loaded);
      await press(L("ui.memory.edit"));
      answers.editAgentMemory = changedTo("On the 6th", "bia");
      await save();
      expect(voice()).toBe(loaded);
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);

      // Given up: the list is read again behind it.
      await press(L("ui.memory.cancel"));
      expect(sent("agentMemories")).toHaveLength(3);
      expect(voice()).toBe(loaded);
      await wait();
      expect(voice()).toBe(loaded);
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells a change of one's own, whose answer was lost, from someone else's", async () => {
    await show();
    await press(L("ui.memory.edit"));
    answers.editAgentMemory = changedTo("On the 6th", getState().you);
    await save();
    expect(heard()).toContain(L("ui.agentMemories.ownEdit"));
    expect(heard()).not.toContain(L("ui.agentMemories.changedEdit"));
    await press(L("ui.memory.cancel"));

    await press(L("ui.agentMemories.remove"));
    answers.removeAgentMemory = changedTo("On the 8th", getState().you);
    await press(L("ui.agentMemories.removeNow"));
    expect(heard()).toContain(L("ui.agentMemories.ownRemove"));
    expect(heard()).not.toContain(L("ui.agentMemories.changedRemove"));
  });

  it("goes back to what the server has when the change is given up", async () => {
    await show();
    await press(L("ui.memory.edit"));
    answers.editAgentMemory = changedTo("On the 6th", "bia");
    await save();
    await press(L("ui.memory.cancel"));
    expect(text()).toContain("On the 6th");
    expect(text()).not.toContain("Invoices");
  });

  it("calls a lost answer neither a no nor someone else's change", async () => {
    await show();
    await press(L("ui.memory.edit"));
    await write("On the 7th");
    answers.editAgentMemory = () => {
      kept = [memory("m1", "On the 6th", { editedAt: 2, editedBy: "bia" })];
      throw new NoAnswer("No answer");
    };
    await save();
    expect(document.querySelector("blockquote")).toBeNull();
    expect(field().value).toBe("On the 7th");
    expect(sent("agentMemories")).toHaveLength(1);
  });

  it("goes over nothing when the new words couldn't be read", async () => {
    await show();
    await press(L("ui.memory.edit"));
    await write("On the 7th");
    answers.editAgentMemory = changedTo("On the 6th", "bia");
    answers.agentMemories = () => {
      throw new NoAnswer("No answer");
    };
    await save();
    await save();
    expect(field().value).toBe("On the 7th");
    expect(sent("editAgentMemory")).toStrictEqual(
      [1, 2].map(() => ({
        id: "m1",
        text: "On the 7th",
        was: "Invoices leave on the 5th",
      }))
    );
  });

  it("asks again before it deletes one that someone else changed", async () => {
    const removed = answers.removeAgentMemory;
    await show();
    await press(L("ui.agentMemories.remove"));
    answers.removeAgentMemory = changedTo("On the 6th", "bia");
    await press(L("ui.agentMemories.removeNow"));
    expect(text()).toContain(L("ui.agentMemories.changedRemove"));
    expect(document.querySelector("blockquote")?.textContent).toBe(
      "On the 6th"
    );
    answers.removeAgentMemory = removed;
    await press(L("ui.agentMemories.removeNow"));
    expect(sent("removeAgentMemory")).toStrictEqual([
      { id: "m1", was: "Invoices leave on the 5th" },
      { id: "m1", was: "On the 6th" },
    ]);
    expect(text()).toContain(L("ui.agentMemories.none"));
  });

  it("takes one that was already deleted as deleted", async () => {
    await show();
    await press(L("ui.agentMemories.remove"));
    answers.removeAgentMemory = () => {
      kept = [];
      throw new Refused("No longer available", "not-found");
    };
    await press(L("ui.agentMemories.removeNow"));
    expect(text()).toContain(L("ui.agentMemories.none"));
  });
});
