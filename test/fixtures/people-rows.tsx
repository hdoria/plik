// People and roles, whole, over a server that answers from lists: for a browser to lay it out and use it by mouse,
// keyboard and touch (test/people-row-actions-ui.test.ts). Made-up people. `?marks`: the rows that say the most too.
// `?history`: the team's history too, with five pages of activity and forty people who left
// (test/team-history-scroll-browser.test.ts).
import { createRoot } from "react-dom/client";

import { Dialogs } from "../../src/renderer/src/components/Dialogs";
import { PeopleRolesPage } from "../../src/renderer/src/components/PeopleRoles";
import { getState, start, useStore } from "../../src/renderer/src/store";
import {
  ACTIVITY_PAGE_SIZE,
  PERMISSIONS,
} from "../../src/shared/administration";
import type { PersonAdmin } from "../../src/shared/administration";
import type {
  CoreEvent,
  Method,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import type { Person } from "../../src/shared/types";

import "@fontsource-variable/inter/opsz.css";
import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/skins.css";
import "../../src/renderer/src/desktop.css";

const HOUR = 3_600_000;
const LONG = "Maria Antonieta Fictícia de Albuquerque Cavalcanti e Vasconcelos";
const UNBROKEN = "Joaquimantoniofictíciodealbuquerquecavalcantievasconcelos";

const person = (
  id: string,
  name: string,
  role: Person["role"]
): PersonAdmin & Person => ({
  about: "",
  id,
  name,
  permissions:
    role === "member" ? ["post", "talk_to_agents"] : [...PERMISSIONS],
  role,
  roles: id === "ana" ? ["finance"] : [],
});
let people = [
  person("sam", "Sam Fictício", "owner"),
  person("ana", "Ana Fictícia", "member"),
  person("maria", LONG, "member"),
];
let suspended = [
  person("davi", "Davi Fictício", "member"),
  person("joaquim", UNBROKEN, "member"),
];
const profile = ({ about, id, name, role }: Person): Person => ({
  about,
  id,
  name,
  role,
});

const query = new URLSearchParams(location.search);
const language = query.get("lang") ?? "pt";
const { port1, port2 } = new MessageChannel();
const named = (params: unknown, key: string): string =>
  String(Object.entries(params ?? {}).find(([k]) => k === key)?.[1]);
const tell = (event: CoreEvent): void => {
  port2.postMessage({ event });
};
const peopleNow = (): CoreEvent => ({
  former: suspended.map(({ id, name }) => ({ id, name })),
  people: people.map(profile),
  type: "people",
});
const tellPeople = (): void => {
  tell(peopleNow());
};
const invite = {
  about: "",
  createdAt: Date.now(),
  createdBy: "sam",
  expired: false,
  expiresAt: Date.now() + 100 * HOUR,
  role: "member",
} as const;

// Each mark an invite can have, and none, with names and addresses of every length.
const marked: Result<"openInvites"> = [
  {
    ...invite,
    about: "Cuida do financeiro",
    email: "lia@pomar.example.test",
    id: "lia",
    mail: "failed",
    name: "Lia Fictícia",
  },
  {
    ...invite,
    about: "Cuida do atendimento de todas as lojas da região",
    email: `${UNBROKEN.toLowerCase()}@pomar.example.test`,
    id: "long",
    mail: "failed",
    name: LONG,
    role: "admin",
  },
  { ...invite, id: "another", name: UNBROKEN, needsAnother: true },
  { ...invite, expired: true, id: "expired", name: LONG, role: "admin" },
  { ...invite, id: "sent", mail: "sent", name: LONG },
];

// Someone else's, which answers only them: whose it is goes where mine has a choice.
const theirs = {
  agents: 1,
  answers: "owner",
  id: "theirs",
  mine: false,
  name: "AssinaturaFicticiaDaEquipeDeAtendimentoCompartilhada",
  owner: UNBROKEN,
  plan: "plus",
  provider: "openai",
  signedInAt: 1,
  signingIn: false,
  state: "ready",
} as const;

// What was asked of the server that changes something, in order.
const asked: string[] = [];
const changes: Partial<Record<Method, (id: string) => unknown>> = {
  reactivatePerson: (id) => {
    people = [...people, ...suspended.filter((p) => p.id === id)];
    suspended = suspended.filter((p) => p.id !== id);
    tellPeople();
    const link = "https://pomar.example.test/?code=example";
    return {
      browser: link,
      code: "example",
      expiresAt: Date.now() + HOUR,
      link,
    } satisfies Result<"reactivatePerson">;
  },
  removeDevice: () => null,
  removePerson: (id) => {
    people = people.filter((p) => p.id !== id);
    tellPeople();
  },
  renewInvite: () => null,
  revokeInvite: () => null,
  suspendPerson: (id) => {
    suspended = [...suspended, ...people.filter((p) => p.id === id)];
    people = people.filter((p) => p.id !== id);
    tellPeople();
  },
  // Named so that the page offers them; no test gets as far as asking.
  closeSharedInvite: () => null,
  createSharedInvite: () => null,
  invitePerson: () => null,
  setPersonAccess: () => null,
};
const answers = {
  aiSettings: () => ({
    accounts: [
      {
        agents: 1,
        answers: "everyone",
        id: "plan",
        mine: true,
        name: "Claude da equipe",
        owner: "Sam Fictício",
        plan: "max",
        provider: "anthropic",
        signedInAt: 1,
        signingIn: false,
        state: "ready",
      },
      ...(query.has("marks") ? [theirs] : []),
    ],
    connections: [
      {
        agents: 0,
        checkedAt: 1,
        last4: "0000",
        provider: "openai",
        source: "settings",
        state: "ready",
      },
    ],
    default: { account: "plan", model: "sonnet", provider: "anthropic" },
  }),
  myDevices: () => [
    { createdAt: 1, current: true, id: "laptop", label: "Notebook" },
    { createdAt: 1, id: "phone", label: "iPhone" },
  ],
  openInvites: () => [
    { ...invite, id: "carla", name: "Carla Fictícia" },
    { ...invite, email: "elisa@pomar.example.test", id: "elisa" },
    ...(query.has("marks") ? marked : []),
  ],
  peopleAndRoles: () => ({
    access: {
      id: "sam",
      permissions: [...PERMISSIONS],
      role: "owner",
      roles: [],
    },
    members: ["post"],
    people,
    roles: [
      {
        createdAt: 0,
        holders: ["ana"],
        id: "finance",
        name: "Financeiro",
        permissions: [],
        updatedAt: 0,
      },
    ],
    suspended,
  }),
  sharedInvite: () => ({
    available: true,
    link: {
      createdAt: Date.now(),
      createdBy: "sam",
      expiresAt: Date.now() + 100 * HOUR,
      id: "many",
      joined: 2,
      picked: false,
      status: "open",
      teams: [],
    },
  }),
  teams: () => [
    {
      agents: [],
      channels: [],
      createdAt: 0,
      id: "sales",
      name: "Vendas",
      people: [{ id: "ana", manager: true }],
      right: "edit",
      updatedAt: 0,
    },
  ],
} satisfies { [M in Method]?: () => Result<M> };
// Rows with written buttons, which take more room than icons.
const written = {
  agentComputers: () => ({
    agents: [],
    reaches: true,
    runners: [
      {
        connected: true,
        id: "runner",
        name: LONG,
        ready: 2,
        refused: 0,
        silent: 0,
      },
    ],
    server: "https://pomar.example.test",
  }),
  webSearch: () => ({ key: { checkedAt: 1, last4: "0000", state: "ready" } }),
} satisfies { [M in Method]?: () => Result<M> };
const log = Array.from({ length: 5 * ACTIVITY_PAGE_SIZE }, (_, i) => ({
  at: Date.UTC(2026, 0, 1) - i * HOUR,
  id: `entry-${i}`,
  kind: "invite.revoked",
  personId: "sam",
}));
const teamHistory = {
  activity: (params: unknown) => {
    const from = log.findIndex((e) => e.id === named(params, "beforeId")) + 1;
    return log.slice(from, from + ACTIVITY_PAGE_SIZE);
  },
  removedPeople: () =>
    Array.from({ length: 40 }, (_, i) => ({
      about: "",
      id: `left-${i}`,
      name: `Noa Fictícia ${i + 1}`,
      removedAt: Date.UTC(2026, 0, 1) - i * HOUR,
      role: "member" as const,
    })),
} satisfies { [M in Method]?: (params: unknown) => Result<M> };
const served = {
  ...answers,
  ...(query.has("marks") ? written : {}),
  ...(query.has("history") ? teamHistory : {}),
};
const reads = new Map<string, (params: unknown) => unknown>(
  Object.entries(served)
);
// How many of the next answers about who is here the network loses.
let losing = 0;

const snapshot = (): Snapshot => ({
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: people.map(profile),
  platform: "linux",
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of what this server answers
  postgres: { methods: Object.keys({ ...served, ...changes }) as Method[] },
  routines: [],
  settings: { ...getState().settings, language },
  skills: [],
  you: "sam",
});
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  const { id, method, params } = data;
  if (method === "snapshot") {
    port2.postMessage({ id, result: snapshot() });
    return;
  }
  const change = changes[method];
  if (change) {
    const of = named(params, "id");
    asked.push(`${method} ${of}`);
    port2.postMessage({ id, result: change(of) });
    return;
  }
  if (method === "peopleAndRoles" && losing > 0) {
    losing -= 1;
    port2.postMessage({ id, transport: 502 });
    return;
  }
  port2.postMessage({ id, result: reads.get(method)?.(params) });
});
port2.start();

// The page's end of the port. An event dispatched right on it is heard at once; one sent through the port may be heard only
// after the page was drawn.
let pagesPort: MessagePort | undefined;
window.addEventListener("message", ({ data, ports }: MessageEvent<unknown>) => {
  if (data === "core:port") {
    [pagesPort] = ports;
  }
});

const rows = {
  asked,
  // As any change of someone, it has the page ask again who is here.
  changeTeam: (lost: number): void => {
    losing = lost;
    tellPeople();
  },
  changeTeamAtOnce: (): void => {
    pagesPort?.dispatchEvent(
      new MessageEvent("message", { data: { event: peopleNow() } })
    );
  },
  // One more entry on top of the activity, for the next time it is read.
  happens: (at: number): void => {
    log.unshift({ at, id: "new", kind: "invite.revoked", personId: "sam" });
  },
};
export type Rows = typeof rows;
Object.assign(window, {
  rows,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: () => null,
    viewing: () => null,
  },
  // oxlint-disable-next-line sort-keys -- a server's page, which has no computer of its own
  __TUCANO_WEB__: true,
});

const Screen = () => {
  const ready = useStore((s) => s.ready);
  return (
    ready && (
      <div className="app">
        <main className="main">
          <PeopleRolesPage />
        </main>
        <Dialogs />
      </div>
    )
  );
};

await start();
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(<Screen />);
}
