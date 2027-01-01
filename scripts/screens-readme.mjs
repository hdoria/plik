// The picture at the top of the READMEs: a channel where someone asked an agent for something, and the change it
// proposes in another system, waiting for their yes. In both languages, by day and by night. Made-up people.
import { agent, person } from "./lib/bench-desktop.mjs";
import {
  measure,
  settle,
  shot,
  until,
  withApp,
  writeFrames,
} from "./screens/lib.mjs";

export const size = "1280x800";

const MINUTE = 60_000;
const opened = Date.now();
/** @type {(ago: number) => number} */
const minutesAgo = (ago) => opened - ago * MINUTE;

const PEOPLE = [
  { about: "", id: person.id, name: "Ana Prado", role: "owner" },
  { about: "", id: "bia", name: "Bia Alves", role: "admin" },
  { about: "", id: "rui", name: "Rui Costa", role: "member" },
];

const WORDS = {
  en: {
    agents: { davi: "Engineering", lia: "Projects", nina: "People and HR" },
    approve: "Approve",
    answer:
      "I looked in ClickUp and found no open task for it, so I prepared one. It is waiting for your yes.",
    ask: "@lia customers say checkout fails with a card. Is there a task for it?",
    channels: ["general", "launch", "support"],
    first:
      "The new checkout is live. Tell me here if a customer runs into trouble.",
    task: "Checkout fails when paying by card",
  },
  pt: {
    agents: { davi: "Engenharia", lia: "Projetos", nina: "Pessoas e RH" },
    approve: "Aprovar",
    answer:
      "Olhei no ClickUp e não achei tarefa aberta pra isso, então preparei uma. Ela espera o seu sim.",
    ask: "@lia tem cliente dizendo que o checkout falha no cartão. Já existe tarefa pra isso?",
    channels: ["geral", "lançamento", "suporte"],
    first:
      "O checkout novo está no ar. Me avisem aqui se algum cliente tiver problema.",
    task: "Checkout falha no pagamento com cartão",
  },
};

/** @type {(words: typeof WORDS["en"]) => object[]} */
const team = (words) =>
  [
    { color: "green", id: agent.id, name: "Lia" },
    { color: "sky", id: "davi", name: "Davi" },
    { color: "rose", id: "nina", name: "Nina" },
  ].map((one) => ({
    archived: false,
    computer: false,
    effort: "low",
    grants: {},
    handle: one.id,
    instructions: "",
    limit: 0,
    memory: "auto",
    modelId: "sonnet",
    role: Object.entries(words.agents).find(([id]) => id === one.id)?.[1] ?? "",
    ...one,
  }));

/** @type {(language: "en" | "pt", theme: string) => Parameters<typeof withApp>[0]} */
const world = (language, theme) => {
  const words = WORDS[language];
  const [, room] = words.channels;
  const messages = [
    {
      at: minutesAgo(31),
      author: { id: "bia", kind: "person" },
      conversationId: room,
      id: "first",
      text: words.first,
    },
    {
      at: minutesAgo(6),
      author: person,
      conversationId: room,
      id: "ask",
      text: words.ask,
    },
    {
      at: minutesAgo(5),
      author: agent,
      conversationId: room,
      id: "answer",
      run: { status: "done", steps: [] },
      text: words.answer,
      threadId: "ask",
    },
  ];
  const reply = {
    agentId: agent.id,
    answerId: "answer",
    conversationId: room,
    createdAt: minutesAgo(6),
    finishedAt: minutesAgo(5),
    id: "reply",
    proposal: {
      arguments: JSON.stringify(
        { name: words.task, priority: "high" },
        null,
        2
      ),
      call: "create_task",
      createdAt: minutesAgo(5),
      expiresAt: minutesAgo(-24 * 60),
      id: "proposal",
      service: "ClickUp",
      state: "pending",
      status: "pending",
      tool: "service_propose",
    },
    requestId: "ask",
    status: "done",
    threadId: "ask",
  };
  return {
    calls: {
      agentReplies: () => [reply],
      decideApproval: () => null,
      // Only their presence counts: each one puts its page in the sidebar.
      docs: () => null,
      listRoutines: () => [],
      removeTask: () => null,
      saveTask: () => null,
      tasks: () => [],
      threadMessages: () =>
        messages.filter((m) => m.id === "ask" || m.threadId === "ask"),
      wiki: () => null,
    },
    channels: words.channels,
    display: {
      agents: { manage: true, service: "available" },
      installation: "Pomar",
      name: "Ana Prado",
    },
    messages,
    opening: {
      agents: team(words),
      conversations: words.channels.map((id) => ({
        id,
        kind: "channel",
        members: [agent.id, "davi"],
        name: id,
        threads: true,
      })),
      people: PEOPLE,
    },
    prefs: { language, skin: "plik", theme },
  };
};

/** @type {(run: { out: string }) => Promise<void>} */
const story = async ({ out }) => {
  /** @type {import("./screens/lib.mjs").ScreenMeasurement[]} */
  const rows = [];
  /** @type {(language: "en" | "pt", theme: string) => Promise<void>} */
  const picture = async (language, theme) => {
    await withApp(world(language, theme), async (page) => {
      const { approve, channels } = WORDS[language];
      const [, room = ""] = channels;
      await page
        .locator(".sidebar .nav-item")
        .filter({ hasText: room })
        .click();
      await until(page, '[data-id="ask"]');
      await page.getByRole("button", { exact: true, name: approve }).waitFor();
      await settle(page, 900);
      const file = await shot(page, `${language}-${theme}`);
      const [row] = await measure(page, '[data-id="ask"]');
      rows.push({ ...row, frame: file });
    });
  };
  await Promise.all([
    picture("en", "light"),
    picture("en", "dark"),
    picture("pt", "light"),
    picture("pt", "dark"),
  ]);
  writeFrames(out, rows);
};

export default story;
