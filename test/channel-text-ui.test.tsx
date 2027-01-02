// The settings of a channel, in its window and in Leve's sheet of a group, up to the call: each sends only what the
// person changed there (channel-choice.ts), so the name, the topic and where the agents answer stay as someone else, or
// another page, left them meanwhile. The server here keeps the channel, and each read of it is a copy of its own.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { toAgent } from "../src/shared/agents";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Conversation, Person } from "../src/shared/types";
import { keyboardOf } from "./helpers/keyboard";

const dom = parseHTML('<html><body><div id="root"></div></body></html>');
const { document, window } = dom;
const nothing = (): void => undefined;
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = nothing;
    observe = nothing;
    unobserve = nothing;
  },
  cancelAnimationFrame: clearTimeout,
  document,
  localStorage: { getItem: () => null, removeItem: nothing, setItem: nothing },
  matchMedia: () => ({
    addEventListener: nothing,
    matches: false,
    removeEventListener: nothing,
  }),
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  window,
});
// As in a window behind another: this DOM can't tell whether a focus shows (keep-keyboard.ts).
Object.assign(document, { hasFocus: () => false, oninput: null });
Object.assign(window, {
  innerHeight: 800,
  innerWidth: 1200,
  tucano: { onNavigate: nothing, viewing: nothing },
});
const { active, focus, press } = keyboardOf(dom);

type Asked = Partial<Conversation> & { on?: boolean };
let emit: (event: CoreEvent) => void = nothing;
const rpc = vi.fn<(method: string, params: Asked) => Promise<unknown>>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => {
  const real = await original();
  return {
    ...real,
    callWithTimeout: vi.fn<() => Promise<never>>(),
    // oxlint-disable-next-line no-unsafe-type-assertion -- answers as the test says
    call: (async (method: string, params: Asked) =>
      await rpc(method, params)) as typeof real.call,
    connect: async (apply) => {
      emit = apply;
      await Promise.resolve();
    },
    disconnect: nothing,
  };
});

const { createRoot } = await import("react-dom/client");
const rpcModule = await import("../src/renderer/src/rpc");
const timed = vi.mocked(rpcModule.callWithTimeout);
const { RpcRejection } = await import("../src/renderer/src/rpc-errors");
const store = await import("../src/renderer/src/store");
const { setServed } = await import("../src/renderer/src/served");
const { answerQuestion, confirmDialog, questionNow } =
  await import("../src/renderer/src/confirm");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { GroupTalk } =
  await import("../src/renderer/src/components/leve/team/Group");

const ana: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const bruno: Person = { about: "", id: "bruno", name: "Bruno", role: "member" };
const lia = toAgent(
  {
    createdAt: 1,
    handle: "lia",
    id: "lia",
    instructions: "",
    name: "Lia",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const team: Conversation = {
  createdAt: 1,
  createdBy: "ana",
  id: "c",
  kind: "channel",
  members: ["lia"],
  name: "team",
  topic: "Plans",
  unread: 0,
};

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root: ReturnType<typeof createRoot>;
const settle = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

// The same, by a clock that the test moves on.
const pass = async (ms: number, work = nothing): Promise<void> => {
  await act(async () => {
    work();
    await vi.advanceTimersByTimeAsync(ms);
  });
};

// The channel as the server has it.
let held = team;
const tell = (): void => {
  emit({ conversation: structuredClone(held), type: "conversation" });
};
// Someone else changes it, and this page hears of it.
const someoneElse = async (change: Partial<Conversation>): Promise<void> => {
  held = { ...held, ...change };
  await settle(tell);
};
const slug = (text: string): string => text.toLowerCase().replaceAll(" ", "-");
const answer = async (
  method: string,
  { on, ...change }: Asked
): Promise<void> => {
  if (method === "setThreads") {
    held = { ...held, threads: on ?? false };
  } else if (method === "renameChannel") {
    // Left out, the #name stays; empty, it comes from the label.
    const name =
      change.name === undefined
        ? held.name
        : slug([change.name, change.label].find(Boolean) ?? held.name);
    held = { ...held, ...change, name };
  } else if (method === "setTopic") {
    held = { ...held, ...change };
  }
  tell();
  await Promise.resolve();
};
// A server from before a rename could leave the #name out: it refuses at the door, naming the field.
const older = async (method: string, params: Asked): Promise<void> => {
  if (method === "renameChannel" && params.name === undefined) {
    throw new Error(
      L("shared.rpcShapes.invalidRequestField", { field: "name" })
    );
  }
  await answer(method, params);
};
const sent = (): unknown[] =>
  rpc.mock.calls.filter(([method]) =>
    ["renameChannel", "setChannelAnswers", "setThreads", "setTopic"].includes(
      method
    )
  );

const within = (): Element =>
  document.querySelector('[role="dialog"]') ?? document.body;
const click = async (label: string): Promise<void> => {
  await settle(() => {
    const found = [...within().querySelectorAll("button")].find((b) =>
      (b.textContent ?? "").includes(label)
    );
    if (found === undefined) {
      throw new Error(`no button ${label}`);
    }
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const fields = (): HTMLInputElement[] => [
  ...within().querySelectorAll<HTMLInputElement>("input"),
];
const texts = (): string[] => fields().map((field) => field.value);
const type = async (
  field: HTMLInputElement | undefined,
  text: string
): Promise<void> => {
  if (field === undefined) {
    throw new Error("no such field");
  }
  await settle(() => {
    if (!field.type) {
      field.type = "text";
    }
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const picked = (label: string): boolean =>
  [...within().querySelectorAll('[role="radio"][aria-checked="true"]')].some(
    (b) => (b.textContent ?? "").includes(label)
  );

// Each of the two places: how it is opened and saved, and what it calls where the agents answer. A group's name is its
// label.
const inWindow = {
  inTheConversation: "ui.dialogs.inTheConversationLikeAChat" as const,
  inThreads: "ui.dialogs.inThreadsOnePerMessage" as const,
  name: "the channel's window",
  named: (name: string): Partial<Conversation> => ({ name }),
  open: async () => {
    await settle(() => {
      store.openDialog({ id: "c", kind: "settings" });
      root.render(<Dialogs />);
    });
  },
  save: async () => {
    await click(L("ui.dialogs.save"));
  },
};
const inGroup = {
  inTheConversation: "ui.leve.team.group.inTheConversationOneUnder" as const,
  inThreads: "ui.leve.team.group.eachMessageKeepsItsOwnReplies" as const,
  name: "Leve's sheet of the group",
  named: (label: string): Partial<Conversation> => ({
    label,
    name: slug(label),
  }),
  open: async () => {
    await settle(() => {
      root.render(<GroupTalk id="c" />);
    });
    await click(L("ui.leve.team.group.groupSettings"));
  },
  save: async () => {
    await settle(() => {
      document
        .querySelector("form")
        ?.dispatchEvent(new window.Event("submit", { bubbles: true }));
    });
  },
};

const start = async (): Promise<void> => {
  rpc.mockResolvedValueOnce({
    agents: [lia],
    approvals: [],
    artifacts: [],
    browsers: [],
    computers: [],
    connectors: [],
    conversations: [structuredClone(team)],
    memories: [],
    messages: [],
    people: [ana, bruno],
    routines: [],
    settings: { language: "en", theme: "system" },
    skills: [],
    you: "ana",
  });
  await store.start();
};
const begin = async (methods?: Method[]): Promise<void> => {
  setLang("en");
  setServed(methods ? { postgres: { methods } } : {});
  rpc.mockReset();
  rpc.mockImplementation(answer);
  root = createRoot(at);
  held = team;
  await settle(() => {
    emit({ people: [ana, bruno], type: "people" });
    tell();
  });
};
const close = async (): Promise<void> => {
  await settle(() => {
    const asked = questionNow();
    if (asked !== null) {
      answerQuestion(asked, false);
    }
    store.openDialog(null);
    root.unmount();
  });
  setServed({});
};
// Where the agents answer is a choice only for someone alone here, who may have the channel open on another page too.
const alone = async (): Promise<void> => {
  await settle(() => {
    emit({ people: [ana], type: "people" });
  });
};

describe.each([inWindow, inGroup])("a channel's settings in $name", (place) => {
  beforeAll(start);

  beforeEach(async () => {
    await begin();
  });

  afterEach(close);

  it("keep the name someone else gave it when the person changes only the topic", async () => {
    await place.open();
    expect(texts()).toStrictEqual(["team", "Plans"]);
    await type(fields()[1], " This week ");
    await someoneElse(place.named("sales"));
    expect(texts()).toStrictEqual(["sales", " This week "]);
    await place.save();
    expect(sent()).toStrictEqual([
      ["setTopic", { id: "c", topic: "This week" }],
    ]);
    expect(held).toMatchObject({ name: "sales", topic: "This week" });
  });

  it("show what someone else writes, and send nothing when the person changed nothing", async () => {
    await place.open();
    await someoneElse({ ...place.named("sales"), topic: "Prices" });
    expect(texts()).toStrictEqual(["sales", "Prices"]);
    await place.save();
    expect(sent()).toStrictEqual([]);
    // It closes all the same.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("leave what someone else wrote where the person typed it back to what it was", async () => {
    await place.open();
    await type(fields()[0], "");
    expect(texts()).toStrictEqual(["", "Plans"]);
    await type(fields()[0], "teams");
    await someoneElse(place.named("sales"));
    await type(fields()[0], "team");
    // It doesn't jump to the new one as they type.
    expect(texts()).toStrictEqual(["team", "Plans"]);
    await place.save();
    expect(sent()).toStrictEqual([]);
    expect(held.name).toBe("sales");
  });

  it("have the last word over the same one", async () => {
    await place.open();
    await type(fields()[0], "deals");
    await type(fields()[1], "");
    await someoneElse({ ...place.named("sales"), topic: "Prices" });
    expect(texts()).toStrictEqual(["deals", ""]);
    await place.save();
    expect(sent()).toHaveLength(1);
    expect(held).toMatchObject({ ...place.named("deals"), topic: "" });
  });

  it("keep where the agents answer as another page left it, until the person picks", async () => {
    await alone();
    await place.open();
    await someoneElse({ threads: true });
    expect(picked(L(place.inThreads))).toBeTruthy();
    await type(fields()[1], "This week");
    await place.save();
    expect(sent()).toStrictEqual([
      ["setTopic", { id: "c", topic: "This week" }],
    ]);
    expect(held.threads).toBeTruthy();
  });

  it("send where the agents answer only when it isn't there already", async () => {
    await alone();
    await place.open();
    await click(L(place.inThreads));
    await click(L(place.inTheConversation));
    await someoneElse({ threads: true });
    expect(picked(L(place.inThreads))).toBeTruthy();
    await click(L(place.inTheConversation));
    await place.save();
    expect(sent()).toStrictEqual([
      ["setThreads", { conversationId: "c", on: false }],
    ]);
  });

  it("keep a name this page never heard of when the topic and where the agents answer change together", async () => {
    await alone();
    await place.open();
    held = { ...held, ...place.named("sales") };
    await type(fields()[1], "This week");
    await click(L(place.inThreads));
    await place.save();
    expect(sent()).toStrictEqual([
      ["renameChannel", { id: "c", threads: true, topic: "This week" }],
    ]);
    expect(held).toMatchObject({
      ...place.named("sales"),
      threads: true,
      topic: "This week",
    });
  });

  it("are saved on a server from before, with the name this page knows by then", async () => {
    rpc.mockImplementation(async (method, params) => {
      try {
        await older(method, params);
      } catch (error) {
        // Someone else's new name gets here with the refusal.
        held = { ...held, ...place.named("sales") };
        tell();
        throw error;
      }
    });
    await alone();
    await place.open();
    await type(fields()[1], "This week");
    await click(L(place.inThreads));
    await place.save();
    const change = { id: "c", threads: true, topic: "This week" };
    expect(sent()).toStrictEqual([
      ["renameChannel", change],
      ["renameChannel", { ...change, name: "sales" }],
    ]);
    expect(held).toMatchObject({ ...place.named("sales"), ...change });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("a channel's settings in its window, on PostgreSQL", () => {
  beforeAll(start);

  beforeEach(async () => {
    await begin([
      "createChannel",
      "renameChannel",
      "setChannelAnswers",
      "setThreads",
      "setTopic",
      "snapshot",
    ]);
  });

  afterEach(close);

  it("send nothing again of what the server took before it refused the rest", async () => {
    rpc.mockImplementation(async (method, params) => {
      if (method === "setChannelAnswers") {
        throw new Error("No.");
      }
      await answer(method, params);
    });
    await alone();
    await inWindow.open();
    await type(fields()[0], "Our deals");
    await type(fields()[1], "Our Deals");
    await type(fields()[2], "This week");
    await click(L("ui.dialogs.inThreadsOnePerMessage"));
    await click(L("ui.channelAnswers.auto"));
    await inWindow.save();
    expect(sent()).toStrictEqual([
      [
        "renameChannel",
        {
          id: "c",
          label: "Our Deals",
          name: "Our deals",
          threads: true,
          topic: "This week",
        },
      ],
      ["setChannelAnswers", { answers: "auto", id: "c" }],
    ]);
    expect(within().textContent).toContain("No.");

    // Someone else changes them all before the person tries again.
    const theirs = {
      label: "Sales",
      name: "sales",
      threads: false,
      topic: "Prices",
    };
    await someoneElse(theirs);
    rpc.mockClear();
    await inWindow.save();
    expect(sent()).toStrictEqual([
      ["setChannelAnswers", { answers: "auto", id: "c" }],
    ]);
    expect(held).toMatchObject(theirs);
  });

  it("leave the label someone else wrote where the person typed it back", async () => {
    await someoneElse({ label: "Team" });
    await inWindow.open();
    await type(fields()[1], "Teams");
    await someoneElse({ label: "Sales" });
    await type(fields()[1], "Team");
    await inWindow.save();
    expect(sent()).toStrictEqual([]);
  });

  it("send a label that says the same as the #name", async () => {
    await inWindow.open();
    await type(fields()[1], "team");
    await inWindow.save();
    expect(sent()).toStrictEqual([
      ["renameChannel", { id: "c", label: "team" }],
    ]);
  });

  it("keep a #name this page never heard of when only the label changes, there and in Leve", async () => {
    await inWindow.open();
    held = { ...held, name: "sales" };
    await type(fields()[1], "Our team");
    await inWindow.save();
    expect(held).toMatchObject({ label: "Our team", name: "sales" });
    held = { ...held, name: "deals" };
    await inGroup.open();
    await type(fields()[0], "Everyone");
    await inGroup.save();
    expect(held).toMatchObject({ label: "Everyone", name: "deals" });
    expect(sent()).toStrictEqual([
      ["renameChannel", { id: "c", label: "Our team" }],
      ["renameChannel", { id: "c", label: "Everyone" }],
    ]);
  });

  it("save the label on a server from before, which asks for the #name", async () => {
    rpc.mockImplementation(older);
    await inWindow.open();
    await type(fields()[1], "Our team");
    await inWindow.save();
    expect(sent()).toStrictEqual([
      ["renameChannel", { id: "c", label: "Our team" }],
      ["renameChannel", { id: "c", label: "Our team", name: "team" }],
    ]);
    expect(held).toMatchObject({ label: "Our team", name: "team" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("don't ask again after any other no, and show it", async () => {
    rpc.mockImplementation(async () => {
      await Promise.resolve();
      throw new Error("Not yours.");
    });
    await inWindow.open();
    await type(fields()[1], "Our team");
    await inWindow.save();
    expect(sent()).toHaveLength(1);
    expect(within().textContent).toContain("Not yours.");
  });

  it("make a channel with all the person picked", async () => {
    rpc.mockImplementation(async (method) => {
      await Promise.resolve();
      return method === "createChannel" ? "new" : undefined;
    });
    await alone();
    await settle(() => {
      store.openDialog({ kind: "new-channel" });
      root.render(<Dialogs />);
    });
    await type(fields()[0], "deals");
    await type(fields()[1], " Our deals ");
    await type(fields()[2], "This week");
    await click(L("ui.dialogs.inThreadsOnePerMessage"));
    await click(L("ui.dialogs.createChannel"));
    expect(
      rpc.mock.calls.filter(([method]) => method === "createChannel")
    ).toStrictEqual([
      [
        "createChannel",
        {
          label: "Our deals",
          name: "deals",
          threads: true,
          topic: "This week",
        },
      ],
    ]);
  });

  it("send only where the agent answers in a conversation with it", async () => {
    await someoneElse({ id: "d", kind: "dm", name: "lia", owner: "ana" });
    await settle(() => {
      store.openDialog({ id: "d", kind: "settings" });
      root.render(<Dialogs />);
    });
    expect(fields()).toStrictEqual([]);
    await click(L("ui.dialogs.inThreadsOnePerMessage"));
    await inWindow.save();
    expect(sent()).toStrictEqual([
      ["setThreads", { conversationId: "d", on: true }],
    ]);
  });

  it("show whoever only reads them what they are now, and send nothing", async () => {
    await someoneElse({
      createdBy: "bruno",
      people: [
        { id: "ana", since: 1 },
        { id: "bruno", since: 1 },
      ],
    });
    await inWindow.open();
    await someoneElse({ label: "Sales", name: "sales", topic: "Prices" });
    expect(texts()).toStrictEqual(["sales", "Sales", "Prices"]);
    expect(
      fields().every((field) => field.hasAttribute("readOnly"))
    ).toBeTruthy();
    await inWindow.save();
    expect(sent()).toStrictEqual([]);
  });
});

// SQLite's server refuses that choice, and an older one on PostgreSQL doesn't have it yet.
const WINDOW: Method[] = [
  "createChannel",
  "renameChannel",
  "setThreads",
  "setTopic",
  "snapshot",
];
describe.each<{ methods?: Method[]; offered: boolean; where: string }>([
  { offered: false, where: "on SQLite" },
  {
    methods: [...WINDOW, "setChannelAnswers"],
    offered: true,
    where: "on PostgreSQL",
  },
  {
    methods: WINDOW,
    offered: false,
    where: "on PostgreSQL, before its server has it",
  },
])(
  "who answers when no one is mentioned, in the channel's window $where",
  ({ methods, offered }) => {
    beforeAll(start);

    beforeEach(async () => {
      await begin(methods);
    });

    afterEach(close);

    it("is offered only where the server takes it, and where the agents answer says the same", async () => {
      await inWindow.open();
      const said = within().textContent ?? "";
      expect({
        offered: said.includes(L("ui.channelAnswers.title")),
        onlyMentioned: said.includes(
          L("ui.dialogs.withMoreThanOnePersonInThe")
        ),
        whoeverIsChosen: said.includes(L("ui.channelAnswers.where")),
      }).toStrictEqual({
        offered,
        onlyMentioned: !offered,
        whoeverIsChosen: offered,
      });
    });

    it("is not sent with the name and the topic", async () => {
      await inWindow.open();
      await type(fields()[0], "deals");
      await type(fields().at(-1), "This week");
      await inWindow.save();
      expect(sent()).toStrictEqual([
        ["renameChannel", { id: "c", name: "deals", topic: "This week" }],
      ]);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
  }
);

// The button in that notice, and how what it changes may end. Lost, nobody knows,
// and the channel is read again.
const theSwitch = (): HTMLButtonElement => {
  const found = at.querySelector("button");
  if (found === null) {
    throw new Error("nothing turns it on or off");
  }
  return found;
};
const waits = (): boolean =>
  theSwitch().getAttribute("aria-disabled") === "true";
const CHANGES = [
  { name: "turned on", on: true },
  { name: "turned off", on: false },
].flatMap((change) =>
  [
    { end: "saved" },
    { end: "refused", failure: new RpcRejection("Not now.") },
    { end: "lost", failure: new Error("lost") },
  ].map(({ end, failure }) => ({
    ...change,
    failure,
    name: `${change.name} and ${end}`,
  }))
);
// Changes it with the keyboard, and returns what the server then answers.
const changeTo = async (
  on: boolean
): Promise<(failure?: Error) => Promise<void>> => {
  await someoneElse({ wikiCapture: !on });
  let answers: (failure?: Error) => void = nothing;
  timed.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      answers = (failure) => {
        if (failure === undefined) {
          resolve(undefined);
        } else {
          reject(failure);
        }
      };
    })
  );
  await focus(theSwitch());
  await press("Enter");
  if (on) {
    expect(active().textContent).toBe(L("ui.wiki.captureConfirm"));
    await press("Enter");
  }
  expect(timed).toHaveBeenCalledOnce();
  return async (failure) => {
    if (failure === undefined) {
      await someoneElse({ wikiCapture: on });
    } else {
      timed.mockResolvedValueOnce(store.getState());
    }
    await settle(() => {
      answers(failure);
    });
  };
};

const question = (): string | null | undefined =>
  document.querySelector('[role="dialog"]')?.getAttribute("aria-label");
// Someone else deletes it, or takes out of it whoever is here.
const gone = (id = "c", to?: string): void => {
  emit({
    id,
    type: "conversation_removed",
    ...(to === undefined ? {} : { for: to }),
  });
};
// What the page has said so far, each notice by its own number.
const said = (): { id: number; text: string }[] =>
  store.getState().toasts.map(({ id, text }) => ({ id, text }));
const saidSince = (before: { id: number }[]): string[] =>
  said()
    .filter(({ id }) => before.every((one) => one.id !== id))
    .map(({ text }) => text);
// As the app draws a conversation: with its channel, all that is in it goes.
const WhileThere = ({ children }: { children: ReactNode }): ReactNode =>
  store.useStore((s) => s.conversations.some(({ id }) => id === "c")) &&
  children;

describe("the automatic wiki notice beside the field", () => {
  beforeAll(start);
  beforeEach(async () => {
    await begin(["snapshot", "setWikiCapture"]);
    timed.mockReset();
    const { WikiCapture } =
      await import("../src/renderer/src/components/WikiCapture");
    await settle(() => {
      root.render(
        <>
          <WikiCapture id="c" />
          <Dialogs />
        </>
      );
    });
  });
  afterEach(close);

  it("tells readers without giving them the switch and follows live changes", async () => {
    expect(at.textContent).toContain(L("ui.wiki.enable"));
    await settle(() => {
      emit({ people: [{ ...ana, role: "member" }, bruno], type: "people" });
    });
    expect(at.textContent).toBe("");
    await someoneElse({ wikiCapture: true });
    expect(at.textContent).toBe(L("ui.wiki.capture"));
    expect(at.querySelector("button")).toBeNull();
    await someoneElse({ wikiCapture: false });
    expect(at.textContent).toBe("");
  });

  it("keeps the confirmation when another administrator only edits the topic", async () => {
    timed.mockResolvedValueOnce(undefined);
    const before = said();
    await click(L("ui.wiki.enable"));
    await someoneElse({ topic: "Revised plans" });
    expect(question()).toBe(L("ui.wiki.captureQuestion", { name: "team" }));
    await click(L("ui.wiki.captureConfirm"));
    expect(saidSince(before)).toStrictEqual([]);
    expect(timed.mock.calls).toStrictEqual([
      [15_000, "setWikiCapture", { conversationId: "c", on: true }],
    ]);
  });

  describe("as someone else changes the channel it asks about", () => {
    // The button waits a moment after that.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      { changes: [{ name: "crew" }], isOn: false, what: "renames it" },
      {
        // Both before the page is drawn again.
        changes: [{ wikiCapture: true }, { wikiCapture: false }],
        isOn: false,
        what: "turns it on and off",
      },
      { changes: [{ wikiCapture: true }], isOn: true, what: "turns it on" },
    ])(
      "closes, says why and saves nothing once someone $what",
      async ({ changes, isOn }) => {
        const before = said();
        await focus(theSwitch());
        await press("Enter");
        expect(question()).toBe(L("ui.wiki.captureQuestion", { name: "team" }));
        await pass(0, () => {
          for (const change of changes) {
            held = { ...held, ...change };
            tell();
          }
        });
        expect(question()).toBeUndefined();
        expect(saidSince(before)).toStrictEqual([L("ui.wiki.captureChanged")]);
        expect(active()).toBe(theSwitch());

        // What was on its way to the question: the button may turn it off by now.
        await press("Enter");
        await pass(600);
        await press("Enter");
        expect(question()).toBeUndefined();
        expect(timed).not.toHaveBeenCalled();

        await pass(200);
        expect(active()).toBe(theSwitch());
        timed.mockResolvedValueOnce(undefined);
        await press("Enter");
        expect(question()).toBe(
          isOn ? undefined : L("ui.wiki.captureQuestion", { name: held.name })
        );
        if (!isOn) {
          await press("Enter");
        }
        expect(timed.mock.calls).toStrictEqual([
          [15_000, "setWikiCapture", { conversationId: "c", on: !isOn }],
        ]);
      }
    );

    it("says why nothing is saved when it is agreed to at that very moment", async () => {
      const before = said();
      await focus(theSwitch());
      await press("Enter");
      await pass(0, () => {
        const asked = questionNow();
        if (asked === null) {
          throw new Error("nothing was asked");
        }
        answerQuestion(asked, true);
        // By the end it is as it was.
        for (const wikiCapture of [true, false]) {
          held = { ...held, wikiCapture };
          tell();
        }
      });
      expect(question()).toBeUndefined();
      expect(saidSince(before)).toStrictEqual([L("ui.wiki.captureChanged")]);
      await pass(1000);
      expect(waits()).toBeFalsy();
      expect(timed).not.toHaveBeenCalled();
    });
  });

  it("leaves what something else asks open as the channel changes", async () => {
    await click(L("ui.wiki.enable"));
    await settle(() => {
      void confirmDialog({ confirm: "Go", title: "Another" });
      held = { ...held, name: "crew" };
      tell();
    });
    expect(question()).toBe("Another");
    await someoneElse({ wikiCapture: true });
    expect(question()).toBe("Another");
  });

  it("discards a late snapshot after sign-out", async () => {
    await someoneElse({ wikiCapture: true });
    let release = nothing;
    const reading = new Promise<void>((resolve) => {
      release = resolve;
    });
    timed.mockRejectedValueOnce(new Error("lost")).mockReturnValueOnce(
      reading.then(() => ({
        ...store.getState(),
        conversations: [{ ...team, wikiCapture: false }],
      }))
    );
    await click(L("ui.wiki.disable"));
    expect(timed).toHaveBeenCalledTimes(2);
    Object.assign(window.tucano, { isSignedOut: () => true });
    try {
      await settle(() => {
        release();
      });
      expect(at.textContent).toContain(L("ui.wiki.capture"));
    } finally {
      Object.assign(window.tucano, { isSignedOut: () => false });
    }
  });

  it("rereads a lost answer and never undoes a more recent event", async () => {
    await someoneElse({ wikiCapture: true });
    let release = nothing;
    const reading = new Promise<void>((resolve) => {
      release = resolve;
    });
    timed.mockRejectedValueOnce(new Error("lost")).mockReturnValueOnce(
      reading.then(() => ({
        ...store.getState(),
        conversations: [{ ...team, wikiCapture: true }],
      }))
    );
    await click(L("ui.wiki.disable"));
    expect(timed.mock.calls).toStrictEqual([
      [15_000, "setWikiCapture", { conversationId: "c", on: false }],
      [15_000, "snapshot"],
    ]);
    expect(waits()).toBeTruthy();
    await someoneElse({ wikiCapture: false });
    await settle(() => {
      release();
    });
    expect(at.textContent).toBe(L("ui.wiki.enable"));
    expect(waits()).toBeFalsy();
  });

  it.each(CHANGES)(
    "keeps the keyboard on the button as it is $name",
    async ({ failure, on }) => {
      const answers = await changeTo(on);
      expect(active()).toBe(theSwitch());
      expect(waits()).toBeTruthy();
      // Once more, with the first still on its way.
      await press("Enter");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(timed).toHaveBeenCalledOnce();
      await answers(failure);
      expect(active()).toBe(theSwitch());
      expect(waits()).toBeFalsy();
      const isOn = failure === undefined ? on : !on;
      expect(theSwitch().textContent).toBe(
        L(isOn ? "ui.wiki.disable" : "ui.wiki.enable")
      );
      // And the next press changes it again.
      timed.mockReset().mockResolvedValueOnce(undefined);
      await press("Enter");
      if (!isOn) {
        await press("Enter");
      }
      expect(timed.mock.calls).toStrictEqual([
        [15_000, "setWikiCapture", { conversationId: "c", on: !isOn }],
      ]);
    }
  );

  it.each(CHANGES)(
    "leaves the keyboard where it went before it is $name",
    async ({ failure, on }) => {
      const answers = await changeTo(on);
      const elsewhere = document.createElement("input");
      document.body.append(elsewhere);
      await focus(elsewhere);
      await answers(failure);
      expect(active()).toBe(elsewhere);
      elsewhere.remove();
    }
  );

  it("gives the keyboard back to the button when it isn't turned on after all", async () => {
    await focus(theSwitch());
    await press("Enter");
    await click(L("ui.dialogs.cancel"));
    expect(active()).toBe(theSwitch());
    expect(waits()).toBeFalsy();
    expect(timed).not.toHaveBeenCalled();
  });

  it("sends one change for two presses before the page is drawn again", async () => {
    await someoneElse({ wikiCapture: true });
    timed.mockResolvedValue(undefined);
    await settle(() => {
      theSwitch().click();
      theSwitch().click();
    });
    expect(timed).toHaveBeenCalledOnce();
  });

  // Where the keyboard goes on from then: test/wiki-capture-browser.test.ts.
  it.each([
    {
      goes: async () => {
        await settle(() => {
          emit({ people: [{ ...ana, role: "member" }, bruno], type: "people" });
        });
      },
      what: "whoever asked no longer manages the installation",
    },
    {
      goes: async () => {
        await someoneElse({ archived: true });
      },
      what: "the channel is archived",
    },
  ])("closes what it asks, and saves nothing, once $what", async ({ goes }) => {
    const before = said();
    await click(L("ui.wiki.enable"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await goes();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // The page shows why by itself.
    expect(saidSince(before)).toStrictEqual([]);
    // And it can be asked again once the button is back.
    held = team;
    await settle(() => {
      tell();
      emit({ people: [ana, bruno], type: "people" });
    });
    expect(waits()).toBeFalsy();
    expect(timed).not.toHaveBeenCalled();
    await click(L("ui.wiki.enable"));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  describe("in a conversation that goes with its channel", () => {
    beforeEach(async () => {
      const { WikiCapture } =
        await import("../src/renderer/src/components/WikiCapture");
      await settle(() => {
        root.render(
          <>
            <WhileThere>
              <WikiCapture id="c" />
            </WhileThere>
            <Dialogs />
          </>
        );
      });
    });

    it.each([
      { to: undefined, what: "someone deletes it" },
      { to: "ana", what: "someone takes out of it whoever is here" },
    ])("closes what it asks, and saves nothing, as $what", async ({ to }) => {
      await click(L("ui.wiki.enable"));
      expect(question()).toBe(L("ui.wiki.captureQuestion", { name: "team" }));
      await settle(() => {
        gone("c", to);
      });
      expect(question()).toBeUndefined();
      // And it can be asked again once the channel is back.
      await settle(tell);
      expect(waits()).toBeFalsy();
      expect(timed).not.toHaveBeenCalled();
      await click(L("ui.wiki.enable"));
      expect(question()).toBe(L("ui.wiki.captureQuestion", { name: "team" }));
    });

    it("saves nothing when it is agreed to as the channel goes", async () => {
      await click(L("ui.wiki.enable"));
      await settle(() => {
        const asked = questionNow();
        if (asked === null) {
          throw new Error("nothing was asked");
        }
        answerQuestion(asked, true);
        gone();
      });
      expect(question()).toBeUndefined();
      expect(timed).not.toHaveBeenCalled();
    });

    it("says nothing of a change that was on its way", async () => {
      const before = said();
      const answers = await changeTo(true);
      await settle(gone);
      await answers(new RpcRejection("Not there"));
      expect(timed).toHaveBeenCalledOnce();
      expect(saidSince(before)).toStrictEqual([]);
    });

    it("leaves what it asks open as another channel goes", async () => {
      await settle(() => {
        emit({
          conversation: { ...team, id: "other", name: "other" },
          type: "conversation",
        });
      });
      await click(L("ui.wiki.enable"));
      await settle(() => {
        gone("other");
      });
      timed.mockResolvedValueOnce(undefined);
      await click(L("ui.wiki.captureConfirm"));
      expect(timed.mock.calls).toStrictEqual([
        [15_000, "setWikiCapture", { conversationId: "c", on: true }],
      ]);
    });

    it("leaves what something else asks open", async () => {
      await click(L("ui.wiki.enable"));
      await click(L("ui.dialogs.cancel"));
      await settle(() => {
        void confirmDialog({ confirm: "Go", title: "Another" });
      });
      await settle(gone);
      expect(at.textContent).not.toContain(L("ui.wiki.enable"));
      expect(question()).toBe("Another");
    });
  });

  it("leaves what something else asks open as the button goes", async () => {
    await click(L("ui.wiki.enable"));
    await click(L("ui.dialogs.cancel"));
    await settle(() => {
      void confirmDialog({ confirm: "Go", title: "Another" });
    });
    await settle(() => {
      emit({ people: [{ ...ana, role: "member" }, bruno], type: "people" });
    });
    expect(at.textContent).not.toContain(L("ui.wiki.enable"));
    expect(
      document.querySelector('[role="dialog"]')?.getAttribute("aria-label")
    ).toBe("Another");
  });

  it("doesn't ask to turn it on again with the Enter that turned it off", async () => {
    const answers = await changeTo(false);
    await answers();
    await press("Enter", { repeat: true });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await press("Enter");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
});
