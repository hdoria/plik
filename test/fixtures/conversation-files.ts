// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, in a channel where
// people and an agent sent files: for a browser to lay out the ones a person chooses for an agent
// (test/conversation-files-browser.test.ts), and to reload with files in the message field
// (test/lost-attachments-browser.test.ts). Nothing was said in the others, one of them a channel without agents
// (test/empty-channel-browser.test.ts). `?lang=` says in which language, and `?sqlite` is an installation without
// PostgreSQL. With `?choices`, Lia may search the web and has a direct conversation, "lia-dm", where the person's
// Documents can be shared. For a browser that is closed with something written (test/kept-drafts-browser.test.ts):
// `?now=` is the server's clock, `?you=` who is signed in, `?without=` a conversation they don't read, `?silent` a server
// that answers no message, `?said=` one of theirs that is there, and `?received=` the id of a send that it has. Made-up
// people, agents and files.
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type { Method, Request, Snapshot } from "../../src/shared/rpc";
import type { Agent, Artifact, Message } from "../../src/shared/types";

const query = new URLSearchParams(location.search);
const choices = query.has("choices");
const agentOf = (id: string, name: string, more = {}): Agent =>
  toAgent(
    {
      createdAt: 1,
      handle: id,
      id,
      instructions: "",
      name,
      updatedAt: 1,
      wiki: "none",
      ...more,
    },
    false
  );
const AT = Date.UTC(2026, 0, 5, 12, 40);
let sent = 0;
const message = (
  author: Message["author"],
  text: string,
  files: [name: string, kind: Artifact["kind"]][]
): Message => {
  sent += 1;
  const id = `m${sent}`;
  const at = AT + sent * 420_000;
  return {
    at,
    attachments: files.map(([name, kind]) => ({
      agentId: "",
      conversationId: "planning",
      createdAt: at,
      id: `${id}-${name}`,
      kind,
      messageId: id,
      name,
      size: 48_200,
      source: "",
      title: name,
    })),
    author,
    conversationId: "planning",
    id,
    text,
  };
};
const messages = [
  message(
    { id: "bia", kind: "person" },
    "A proposta que o cliente mandou hoje",
    [
      ["proposta-comercial.docx", "file"],
      ["planta-da-loja.pdf", "pdf"],
    ]
  ),
  message({ id: "rex", kind: "agent" }, "Juntei as vendas neste arquivo", [
    ["vendas-de-dezembro.csv", "csv"],
  ]),
  message({ id: "ana", kind: "person" }, "E o contrato, para comparar", [
    [
      "contrato-de-prestacao-de-servicos-de-atendimento-e-suporte-assinado-pelas-duas-partes-versao-final-revisada.pdf",
      "pdf",
    ],
  ]),
];
const METHODS: Method[] = [
  "agentsWithComputer",
  "messageSent",
  "sendMessage",
  "snapshot",
  ...(choices ? (["docs"] as const) : []),
];
const now = Number(query.get("now") ?? Date.now());
const you = query.get("you") ?? "ana";
const said = query.get("said");
if (said !== null) {
  messages.push({
    ...message({ id: you, kind: "person" }, said, []),
    at: now,
  });
}
const snapshot = (): Snapshot => ({
  agents: [
    agentOf("lia", "Lia", choices ? { web: true, webSearch: true } : {}),
    agentOf("rex", "Rex"),
    agentOf("care", "Assistente de Atendimento ao Cliente"),
  ],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [
    {
      createdAt: 1,
      id: "planning",
      kind: "channel",
      members: ["lia", "rex"],
      name: "planejamento",
      unread: 0,
    },
    {
      createdAt: 1,
      id: "buying",
      kind: "channel",
      members: ["rex"],
      name: "compras",
      unread: 0,
    },
    {
      createdAt: 1,
      id: "care-direct",
      kind: "dm",
      members: ["care"],
      name: "care",
      unread: 0,
    },
    {
      createdAt: 1,
      id: "front-desk",
      kind: "channel",
      members: [],
      name: "recepcao",
      unread: 0,
    },
    {
      createdAt: 1,
      id: "growth",
      kind: "channel",
      members: ["rex"],
      name: "desenvolvimentoorganizacionaleatendimento",
      unread: 0,
    },
    ...(choices
      ? [
          {
            createdAt: 1,
            id: "lia-dm",
            kind: "dm" as const,
            members: ["lia"],
            name: "lia",
            unread: 0,
          },
        ]
      : []),
  ],
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages,
  packaged: false,
  people: [
    { about: "", id: "ana", name: "Ana Fictícia", role: "owner" },
    {
      about: "Mobile Software Engineering Lead",
      id: "bia",
      name: "Bia Inventada",
      role: "member",
    },
    {
      about: "Desenvolvimento".repeat(4),
      id: "marina",
      name: "Marina Fictícia de Albuquerque e Vasconcelos",
      role: "member",
    },
    {
      about: "Design",
      id: "rui",
      name: "Rui".repeat(16),
      role: "member",
    },
  ],
  platform: "linux",
  ...(query.has("sqlite")
    ? {}
    : {
        now,
        postgres: {
          agents: { manage: true, service: "available" as const },
          boardReplies: [],
          methods: METHODS,
          pendingDms: [],
          timeZone: "America/Sao_Paulo",
        },
      }),
  routines: [],
  settings: {
    ...getState().settings,
    language: query.get("lang") ?? "en",
    // No window comes up on its own over the channel.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: "completo",
  },
  skills: [],
  you,
});
const answers: Partial<Record<Method, () => unknown>> = {
  agentsWithComputer: () => [],
  listInvites: () => [],
  snapshot: () => {
    const all = snapshot();
    const left = query.get("without");
    return {
      ...all,
      conversations: all.conversations.filter(({ id }) => id !== left),
    };
  },
};

// The messages that the page asked for.
const asked: unknown[] = [];
Object.assign(window, { asked });

const { port1, port2 } = new MessageChannel();
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  if (data.method === "sendMessage") {
    asked.push(data.params);
    if (query.has("silent")) {
      return;
    }
  }
  const result =
    data.method === "messageSent"
      ? query.has("received") &&
        JSON.stringify(data.params).includes(query.get("received") ?? "")
      : answers[data.method]?.();
  port2.postMessage({ id: data.id, result });
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
Object.assign(window, {
  // The page of a server: the address says which conversation opens.
  __TUCANO_WEB__: true,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: ignore,
    onUpdate: ignore,
    updateState: async () => ({ state: "idle" }),
    viewing: ignore,
  },
});

await import("../../src/renderer/src/main");
