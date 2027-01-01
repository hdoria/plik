// A new card of a team's board, or a new comment on one, asked for again after
// its answer was lost, from the page (src/renderer/src/made-once.ts), to a
// server that keeps receipts as PostgreSQL's does and to one from before them.
// The store is the page's own, so the board is what a person sees. Everything is
// made up, and nothing leaves the test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import type { CoreEvent, Method, Params } from "../src/shared/rpc";
import type { TeamBoardCard, TeamCardComment } from "../src/shared/team-board";
import { Gate } from "./helpers/gate";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
// What a text area starts with, which linkedom doesn't have.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: HTMLElement) {
    return this.textContent;
  },
  set(this: HTMLElement, text: string) {
    this.textContent = text;
  },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  addEventListener: window.addEventListener.bind(window),
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  removeEventListener: window.removeEventListener.bind(window),
  window,
});
Object.assign(document, { activeElement: null, oninput: null });
Object.assign(window, {
  tucano: { onNavigate: () => {}, viewing: () => {} },
});

type SentCard = Params<"saveTeamCard">;
type SentComment = Params<"saveTeamCardComment">;
type Tell = (event: CoreEvent) => void;
const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn<(method: Method, params?: unknown) => Promise<unknown>>(),
}));
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: rpc as never,
  connect: async (_tell: Tell) => {
    await Promise.resolve();
  },
}));
const { createRoot } = await import("react-dom/client");
const { getState, navigate, start } = await import("../src/renderer/src/store");
const { setServed } = await import("../src/renderer/src/served");
const { TeamBoardPage } =
  await import("../src/renderer/src/components/TeamBoard");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");
const { L } = await import("../src/shared/lang");

const METHODS: Method[] = [
  "saveTeamCard",
  "saveTeamCardComment",
  "snapshot",
  "teamBoard",
  "teamBoards",
];
const TEXT = "Ask for the price";
const CARD_GONE = L("core.postgresTeamBoard.cardMadeAndGone");
const COMMENT_GONE = L("core.postgresTeamBoard.commentMadeAndGone");
const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;

// Something kept in a place: a card on a board, a comment on a card.
interface Kept<T> {
  one: T;
  place: string;
}
// The boards as the server has them, and what each request with an id made.
let cards: Kept<TeamBoardCard>[] = [];
let comments: Kept<TeamCardComment>[] = [];
let receipts = new Map<string, { content: string; made: string }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests, in order: made with the answer lost, or
// refused with nothing made.
let next: ("lost" | "refused" | undefined)[] = [];
let answered = 0;

const make = <T extends { id: string }>(
  kept: Kept<T>[],
  { asked, gone }: { asked: { clientId?: string }; gone: string },
  place: string,
  drawn: (id: string) => T
): T => {
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  const { clientId, ...sent } = asked;
  const content = JSON.stringify(sent);
  const before =
    knowsIds && clientId !== undefined ? receipts.get(clientId) : undefined;
  if (before !== undefined && before.content !== content) {
    throw new RpcRejection("Another content.");
  }
  let id = before?.made;
  if (id === undefined) {
    count += 1;
    id = `n${count}`;
    kept.push({ one: drawn(id), place });
    if (clientId !== undefined) {
      receipts.set(clientId, { content, made: id });
    }
  }
  const found = kept.find(({ one }) => one.id === id);
  if (found === undefined) {
    throw new Refused(gone, "not-found");
  }
  if (fate === "lost") {
    throw new NoAnswer("No answer.");
  }
  return found.one;
};

const sentTo = <T,>(method: Method): T[] =>
  rpc.mock.calls.flatMap(([asked, params]) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the method says what goes with it
    asked === method ? [params as T] : []
  );
const sentCards = (): SentCard[] => sentTo<SentCard>("saveTeamCard");
const sentComments = (): SentComment[] =>
  sentTo<SentComment>("saveTeamCardComment");
const ids = (): (string | undefined)[] =>
  [...sentCards(), ...sentComments()].map(({ clientId }) => clientId);
const said = (): (string | undefined)[] =>
  getState().toasts.map(({ text }) => text);

// The cards made here, apart from the ones that were there.
const made = (): Kept<TeamBoardCard>[] =>
  cards.filter(({ one }) => one.id.startsWith("n"));

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
// However long the computer takes to get there.
const until = async (what: string, ok: () => boolean): Promise<void> => {
  const end = Date.now() + 15_000;
  while (!ok()) {
    if (Date.now() > end) {
      throw new Error(`${what} never happened`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other
    await settle();
  }
};
const find = (selector: string): HTMLElement => {
  const found = host.querySelector<HTMLElement>(selector);
  if (found === null) {
    throw new Error(`nothing matches ${selector}`);
  }
  return found;
};
const texts = (selector: string): string[] =>
  [...host.querySelectorAll(selector)].map((el) => el.textContent);
const fire = async (selector: string, type: string): Promise<void> => {
  find(selector).dispatchEvent(
    new window.Event(type, { bubbles: true, cancelable: true })
  );
  await settle();
};
const typed = (selector: string): unknown =>
  Reflect.get(find(selector), "value");
const write = async (selector: string, text: string): Promise<void> => {
  const el = find(selector);
  if (!el.hasAttribute("type")) {
    el.setAttribute("type", "text");
  }
  // React writes the value itself, so the new one goes in under it.
  Reflect.set(Reflect.getPrototypeOf(el) ?? el, "value", text, el);
  await fire(selector, "input");
};
// As the person asks for it: what was typed is still there when it failed.
const ask = async (
  form: string,
  field: string,
  text: string
): Promise<void> => {
  if (typed(`${form} ${field}`) !== text) {
    await write(`${form} ${field}`, text);
  }
  await fire(form, "submit");
  await until("the answer", () => answered === ids().length);
  await settle();
};
const NEW_CARD = ".bd-add input";
const NEW_COMMENT = ".tb-say textarea";
const askCard = async (text = TEXT): Promise<void> => {
  await ask(".bd-add", "input", text);
};
const askComment = async (text = TEXT): Promise<void> => {
  await ask(".tb-say", "textarea", text);
};

const leave = async (): Promise<void> => {
  root.unmount();
  await settle();
};
const open = async (team = "sales", card?: string): Promise<void> => {
  root = createRoot(host);
  navigate({ kind: "board", team });
  root.render(<TeamBoardPage card={undefined} id={team} />);
  await until("the board", () => host.querySelector(".bd-add") !== null);
  if (card !== undefined) {
    await fire(`[data-card="${card}"]`, "click");
    await until("the card", () => host.querySelector(".tb-say") !== null);
  }
};
const goTo = async (team: string, card?: string): Promise<void> => {
  await leave();
  await open(team, card);
};
const signOut = (): void => {
  closeWithAccess(root);
  window.dispatchEvent(new window.Event("tucano:signed-out"));
};

const cardOf = (id: string, title: string): TeamBoardCard => ({
  columnId: "todo",
  createdAt: count,
  id,
  title,
});
const boardOf = ({ card, team }: Params<"teamBoard">): unknown => {
  const there = cards.filter(({ place }) => place === team);
  return {
    cards: there.map(({ one }) => one),
    columns: [{ id: "todo", starting: "todo" }],
    id: team,
    name: team,
    people: ["ana"],
    right: "cards",
    ...(there.some(({ one }) => one.id === card)
      ? {
          open: {
            comments: comments
              .filter(({ place }) => place === card)
              .map(({ one }) => one),
            id: card,
          },
        }
      : {}),
  };
};
const save = (method: Method, params: unknown): unknown => {
  if (method === "saveTeamCard") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the method says what goes with it
    const asked = params as SentCard;
    if (asked.card.id !== undefined) {
      return cards.find(({ one }) => one.id === asked.card.id)?.one;
    }
    return make(cards, { asked, gone: CARD_GONE }, asked.team, (id) =>
      cardOf(id, asked.card.title ?? "")
    );
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the method says what goes with it
  const asked = params as SentComment;
  if (asked.id !== undefined) {
    return comments.find(({ one }) => one.id === asked.id)?.one;
  }
  return make(comments, { asked, gone: COMMENT_GONE }, asked.card, (id) => ({
    createdAt: count,
    id,
    personId: "ana",
    text: asked.text,
  }));
};
const answer = async (method: Method, params: unknown): Promise<unknown> => {
  await Promise.resolve();
  if (method === "snapshot") {
    return {
      ...getState(),
      agents: [],
      conversations: [],
      former: [],
      messages: [],
      people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
      postgres: { methods: METHODS },
      since: {},
      you: "ana",
    };
  }
  if (method === "teamBoard") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the method says what goes with it
    return boardOf(params as Params<"teamBoard">);
  }
  if (method === "saveTeamCard" || method === "saveTeamCardComment") {
    try {
      return save(method, params);
    } finally {
      answered += 1;
    }
  }
  return method === "teamBoards" ? [] : undefined;
};
// The next request waits, on its way, until the gate opens.
const held = (): Gate => {
  const come = new Gate();
  rpc.mockImplementation(async (method, params) => {
    if (method === "saveTeamCard" || method === "saveTeamCardComment") {
      await come.passed();
    }
    return await answer(method, params);
  });
  return come;
};

rpc.mockImplementation(answer);
await start();

beforeEach(async () => {
  cards = [
    { one: cardOf("quote", "Quote"), place: "sales" },
    { one: cardOf("call", "Call"), place: "sales" },
    { one: cardOf("bill", "Bill"), place: "money" },
  ];
  comments = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  answered = 0;
  rpc.mockReset().mockImplementation(answer);
  getState().toasts.length = 0;
  setServed({ postgres: { methods: METHODS } });
  await open();
});
afterEach(async () => {
  signOut();
  await settle();
});

describe("a card asked for again on a team's board", () => {
  it("is one after a lost answer, and what was typed stays until it is known", async () => {
    next = ["lost", "refused", "lost"];
    await askCard();
    expect(said()).toContain("No answer.");
    expect(typed(NEW_CARD)).toBe(TEXT);
    // A no to the second try says nothing of the first.
    await askCard();
    expect(said()).toContain("No room.");
    await askCard();
    expect(typed(NEW_CARD)).toBe(TEXT);
    await askCard();
    expect(typed(NEW_CARD)).toBe("");
    expect(sentCards()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(sentCards()[0]).toMatchObject({
      card: { title: TEXT },
      team: "sales",
    });
    expect(made()).toHaveLength(1);
    expect(texts(".bd-c-title")).toStrictEqual(["Quote", "Call", TEXT]);
  });

  it("is the same request on the board opened again", async () => {
    next = ["lost"];
    await askCard();
    await goTo("sales");
    await askCard();
    expect(made()).toHaveLength(1);
  });

  it("is another when it is asked for again on purpose", async () => {
    await askCard();
    await askCard();
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(made()).toHaveLength(2);
  });

  it("is another on another team's board or with other words, and the first again when back", async () => {
    next = ["lost", "lost", "lost"];
    await askCard();
    await askCard(`${TEXT} today`);
    await goTo("money");
    await askCard();
    await goTo("sales");
    await askCard();
    const [first, words, team, again] = ids();
    expect(new Set([first, words, team])).toHaveProperty("size", 3);
    expect(again).toBe(first);
    expect(made().map(({ place }) => place)).toStrictEqual([
      "sales",
      "sales",
      "money",
    ]);
  });

  it("isn't made again once deleted: the person is told, and asking once more makes another", async () => {
    next = ["lost"];
    await askCard();
    cards = cards.filter(({ one }) => !one.id.startsWith("n"));
    await askCard();
    expect(said()).toContain(CARD_GONE);
    expect(typed(NEW_CARD)).toBe(TEXT);
    expect(made()).toStrictEqual([]);
    await askCard();
    expect(typed(NEW_CARD)).toBe("");
    expect(made()).toHaveLength(1);
  });

  it("goes once when it is asked for on the board opened again while on its way", async () => {
    const come = held();
    await write(NEW_CARD, TEXT);
    await fire(".bd-add", "submit");
    await goTo("sales");
    await write(NEW_CARD, TEXT);
    await fire(".bd-add", "submit");
    come.open();
    await until("both heard", () => typed(NEW_CARD) === "");
    expect(sentCards()).toHaveLength(1);
    expect(made()).toHaveLength(1);
  });

  it("works as before with a server that doesn't know the id", async () => {
    knowsIds = false;
    next = ["lost"];
    await askCard();
    await askCard();
    expect(typed(NEW_CARD)).toBe("");
    expect(made()).toHaveLength(2);
  });

  it("goes without an id when it is a change to one that is there", async () => {
    await goTo("sales", "quote");
    await write(".bd-side textarea", "By email");
    await fire(".bd-side textarea", "focusout");
    await until("the change", () => sentCards().length === 1);
    expect(sentCards()[0]?.card).toMatchObject({ id: "quote" });
    expect(sentCards()[0]).not.toHaveProperty("clientId");
  });
});

describe("a comment asked for again on a card of a team's board", () => {
  beforeEach(async () => {
    await goTo("sales", "quote");
  });

  it("is one after a lost answer, and what was typed stays until it is known", async () => {
    next = ["lost", "refused", "lost"];
    await askComment();
    expect(said()).toContain("No answer.");
    expect(typed(NEW_COMMENT)).toBe(TEXT);
    await askComment();
    expect(said()).toContain("No room.");
    await askComment();
    expect(typed(NEW_COMMENT)).toBe(TEXT);
    await askComment();
    expect(typed(NEW_COMMENT)).toBe("");
    expect(sentComments()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(comments).toHaveLength(1);
    expect(texts("[data-comment] p")).toStrictEqual([TEXT]);
  });

  it("is the same request on the card opened again, on the board opened again", async () => {
    next = ["lost"];
    await askComment();
    await goTo("sales", "quote");
    await askComment();
    expect(comments).toHaveLength(1);
  });

  it("is the same request with spaces the server doesn't keep", async () => {
    next = ["lost", "lost"];
    await askComment();
    await askComment(` ${TEXT} `);
    expect(new Set(ids())).toHaveProperty("size", 1);
  });

  it("is another when it is asked for again on purpose", async () => {
    await askComment();
    await askComment();
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(comments).toHaveLength(2);
  });

  it("is another on another card with the same words, and the first again when back", async () => {
    next = ["lost", "lost"];
    await askComment();
    await goTo("sales", "call");
    await askComment();
    await goTo("sales", "quote");
    await askComment();
    const [first, second, again] = ids();
    expect(second).not.toBe(first);
    expect(again).toBe(first);
    expect(comments.map(({ place }) => place)).toStrictEqual(["quote", "call"]);
  });

  it("is another on a card of another team", async () => {
    next = ["lost"];
    await askComment();
    // The same id there: the team is what tells them apart.
    cards.push({ one: cardOf("quote", "Quote"), place: "money" });
    await goTo("money", "quote");
    await askComment();
    expect(new Set(ids())).toHaveProperty("size", 2);
  });

  it("isn't made again once deleted: the person is told, and asking once more makes another", async () => {
    next = ["lost"];
    await askComment();
    comments = [];
    await askComment();
    expect(said()).toContain(COMMENT_GONE);
    expect(typed(NEW_COMMENT)).toBe(TEXT);
    expect(comments).toStrictEqual([]);
    await askComment();
    expect(typed(NEW_COMMENT)).toBe("");
    expect(comments).toHaveLength(1);
  });

  it("goes without an id when it is a change to one that is there", async () => {
    await askComment();
    await fire("[data-comment] .text-btn", "click");
    await write("[data-comment] textarea", "By Monday");
    await fire("[data-comment] form", "submit");
    await until("the change", () => sentComments().length === 2);
    expect(sentComments()[1]).toMatchObject({ id: "n1", was: TEXT });
    expect(sentComments()[1]).not.toHaveProperty("clientId");
  });
});

describe("what was asked for on a team's board, once signed out", () => {
  it("leaves nothing for whoever signs in next, also when its answer is lost after", async () => {
    next = ["lost", "lost", "lost", "lost"];
    await askCard();
    await goTo("sales", "quote");
    await askComment();
    const come = held();
    await write(NEW_CARD, TEXT);
    await fire(".bd-add", "submit");
    await fire(".tb-say", "submit");
    signOut();
    come.open();
    await until("the answers", () => answered === ids().length);
    const cardsBefore = sentCards().map(({ clientId }) => clientId);
    const commentsBefore = sentComments().map(({ clientId }) => clientId);
    expect(new Set(cardsBefore)).toHaveProperty("size", 1);
    expect(new Set(commentsBefore)).toHaveProperty("size", 1);
    expect([cardsBefore.length, commentsBefore.length]).toStrictEqual([2, 2]);
    await open("sales", "quote");
    await askCard();
    await askComment();
    expect(cardsBefore).not.toContain(sentCards().at(-1)?.clientId);
    expect(commentsBefore).not.toContain(sentComments().at(-1)?.clientId);
  });
});
