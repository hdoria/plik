// The channel's windows and Leve's sheets of a group (channel-choice.ts), up to the call: each sends only the agents and
// the people the person turned, over whoever is in the channel by then, and hands the channel on only to one of them.
import { parseHTML } from "linkedom";
import { act } from "react";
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
import type { CoreEvent } from "../src/shared/rpc";
import type { Agent, Conversation, Person } from "../src/shared/types";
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
const { active, focus, press } = keyboardOf(dom);
Object.assign(document, { oninput: null });
Object.assign(window, {
  innerHeight: 800,
  innerWidth: 1200,
  tucano: { onNavigate: nothing, viewing: nothing },
});

let emit: (event: CoreEvent) => void = nothing;
const rpc = vi.fn<(method: string, params: unknown) => Promise<unknown>>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => {
  const real = await original();
  return {
    ...real,
    // oxlint-disable-next-line no-unsafe-type-assertion -- answers as the test says
    call: (async (method: string, params: unknown) =>
      await rpc(method, params)) as typeof real.call,
    connect: async (apply) => {
      emit = apply;
      await Promise.resolve();
    },
    disconnect: nothing,
  };
});

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { setServed } = await import("../src/renderer/src/served");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { GroupTalk } =
  await import("../src/renderer/src/components/leve/team/Group");

const agentOf = (id: string): Agent =>
  toAgent(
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
  );
const agents = ["lia", "nina", "rafa"].map(agentOf);
const people: Person[] = [
  { about: "", id: "ana", name: "Ana", role: "owner" },
  { about: "", id: "bruno", name: "Bruno", role: "admin" },
  { about: "", id: "carla", name: "Carla", role: "member" },
  { about: "", id: "davi", name: "Davi", role: "member" },
];
const channel = (members: string[], readers?: string[]): Conversation => ({
  createdAt: 1,
  createdBy: "ana",
  id: "sales",
  kind: "channel",
  members,
  name: "sales",
  ...(readers && { people: readers.map((id) => ({ id, since: 1 })) }),
  unread: 0,
});

const at = document.querySelector<HTMLElement>("#root");
if (at === null) {
  throw new Error("no root");
}
let root = createRoot(at);
const settle = async (work: () => void): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// In the window or sheet that is open, over the page.
const button = (label: string): HTMLButtonElement => {
  const within = document.querySelector('[role="dialog"]') ?? document;
  const found = [...within.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.textContent ?? "").includes(label)
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
};
const click = async (label: string): Promise<void> => {
  await settle(() => {
    button(label).dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
// What someone else's change makes this page hear.
const now = async (...members: string[]): Promise<void> => {
  await settle(() => {
    emit({ conversation: channel(members), type: "conversation" });
  });
};
const sent = (asked = "setChannelMembers"): unknown[] =>
  rpc.mock.calls.flatMap(([method, params]) =>
    method === asked ? [params] : []
  );

// Each of the two places, and how it is opened, read and saved.
const inWindow = {
  button: () => button(L("ui.dialogs.save")),
  name: "the channel's window",
  offWhenIdle: true,
  on: (id: string) => button(`Agent ${id}`).classList.contains("is-on"),
  open: async () => {
    await settle(() => {
      store.openDialog({ id: "sales", kind: "members" });
      root.render(<Dialogs />);
    });
  },
  save: async () => {
    await click(L("ui.dialogs.save"));
  },
};
const inGroup = {
  button: () => button(L("ui.leve.team.group.done")),
  name: "Leve's sheet of the group",
  // It says Done, and closes the sheet.
  offWhenIdle: false,
  on: (id: string) =>
    button(`Agent ${id}`).getAttribute("aria-pressed") === "true",
  open: async () => {
    await settle(() => {
      root.render(<GroupTalk id="sales" />);
    });
    await click(L("ui.leve.team.group.addSomeone"));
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
    agents,
    approvals: [],
    artifacts: [],
    browsers: [],
    computers: [],
    connectors: [],
    conversations: [channel(["lia"])],
    memories: [],
    messages: [],
    people,
    routines: [],
    settings: { language: "en", theme: "system" },
    skills: [],
    you: "ana",
  });
  await store.start();
};
const close = async (): Promise<void> => {
  await settle(() => {
    store.openDialog(null);
    root.unmount();
  });
};

const warning = (): string =>
  L("ui.agentPage.nobodyAnswers", { channel: "#sales" });
const status = (): Element | null =>
  document.querySelector('[role="dialog"] [role="status"]');
const update = async (
  conversation: Conversation,
  roster = people
): Promise<void> => {
  await settle(() => {
    emit({ people: roster, type: "people" });
    emit({ conversation, type: "conversation" });
  });
};

const asRole = (role: Person["role"]): Person[] =>
  people.map((p) => (p.id === "ana" ? { ...p, role } : p));

describe.each([inWindow, inGroup])("the agents picked in $name", (place) => {
  beforeAll(start);

  beforeEach(async () => {
    setLang("en");
    rpc.mockReset();
    rpc.mockResolvedValue(undefined);
    root = createRoot(at);
    await now("lia");
    await place.open();
  });

  afterEach(close);

  describe("who answers without a mention", () => {
    beforeEach(() => {
      setServed({
        postgres: { methods: ["setChannelAnswers", "setChannelMembers"] },
      });
    });
    afterEach(async () => {
      setServed({});
      await update(channel(["lia"]));
    });

    it("announces taking out the lead even with another agent left, until undone, and lets the save go", async () => {
      const led = {
        ...channel(["lia", "nina"]),
        answers: "lead",
        lead: "lia",
      } as const;
      await update({ ...led, members: ["nina"] });
      expect(status()?.textContent).toBe("");
      await update(led, asRole("member"));
      const live = status();
      expect(live?.textContent).toBe("");
      await click("Agent lia");
      expect(status()).toBe(live);
      expect(live?.textContent).toBe(warning());
      await click("Agent lia");
      expect(live?.textContent).toBe("");
      await click("Agent lia");
      await settle(() => {
        emit({ agent: { ...agentOf("lia"), archived: true }, type: "agent" });
      });
      const archived = live?.textContent;
      await settle(() => {
        emit({ agent: agentOf("lia"), type: "agent" });
      });
      expect(archived).toBe("");
      expect(live?.textContent).toBe(warning());
      await update({ ...led, lead: "nina" });
      expect(live?.textContent).toBe("");
      await update(led);
      expect(live?.textContent).toBe(warning());
      expect(sent()).toStrictEqual([]);
      expect(place.button().disabled).toBeFalsy();
      await place.save();
      expect(sent()).toStrictEqual([{ id: "sales", remove: ["lia"] }]);
    });

    it("counts all pending changes in automatic choice and only tells an owner or administrator", async () => {
      const auto = { ...channel(["lia", "nina"]), answers: "auto" } as const;
      await update(auto);
      await click("Agent lia");
      expect(status()?.textContent).toBe("");
      await click("Agent nina");
      expect(status()?.textContent).toBe(warning());
      await click("Agent rafa");
      expect(status()?.textContent).toBe("");
      await click("Agent rafa");
      await update(auto, asRole("admin"));
      expect(status()?.textContent).toBe(warning());
      await update(auto, asRole("member"));
      expect(status()?.textContent).toBe("");
      await update({ ...auto, members: [] });
      expect(status()?.textContent).toBe("");
    });

    it("warns only for the sole default responder of someone alone, unless replaced", async () => {
      const alone = people.slice(0, 1);
      await update(channel(["lia"]));
      await click("Agent lia");
      expect(status()?.textContent).toBe("");
      await update(channel(["lia"]), alone);
      expect(status()?.textContent).toBe(warning());
      await click("Agent nina");
      expect(status()?.textContent).toBe("");
      await click("Agent rafa");
      expect(status()?.textContent).toBe(warning());
      await click("Agent rafa");
      await click("Agent nina");
      await update(channel(["lia", "nina"]), alone);
      await click("Agent nina");
      expect(status()?.textContent).toBe("");
      await update({ ...channel(["lia"]), answers: "mention" }, alone);
      expect(status()?.textContent).toBe("");
    });
  });

  it("sends only who comes in, and leaves who someone else put there", async () => {
    await click("Agent nina");
    await now("lia", "rafa");
    // It shows who came in meanwhile, beside what this person picked.
    expect(["lia", "nina", "rafa"].map(place.on)).toStrictEqual([
      true,
      true,
      true,
    ]);
    await place.save();
    expect(sent()).toStrictEqual([{ add: ["nina"], id: "sales" }]);
  });

  it("sends who comes in and who goes out together", async () => {
    await click("Agent nina");
    await click("Agent lia");
    await now("lia", "rafa");
    expect(["lia", "nina", "rafa"].map(place.on)).toStrictEqual([
      false,
      true,
      true,
    ]);
    await place.save();
    expect(sent()).toStrictEqual([
      { add: ["nina"], id: "sales", remove: ["lia"] },
    ]);
  });

  it("has the last word over the same agent", async () => {
    await now("lia", "rafa");
    await click("Agent rafa");
    await now("lia");
    await now("lia", "rafa");
    expect(place.on("rafa")).toBeFalsy();
    await place.save();
    expect(sent()).toStrictEqual([{ id: "sales", remove: ["rafa"] }]);
  });

  it("sends nothing of an agent turned back", async () => {
    await click("Agent nina");
    expect(place.button().disabled).toBeFalsy();
    await click("Agent nina");
    expect(place.button().disabled).toBe(place.offWhenIdle);
    await place.save();
    expect(sent()).toStrictEqual([]);
  });
});

// Who reads the channel by now, once this page hears of it: everyone, or only those.
const readBy = async (...readers: string[]): Promise<void> => {
  await settle(() => {
    emit({
      conversation: channel(["lia"], readers.length > 0 ? readers : undefined),
      type: "conversation",
    });
  });
};
const inPeople = {
  ...inWindow,
  everyone: "ui.dialogs.wholeTeam" as const,
  on: (label: string) => button(label).classList.contains("is-on"),
  open: async () => {
    await settle(() => {
      store.openDialog({ id: "sales", kind: "channel-people" });
      root.render(<Dialogs />);
    });
  },
};
const inSheet = {
  ...inGroup,
  everyone: "ui.leve.team.group.wholeCompany" as const,
  on: (label: string) => button(label).getAttribute("aria-pressed") === "true",
};

describe.each([inPeople, inSheet])("who reads it, picked in $name", (place) => {
  const saved = async (): Promise<unknown[]> => {
    await place.save();
    return sent("setChannelPeople");
  };
  // The whole team, and each of the others.
  const shown = (): boolean[] =>
    [L(place.everyone), "Bruno", "Carla", "Davi"].map(place.on);

  beforeAll(start);

  beforeEach(() => {
    setLang("en");
    rpc.mockReset();
    rpc.mockResolvedValue(undefined);
    root = createRoot(at);
  });

  afterEach(close);

  it("sends only who comes in and who goes out, and leaves out whoever left", async () => {
    await readBy("ana", "bruno", "carla");
    await place.open();
    await click("Davi");
    await readBy("ana", "carla");
    expect(shown()).toStrictEqual([false, false, true, true]);
    await click("Carla");
    await expect(saved()).resolves.toStrictEqual([
      { add: ["davi"], id: "sales", remove: ["carla"] },
    ]);
    // What someone turned back sends nothing.
    rpc.mockClear();
    await place.open();
    await click("Davi");
    await click("Davi");
    await expect(saved()).resolves.toStrictEqual([]);
  });

  it("sends nothing when nobody was turned, whatever others did meanwhile", async () => {
    await readBy("ana", "bruno", "carla");
    await place.open();
    await readBy("ana", "carla");
    await expect(saved()).resolves.toStrictEqual([]);
    // It closes all the same.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("sends nothing of an open one closed meanwhile, and shows who reads it", async () => {
    await readBy();
    await place.open();
    expect(shown()).toStrictEqual([true, true, true, true]);
    await readBy("ana", "bruno");
    expect(shown()).toStrictEqual([false, true, false, false]);
    await expect(saved()).resolves.toStrictEqual([]);
  });

  it("closes an open one to whoever was picked, and to whoever closes it", async () => {
    await readBy();
    await place.open();
    await click(L(place.everyone));
    expect(shown()).toStrictEqual([false, false, false, false]);
    await click("Bruno");
    await expect(saved()).resolves.toStrictEqual([
      { id: "sales", people: ["ana", "bruno"] },
    ]);
    rpc.mockClear();
    await close();
    root = createRoot(at);
    await place.open();
    await click(L(place.everyone));
    await expect(saved()).resolves.toStrictEqual([
      { id: "sales", people: ["ana"] },
    ]);
  });

  it("asks neither to open nor to close it once the whole team is turned back", async () => {
    await readBy();
    await place.open();
    await click(L(place.everyone));
    await click(L(place.everyone));
    await readBy("ana");
    expect(shown()).toStrictEqual([false, false, false, false]);
    await click(L(place.everyone));
    await click(L(place.everyone));
    await readBy();
    expect(shown()).toStrictEqual([true, true, true, true]);
    await expect(saved()).resolves.toStrictEqual([]);
  });

  it("only adds who was picked when someone else closed it first", async () => {
    await readBy();
    await place.open();
    await click(L(place.everyone));
    await click("Bruno");
    await readBy("ana", "carla");
    expect(shown()).toStrictEqual([false, true, true, false]);
    await expect(saved()).resolves.toStrictEqual([
      { add: ["bruno"], id: "sales" },
    ]);
  });

  it("opens one only its keeper is in, and never one someone came into meanwhile", async () => {
    await readBy("ana");
    await place.open();
    await click(L(place.everyone));
    await click(L(place.everyone));
    await click(L(place.everyone));
    expect(shown()).toStrictEqual([true, true, true, true]);
    await readBy("ana", "carla");
    expect(button(L(place.everyone)).disabled).toBeTruthy();
    expect(shown()).toStrictEqual([false, false, true, false]);
    await readBy("ana");
    await expect(saved()).resolves.toStrictEqual([
      { id: "sales", people: null },
    ]);
  });
});

// Who is in it with Ana by now. It was handed to her once, so the page of the group offers her to pass it on.
const withAna = async (...others: string[]): Promise<void> => {
  await settle(() => {
    emit({
      conversation: { ...channel(["lia"], ["ana", ...others]), keptAt: 1 },
      type: "conversation",
    });
  });
};
const nameOf = (id: string): string | undefined =>
  people.find((p) => p.id === id)?.name;
const radio = (id: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (b) => b.querySelector("strong")?.textContent === nameOf(id)
  );

// Each place that asks who looks after it next: who has to be there for it to open, who shows as picked, and what its
// button says and asks for.
const inPassing = {
  asked: "passChannel",
  label: (chosen: string) => L("ui.leve.team.group.passItToChosen", { chosen }),
  name: "the channel's window",
  open: inPeople.open,
  opensWith: [],
  pick: async (id: string) => {
    const select = document.querySelector("select");
    await settle(() => {
      Object.defineProperty(select, "value", { configurable: true, value: id });
      select?.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  },
  picked: () => document.querySelector("option[selected]")?.textContent,
};
const inLeaving = {
  asked: "leaveChannel",
  label: (chosen: string) =>
    L("ui.leve.team.group.passItToChosenAndLeave", { chosen }),
  name: "Leve's sheet to leave the group",
  open: async () => {
    await settle(() => {
      root.render(<GroupTalk id="sales" />);
    });
    await click(L("ui.leve.team.group.groupSettings"));
    await click(L("ui.leve.team.group.leaveTheGroup"));
  },
  opensWith: [],
  pick: async (id: string) => {
    await settle(() => {
      radio(id)?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  },
  picked: () =>
    document.querySelector('[role="radio"][aria-checked="true"] strong')
      ?.textContent,
};
const inHanding = {
  ...inLeaving,
  asked: "passChannel",
  label: inPassing.label,
  name: "Leve's sheet to pass the group on",
  open: async () => {
    await settle(() => {
      root.render(<GroupTalk id="sales" />);
    });
    await click(L("ui.leve.team.group.passItToSomeoneElse"));
  },
  opensWith: ["bruno"],
};

describe.each([inPassing, inLeaving, inHanding])(
  "who looks after it next, in $name",
  (place) => {
    // Who the list has picked, and whom the button hands it to.
    const shown = (): unknown[] => [
      place.picked(),
      ...people.flatMap(({ name }) =>
        [
          ...document.querySelectorAll('[role="dialog"] button:not(:disabled)'),
        ].some((b) => (b.textContent ?? "").includes(place.label(name)))
          ? [name]
          : []
      ),
    ];
    const handedTo = async (name: string): Promise<unknown[]> => {
      await click(place.label(name));
      return sent(place.asked);
    };

    beforeAll(start);

    beforeEach(() => {
      setLang("en");
      rpc.mockReset();
      rpc.mockResolvedValue(undefined);
      root = createRoot(at);
    });

    afterEach(close);

    it("is someone still there once whoever it proposed leaves", async () => {
      await withAna("bruno", "carla");
      await place.open();
      expect(shown()).toStrictEqual(["Bruno", "Bruno"]);
      await withAna("carla");
      expect(shown()).toStrictEqual(["Carla", "Carla"]);
      await expect(handedTo("Carla")).resolves.toStrictEqual([
        { id: "sales", to: "carla" },
      ]);
    });

    it("stays whoever was picked by hand for as long as they are there", async () => {
      await withAna("bruno", "carla", "davi");
      await place.open();
      await place.pick("davi");
      expect(shown()).toStrictEqual(["Davi", "Davi"]);
      // Who it proposes changes, and who was picked doesn't.
      await withAna("carla", "davi");
      expect(shown()).toStrictEqual(["Davi", "Davi"]);
      await withAna("carla", "bruno");
      expect(shown()).toStrictEqual(["Carla", "Carla"]);
      // Let back in, Davi is still the one this person picked.
      await withAna("carla", "bruno", "davi");
      await expect(handedTo("Davi")).resolves.toStrictEqual([
        { id: "sales", to: "davi" },
      ]);
    });

    it("can be whoever comes in while only its keeper is there", async () => {
      await withAna(...place.opensWith);
      await place.open();
      await withAna();
      expect(shown()).toStrictEqual([undefined]);
      await withAna("carla");
      expect(shown()).toStrictEqual(["Carla", "Carla"]);
      await withAna("carla", "davi");
      expect(shown()).toStrictEqual(["Carla", "Carla"]);
      await place.pick("davi");
      await expect(handedTo("Davi")).resolves.toStrictEqual([
        { id: "sales", to: "davi" },
      ]);
    });
  }
);

describe("who looks after it next, leaving by the window and with the arrows", () => {
  beforeAll(start);

  beforeEach(async () => {
    setLang("en");
    rpc.mockReset();
    rpc.mockResolvedValue(undefined);
    root = createRoot(at);
    await withAna("bruno", "carla", "davi");
  });

  afterEach(close);

  it("is someone still there when the keeper leaves by the channel's window", async () => {
    await inPassing.open();
    await withAna("carla", "davi");
    await click(L("ui.dialogs.leaveTheChannel"));
    expect(sent("leaveChannel")).toStrictEqual([{ id: "sales", to: "carla" }]);
  });

  it("is picked by hand with the arrows of Leve's sheet too", async () => {
    await inLeaving.open();
    await focus(radio("bruno"));
    await press("ArrowDown");
    await press("ArrowDown");
    expect([active(), inLeaving.picked()]).toStrictEqual([
      radio("davi"),
      "Davi",
    ]);
    await withAna("carla", "davi");
    expect([active(), inLeaving.picked()]).toStrictEqual([
      radio("davi"),
      "Davi",
    ]);
    await click(inLeaving.label("Davi"));
    expect(sent("leaveChannel")).toStrictEqual([{ id: "sales", to: "davi" }]);
  });
});
