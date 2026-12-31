// A conversation in the desktop app, or on a server's page (`web`, for whom `you` says), over a core that answers from a
// list: for a browser to lay it out, scroll it, and leave it and come back while messages go away
// (test/conversation-return-ui.test.ts).
import { createRoot } from "react-dom/client";

import { ConversationView } from "../../src/renderer/src/components/Conversation";
import { Dialogs } from "../../src/renderer/src/components/Dialogs";
import { LeveConversation } from "../../src/renderer/src/components/leve/Chat";
import { GroupTalk } from "../../src/renderer/src/components/leve/team/Group";
import { placeIn, placeName } from "../../src/renderer/src/reading-places";
import { closeWithAccess } from "../../src/renderer/src/signed-out";
import {
  getState,
  navigate,
  openDialog,
  openThread,
  start,
  useStore,
} from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import { REOPEN_MOST } from "../../src/shared/reading-places";
import { FAILED } from "../../src/shared/rpc";
import type {
  CoreEvent,
  Params,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import type {
  Agent,
  Conversation,
  Message,
  MessageHit,
  Routine,
} from "../../src/shared/types";

import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/leve.css";
import "../../src/renderer/src/leve-team.css";

const PAGE = 100;
const MINUTE = 60_000;
const START = new Date(2027, 2, 10, 8).getTime();
const query = new URLSearchParams(location.search);
const leve = query.has("leve");
// In the simple screen, between people: a group of Raven's and Fern's, or the two of them alone.
const pair = query.has("pair");
const team = pair || query.has("team");
const web = query.has("web");
// The agent is studying in "long", a conversation of its own, and all that is there of it is that study, from this message
// on.
const STUDY = "long-160";
const studying = query.has("studying");
const conversations: Conversation[] = ["long", "other"].map((id) => ({
  id,
  kind: studying && id === "long" ? "dm" : "channel",
  members: pair ? [] : ["cedar"],
  name: id,
  ...(team
    ? { people: ["raven", "fern"].map((person) => ({ id: person, since: 1 })) }
    : {}),
  ...(pair ? { pair: true } : {}),
}));
const seeds: Routine = {
  agentId: "cedar",
  conversationId: "long",
  createdAt: 1,
  enabled: true,
  id: "seeds",
  name: "Seeds",
  prompt: "Say which seeds came in.",
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
};
const said = (conversationId: string, n: number): Message => ({
  at: START + n * MINUTE,
  author: { id: n % 2 ? "raven" : "fern", kind: "person" },
  conversationId,
  id: `${conversationId}-${n}`,
  text: Array.from(
    { length: 1 + (n % 4) },
    (_, part) => `Message ${n}, line ${part}`
  ).join("\n\n"),
});
// Three runs in a row with nothing new, which the conversation shows as one line.
const quiet = (n: number): Message => ({
  ...said("long", n),
  author: { id: seeds.id, kind: "routine" },
  noNews: true,
  routine: {
    late: false,
    name: seeds.name,
    scheduledAt: START + n * MINUTE,
  },
});
const lines = new Set(query.get("quiet")?.split(",").map(Number));
// The note that its only agent was called, which the conversation leaves out: it goes without saying.
const note = (n: number): Message => ({
  ...said("long", n),
  author: { kind: "system" },
  text: "Called **Cedar**",
});
const notes = new Set(query.get("note")?.split(",").map(Number));
// The answer to work handed over, as older versions brought it back: kept, and never drawn.
const undrawn = (n: number): Message => ({
  ...said("long", n),
  author: { id: "cedar", kind: "agent" },
  run: {
    delegation: {
      back: "result",
      conversationId: "other",
      id: "handed",
      rootId: "other-0",
      to: "cedar",
    },
    status: "done",
    steps: [],
  },
});
const answers = new Set(query.get("undrawn")?.split(",").map(Number));
const line = (n: number): Message => {
  if (lines.has(n)) {
    return quiet(n);
  }
  if (answers.has(n)) {
    return undrawn(n);
  }
  if (studying && n > 160) {
    return { ...said("long", n), threadId: STUDY };
  }
  return notes.has(n) ? note(n) : said("long", n);
};
// Replies to the last message, `replies` of them.
const reply = (n: number): Message => ({
  ...said("long", n),
  at: START + (300 + n) * MINUTE,
  id: `reply-${n}`,
  threadId: "long-259",
});
const all: Message[] = [
  ...Array.from({ length: Number(query.get("count") ?? 260) }, (_, n) =>
    line(n)
  ),
  ...Array.from({ length: 3 }, (_, n) => said("other", n)),
  ...Array.from({ length: Number(query.get("replies") ?? 0) }, (_, n) =>
    reply(n)
  ),
];

// Replies to a message from before the last page, which come with it, or when they are asked for.
const OLD_ROOT = "long-20";
all.push(
  ...[1, 2].map((n) => ({
    ...said("long", 20),
    at: START + 20 * MINUTE + n,
    id: `old-reply-${n}`,
    text: `Old reply ${n}`,
    threadId: OLD_ROOT,
  }))
);

// What was deleted stays so when the page opens again.
const GONE = "gone";
const gone = new Set((sessionStorage.getItem(GONE) ?? "").split(","));
const here = (conversationId: string): Message[] =>
  all.filter((m) => m.conversationId === conversationId && !gone.has(m.id));
// Back to which message each page was asked for: `page` for the one before, whatever is in it.
const asks: string[] = [];
const isShown = (id: string): boolean => {
  const { view } = getState();
  return view?.kind === "conversation" && view.id === id;
};

// How many messages back a conversation still goes to where it was left.
const most = Number(query.get("most") ?? REOPEN_MOST);
// As the core reads them: a page, or all of them back to a message that is there, unless it is too far to reopen on.
const olderMessages = (p: Params<"olderMessages">): Result<"olderMessages"> => {
  asks.push(p.through ?? "page");
  const before = here(p.conversationId).filter(
    (m) => m.at < p.before && m.threadId === undefined
  );
  const through = here(p.conversationId).find((m) => m.id === p.through);
  const messages = through
    ? before.filter((m) => m.at >= through.at)
    : before.slice(-PAGE);
  const reopens = p.reopening === true && through !== undefined;
  if (reopens && messages.length > Math.max(PAGE, most)) {
    return { far: true, messages: [], since: p.before };
  }
  const oldest = messages[0]?.at ?? p.before;
  const roots = new Set(messages.map((m) => m.id));
  const replies = here(p.conversationId).filter(
    (m) => m.threadId !== undefined && roots.has(m.threadId)
  );
  return {
    messages: [...messages, ...replies],
    since: before.some((m) => m.at < oldest) ? oldest : 0,
  };
};
// The agent, and how far its study is.
const cedar = (state?: "done" | "studying"): Agent => ({
  ...toAgent(
    {
      createdAt: 1,
      handle: "cedar",
      id: "cedar",
      instructions: "",
      name: "Cedar",
      updatedAt: 1,
      wiki: "none",
    },
    false
  ),
  ...(state
    ? {
        specialty: {
          area: "Trees",
          sources: [],
          startedAt: 1,
          state,
          threadId: STUDY,
          topics: [],
        },
      }
    : {}),
});
const snapshot = (): Snapshot => {
  const latest = here("long")
    .filter((m) => m.threadId === undefined)
    .slice(studying ? -1 : -PAGE);
  const replies = here("long").filter(
    (m) => m.threadId !== undefined && m.threadId !== OLD_ROOT
  );
  return {
    agents: [cedar(studying ? "studying" : undefined)],
    approvals: [],
    artifacts: [],
    browsers: [],
    computers: [],
    connectors: [],
    conversations,
    inbox: { approvals: [], questions: [] },
    isolatedComputers: false,
    memories: [],
    messages: [...latest, ...replies, ...here("other")],
    packaged: false,
    people: [
      { about: "", id: "raven", name: "Raven", role: "owner" },
      { about: "", id: "fern", name: "Fern", role: "member" },
    ],
    platform: "linux",
    routines: lines.size ? [seeds] : [],
    settings: {
      ...getState().settings,
      language: "en",
      viewMode: leve ? "leve" : "completo",
    },
    since: { long: latest[0]?.at ?? 0 },
    skills: [],
    you: query.get("you") ?? "raven",
  };
};

// The threads asked for, as `asks`.
const threadAsks: string[] = [];
const thread = (rootId: string): Message[] => {
  threadAsks.push(rootId);
  return here("long").filter((m) => m.id === rootId || m.threadId === rootId);
};
const search = (q: string): MessageHit[] =>
  here("long")
    .filter((m) => m.text.includes(q))
    .map((m) => ({
      at: m.at,
      author: "Raven",
      conversationId: m.conversationId,
      messageId: m.id,
      snippet: m.text,
      where: "long",
      ...(m.threadId === undefined ? {} : { threadId: m.threadId }),
    }));

// What the server says when it can't answer, and when it says no.
class FailureError extends Error {
  readonly code = FAILED;
  override name = "FailureError";
}
let refusing = false;
let denying = false;
const unavailable = (list: string[]): void => {
  if (refusing) {
    list.push("refused");
    throw new FailureError("The core does not answer");
  }
  if (denying) {
    list.push("denied");
    throw new Error("This conversation is not yours to read");
  }
};
// What was asked for and is not answered yet: undefined when answers come at once.
let held: (() => void)[] | undefined;
// What of the messages that came while the conversation was closed is unread, until it is opened.
let unread = 0;
const { port1, port2 } = new MessageChannel();
const tell = (event: CoreEvent): void => {
  port2.postMessage({ event });
};
const tellUnread = (): void => {
  for (const conversation of conversations.filter((c) => c.id === "long")) {
    tell({ conversation: { ...conversation, unread }, type: "conversation" });
  }
};
const answer = ({ method, params }: Request): unknown => {
  if (method === "snapshot") {
    return snapshot();
  }
  if (method === "olderMessages") {
    unavailable(asks);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what this method is asked with (src/shared/rpc.ts)
    return olderMessages(params as Params<"olderMessages">);
  }
  if (method === "threadMessages") {
    unavailable(threadAsks);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
    return thread((params as Params<"threadMessages">).rootId);
  }
  if (method === "searchMessages") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
    return search((params as Params<"searchMessages">).q);
  }
  if (method === "markRead" && isShown("long")) {
    unread = 0;
    tellUnread();
  }
  return undefined;
};
const respond = (data: Request): void => {
  try {
    port2.postMessage({ id: data.id, result: answer(data) });
  } catch (error) {
    port2.postMessage({
      error: String(error),
      id: data.id,
      ...(error instanceof FailureError ? { code: error.code } : {}),
    });
  }
};
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  if (held && data.method === "olderMessages") {
    held.push(() => {
      respond(data);
    });
    return;
  }
  respond(data);
});
port2.start();

// The thread's, when one is open beside the conversation.
const list = (): HTMLElement => {
  const element =
    document.querySelector<HTMLElement>(".side-panel .messages") ??
    document.querySelector<HTMLElement>(".messages");
  if (!element) {
    throw new Error("The conversation has no list");
  }
  return element;
};
const rows = (): HTMLElement[] => [
  ...list().querySelectorAll<HTMLElement>(":scope > [data-id]"),
];

const frame = async (): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- one frame of the page
  await new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => {
      reject(new Error("The page drew no frame in 15 s"));
    }, 15_000);
    requestAnimationFrame(() => {
      clearTimeout(late);
      resolve();
    });
  });
};

// What the page's shell calls when a notice is touched (src/server/index.ts).
let touched: (conversationId: string, threadId?: string) => void = () => {
  throw new Error("The app doesn't listen to notices");
};

const talk = {
  // A message comes at the end, unread if the conversation is not the one on the screen.
  arrive: (n: number): void => {
    const message = said("long", n);
    all.push(message);
    tell({ message, type: "message" });
    unread += isShown("long") ? 0 : 1;
    tellUnread();
  },
  asks,
  // The server says no to what is asked for further back.
  deny: (on: boolean): void => {
    denying = on;
  },
  // The agent's study is over: there is a field to write in.
  endStudy: (): void => {
    tell({ agent: cedar("done"), type: "agent" });
  },
  // Until told to answer, what is asked for further back takes its time.
  hold: (): void => {
    held = [];
  },
  answer: (): number => {
    const waiting = held ?? [];
    held = undefined;
    for (const one of waiting) {
      one();
    }
    return waiting.length;
  },
  has: (id: string): boolean =>
    (getState().messages.long ?? []).some((m) => m.id === id),
  // The person is taken out of the conversation.
  lose: (id: string): void => {
    tell({ id, type: "conversation_removed" });
  },
  notice: (id: string, threadId?: string): void => {
    touched(id, threadId);
  },
  open: (id: string, message?: string): void => {
    navigate({ id, kind: "conversation", message });
  },
  thread: (id: string, message?: string): void => {
    openThread(id, message);
  },
  threadAsks,
  // Up a bit at a time, as a person goes, until 10 px of this message are above the top of the screen.
  readUpTo: async (id: string): Promise<void> => {
    let left = -400;
    for (let step = 0; step < 400 && left !== 0; step += 1) {
      const row = rows().find((r) => r.dataset.id === id);
      left = row
        ? Math.round(
            row.getBoundingClientRect().top -
              list().getBoundingClientRect().top +
              10
          )
        : -400;
      list().scrollTop += Math.max(-400, left);
      // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
      await frame();
      // oxlint-disable-next-line eslint/no-await-in-loop -- one step after the other
      await frame();
    }
  },
  // Returns in the very frame in which this message is the first on the screen. If it never is, the error says where the
  // list was and the place it had to go back to.
  reach: async (id: string, ms = 15_000): Promise<void> => {
    const until = performance.now() + ms;
    const passed: string[] = [];
    let frames = 0;
    let { end, offset, row } = talk.where();
    while (row !== id) {
      const place = `${row} at ${offset}, ${end} from the end`;
      if (place !== passed.at(-1)) {
        passed.push(place);
      }
      if (performance.now() > until) {
        const { view, you } = getState();
        const kept =
          view?.kind === "conversation" && placeIn(you, placeName(view.id));
        throw new Error(
          `${id} was not the first on the screen in ${ms} ms and ${frames} frames. The list was on: ${passed.join("; ")}. Kept: ${JSON.stringify(kept)}`
        );
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- one frame after the other
      await frame();
      frames += 1;
      ({ end, offset, row } = talk.where());
    }
  },
  refuse: (on: boolean): void => {
    refusing = on;
  },
  remove: (ids: string[]): void => {
    for (const id of ids) {
      gone.add(id);
    }
    sessionStorage.setItem(GONE, [...gone].join(","));
    tell({
      artifacts: [],
      conversationId: "long",
      ids,
      type: "messages_removed",
    });
  },
  search: (): void => {
    openDialog({ kind: "search" });
  },
  shown: (): string | undefined => {
    const { view } = getState();
    return view?.kind === "conversation" ? view.id : undefined;
  },
  unread: (): number =>
    getState().conversations.find((c) => c.id === "long")?.unread ?? 0,
  // The first message on the screen, how far its top is from the top of the list, and how far down the list is. A
  // browser lays out in fractions of a pixel: one with less than 2 px left is not on the screen, and the distance is
  // told to the nearest 5.
  where: (): { end: number; offset: number; row: string | undefined } => {
    const { bottom, top } = list().getBoundingClientRect();
    const row = rows().find((r) => r.getBoundingClientRect().bottom > top + 2);
    return {
      end:
        Math.round(list().scrollHeight - list().scrollTop - (bottom - top)) + 0,
      offset:
        Math.round(((row?.getBoundingClientRect().top ?? 0) - top) / 5) * 5 + 0,
      row: row?.dataset.id,
    };
  },
};
export type Talk = typeof talk;
Object.assign(window, {
  talk,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: (open: typeof touched) => {
      touched = open;
    },
    viewing: () => null,
    ...(web
      ? {}
      : {
          workspaces: { list: async () => ({ list: [], selected: "garden" }) },
        }),
  },
  ...(web ? { __TUCANO_WEB__: true } : {}),
});

// The simple screen's own frame, which gives a group its height.
const Between = ({ focus, id }: { focus?: string; id: string }) => (
  <div className="app lv" style={{ flex: 1 }}>
    <nav />
    <main className="lv-main">
      <GroupTalk id={id} focus={focus} />
    </main>
  </div>
);
const Simple = team ? Between : LeveConversation;
const Screen = () => {
  const id = useStore((s) =>
    s.view?.kind === "conversation" ? s.view.id : undefined
  );
  const focus = useStore((s) =>
    s.view?.kind === "conversation" ? s.view.message : undefined
  );
  if (id === undefined) {
    return null;
  }
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      {leve ? (
        <Simple key={id} id={id} focus={focus} />
      ) : (
        <ConversationView key={id} id={id} />
      )}
      <Dialogs />
    </div>
  );
};

await start();
const host = document.querySelector("#root");
if (host) {
  const root = createRoot(host);
  closeWithAccess(root);
  root.render(<Screen />);
}
