// "Try again" in the places that draw the failure in a shape of their own: the
// WhatsApp numbers, the app's account, a reply's steps, the documents and the
// Leve's files. The keyboard goes on from where the answer came, a screen reader
// hears each failure and what came of it, and it all looks as it did. The other
// places are in own-try-again-ui.test.tsx and try-again-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Doc, DocsTree } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Agent, Message } from "../src/shared/types";
import { defaultSettings } from "../src/shared/whatsapp";
import type { WhatsAppNumber } from "../src/shared/whatsapp";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<!doctype html><html><body><button id="elsewhere"></button><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(document, { oninput: null });
Object.assign(window, {
  innerHeight: 800,
  innerWidth: 1200,
  tucano: {
    onNavigate: vi.fn<() => void>(),
    viewing: vi.fn<() => void>(),
  },
});
Object.assign(globalThis, {
  addEventListener: vi.fn<() => void>(),
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
  Element: window.Element,
  getComputedStyle: () => ({ transform: "none" }),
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
  removeEventListener: vi.fn<() => void>(),
  requestAnimationFrame: () => 0,
  ResizeObserver: class {
    disconnect = vi.fn<() => void>();
    observe = vi.fn<() => void>();
  },
  window,
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));

// What the server answers, the one that fails, and the one held back.
const REASON = "The disk is full.";
const server = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  held: undefined as string | undefined,
  letGo: (): void => undefined,
  refused: undefined as string | undefined,
  tell: (_event: CoreEvent): void => undefined,
}));
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ..._params: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    if (server.held === method) {
      server.held = undefined;
      // oxlint-disable-next-line promise/avoid-new -- the test says when it ends
      await new Promise<void>((resolve) => {
        server.letGo = resolve;
      });
    }
    if (server.refused === method) {
      throw new Error("The disk is full.");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the answers are written below, as each page reads them
    return structuredClone(server.answers[method]) as Result<M>;
  },
  connect: async (tell: typeof server.tell): Promise<void> => {
    server.tell = tell;
    await Promise.resolve();
  },
  disconnect: vi.fn<() => void>(),
}));

const { createRoot } = await import("react-dom/client");
const { AccountCard } = await import("../src/renderer/src/components/Account");
const { BoardPage } = await import("../src/renderer/src/components/Board");
const { RunSteps } =
  await import("../src/renderer/src/components/Conversation");
const { AskAnswer, useAsk } =
  await import("../src/renderer/src/components/docs/DocAsk");
const { DocResults } =
  await import("../src/renderer/src/components/docs/DocResults");
const { DocumentsView } =
  await import("../src/renderer/src/components/docs/Documents");
const { FolderPicker } =
  await import("../src/renderer/src/components/docs/doc-ui");
const { LeveDocs, LeveSearch } =
  await import("../src/renderer/src/components/leve/Folder");
const { TeamWhatsApp, WhatsAppPane } =
  await import("../src/renderer/src/components/WhatsApp");
const { ChatPicker } =
  await import("../src/renderer/src/components/WhatsAppAdd");
const { AgentWhatsApp } =
  await import("../src/renderer/src/components/WhatsAppAgent");
const { CloudCard } =
  await import("../src/renderer/src/components/WhatsAppCloud");
const { setServed } = await import("../src/renderer/src/served");
const { getState, messageById, navigate, start, useStore } =
  await import("../src/renderer/src/store");

// Before the words below are written.
setLang("en");
const { settings } = getState();
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what these pages read of an agent
const lia = {
  color: "sky",
  grants: {},
  handle: "lia",
  id: "lia",
  name: "Lia",
  role: "",
} as unknown as Agent;
const shop: WhatsAppNumber = {
  access: [],
  chats: [],
  createdAt: 1,
  id: "n1",
  kind: "qr",
  name: "The shop",
  newToday: 0,
  phone: "10000000000",
  revision: "r1",
  sentToday: 0,
  settings: defaultSettings(),
  status: "connected",
  description: "",
};
const contract: Doc = {
  catalogedAt: null,
  createdAt: 1,
  createdBy: "person:ana",
  filing: null,
  folderId: "sales",
  hash: "h",
  id: "contract",
  kind: "text",
  name: "Contract.txt",
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 12,
  status: null,
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: 2,
  updatedBy: "person:ana",
  version: 1,
};
const tree: DocsTree = {
  can: { sales: "edit" },
  dates: [],
  docs: [contract],
  folders: [
    {
      access: null,
      createdAt: 1,
      createdBy: "person:ana",
      id: "sales",
      name: "Sales papers",
      needsApproval: false,
      parentId: null,
      privateTo: null,
      rule: "",
    },
  ],
  forAll: ["sales"],
};
const NOW = Date.now() - 1000;
const asked: Message = {
  at: NOW,
  author: { id: "ana", kind: "person" },
  conversationId: "room",
  id: "asked",
  text: "Look at the numbers",
};
const reply: Message = {
  at: NOW + 1,
  author: { id: "lia", kind: "agent" },
  conversationId: "room",
  id: "reply",
  run: {
    brief: true,
    endedAt: NOW + 2,
    replyTo: "asked",
    status: "done",
    steps: [{ id: "s1", label: "Ran the query", status: "done" }],
  },
  text: "Done",
};

let root: Root;
// What changes the page, and then what it asks for: the search waits a moment
// for whoever is still typing.
const doing = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
};
const tell = async (event: CoreEvent): Promise<void> => {
  await doing(() => {
    server.tell(structuredClone(event));
  });
};
const draw = async (part: ReactNode): Promise<void> => {
  await doing(() => {
    root.render(part);
  });
};
const press = async (el: Element | null | undefined): Promise<void> => {
  if (el === null || el === undefined) {
    throw new Error("nothing to press");
  }
  await doing(() => {
    el.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const letGo = async (): Promise<void> => {
  await doing(() => {
    server.letGo();
  });
};
// The window on top, or the page when none is open.
const top = (): Element =>
  [...document.querySelectorAll('[role="dialog"]')].at(-1) ??
  document.querySelector("#root")!;
const labeled = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label
  );
const again = (): HTMLButtonElement => {
  const button = labeled("Try again");
  if (button === undefined) {
    throw new Error("nothing asks again");
  }
  return button;
};
// What a screen reader is told of as it changes: it was there before.
const voice = (): Element | null =>
  top().querySelector('.sr-only[role="status"]');
const loaded = (names: string): string => L("ui.agentPage.loaded", { names });
const nothing = (): void => undefined;
const nowhere = async (): Promise<void> => {
  await Promise.resolve();
};

const Reply = (): ReactNode => {
  const message = useStore((s) => messageById(s, "reply"));
  return message && <RunSteps initiallyOpen message={message} />;
};
const Question = (): ReactNode => {
  const asking = useAsk("all");
  return (
    <>
      <button
        onClick={() => {
          asking.ask("When does it renew?");
        }}
        type="button"
      >
        Ask
      </button>
      <AskAnswer asking={asking} tree={tree} />
    </>
  );
};
const CLOUD: WhatsAppNumber = { ...shop, kind: "cloud" };
const Cloud = (): ReactNode => (
  <CloudCard
    busy=""
    n={CLOUD}
    onChanged={nothing}
    onCheck={nothing}
    onSubscribe={nothing}
  />
);

interface Part {
  // The read that fails.
  asks: Method;
  // The button leaves as soon as it is pressed, until the answer.
  leaves?: true;
  // The failure, as it was drawn before it had the shape in common.
  look: string;
  name: string;
  // What has to be done before it fails, and what makes it fail then.
  opens?: () => Promise<void>;
  part: () => ReactNode;
  // What a server on PostgreSQL offers. Without it, the server is the other one.
  postgres?: Method[];
  // What has the page read them again, where the last answer stays with no word
  // of the failure.
  rereads?: "docs" | "whatsapp";
  reason?: string;
  // What is said once it comes.
  said: string;
  // Something of the answer, on the page.
  seen: string;
}
const lookOfDocs = (title: string): string =>
  `<p class="dc-state__title">${title}</p><p class="small muted">${REASON}</p><button class="btn">Try again</button></div>`;
const STALE = `<div class="note note--error"><p>${REASON}</p><button class="btn btn--sm">Try again</button></div>`;
const PARTS: Part[] = [
  {
    asks: "whatsappState",
    look: `<p class="note note--error">${REASON}</p><button class="btn">Try again</button>`,
    name: "the WhatsApp numbers",
    part: () => <WhatsAppPane />,
    said: loaded("WhatsApp numbers"),
    seen: "The shop",
  },
  {
    asks: "whatsappState",
    look: STALE,
    name: "the WhatsApp numbers, with the last list there",
    opens: async () => {
      await draw(<WhatsAppPane />);
    },
    part: () => <WhatsAppPane />,
    said: loaded("WhatsApp numbers"),
    seen: "The shop",
  },
  {
    asks: "whatsappState",
    look: STALE,
    name: "one WhatsApp number",
    opens: async () => {
      await draw(<WhatsAppPane />);
      await press(document.querySelector(".wa-row"));
    },
    part: () => <WhatsAppPane />,
    said: loaded("WhatsApp numbers"),
    seen: L("ui.whatsApp.aboutTheNumber"),
  },
  {
    asks: "whatsappState",
    leaves: true,
    look: `<p class="note note--error">${L("ui.peopleRoles.couldntLoad")}</p><button class="btn">Try again</button>`,
    name: "the team's WhatsApp numbers, on PostgreSQL",
    part: () => <TeamWhatsApp />,
    postgres: ["whatsappState"],
    reason: L("ui.peopleRoles.couldntLoad"),
    said: loaded("WhatsApp numbers"),
    seen: "The shop",
  },
  {
    asks: "whatsappState",
    look: `<p class="note note--error">${REASON}</p><button class="btn btn--sm">Try again</button>`,
    name: "WhatsApp on an agent's page",
    part: () => <AgentWhatsApp agent={lia} />,
    rereads: "whatsapp",
    said: loaded("Where it answers on WhatsApp"),
    seen: "The shop",
  },
  {
    asks: "whatsappTemplates",
    leaves: true,
    look: STALE,
    name: "Meta's templates",
    part: () => <Cloud />,
    said: loaded("Approved templates"),
    seen: "order_ready",
  },
  {
    asks: "whatsappChats",
    leaves: true,
    look: `<div class="wa-picker__note note note--error"><p>${REASON}</p><button class="btn btn--sm">Try again</button></div>`,
    name: "the conversations to allow",
    part: () => (
      <ChatPicker agent={lia} n={shop} onClose={nothing} onSubmit={nowhere} />
    ),
    said: loaded("Conversations"),
    seen: "A customer",
  },
  {
    asks: "accountState",
    leaves: true,
    look: `<p class="field__error">${REASON}</p><div class="key-row">`,
    name: "the app's account",
    part: () => <AccountCard />,
    said: loaded("Tucano account"),
    seen: "ana@company.example",
  },
  {
    asks: "runSteps",
    leaves: true,
    look: `<p class="muted small">Could not load the steps. <button class="link">Try again</button></p>`,
    name: "the steps of a reply",
    part: () => <Reply />,
    reason: "Could not load the steps.",
    said: loaded("Steps"),
    seen: "Ran the query",
  },
  {
    asks: "runSteps",
    leaves: true,
    look: `<p class="muted small">Could not load the steps. <button class="link">Try again</button></p>`,
    name: "the steps of a card, on the board",
    opens: async () => {
      await draw(<BoardPage />);
      server.refused = "runSteps";
      await press(document.querySelector(".bd-card"));
    },
    part: () => <BoardPage />,
    reason: "Could not load the steps.",
    said: loaded("Steps"),
    seen: "Ran the query",
  },
  {
    asks: "docs",
    look: lookOfDocs("I couldn't open your documents."),
    name: "the documents",
    part: () => <DocumentsView />,
    postgres: ["docs"],
    rereads: "docs",
    said: loaded("Documents"),
    seen: "Sales papers",
  },
  {
    asks: "docs",
    look: lookOfDocs("I couldn't open your documents."),
    name: "the folders to keep a file in",
    part: () => (
      <FolderPicker
        confirm="Keep"
        onClose={nothing}
        onPick={nowhere}
        title="Where to"
      />
    ),
    postgres: ["docs"],
    said: loaded("Folders"),
    seen: "Sales papers",
  },
  {
    asks: "docSearch",
    leaves: true,
    look: lookOfDocs("I couldn't search right now."),
    name: "the search in the documents",
    part: () => <DocResults query="contract" tree={tree} />,
    postgres: ["docs", "docSearch"],
    said: loaded("Search results"),
    seen: "Contract.txt",
  },
  {
    asks: "docAsk",
    leaves: true,
    look: `<p class="note note--error">${REASON}</p><button class="btn btn--sm btn--ghost">Try again</button>`,
    name: "a question to the documents",
    opens: async () => {
      await draw(<Question />);
      server.refused = "docAsk";
      await press(labeled("Ask"));
    },
    part: () => <Question />,
    said: loaded("Answer"),
    seen: "Next April",
  },
  {
    asks: "docs",
    look: `<p class="lv-calm">I couldn't open your files. ${REASON} <button class="lv-link">Try again</button></p>`,
    name: "a folder in the Leve",
    part: () => <LeveDocs folderId="sales" />,
    reason: `I couldn't open your files. ${REASON}`,
    rereads: "docs",
    said: loaded("My files"),
    seen: "Sales papers",
  },
];
const LEAVING = PARTS.filter(({ leaves }) => leaves === true);

const offers = (methods: Method[] | undefined): void => {
  setServed(
    methods === undefined ? {} : { postgres: { methods, timeZone: "UTC" } }
  );
};
const fails = async (one: Part): Promise<void> => {
  offers(one.postgres);
  await one.opens?.();
  server.refused = one.asks;
  if (one.opens === undefined) {
    await draw(one.part());
  } else if (labeled("Try again") === undefined) {
    // What is already there is read again, and that is what fails.
    await tell({ type: "whatsapp" });
  }
};
const comes = async (): Promise<void> => {
  server.refused = undefined;
  await press(again());
};
// What is seen: without what is only heard, and the elements that draw nothing.
const drawn = (): string =>
  top()
    .innerHTML.replaceAll(/<p class="sr-only"[^>]*>[^<]*<\/p>/gu, "")
    .replaceAll(/ (?:role="alert"|type="button")/gu, "")
    .replaceAll(/<span>(?<words>[^<]*)<\/span>/gu, "$<words>");

beforeEach(async () => {
  vi.useFakeTimers();
  offers(undefined);
  server.held = undefined;
  server.refused = undefined;
  server.answers = {
    accountState: {
      account: { admin: false, email: "ana@company.example", name: "" },
      linked: true,
      tucanos: [],
    },
    docAsk: {
      answer: "Next April [1]",
      found: true,
      sources: [{ doc: contract, n: 1, snippet: "April" }],
    },
    docByArtifact: {},
    docSearch: [{ doc: contract, snippet: "" }],
    docs: tree,
    runSteps: { reply: reply.run?.steps },
    snapshot: {
      agents: [lia],
      approvals: [],
      artifacts: [],
      browsers: [],
      computers: [],
      connectors: [],
      conversations: [
        {
          createdAt: 1,
          id: "room",
          kind: "channel",
          members: ["lia"],
          name: "room",
        },
      ],
      delegations: [],
      inbox: { approvals: [], questions: [] },
      memories: [],
      messages: [asked, reply],
      people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
      platform: "mac",
      routines: [],
      settings: { ...settings, language: "en" },
      skills: [],
      you: "ana",
    },
    whatsappChats: [{ id: "c1", name: "A customer" }],
    whatsappState: { numbers: [shop] },
    whatsappTemplates: [
      { body: "Ready", language: "en", name: "order_ready", variables: [] },
    ],
  };
  await start();
  // Read again by each test, and the steps back to how a finished reply sends them.
  await tell({ type: "docs" });
  await tell({ message: reply, type: "message" });
  navigate({ kind: "documents" });
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    // A read that never ended would be waited for by the next test.
    server.letGo();
    root.unmount();
    await Promise.resolve();
  });
  offers(undefined);
  vi.useRealTimers();
});

describe("asking again where the failure has a shape of its own", () => {
  it.each(PARTS)(
    "says each failure, and keeps the place: $name",
    async (one) => {
      await fails(one);
      const region = voice();
      expect(region?.textContent).toBe("");
      again().focus();
      for (const _time of ["second", "third"]) {
        const button = again();
        const heard = top().querySelector('[role="alert"] span');
        expect(heard?.textContent).toBe(one.reason ?? REASON);
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await press(button);
        expect(heard?.isConnected).toBeFalsy();
        expect(top().querySelectorAll('[role="alert"]')).toHaveLength(1);
        // Just before the button that came back, or still on it.
        expect(document.activeElement).toBe(
          one.leaves === true ? region : button
        );
        expect(voice()).toBe(region);
        expect(region?.textContent).toBe("");
      }
    }
  );

  it.each(PARTS)(
    "says what came, and leaves the keyboard there: $name",
    async (one) => {
      await fails(one);
      const region = voice();
      again().focus();
      await comes();
      expect(top().querySelector('[role="alert"]')).toBeNull();
      expect(labeled("Try again")).toBeUndefined();
      expect(top().textContent).toContain(one.seen);
      expect(voice()).toBe(region);
      expect(region?.textContent).toBe(one.said);
      expect(document.activeElement).toBe(region);
    }
  );

  it.each(PARTS)(
    "leaves the keyboard where it went meanwhile: $name",
    async (one) => {
      await fails(one);
      again().focus();
      server.held = one.asks;
      await comes();
      const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
      elsewhere?.focus();
      await letGo();
      expect(voice()?.textContent).toBe(one.said);
      expect(document.activeElement).toBe(elsewhere);
    }
  );

  it.each(LEAVING)(
    "has the keyboard while the answer comes, and says nothing yet: $name",
    async (one) => {
      await fails(one);
      const region = voice();
      again().focus();
      server.held = one.asks;
      await comes();
      expect(labeled("Try again")).toBeUndefined();
      expect(document.activeElement).toBe(region);
      expect(region?.textContent).toBe("");
      await letGo();
      expect(region?.textContent).toBe(one.said);
      expect(document.activeElement).toBe(region);
    }
  );

  // The page reads them again by itself, and nobody waits for that. On PostgreSQL
  // the documents leave the page then, and what is seen is the failure.
  it.each(PARTS.filter(({ rereads }) => rereads !== undefined))(
    "says nothing of what fails by itself, with the last answer there: $name",
    async (one) => {
      await draw(one.part());
      server.refused = one.asks;
      await tell({ type: one.rereads! });
      expect(top().textContent).toContain(one.seen);
      server.refused = undefined;
      await tell({ type: one.rereads! });
      expect(voice()?.textContent).toBe("");
    }
  );

  it("keeps the failure, and the keyboard on it, when the conversations fail by themselves", async () => {
    server.refused = "whatsappChats";
    await draw(
      <ChatPicker agent={lia} n={shop} onClose={nothing} onSubmit={nowhere} />
    );
    const button = again();
    const said = top().querySelector('[role="alert"] span');
    button.focus();
    server.held = "whatsappChats";
    await tell({ type: "whatsapp" });
    // While it is read, and once it fails.
    expect(said?.isConnected).toBeTruthy();
    await letGo();
    expect(said?.isConnected).toBeTruthy();
    expect(document.activeElement).toBe(button);
    server.refused = undefined;
    await tell({ type: "whatsapp" });
    expect(top().querySelector('[role="alert"]')).toBeNull();
    expect(voice()?.textContent).toBe(loaded("Conversations"));
  });

  it.each(PARTS)("looks as it did: $name", async (one) => {
    await fails(one);
    expect(drawn()).toContain(one.look);
  });
});

// The question goes to an AI there, so it is shown before it is sent.
const answer = async (action: string): Promise<void> => {
  await press(
    [...top().querySelectorAll(".modal__foot button")].find(
      (b) => b.textContent === L(action)
    )
  );
};
const failsTwice = async (): Promise<Element | null> => {
  offers(["docs", "docAsk"]);
  await tell({
    access: { manage: false, service: "available" },
    type: "agent_access",
  });
  await draw(<Question />);
  server.refused = "docAsk";
  await press(labeled("Ask"));
  await answer("ui.docs.docAsk.send");
  again().focus();
  await press(again());
  return document.querySelector('#root .sr-only[role="status"]');
};

describe("a question to the documents, on PostgreSQL", () => {
  it("has the keyboard in what it asks, and then where the answer comes", async () => {
    const region = await failsTwice();
    expect(document.activeElement?.textContent).toBe("Cancel");
    server.refused = undefined;
    await answer("ui.docs.docAsk.send");
    expect(document.activeElement).toBe(region);
    expect(region?.textContent).toBe(loaded("Answer"));
    expect(top().textContent).toContain("Next April");
  });

  it("stays in the field a tap on the button left it in", async () => {
    await failsTwice();
    await answer("ui.dialogs.cancel");
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    await press(again());
    await answer("ui.dialogs.cancel");
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it("goes back to the button once it isn't sent", async () => {
    const region = await failsTwice();
    await answer("ui.dialogs.cancel");
    expect(document.activeElement).toBe(again());
    expect(region?.textContent).toBe("");
    // As many times as it isn't.
    await press(again());
    expect(document.activeElement?.textContent).toBe("Cancel");
    await answer("ui.dialogs.cancel");
    expect(document.activeElement).toBe(again());
  });

  it("stays where it went before the question was given up", async () => {
    await failsTwice();
    const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
    elsewhere?.focus();
    await answer("ui.dialogs.cancel");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("goes back to the button when the question goes away by itself", async () => {
    await failsTwice();
    // What was asked about isn't the same any more.
    await tell({ type: "docs" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(again());
  });

  it.each(["Try again", "Ask"])(
    "isn't taken to the button by a tap on %s that didn't leave it there",
    async (tapped) => {
      const region = await failsTwice();
      // Sent, and lost again: the keyboard is where the answer would come.
      await answer("ui.docs.docAsk.send");
      expect(document.activeElement).toBe(region);
      await press(labeled(tapped));
      await answer("ui.dialogs.cancel");
      expect(document.activeElement).toBe(region);
    }
  );
});

// All that comes there is said by the place itself, which is heard as it changes.
const place = (): Element | null => document.querySelector(".answer-place");
const heard = (): string | undefined =>
  place()?.querySelector('[role="status"]')?.textContent;
const asks = async (): Promise<void> => {
  server.refused = "docAsk";
  await draw(<LeveSearch q="When does it renew?" tree={tree} />);
};

describe("a question in the Leve's files", () => {
  it("says each failure once, and the answer, with the keyboard there", async () => {
    await asks();
    const region = place()?.querySelector('[role="status"]');
    expect(heard()).toBe(`${REASON} Try again`);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    again().focus();
    server.held = "docAsk";
    await press(again());
    expect(heard()).toBe(L("ui.leve.folder.readingTheFiles"));
    expect(document.activeElement).toBe(place());
    await letGo();
    expect(heard()).toBe(`${REASON} Try again`);
    again().focus();
    await comes();
    expect(heard()).toBe("Next April");
    expect(region?.isConnected).toBeTruthy();
    expect(document.activeElement).toBe(place());
    expect(place()?.getAttribute("aria-label")).toBe("Answer");
  });

  it("leaves the keyboard where it went meanwhile", async () => {
    await asks();
    again().focus();
    server.held = "docAsk";
    await comes();
    const elsewhere = document.querySelector<HTMLElement>("#elsewhere");
    elsewhere?.focus();
    await letGo();
    expect(heard()).toBe("Next April");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("looks as it did", async () => {
    await asks();
    expect(drawn()).toContain(
      `<p class="lv-calm">${REASON} <button class="lv-link">Try again</button></p>`
    );
  });
});
