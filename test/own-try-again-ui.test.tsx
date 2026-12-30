// "Try again" where the page says the failure in its own words, and in the parts
// that leave the page when there is nothing for them: the keyboard goes on from
// the same place, and a screen reader hears each failure someone asked about and
// what came of it. The other cards and windows are in try-again-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { AccessView } from "../src/shared/administration";
import type { AiAccount } from "../src/shared/ai-accounts";
import type { MyCompanyAccount } from "../src/shared/company-sign-in";
import { L, locale } from "../src/shared/lang";
import type { PeopleAndRoles } from "../src/shared/people-view";
import type { Method, Result } from "../src/shared/rpc";
import type { TeamLosses, TeamView } from "../src/shared/teams";
import type { Device, Person, Report } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><button id="elsewhere"></button><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  Node: window.Node,
  window,
});
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
// What the store has, for the pages to read again.
let now: Partial<State> = {};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  const { call } = await import("../src/renderer/src/rpc");
  return {
    ...real,
    loadRuns: async (from) => {
      await call("routineRuns", { from });
    },
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ...now }),
  };
});

// What reaches the page's port, and what comes back for each: a copy, as from a
// server.
let answers: { [M in Method]?: Result<M> } = {};
let refused: Method | undefined;
// Held back until the test lets them go: the number of each one asked.
const held = new Map<Method, number | undefined>();
interface Asked {
  id: number;
  method: Method;
}
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, method }: Asked): void => {
    if (held.has(method)) {
      held.set(method, id);
      return;
    }
    const data =
      method === refused
        ? { code: "not-allowed", error: "no", id }
        : structuredClone({ id, result: answers[method] });
    queueMicrotask(() => {
      port.onmessage({ data });
    });
  },
};
const arrive = (): void => {
  const event = new window.Event("message");
  Object.assign(event, { data: "core:port", ports: [port], source: window });
  window.dispatchEvent(event);
};
Object.assign(window, { tucano: { connect: arrive } });

const { createRoot } = await import("react-dom/client");
const { MyAiAccountsCard } =
  await import("../src/renderer/src/components/AiAccounts");
const { MyCompanyAccountRow } =
  await import("../src/renderer/src/components/CompanySignIn");
const { SharedDevicesSheet } =
  await import("../src/renderer/src/components/leve/team/SharedDevices");
const { OlderRuns } = await import("../src/renderer/src/components/OlderRuns");
const { PeopleRolesPage } =
  await import("../src/renderer/src/components/PeopleRoles");
const { ReportPage } = await import("../src/renderer/src/components/Report");
const { TeamHistory } =
  await import("../src/renderer/src/components/TeamHistory");
const { TeamsCard } = await import("../src/renderer/src/components/Teams");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");
const { useMyDevices } = await import("../src/renderer/src/use-my-devices");

const OWNER: AccessView = {
  id: "ana",
  permissions: ["manage_members"],
  role: "owner",
  roles: [],
};
const MEMBER: AccessView = { ...OWNER, permissions: [], role: "member" };
const people: PeopleAndRoles = {
  access: OWNER,
  members: [],
  people: [{ id: "ana", name: "Ana", role: "owner" }],
  roles: [],
};
const report: Report = {
  agents: [],
  since: Date.UTC(2027, 1, 1),
  skills: [],
  tools: [],
  until: Date.UTC(2027, 1, 8),
  work: [],
};
const sales: TeamView = {
  agents: [],
  channels: [],
  createdAt: 0,
  id: "sales",
  name: "Sales",
  people: [],
  right: "edit",
  updatedAt: 0,
};
const losses: TeamLosses = { agents: [], channels: [], people: [] };
const devices: Device[] = [
  { createdAt: 1, current: true, id: "notebook", label: "Notebook" },
  { createdAt: 1, id: "phone", label: "Old phone" },
];
const subscription: AiAccount = {
  agents: 0,
  answers: "owner",
  id: "account",
  mine: true,
  name: "Ana's Claude",
  owner: "ana",
  provider: "anthropic",
  signedInAt: 1,
  signingIn: false,
  state: "ready",
};
const linked: MyCompanyAccount = {
  linked: { account: "ana@company.example", at: 1 },
  offered: true,
};

let root: Root;
const seconds = async (n: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(n * 1000);
  });
};
const draw = async (part: ReactNode): Promise<void> => {
  await act(async () => {
    root.render(part);
    await vi.advanceTimersByTimeAsync(0);
  });
};
const press = async (el: Element | null | undefined): Promise<void> => {
  if (el === null || el === undefined) {
    throw new Error("nothing to press");
  }
  await act(async () => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const letGo = async (method: Method): Promise<void> => {
  const id = held.get(method);
  held.delete(method);
  await act(async () => {
    port.onmessage({
      data: structuredClone({ id, result: answers[method] }),
    });
    await vi.advanceTimersByTimeAsync(0);
  });
};
// The window on top, or the page when none is open.
const top = (): Element => {
  const place =
    [...document.querySelectorAll('[role="dialog"]')].at(-1) ??
    document.querySelector("#root");
  if (place === null) {
    throw new Error("nowhere to look");
  }
  return place;
};
const labeled = (label: string): Element | undefined =>
  [...top().querySelectorAll("button")].find((b) =>
    b.textContent.startsWith(label)
  );
const alert = (): Element | null => top().querySelector('[role="alert"]');
const again = (): HTMLButtonElement => {
  const button = alert()?.querySelector("button") ?? null;
  if (button === null) {
    throw new Error("nothing asks again");
  }
  return button;
};
// What a screen reader is told of as it changes: it was there before.
const voice = (): Element | null =>
  top().querySelector('.sr-only[role="status"]');
const loaded = (names: string): string => L("ui.agentPage.loaded", { names });
const nothingIn = (name: string): string =>
  `${name}. ${L("ui.people.nothingHereYet")}`;

const nothing = (): void => undefined;
const MyDevicesInLeve = (): ReactNode => (
  <SharedDevicesSheet {...useMyDevices(null)} onClose={nothing} />
);
// Another element each time, or React would not draw it again.
const teams = (): ReactNode => <TeamsCard access={OWNER} people={[]} />;
const mine = (): ReactNode => <TeamsCard access={MEMBER} people={[]} />;
const openTeam = async (): Promise<void> => {
  await press(labeled(L("ui.teams.manage")));
};

interface Part {
  // The read that fails, and what it brings when it comes.
  asks: Method;
  // The button leaves as soon as it is pressed, until the answer.
  leaves?: true;
  name: string;
  // What has to be done before it fails, and what makes it fail then.
  opens?: () => Promise<void>;
  part: () => ReactNode;
  // What is said once it comes.
  said: string;
  // Something of the answer, on the page.
  seen: string;
  serves: Method[];
  // What the failure says there.
  words: string;
}
const OWN: Part[] = [
  {
    asks: "peopleAndRoles",
    name: "People and roles",
    part: () => <PeopleRolesPage />,
    said: loaded(L("ui.peopleRoles.title")),
    seen: L("ui.peopleRoles.yourAccess"),
    serves: ["peopleAndRoles"],
    words: L("ui.peopleRoles.couldntLoad"),
  },
  {
    asks: "activity",
    leaves: true,
    name: "who left, and the activity",
    part: () => <TeamHistory confirmed owner people={[]} suspended={[]} />,
    said: loaded(
      new Intl.ListFormat(locale(), { type: "conjunction" }).format([
        L("ui.leve.team.people.whoLeft"),
        L("ui.people.activity"),
      ])
    ),
    seen: "Noa",
    serves: ["activity", "removedPeople"],
    words: L("ui.peopleRoles.couldntLoad"),
  },
  {
    asks: "report",
    leaves: true,
    name: "the week's report",
    part: () => <ReportPage />,
    said: loaded(L("ui.report.report")),
    seen: L("ui.report.noAttempts"),
    serves: ["report"],
    words: L("ui.report.loadFailed"),
  },
  {
    asks: "teams",
    name: "a team's window, with the list behind",
    opens: async () => {
      refused = undefined;
      await draw(teams());
      await openTeam();
      refused = "teams";
      now = { ...now, people: [ANA] };
    },
    part: teams,
    said: loaded("Sales"),
    seen: L("ui.teams.noPeople"),
    serves: ["teams", "saveTeam", "deleteTeam"],
    words: L("ui.teams.stale"),
  },
  {
    asks: "teamLosses",
    leaves: true,
    name: "the window that deletes a team",
    opens: async () => {
      await draw(teams());
      await openTeam();
      await press(labeled(L("ui.teams.deleteTeam")));
    },
    part: teams,
    said: loaded(L("ui.teams.whatIsLost")),
    seen: L("ui.teams.deleteImpact", { n: 0 }),
    serves: ["teams", "saveTeam", "deleteTeam", "teamLosses"],
    words: L("ui.teams.lossUnknown"),
  },
  {
    asks: "routineRuns",
    name: "the older runs of routines",
    part: () => <OlderRuns from={0} />,
    said: loaded(L("ui.executions.executions")),
    // The page draws them, beside this.
    seen: "",
    serves: ["routineRuns"],
    words: L("ui.routines.couldntLoadTheEarlierRuns"),
  },
  {
    asks: "myDevices",
    name: "my devices, in the Leve",
    part: () => <MyDevicesInLeve />,
    said: loaded(L("ui.leve.team.sharedDevices.yourDevices")),
    seen: "Old phone",
    serves: ["myDevices"],
    words: L("ui.peopleRoles.couldntLoad"),
  },
];

interface Leaving extends Part {
  // What comes when there is something for it.
  some: { [M in Method]?: Result<M> };
  title: string;
}
const LEAVING: Leaving[] = [
  {
    asks: "myAiAccounts",
    name: "my subscriptions, with none",
    part: () => <MyAiAccountsCard />,
    said: nothingIn(L("ui.aiAccounts.mineTitle")),
    seen: "",
    serves: ["myAiAccounts"],
    some: { myAiAccounts: [subscription] },
    title: L("ui.aiAccounts.mineTitle"),
    words: L("ui.peopleRoles.couldntLoad"),
  },
  {
    asks: "myCompanyAccount",
    name: "my company account, with no such way in",
    part: () => <MyCompanyAccountRow />,
    said: nothingIn(L("ui.companySignIn.mineTitle")),
    seen: "",
    serves: ["myCompanyAccount"],
    some: { myCompanyAccount: linked },
    title: L("ui.companySignIn.mineTitle"),
    words: L("ui.peopleRoles.couldntLoad"),
  },
  {
    asks: "teams",
    name: "a member's teams, with none",
    opens: async () => {
      answers = { ...answers, teams: [] };
      await Promise.resolve();
    },
    part: mine,
    said: nothingIn(L("ui.teams.title")),
    seen: "",
    serves: ["teams"],
    some: { teams: [sales] },
    title: L("ui.teams.title"),
    words: L("ui.peopleRoles.couldntLoad"),
  },
];
const PARTS = [...OWN, ...LEAVING];

const fails = async ({ asks, opens, part, serves }: Part): Promise<void> => {
  setServed({ postgres: { methods: serves, timeZone: "UTC" } });
  refused = asks;
  await opens?.();
  await draw(part());
};
const comes = async (): Promise<void> => {
  refused = undefined;
  await press(again());
};

beforeEach(async () => {
  vi.useFakeTimers();
  now = { people: [ANA], ready: true, you: ANA.id };
  answers = {
    activity: [],
    myAiAccounts: [],
    myCompanyAccount: { offered: false },
    myDevices: devices,
    peopleAndRoles: people,
    removedPeople: [
      { about: "", id: "noa", name: "Noa", removedAt: 1, role: "member" },
    ],
    report,
    routineRuns: { messages: [], replies: [], since: 0 },
    teamLosses: losses,
    teams: [sales],
  };
  refused = undefined;
  held.clear();
  await connect(vi.fn<() => void>());
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
  vi.useRealTimers();
});

describe("asking again in a part with words of its own", () => {
  it.each(PARTS)(
    "says each failure, and keeps the place: $name",
    async (part) => {
      await fails(part);
      const region = voice();
      expect(region?.textContent).toBe("");
      again().focus();
      for (const _time of ["second", "third"]) {
        const button = again();
        const heard = alert()?.firstChild;
        expect(alert()?.textContent).toBe(
          `${part.words} ${L("ui.peopleRoles.tryAgain")}`
        );
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await press(button);
        expect(heard?.isConnected).toBeFalsy();
        expect(alert()?.textContent).toContain(part.words);
        expect(top().querySelectorAll('[role="alert"]')).toHaveLength(1);
        // Just before the button that came back, or still on it.
        expect(document.activeElement).toBe(
          part.leaves === true ? region : button
        );
        expect(voice()).toBe(region);
        expect(region?.textContent).toBe("");
      }
    }
  );

  it.each(PARTS)(
    "says what came, and leaves the keyboard there: $name",
    async (part) => {
      await fails(part);
      const region = voice();
      again().focus();
      await comes();
      expect(alert()).toBeNull();
      expect(top().textContent).toContain(part.seen);
      expect(voice()).toBe(region);
      expect(region?.textContent).toBe(part.said);
      expect(document.activeElement).toBe(region);
    }
  );

  it.each(PARTS)(
    "leaves the keyboard where it went meanwhile: $name",
    async (part) => {
      await fails(part);
      again().focus();
      const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
      elsewhere?.focus();
      await comes();
      expect(voice()?.textContent).toBe(part.said);
      expect(document.activeElement).toBe(elsewhere);
    }
  );
});

describe("the wait for an answer, where the button leaves at once", () => {
  it.each(OWN.filter(({ leaves }) => leaves === true))(
    "has the keyboard, and says nothing came: $name",
    async (part) => {
      await fails(part);
      const region = voice();
      again().focus();
      held.set(part.asks, undefined);
      await comes();
      expect(alert()).toBeNull();
      expect(document.activeElement).toBe(region);
      expect(region?.textContent).toBe("");
      await letGo(part.asks);
      expect(region?.textContent).toBe(part.said);
      expect(document.activeElement).toBe(region);
    }
  );

  it("is over only once both cards of the history came", async () => {
    const part = OWN.find(({ asks }) => asks === "activity");
    await fails(part!);
    const region = voice();
    held.set("activity", undefined);
    held.set("removedPeople", undefined);
    await comes();
    await letGo("activity");
    expect(region?.textContent).toBe("");
    await letGo("removedPeople");
    expect(region?.textContent).toBe(part?.said);
  });
});

// A team's window, and the list that fails once it is open.
const stale = async (part: ReactNode): Promise<void> => {
  setServed({ postgres: { methods: ["teams"], timeZone: "UTC" } });
  await draw(part);
  await press(document.querySelector("[data-team] button"));
  refused = "teams";
  now = { ...now, people: [ANA] };
};

describe("a team's window", () => {
  it("says nothing came when the server goes away meanwhile", async () => {
    await stale(teams());
    await draw(teams());
    const region = voice();
    again().focus();
    now = { ...now, coreDown: true };
    await draw(teams());
    expect(alert()).toBeNull();
    expect(top().textContent).toContain(L("ui.teams.offline"));
    expect(document.activeElement).toBe(region);
    expect(region?.textContent).toBe("");
    now = { ...now, coreDown: false };
    await draw(teams());
    expect(alert()?.textContent).toContain(L("ui.teams.stale"));
    await comes();
    expect(region?.textContent).toBe(loaded("Sales"));
  });

  it("says once what came, and not again under another name", async () => {
    await stale(teams());
    await draw(teams());
    await comes();
    const region = voice();
    expect(region?.textContent).toBe(loaded("Sales"));
    answers = { ...answers, teams: [{ ...sales, name: "Retail" }] };
    now = { ...now, people: [ANA] };
    await draw(teams());
    expect(top().getAttribute("aria-label")).toBe("Retail");
    expect(region?.textContent).toBe(loaded("Sales"));
  });

  it("leaves the keyboard where it says that a member has no team left", async () => {
    await stale(mine());
    await draw(mine());
    again().focus();
    answers = { ...answers, teams: [] };
    await comes();
    expect(top().textContent).toBe(nothingIn(L("ui.teams.title")));
    expect(document.activeElement).toBe(voice());
  });
});

describe("a part that leaves the page when there is nothing for it", () => {
  it.each(LEAVING)("goes, but for what is said: $name", async (part) => {
    await fails(part);
    expect(top().textContent).toContain(part.title);
    await comes();
    expect(top().children).toHaveLength(1);
    expect(top().textContent).toBe(part.said);
  });

  it.each(LEAVING)(
    "says what came, when something does: $name",
    async (part) => {
      await fails(part);
      const region = voice();
      again().focus();
      answers = { ...answers, ...part.some };
      await comes();
      expect(region?.textContent).toBe(loaded(part.title));
      expect(document.activeElement).toBe(region);
      expect(top().children.length).toBeGreaterThan(1);
    }
  );

  it.each(LEAVING)(
    "is not there for who never saw it fail: $name",
    async (part) => {
      setServed({ postgres: { methods: part.serves, timeZone: "UTC" } });
      await part.opens?.();
      await draw(part.part());
      expect(top().childNodes).toHaveLength(0);
      await seconds(60);
      expect(top().childNodes).toHaveLength(0);
    }
  );
});
