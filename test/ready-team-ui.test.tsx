// The team that came with the installation, on the page
// (src/renderer/src/components/ReadyTeam.tsx), with the real store over a server of
// the test's own: all of it is on the screen before the owner chooses, and what a
// lost answer, another file or another page leaves there. The whole way through it
// is test/postgres-web-ready-team-ui.test.ts.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import type { AgentFilePreview } from "../src/shared/agent-transfer";
import { toAgent } from "../src/shared/agents";
import type { FirstSetup as Missing } from "../src/shared/first-setup";
import { L } from "../src/shared/lang";
import type { ReadyTeam } from "../src/shared/ready-team";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate() {}, viewing() {} } });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
  },
  document,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});

type Answers = {
  [M in Method]?: () => Result<M> | Promise<Result<M>>;
};
let answers: Answers = {};
const calls: [Method, unknown][] = [];
async function fakeCall<M extends Method>(
  method: M,
  ...[p]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  calls.push([method, p]);
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  return await answer();
}
let emit: (event: CoreEvent) => void = noop;
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  connect: async (apply: typeof emit) => {
    emit = apply;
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
const { FirstSetup, FirstSetupNotice, useFirstSetupNews } =
  await import("../src/renderer/src/components/FirstSetup");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { setServed } = await import("../src/renderer/src/served");
const store = await import("../src/renderer/src/store");

const zoe = {
  ...toAgent(
    {
      createdAt: 1,
      handle: "zoe",
      id: "zoe",
      instructions: "",
      name: "Zoe",
      updatedAt: 1,
      wiki: "none",
    },
    true
  ),
  testing: true as const,
};
const entering = (name: string): AgentFilePreview => ({
  agents: [
    {
      effort: "medium",
      handle: name.toLowerCase(),
      instructions: `Work as ${name}.`,
      look: { color: "teal" },
      name,
      role: "Support",
      skills: [],
    },
  ],
  channels: [
    {
      agents: [name],
      label: "",
      name: "orders",
      threads: false,
      topic: "",
    },
  ],
  left: [],
  once: true,
  plan: `plan of ${name}`,
  routines: [
    {
      agent: name,
      name: "Morning",
      prompt: "Sum up the orders.",
      schedule: { days: [1], time: "09:00" },
      shared: false,
    },
  ],
  skills: [],
  stays: [],
});
const METHODS: Method[] = [
  "bringReadyTeam",
  "createAgent",
  "firstSetup",
  "importAgentFile",
  "openDm",
  "previewAgentFile",
  "putOffFirstSetup",
  "readyTeam",
  "refuseReadyTeam",
];

let root: Root;
let missing: Missing | null = null;
let team: ReadyTeam | null = null;

const settle = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// What the server does as the team comes in: it says that it waits no more, then
// the news of its agents, both before the answer.
const came = (): void => {
  missing = { agentId: "zoe", later: false };
  team = null;
  emit({ type: "ready_team" });
  emit({ agent: zoe, type: "agent" });
};
const Page = (): ReactNode => {
  useFirstSetupNews();
  const later = store.useStore((s) => s.firstSetup?.later);
  return (
    <>
      {later === false ? <FirstSetup /> : <FirstSetupNotice />}
      <Dialogs />
    </>
  );
};
const show = async (
  setup: Missing | null,
  waits: ReadyTeam | null
): Promise<void> => {
  missing = setup;
  team = waits;
  const snapshot = postgresSnapshot(
    {
      agents: setup?.agentId === undefined ? [] : [zoe],
      boardReplies: [],
      conversations: [
        { id: "general", kind: "channel", members: [], name: "general" },
        { id: "dm-zoe", kind: "dm", members: ["zoe"], name: "Zoe" },
      ],
      former: [],
      managesAgents: true,
      messages: [],
      pendingDms: [],
      people: [{ about: "", id: "me", name: "Ana Prado", role: "owner" }],
      you: "me",
    },
    {
      agents: { manage: true, service: "unavailable" },
      installation: "Team",
      methods: METHODS,
      name: "Ana Prado",
      prefs: { language: "en" },
    }
  );
  if (snapshot.postgres !== undefined) {
    if (setup !== null) {
      snapshot.postgres.firstSetup = setup;
    }
    if (waits !== null) {
      snapshot.postgres.readyTeam = true;
    }
  }
  answers = {
    bringReadyTeam: () => {
      came();
      return {
        agents: [{ id: "zoe", name: "Zoe" }],
        channels: 1,
        routines: 1,
        skills: 0,
      };
    },
    firstSetup: () => missing,
    openDm: () => "dm-zoe",
    putOffFirstSetup: noop,
    readyTeam: () => team,
    refuseReadyTeam: () => {
      team = null;
      emit({ type: "ready_team" });
    },
    snapshot: () => snapshot,
  };
  await store.start();
  store.navigate({ id: "general", kind: "conversation" });
  calls.length = 0;
  await settle(() => {
    root.render(<Page />);
  });
};
const text = (): string => document.querySelector("#root")?.textContent ?? "";
const title = (): string | null =>
  document.querySelector("h1")?.textContent ?? null;
const where = (): string | undefined => {
  const { view } = store.getState();
  return view?.kind === "conversation" ? view.id : view?.kind;
};
const button = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === words);
const click = async (words: string): Promise<void> => {
  const found = button(words);
  if (found === undefined) {
    throw new Error(`no button ${words}`);
  }
  await settle(() => {
    const event = new window.Event("click", { bubbles: true });
    found.dispatchEvent(Object.assign(event, { detail: 1 }));
  });
};
// What is on the screen, one moment after the other, until nothing is being read.
let reading = 0;
const untilRead = async (still = 0, left = 400): Promise<(string | null)[]> => {
  await settle(noop);
  const now = title();
  return left === 0 || still === 3
    ? [now]
    : [now, ...(await untilRead(reading === 0 ? still + 1 : 0, left - 1))];
};
const submit = async (): Promise<void> => {
  await settle(() => {
    document
      .querySelector("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
  });
};
// What is missing takes longer to come than the answer to the choice, which asks
// for it after the news did. Gives what was on the screen meanwhile. The first
// ones may get lost.
const slowSetup = (lost = 0): (string | null)[] => {
  const titles: (string | null)[] = [];
  let reads = 0;
  answers.firstSetup = async () => {
    reads += 1;
    const read = reads;
    reading += 1;
    titles.push(title());
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    titles.push(title());
    reading -= 1;
    if (read <= lost) {
      throw new Error("Lost");
    }
    return missing;
  };
  return titles;
};
// The page hears of the team before the choice has its answer.
const answerAfterNews = (then: () => void = noop): void => {
  const { bringReadyTeam } = answers;
  answers.bringReadyTeam = async () => {
    const made = (await bringReadyTeam?.()) ?? null;
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    then();
    return made;
  };
};
const asked = (method: Method): unknown[] =>
  calls.filter(([m]) => m === method).map(([, p]) => p);
// In the language the page is in, which comes with the opening.
const teamTitle = (): string => L("ui.readyTeam.title", { person: "Ana" });
const jobTitle = (): string => L("ui.firstSetup.jobTitle", { person: "Ana" });
const aiTitle = (): string => L("ui.firstSetup.aiTitle", { name: "Zoe" });
const waitsFor = (name: string): ReadyTeam => ({
  id: `id-${name}`,
  preview: entering(name),
});

describe("the team that came with the installation", () => {
  beforeEach(() => {
    root = createRoot(document.querySelector("#root")!);
  });
  afterEach(async () => {
    await settle(() => {
      root.unmount();
    });
    setServed({});
  });

  it("is all on the screen before anything comes in, and then asks who talks to it", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    expect(title()).toBe(teamTitle());
    for (const part of [
      "Work as Zoe.",
      "#orders",
      "Sum up the orders.",
      L("ui.agentTransfer.inTest"),
    ]) {
      expect(text()).toContain(part);
    }
    expect(asked("bringReadyTeam")).toStrictEqual([]);
    // Nothing of the jobs shows between the news and the answer.
    const titles = slowSetup();
    answerAfterNews(() => {
      titles.push(title());
    });
    await submit();
    await submit();
    titles.push(...(await untilRead()));
    expect(asked("bringReadyTeam")).toStrictEqual([{ id: "id-Zoe" }]);
    expect(titles).not.toContain(jobTitle());
    expect(title()).toBe(aiTitle());
    // Whoever picks "the team" there still has to release them.
    expect(text()).toContain(L("ui.readyTeam.testing", { name: "Zoe" }));
    expect(where()).toBe("dm-zoe");
  });

  it("goes on when the answer got lost and the team had come in", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    answers.bringReadyTeam = () => {
      came();
      throw new Error("Lost");
    };
    const titles = slowSetup();
    await submit();
    titles.push(...(await untilRead()));
    expect(titles).not.toContain(jobTitle());
    expect(title()).toBe(aiTitle());
    expect(asked("bringReadyTeam")).toHaveLength(1);
  });

  it("reads again what is missing when that failed after the team came in", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    // What the news asked for, and then what the answer to the choice did.
    slowSetup(2);
    answerAfterNews();
    await submit();
    await untilRead();
    expect(title()).toBe(aiTitle());
    expect(where()).toBe("dm-zoe");
    expect(asked("firstSetup")).toHaveLength(3);
    expect(asked("bringReadyTeam")).toHaveLength(1);
  });

  it("shows the other file when this one was changed meanwhile, and sends that one", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    const { bringReadyTeam } = answers;
    answers.bringReadyTeam = () => {
      team = waitsFor("Nina");
      throw new Error("Changed");
    };
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Changed"
    );
    expect(text()).toContain("Work as Nina.");
    expect(text()).not.toContain("Work as Zoe.");
    if (bringReadyTeam !== undefined) {
      answers.bringReadyTeam = bringReadyTeam;
    }
    await submit();
    expect(asked("bringReadyTeam")).toStrictEqual([
      { id: "id-Zoe" },
      { id: "id-Nina" },
    ]);
  });

  it("asks before it turns the team down, and then offers the jobs", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    await click(L("ui.readyTeam.no"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      L("ui.readyTeam.noTitle")
    );
    await click(L("ui.dialogs.cancel"));
    expect(asked("refuseReadyTeam")).toStrictEqual([]);
    expect(button(L("ui.readyTeam.no"))).toBeDefined();
    await click(L("ui.readyTeam.no"));
    await click(L("ui.readyTeam.noConfirm"));
    await settle(noop);
    expect(asked("refuseReadyTeam")).toStrictEqual([{ id: "id-Zoe" }]);
    expect(title()).toBe(jobTitle());
    expect(asked("bringReadyTeam")).toStrictEqual([]);
  });

  it("is put off, says so in the app, and comes back", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    await click(L("ui.firstSetup.skip"));
    expect(title()).toBeNull();
    expect(
      [...document.querySelectorAll("aside")].map((a) => a.textContent)
    ).toStrictEqual([
      `${L("ui.readyTeam.notice")}${L("ui.newAgent.continue")}`,
    ]);
    await click(L("ui.newAgent.continue"));
    expect(title()).toBe(teamTitle());
  });

  it("goes to the jobs when another page turned it down, and to the agent when one brought it", async () => {
    await show({ later: false }, waitsFor("Zoe"));
    team = null;
    await settle(() => {
      emit({ type: "ready_team" });
    });
    expect(title()).toBe(jobTitle());
    await settle(came);
    expect(title()).toBe(aiTitle());
  });

  it("says why it can't come in, and goes on without it", async () => {
    await show({ later: false }, { id: "id-old", refused: "Too new" });
    expect(text()).toContain("Too new");
    expect(button(L("ui.readyTeam.no"))).toBeUndefined();
    await submit();
    await click(L("ui.readyTeam.noConfirm"));
    await settle(noop);
    expect(asked("refuseReadyTeam")).toStrictEqual([{ id: "id-old" }]);
    expect(title()).toBe(jobTitle());
  });

  it("opens again when the server didn't answer the first time", async () => {
    await show({ later: true }, waitsFor("Zoe"));
    answers.readyTeam = () => {
      throw new Error("Offline");
    };
    await click(L("ui.newAgent.continue"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Offline"
    );
    answers.readyTeam = () => team;
    expect(button(L("ui.account.tryAgain"))).toBeDefined();
    await submit();
    expect(text()).toContain("Work as Zoe.");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("is a notice of its own once there is an agent, and opens in a window", async () => {
    await show(null, waitsFor("Nina"));
    expect(title()).toBeNull();
    await click(L("ui.readyTeam.see"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Work as Nina."
    );
    await click(L("ui.agentTransfer.confirm", { n: 1 }));
    await settle(noop);
    expect(asked("bringReadyTeam")).toStrictEqual([{ id: "id-Nina" }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("aside")).toBeNull();
    expect(where()).toBe("dm-zoe");
  });

  it("takes a file in place of a job, whole and once", async () => {
    await show({ later: false }, null);
    expect(title()).toBe(jobTitle());
    answers.previewAgentFile = () => entering("Zoe");
    const input = document.querySelector('input[type="file"]')!;
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [{ size: 3, text: async () => await Promise.resolve("abc") }],
    });
    await settle(() => {
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(title()).toBe(L("ui.agentTransfer.importTitle"));
    expect(text()).toContain("Work as Zoe.");
    await click(L("ui.newAgent.back"));
    expect(title()).toBe(jobTitle());
    await settle(() => {
      const again = document.querySelector('input[type="file"]')!;
      Object.defineProperty(again, "files", {
        configurable: true,
        value: [{ size: 3, text: async () => await Promise.resolve("abc") }],
      });
      again.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    // The first answer gets lost: the same request goes again.
    answers.importAgentFile = () => {
      throw new Error("Lost");
    };
    await submit();
    answers.importAgentFile = () => {
      missing = { agentId: "zoe", later: false };
      emit({ agent: zoe, type: "agent" });
      return { agents: [{ id: "zoe", name: "Zoe" }], before: true, skills: 0 };
    };
    await submit();
    await settle(noop);
    const sent = asked("importAgentFile");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      first: true,
      plan: "plan of Zoe",
      text: "abc",
      whole: true,
    });
    expect(sent[1]).toStrictEqual(sent[0]);
    expect(title()).toBe(aiTitle());
    expect(store.getState().toasts.map((t) => t.text)).toContain(
      L("ui.readyTeam.before", { name: "Zoe" })
    );
  });
});
