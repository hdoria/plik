// Which of an agent's proposals someone closed or decided
// (components/PostgresToolApprovals.tsx), by conversation, for the account that
// did: a card they closed doesn't come back over the field, and one they decided
// says there how it ended.
//
// They last while the page is open. On a server it starts over by itself to
// reconnect (src/server's bridge): for that moment, and for any other reload,
// they are kept in this tab, as what was written over a proposal is
// (proposal-drafts.ts), and come back once, to the same account only. Nothing
// but ids goes there: not what a proposal says, nor how it ended.
import { TAB_TEXTS } from "../../shared/tab-texts";
import { sessionScope } from "./session";
import { getState } from "./store";

// The newest proposal on the list as one they decided ended. When it was asked
// for isn't an id: after a reload, the list says it.
export interface Newest {
  createdAt?: number;
  id: string;
}
export interface Cards {
  // Theirs to be told of, the last they decided first, with the newest one once
  // it has ended.
  decided: ReadonlyMap<string, Newest | undefined>;
  // Closed, or that gave way to a newer one.
  past: ReadonlySet<string>;
}

const KEY = TAB_TEXTS.proposalCards;
const NONE: Cards = { decided: new Map(), past: new Set() };
// What goes through a reload: the conversations they were in last and, of each,
// the first cards, which are the last they decided and, of those that are over,
// the newest: an older one has no card to come back while a newer one is listed.
const KEPT_CONVERSATIONS = 40;
const KEPT_CARDS = 20;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string";

// An earlier version of the page may have written what this one reads.
const readCards = (v: unknown): Cards => {
  const { decided, past } = isObject(v) ? v : {};
  return {
    decided: new Map(
      Object.entries(isObject(decided) ? decided : {}).map(([id, newest]) => [
        id,
        isId(newest) ? { id: newest } : undefined,
      ])
    ),
    past: new Set(Array.isArray(past) ? past.filter(isId) : []),
  };
};

const idsOf = ({ decided, past }: Cards) => ({
  decided: Object.fromEntries(
    [...decided]
      .slice(0, KEPT_CARDS)
      .map(([id, newest]) => [id, newest?.id ?? null] as const)
  ),
  past: [...past].slice(0, KEPT_CARDS),
});

const accountNow = (): string =>
  JSON.stringify([sessionScope(), getState().you]);

// By account, and in each by conversation, the last they were in at the end.
const cards = new Map<string, Map<string, Cards>>();
let stashed = true;
// Until this page goes, which is a moment after it hears that this device was
// signed out. Signing in again opens another page, which starts without this.
let signedOut = false;

// What the last reload kept, once the page knows who it is (App.tsx). Someone
// else's goes unread.
export function restoreProposalCards(): void {
  if (!stashed || getState().you === "") {
    return;
  }
  stashed = false;
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const kept: unknown = JSON.parse(raw ?? "null");
    if (
      isObject(kept) &&
      kept.account === accountNow() &&
      isObject(kept.cards)
    ) {
      cards.set(
        accountNow(),
        new Map(
          Object.entries(kept.cards).map(([id, held]) => [id, readCards(held)])
        )
      );
    }
  } catch {
    // Nothing kept, or storage is off: the page starts without them.
  }
}

function mine(): Map<string, Cards> {
  restoreProposalCards();
  const account = accountNow();
  const held = cards.get(account) ?? new Map<string, Cards>();
  cards.set(account, held);
  return held;
}

export const cardsIn = (conversationId: string): Cards =>
  mine().get(conversationId) ?? NONE;

// The only way in, so a page that was signed out has none to stash either.
export const keepCards = (
  conversationId: string,
  change: Partial<Cards>
): void => {
  if (signedOut) {
    return;
  }
  const next = { ...cardsIn(conversationId), ...change };
  mine().delete(conversationId);
  if (next.decided.size > 0 || next.past.size > 0) {
    mine().set(conversationId, next);
  }
};

// Before the page reloads: this account's only.
export function stashProposalCards(): void {
  if (getState().you === "") {
    return;
  }
  const kept = [...mine()].slice(-KEPT_CONVERSATIONS);
  try {
    if (kept.length === 0) {
      sessionStorage.removeItem(KEY);
      return;
    }
    const ids = kept.map(([id, held]) => [id, idsOf(held)] as const);
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ account: accountNow(), cards: Object.fromEntries(ids) })
    );
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload.
  }
}

// This device was signed out: nothing of what they closed or decided stays in it.
export function forgetProposalCards(): void {
  signedOut = true;
  stashed = false;
  cards.clear();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
}
