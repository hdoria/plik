// A button that turns into a field gives it the focus while the Enter that
// pressed it is still down. The browser repeats that Enter in the field: in one line,
// it sends the form with what was written there before; in a longer one, it writes
// blank lines. In Leve, but for a file that waits and a person's email, which are
// outside it too. The real pages, with the server replaced at the RPC boundary.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { Doc } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Answer, Decision } from "../src/shared/questions";
import type { Method, Params, Result } from "../src/shared/rpc";
import type {
  Agent,
  Inbox,
  Message,
  Person,
  Proposal,
} from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";
import { latch } from "./helpers/latch";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  location: { host: "popos.example" },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
Object.assign(document, { hasFocus: () => true, oninput: null });
// React asks where the text of a longer field is selected.
Object.assign(window, { getSelection: () => ({}), tucano: {} });
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
const { active, focus, press } = keyboardOf({ document, window });
focusShows(window);

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const BIA: Person = {
  about: "",
  email: "bia@example.com",
  emailBy: "ana",
  id: "bia",
  name: "Bia",
  role: "member",
};
const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "lia",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};

// What reached the server to be sent or changed, in order.
const asked: [method: string, what: unknown][] = [];
const SENDS = new Set<Method>([
  "answerQuestion",
  "applyProposal",
  "dismissProposal",
  "docDecide",
  "setAgentModels",
  "setPersonEmail",
]);
let refuses = false;
let waits = false;
async function fakeCall<M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  if (SENDS.has(method)) {
    asked.push([method, params]);
    if (waits) {
      await latch().opened;
    }
    if (refuses) {
      throw new Error("Not now.");
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the pages read is empty, a list or a page of one, and nothing reads the rest
  return (method === "executions" ? { rows: [] } : []) as Result<M>;
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  // The page is drawn again only when it is told to.
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { LeveChange } =
  await import("../src/renderer/src/components/leve/Change");
const { Colleague } =
  await import("../src/renderer/src/components/leve/Colleague");
const { DecideRow } =
  await import("../src/renderer/src/components/docs/DocStatus");
const { QuestionPage } =
  await import("../src/renderer/src/components/leve/team/Question");
const { PersonEmail } =
  await import("../src/renderer/src/components/PersonEmail");
const { getState } = await import("../src/renderer/src/store");

let root: Root;
const doing = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await Promise.resolve();
  });
};
const show = async (node: ReactNode): Promise<void> => {
  await doing(() => {
    root.render(node);
  });
};
// The button with these words, alone or first.
const button = (words: string, which = "button"): Element => {
  const all = [...document.querySelectorAll(which)];
  return (all.find((b) => b.textContent === words) ??
    all.find((b) => b.textContent.startsWith(words)))!;
};
const click = async (words: string, which?: string): Promise<void> => {
  const el = button(words, which);
  await focus(el);
  await doing(() => {
    el.dispatchEvent(
      new window.Event("click", { bubbles: true, cancelable: true })
    );
  });
};
const field = (): HTMLInputElement | HTMLTextAreaElement => {
  const here = active();
  if (!here.matches("input, textarea")) {
    throw new Error("the focus is in no field");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above, and linkedom's classes are not the page's
  return here as HTMLInputElement | HTMLTextAreaElement;
};
const write = async (text: string): Promise<void> => {
  const el = field();
  // linkedom gives a field without a type none, and React hears only a text one.
  if (el.matches("input") && !el.hasAttribute("type")) {
    el.setAttribute("type", "text");
  }
  await doing(() => {
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      el.matches("textarea")
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
// Enter, and what a browser does with it in a field unless the page takes it: it
// sends the form, by its button, or writes a line.
const enter = async (repeat = false): Promise<void> => {
  const here = active();
  if (await press("Enter", { code: "Enter", repeat })) {
    return;
  }
  if (here.matches("textarea")) {
    await write(`\n${field().value}`);
  } else if (here.matches("input")) {
    const form = here.closest("form");
    if (form?.querySelector('button:not([type="button"], :disabled)')) {
      await doing(() => {
        form.dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true })
        );
      });
    }
  }
};
// Enter held down on a button until after it did what it does.
const hold = async (words: string): Promise<void> => {
  await focus(button(words));
  await enter();
  await enter(true);
  await enter(true);
};

beforeEach(() => {
  setLang("pt");
  asked.length = 0;
  refuses = false;
  waits = false;
  const real = getState();
  const { engines } = real.settings;
  state = {
    ...real,
    agents: [LIA],
    people: [ANA, BIA],
    ready: true,
    settings: {
      ...real.settings,
      engines: {
        ...engines,
        claude: { ...engines.claude, installed: true, loggedIn: true },
      },
    },
    you: "ana",
  };
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await doing(() => {
    root.unmount();
  });
  await focus(undefined);
});

// A question of Lia's on its own page.
const ask = async (
  decisions: Decision[],
  answers: (Answer | null)[] = []
): Promise<void> => {
  const question: Inbox["questions"][number] = {
    agentId: "lia",
    answers,
    askedTo: "ana",
    createdAt: 1,
    deadlineAt: Number.MAX_SAFE_INTEGER,
    decisions,
    id: "q",
    requestedBy: "bia",
    state: "open",
    text: "Pode me contar?",
  };
  state = { ...state, inbox: { approvals: [], questions: [question] } };
  await show(<QuestionPage id="q" />);
};
const sent = (): string[] =>
  asked.map(([, what]) =>
    typeof what === "object" && what !== null && "text" in what
      ? String(what.text)
      : ""
  );

describe("another answer to a colleague's question", () => {
  const other = L("ui.leve.team.question.anotherAnswer");
  const DISCOUNT: Decision = {
    kind: "single",
    options: [{ label: "5%" }, { label: "10%" }],
    question: "Qual desconto?",
  };
  const DAYS: Decision = {
    kind: "multiple",
    options: [{ label: "Segunda" }, { label: "Terça" }],
    question: "Quais dias?",
  };

  it("isn't sent by the Enter that went back to it, still held down, and is there as it was", async () => {
    await ask([DISCOUNT]);
    await click(other);
    await write("7%");
    await click("5%");
    await hold(other);
    expect(asked).toStrictEqual([]);
    expect(field().value).toBe("7%");
  });

  it("is sent once, as it is on the screen, by an Enter pressed there", async () => {
    await ask([DISCOUNT]);
    await click(other);
    await write("7%");
    await click("5%");
    await hold(other);
    await write("8%");
    await enter();
    await enter(true);
    expect(sent()).toStrictEqual([expect.stringContaining("8%")]);
  });

  it("isn't sent again by that Enter still held down when it couldn't be", async () => {
    refuses = true;
    await ask([DISCOUNT]);
    await click(other);
    await write("7%");
    await enter();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    await enter(true);
    expect(sent()).toHaveLength(1);
    await enter();
    expect(sent()).toHaveLength(2);
  });

  it("doesn't send what was ticked before it is written", async () => {
    await ask([DAYS]);
    await click("Segunda");
    await hold(other);
    expect(asked).toStrictEqual([]);
    await write("Sábado");
    await enter();
    expect(sent()).toStrictEqual([expect.stringMatching(/Segunda.*Sábado/su)]);
  });

  it("isn't sent by the Enter that opened the page, still held down", async () => {
    await ask([DISCOUNT], [{ other: "7%" }]);
    expect(field().value).toBe("7%");
    await enter(true);
    expect(asked).toStrictEqual([]);
    await enter();
    expect(sent()).toStrictEqual([expect.stringContaining("7%")]);
  });

  it("gets no blank line from the Enter that opened the page, when it is the only answer", async () => {
    await ask([]);
    await enter(true);
    expect(field().value).toBe("");
    await write("Conto");
    // Pressed there, it writes lines for as long as it is held down, as in any longer field.
    await enter();
    await enter(true);
    expect(field().value).toBe("\n\nConto");
  });
});

describe("another model for a colleague", () => {
  const other = L("ui.leve.colleague.otherModel");
  const change = L("ui.leve.colleague.change");
  const later = L("ui.leve.colleague.notNow");
  // Written, given up, and the choice open again.
  const again = async (): Promise<void> => {
    await show(<Colleague id="lia" />);
    await click(change, ".lv-brain button");
    await click(other);
    await write("claude-x");
    await click(later);
    await click(change, ".lv-brain button");
  };

  it("isn't picked by the Enter that opened its field, still held down, and what was written is there", async () => {
    await again();
    await hold(other);
    expect(asked).toStrictEqual([]);
    expect(field().value).toBe("claude-x");
  });

  it("is picked once, as it is on the screen, by an Enter pressed there", async () => {
    await again();
    await hold(other);
    await write("claude-y");
    await enter();
    await enter(true);
    expect(asked).toStrictEqual([
      ["setAgentModels", { agentIds: ["lia"], modelId: "claude:claude-y" }],
    ]);
  });

  it("isn't asked for again by that Enter still held down when it is refused", async () => {
    refuses = true;
    await again();
    await click(other);
    await enter();
    await enter(true);
    expect(asked).toHaveLength(1);
  });
});

describe("the instructions of a change, before going ahead", () => {
  const edit = L("ui.leve.change.edit");
  const proposal: Extract<Proposal, { kind: "agent" }> = {
    agentId: "lia",
    changes: { instructions: "Responde os clientes." },
    kind: "agent",
  };
  const message: Message = {
    at: 1,
    author: { id: "lia", kind: "agent" },
    conversationId: "dm",
    id: "m",
    text: "",
  };
  beforeEach(async () => {
    await show(<LeveChange index={0} message={message} proposal={proposal} />);
  });

  it("get no blank line from the Enter that opened them, still held down", async () => {
    await hold(edit);
    expect(field().value).toBe("Responde os clientes.");
  });

  it("get a line from each Enter pressed there, also held down", async () => {
    await hold(edit);
    await enter();
    await enter(true);
    expect(field().value).toBe("\n\nResponde os clientes.");
    expect(asked).toStrictEqual([]);
  });

  it("are given up by Cancel held down, and the change is still there to answer", async () => {
    await click(edit);
    await hold(L("ui.leve.change.cancelEdit"));
    expect(document.querySelector("textarea")).toBeNull();
    expect(asked).toStrictEqual([]);
    await enter();
    expect(asked).toStrictEqual([
      ["dismissProposal", { index: 0, messageId: "m" }],
    ]);
  });
});

describe("what must change in a file that waits, on its page", () => {
  const change = L("ui.docs.docStatus.askForChanges");
  const DOC: Doc = {
    catalogedAt: null,
    createdAt: 1,
    createdBy: "ana",
    filing: null,
    folderId: "f",
    hash: "ata",
    id: "ata",
    kind: "pdf",
    name: "Ata.pdf",
    officialVersion: null,
    origin: {},
    routineId: null,
    size: 1,
    status: "review",
    statusAt: null,
    statusBy: null,
    statusNote: "",
    summary: "",
    trashedAt: null,
    updatedAt: 1,
    updatedBy: "ana",
    version: 1,
  };
  beforeEach(async () => {
    await show(<DecideRow doc={DOC} />);
  });

  it("gets no blank line from the Enter that opened its field, still held down", async () => {
    await hold(change);
    expect(field().value).toBe("");
  });

  it("isn't open again by the Enter that gave it up, still held down", async () => {
    await click(change);
    await hold(L("ui.docs.docStatus.cancel"));
    expect(document.querySelector("textarea")).toBeNull();
    expect(active()).toBe(button(change));
  });

  it("is sent once by an Enter pressed there, also when it is refused", async () => {
    refuses = true;
    await hold(change);
    await write("Falta a data.");
    await enter();
    await enter(true);
    expect(asked).toStrictEqual([
      [
        "docDecide",
        { id: "ata", note: "Falta a data.", ok: false, version: 1 },
      ],
    ]);
    expect(field().value).toBe("Falta a data.");
  });

  it("gets no blank line from the Enter that sent it, still held down on the way", async () => {
    waits = true;
    await click(change);
    await write("Falta a data.");
    await enter();
    await enter(true);
    expect(asked).toHaveLength(1);
    expect(field().value).toBe("Falta a data.");
  });
});

describe("a person's email", () => {
  it("isn't saved by the Enter that opened its field, still held down", async () => {
    await show(<PersonEmail can leve person={BIA} />);
    await hold(L("ui.account.change"));
    expect(asked).toStrictEqual([]);
    expect(field().value).toBe("bia@example.com");
    await write("bia@example.org");
    await enter();
    await enter(true);
    expect(asked).toStrictEqual([
      ["setPersonEmail", { email: "bia@example.org", id: "bia" }],
    ]);
  });
});
