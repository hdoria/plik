// "Try again" on the cards and windows that read their part from the server: the
// keyboard stays on it while no answer comes and goes on from there when one
// does, and a screen reader hears both. The notices, the invites and a team's
// board have their own tests: push-card-ui, postgres-teams-ui, team-board-ui. So
// have the parts with words of their own: own-try-again-ui.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessView } from "../src/shared/administration";
import type { AiAccount } from "../src/shared/ai-accounts";
import type { AiSettings } from "../src/shared/ai-providers";
import type {
  CompanySignIn,
  MyCompanyAccount,
} from "../src/shared/company-sign-in";
import type { ComputersView } from "../src/shared/computers";
import type {
  ConnectionsView,
  ConnectionTool,
  ConnectionView,
} from "../src/shared/connections";
import { ANY_DESTINATION } from "../src/shared/destinations";
import { L } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import type { MyEmail } from "../src/shared/sign-in-email";
import type { EffectiveAccess, TeamView } from "../src/shared/teams";
import type { Device } from "../src/shared/types";
import type { WebSearchSettings } from "../src/shared/web-search";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><button id="elsewhere"></button><div id="root"></div></body></html>'
);
keepFocus(window);
const kept = new Map<string, string>();
Object.assign(globalThis, {
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: {
    getItem: (key: string) => kept.get(key) ?? null,
    removeItem: (key: string) => kept.delete(key),
    setItem: (key: string, value: string) => kept.set(key, value),
  },
  Node: window.Node,
  window,
});
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });

// What reaches the page's port, and what comes back for each.
let answer: object = {};
interface Asked {
  id: number;
}
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id }: Asked): void => {
    const data = structuredClone({ id, ...answer });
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
const { AccessOriginsButton, TeamAdds } =
  await import("../src/renderer/src/components/AccessOrigins");
const { AgentComputersCard } =
  await import("../src/renderer/src/components/AgentComputers");
const { MyAiAccountsCard } =
  await import("../src/renderer/src/components/AiAccounts");
const { AiProvidersCard } =
  await import("../src/renderer/src/components/AiProviders");
const { CompanySignInCard, MyCompanyAccountRow } =
  await import("../src/renderer/src/components/CompanySignIn");
const { ConnectionDialog } =
  await import("../src/renderer/src/components/ConnectionDialog");
const { ConnectionsCard } =
  await import("../src/renderer/src/components/Connections");
const { InviteTeamsField, useInviteTeams } =
  await import("../src/renderer/src/components/InviteTeams");
const { Modal } = await import("../src/renderer/src/components/Modal");
const { MyEmailRow } = await import("../src/renderer/src/components/MyEmail");
const { MyDevices } = await import("../src/renderer/src/components/People");
const { TeamsCard } = await import("../src/renderer/src/components/Teams");
const { WebSearchCard } =
  await import("../src/renderer/src/components/WebSearchKey");
const { connect } = await import("../src/renderer/src/rpc");
const { setServed } = await import("../src/renderer/src/served");

const CONNECTION: ConnectionView = {
  access: [],
  auth: "none",
  checkedAt: 1,
  id: "crm",
  leftOut: 0,
  name: "CRM",
  origin: "https://crm.example",
  reads: 1,
  state: "ready",
  writes: 0,
};
const connections: ConnectionsView = {
  callback: "",
  connections: [CONNECTION],
  destinations: ANY_DESTINATION,
  refused: [],
  signedIn: [],
};
const tools: ConnectionTool[] = [
  { description: "Lists the clients", name: "list_clients", reads: true },
];
const webSearch: WebSearchSettings = { key: null };
const agentComputers: ComputersView = {
  agents: [],
  reaches: true,
  runners: [],
  server: "https://popos.example",
};
const ai: AiSettings = { accounts: [], connections: [], default: null };
const myAccounts: AiAccount[] = [
  {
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
  },
];
const provider: CompanySignIn = {
  callback: "https://popos.example/sign-in/company/callback",
  connected: {
    at: 1,
    clientId: "popos",
    hasSecret: true,
    issuer: "https://door.example",
    linked: 2,
  },
};
const linked: MyCompanyAccount = {
  linked: { account: "ana@company.example", at: 1 },
  offered: true,
};
const email: MyEmail = { confirmedAt: 1, email: "ana@example.com" };
const devices: Device[] = [
  { createdAt: 1, current: true, id: "notebook", label: "Notebook" },
  { createdAt: 1, id: "phone", label: "Old phone" },
];
const teams: TeamView[] = [
  {
    agents: [],
    channels: [],
    createdAt: 0,
    id: "sales",
    name: "Sales",
    people: [],
    right: "edit",
    updatedAt: 0,
  },
];
// The agents and channels have no name here, so they are only counted.
const access: EffectiveAccess = {
  agents: [
    { id: "quotes", origins: [{ from: "team", id: "sales", name: "Sales" }] },
  ],
  channels: [],
  personId: "ana",
};
const OWNER: AccessView = {
  id: "ana",
  permissions: ["manage_members"],
  role: "owner",
  roles: [],
};
const METHODS: Method[] = [
  "agentComputers",
  "aiSettings",
  "companySignIn",
  "connections",
  "connectionTools",
  "effectiveAccess",
  "myAiAccounts",
  "myCompanyAccount",
  "myDevices",
  "myEmail",
  "teams",
  "webSearch",
];

const InviteTeams = (): ReactNode => (
  <InviteTeamsField busy={false} seesAll={false} teams={useInviteTeams()} />
);
const nothing = (): void => undefined;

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
const page = (): string => document.querySelector("#root")?.textContent ?? "";
const press = async (el: Element | null): Promise<void> => {
  if (el === null) {
    throw new Error("nothing to press");
  }
  await act(async () => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const unfold = async (): Promise<void> => {
  const details = document.querySelector("details");
  Object.assign(details!, { open: true });
  await act(async () => {
    details?.dispatchEvent(new window.Event("toggle"));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const again = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(
    '[role="alert"] button'
  );
  if (button === null) {
    throw new Error("nothing asks again");
  }
  return button;
};
// What a screen reader is told of as it changes: it was there before.
const voice = (): Element | null =>
  document.querySelector('.sr-only[role="status"]');
const loaded = (names: string): string => L("ui.agentPage.loaded", { names });
// The words of the failure. A screen reader says them again when they are put
// there again, and not when they stay.
const failure = (): ChildNode | null =>
  document.querySelector('[role="alert"]')?.firstChild ?? null;

const REFUSED = { code: "not-allowed", error: "no" };
const LOST = { transport: 0 };

interface Part {
  name: string;
  part: ReactNode;
  // What has to be done before it asks for anything.
  opens?: () => Promise<void>;
  result: unknown;
  // Something of the answer, on the page.
  seen: string;
  // What is said to have come.
  title: string;
  // The button goes under the answer, in the same row.
  under?: true;
}
const PARTS: Part[] = [
  {
    name: "the connectors",
    part: <ConnectionsCard />,
    result: connections,
    seen: "CRM",
    title: L("ui.connections.title"),
  },
  {
    name: "a connector's tools",
    opens: unfold,
    part: (
      <ConnectionDialog
        connection={CONNECTION}
        onClose={nothing}
        onReconnect={nothing}
      />
    ),
    result: tools,
    seen: "list_clients",
    title: L("ui.connections.tools", { reads: 1, writes: 0 }),
  },
  {
    name: "the web search",
    part: <WebSearchCard />,
    result: webSearch,
    seen: L("ui.webSearchKey.empty"),
    title: L("ui.webSearchKey.title"),
  },
  {
    name: "the agents' computers",
    part: <AgentComputersCard />,
    result: agentComputers,
    seen: L("ui.computers.empty"),
    title: L("ui.computers.title"),
  },
  {
    name: "the AI accounts",
    part: <AiProvidersCard />,
    result: ai,
    seen: L("ui.aiProviders.empty"),
    title: L("ui.aiProviders.title"),
  },
  {
    name: "my subscriptions",
    part: <MyAiAccountsCard />,
    result: myAccounts,
    seen: "Ana's Claude",
    title: L("ui.aiAccounts.mineTitle"),
  },
  {
    name: "the company's provider",
    part: <CompanySignInCard />,
    result: provider,
    seen: "door.example",
    title: L("ui.companySignIn.title"),
  },
  {
    name: "my company account",
    part: <MyCompanyAccountRow />,
    result: linked,
    seen: "ana@company.example",
    title: L("ui.companySignIn.mineTitle"),
  },
  {
    name: "my email",
    part: <MyEmailRow personId="ana" />,
    result: email,
    seen: "ana@example.com",
    title: L("ui.myEmail.title"),
    under: true,
  },
  {
    name: "my devices",
    part: <MyDevices count={0} lead="Where you are" />,
    result: devices,
    seen: "Old phone",
    title: L("ui.leve.team.sharedDevices.yourDevices"),
  },
  {
    name: "the teams",
    part: <TeamsCard access={OWNER} people={[]} />,
    result: teams,
    seen: "Sales",
    title: L("ui.teams.title"),
  },
  {
    name: "the teams of an invite",
    part: <InviteTeams />,
    result: teams,
    seen: "Sales",
    title: L("ui.teams.title"),
  },
  {
    name: "what a person sees",
    opens: async () => {
      await press(document.querySelector(".teams__link"));
    },
    part: <AccessOriginsButton person={{ id: "ana", name: "Ana" }} />,
    result: access,
    seen: L("ui.teams.hiddenFromYou", { n: 1 }),
    title: L("ui.personAccess.whatNameSees", { name: "Ana" }),
  },
  {
    name: "what a person's teams give",
    part: <TeamAdds personId="ana" />,
    result: access,
    seen: L("ui.teams.hiddenFromYou", { n: 1 }),
    title: L("ui.teams.title"),
  },
];
const open = async ({ opens, part }: Part): Promise<void> => {
  await draw(part);
  await opens?.();
};

beforeEach(async () => {
  vi.useFakeTimers();
  kept.clear();
  answer = REFUSED;
  setServed({ postgres: { methods: METHODS } });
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

describe("asking again for a part of the page", () => {
  it.each(PARTS)(
    "keeps the keyboard on the button while no answer comes, and says so each time: $name",
    async (part) => {
      await open(part);
      const button = again();
      const alert = button.parentElement;
      button.focus();
      for (const _time of ["second", "third"]) {
        const [words, text] = [failure(), alert?.textContent];
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await press(button);
        expect(document.activeElement).toBe(button);
        expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
        expect(alert?.isConnected).toBeTruthy();
        expect(alert?.textContent).toBe(text);
        expect(words?.isConnected).toBeFalsy();
        expect(voice()?.textContent).toBe("");
      }
    }
  );

  it.each(PARTS)(
    "says what came, and leaves the keyboard there: $name",
    async (part) => {
      await open(part);
      const region = voice();
      expect(region?.textContent).toBe("");
      again().focus();
      answer = { result: part.result };
      await press(again());
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(page()).toContain(part.seen);
      expect(voice()).toBe(region);
      expect(region?.textContent).toBe(loaded(part.title));
      expect(document.activeElement).toBe(region);
      // The keyboard goes on into what came.
      const all = [...document.querySelectorAll("#root *")];
      const shown = all.findLastIndex((el) =>
        el.textContent.includes(part.seen)
      );
      expect(shown < all.indexOf(region!)).toBe(part.under === true);
    }
  );

  it.each(PARTS)(
    "leaves the keyboard where it went meanwhile: $name",
    async (part) => {
      await open(part);
      again().focus();
      const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
      elsewhere?.focus();
      answer = { result: part.result };
      await press(again());
      expect(voice()?.textContent).toBe(loaded(part.title));
      expect(document.activeElement).toBe(elsewhere);
    }
  );

  it.each(PARTS)(
    "says nothing of a part that just came: $name",
    async (part) => {
      answer = { result: part.result };
      await open(part);
      expect(page()).toContain(part.seen);
      expect(voice()?.textContent).toBe("");
      // Nothing to stop at with the keyboard, or to give the focus to.
      expect(voice()?.getAttribute("tabindex")).toBeNull();
    }
  );

  it.each(
    PARTS.filter(({ name }) =>
      ["the connectors", "my email", "the web search"].includes(name)
    )
  )(
    "says once, for each time it was asked, what the network keeps losing: $name",
    async (part) => {
      answer = LOST;
      await open(part);
      await seconds(1);
      const first = failure();
      expect(first).not.toBeNull();
      // It asks again by itself, and nobody waits for these.
      await seconds(3 + 9);
      expect(failure()).toBe(first);

      await press(again());
      // The next is on its way.
      expect(failure()).toBe(first);
      await seconds(1);
      const second = failure();
      expect(second).not.toBe(first);
      await seconds(3 + 9);
      expect(failure()).toBe(second);
    }
  );
});

// Tab as the browser sends it, and whether the page took it from the browser.
const tab = (shiftKey = false): boolean => {
  const event = new window.Event("keydown", { cancelable: true });
  Object.assign(event, { key: "Tab", shiftKey });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const cameTo = async (name: string): Promise<void> => {
  const part = PARTS.find((p) => p.name === name)!;
  await open(part);
  again().focus();
  answer = { result: part.result };
  await press(again());
  expect(document.activeElement).toBe(voice());
};

describe("Tab in a window", () => {
  it("goes round when nothing after it takes it, and back by itself", async () => {
    await cameTo("what a person sees");
    const close = document.querySelector('[role="dialog"] button');
    expect(tab(true)).toBeFalsy();
    expect(document.activeElement).toBe(voice());
    expect(tab()).toBeTruthy();
    expect(document.activeElement).toBe(close);
  });

  it("goes on by itself to what is next, or before", async () => {
    await cameTo("a connector's tools");
    expect(tab()).toBeFalsy();
    expect(tab(true)).toBeFalsy();
    expect(document.activeElement).toBe(voice());
  });

  it("is the browser's on a fold's words, both ways", async () => {
    await draw(
      <Modal onClose={vi.fn<() => void>()} title="Folds">
        <details>
          <summary>More</summary>
        </details>
      </Modal>
    );
    const fold = document.querySelector("summary");
    fold?.focus();
    expect(document.activeElement).toBe(fold);
    expect(tab()).toBeFalsy();
    expect(tab(true)).toBeFalsy();
  });
});
