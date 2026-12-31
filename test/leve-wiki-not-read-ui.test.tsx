// What the team knows, in Leve, when the wiki doesn't come (Files.tsx and
// WikiPage.tsx, in src/renderer/src/components/leve): a page that couldn't be
// read never reads as one that is gone, nor the list as one with no pages. Each
// says that it couldn't, and asks again there. The real screens and store, with
// the server replaced at the RPC boundary. Every page is made up.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  FailedError,
  NoAnswer,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { WikiPage } from "../src/shared/types";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
// linkedom has no focus of its own.
let active: unknown = null;
const focusOn = (el: unknown): void => {
  active = el;
};
Object.defineProperty(document, "activeElement", { get: () => active });
Object.assign(window.HTMLElement.prototype, {
  focus(this: unknown) {
    focusOn(this);
  },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  window,
});

const PAGE: WikiPage = {
  backlinks: [],
  body: "The yearly plan costs ten.",
  file: "",
  hash: "hash-of-the-copy",
  kind: "Topic",
  links: [],
  meta: {},
  missing: [],
  summary: "What each plan costs.",
  title: "Prices",
  updatedAt: 1,
  updatedBy: "me",
};
const wikiOf = (...titles: string[]): Result<"wiki"> => ({
  dir: "",
  findings: 0,
  graph: { edges: [], nodes: [] },
  kinds: [],
  log: [],
  pages: titles.map((title, i) => ({
    kind: "Topic",
    summary: "",
    title,
    updatedAt: i + 1,
    updatedBy: "me",
  })),
  pending: 0,
  recent: [],
  server: true,
  sources: 0,
});

let emit: (e: CoreEvent) => void = noop;
type Answers = { [M in Method]?: () => Promise<Result<M>> };
let answers: Answers = {};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ..._params: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await answer();
  },
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));
const { createRoot } = await import("react-dom/client");
const { Files } = await import("../src/renderer/src/components/leve/Files");
const store = await import("../src/renderer/src/store");

type View = Parameters<typeof store.navigate>[0];
interface Screen {
  comes: () => void;
  comesEmpty: () => void;
  couldnt: string;
  empty: string;
  method: "wiki" | "wikiPage";
  name: string;
  screen: string;
  shows: string;
  view: View;
}
const SCREENS: Screen[] = [
  {
    comes: () => {
      answers.wikiPage = async () => await Promise.resolve(PAGE);
    },
    comesEmpty: () => {
      answers.wikiPage = async () => await Promise.resolve(null);
    },
    couldnt: "I couldn't open this page.",
    empty: "This page no longer exists.",
    method: "wikiPage",
    name: "Prices",
    screen: "a page",
    shows: "The yearly plan costs ten.",
    view: { kind: "wiki", title: "Prices" },
  },
  {
    comes: () => {
      answers.wiki = async () =>
        await Promise.resolve(wikiOf("Prices", "Coupons"));
    },
    comesEmpty: () => {
      answers.wiki = async () => await Promise.resolve(wikiOf());
    },
    couldnt: "I couldn't open the pages.",
    empty: "No pages yet.",
    method: "wiki",
    name: "Pages",
    screen: "the list of pages",
    shows: "Coupons",
    view: { kind: "arquivos", tab: "sabe" },
  },
];

// Whatever was asked meanwhile is answered and drawn.
const settled = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
let root: Root;
beforeEach(async () => {
  active = null;
  answers = {
    snapshot: async () =>
      await Promise.resolve(
        postgresSnapshot(
          {
            agents: [],
            boardReplies: [],
            conversations: [],
            former: [],
            managesAgents: true,
            messages: [],
            pendingDms: [],
            people: [{ about: "", id: "me", name: "Alex", role: "owner" }],
            you: "me",
          },
          {
            installation: "Team",
            methods: [],
            name: "Alex",
            prefs: { language: "en" },
          }
        )
      ),
  };
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    await store.start();
  });
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
});

const go = async (view: View): Promise<void> => {
  await settled(() => {
    store.navigate(view);
    root.render(<Files tab="sabe" />);
  });
};
// The wiki changed, so what is on the screen is read again.
const changed = async (): Promise<void> => {
  await settled(() => {
    emit({ type: "wiki" });
  });
};
const text = (): string => document.body.textContent ?? "";
const alerts = (): (string | null)[] =>
  [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
const tryAgain = async (): Promise<void> => {
  const button = document.querySelector<HTMLButtonElement>(
    '[role="alert"] button'
  );

  expect(button?.textContent).toBe("Try again");

  await settled(() => {
    button?.focus();
    button?.click();
  });
};
const failing = (why: Error) => async (): Promise<never> =>
  await Promise.reject(why);
// In the language of whoever reads, which is only known once the store starts.
const lost = async (): Promise<never> =>
  await Promise.reject(new NoAnswer(L("ui.rpc.notAnswered")));

describe.each(SCREENS)(
  "$screen in Leve",
  ({ comes, comesEmpty, couldnt, empty, method, name, shows, view }) => {
    const SAID = `${couldnt} Try again`;

    it("says that it couldn't open, never that there is nothing, and comes when asked again", async () => {
      answers[method] = lost;
      await go(view);

      expect(alerts()).toStrictEqual([SAID]);
      expect(text()).not.toContain(empty);

      await tryAgain();

      expect(alerts()).toStrictEqual([SAID]);
      expect(text()).not.toContain(empty);

      comes();
      await tryAgain();

      expect(alerts()).toStrictEqual([]);
      expect(text()).toContain(shows);
    });

    it.each([
      { answer: comes, came: `Loaded: ${name}.`, when: "it comes" },
      {
        answer: comesEmpty,
        came: `${name}. Nothing here yet.`,
        when: "there is nothing",
      },
    ])(
      "keeps the keyboard there, and says so to a screen reader, when $when",
      async ({ answer, came }) => {
        answers[method] = lost;
        await go(view);
        answer();
        await tryAgain();
        const said = document.querySelector('[role="status"]');

        expect(said?.textContent).toBe(came);
        expect(active).toBe(said);
      }
    );

    it.each([
      { answer: comes, came: `Loaded: ${name}.`, when: "it comes" },
      {
        answer: comesEmpty,
        came: `${name}. Nothing here yet.`,
        when: "there is nothing",
      },
    ])(
      "keeps the keyboard there too when there was nothing before it failed, and $when",
      async ({ answer, came }) => {
        comesEmpty();
        await go(view);
        answers[method] = lost;
        await changed();
        answer();
        await tryAgain();
        const said = document.querySelector('[role="status"]');

        expect(said?.textContent).toBe(came);
        expect(active).toBe(said);
      }
    );

    it.each<{ fails: () => Promise<never>; says: string; when: string }>([
      {
        fails: failing(new FailedError("The disk is full.")),
        says: " The disk is full.",
        when: "the server couldn't",
      },
      {
        fails: lost,
        says: "",
        when: "no answer comes",
      },
    ])(
      "keeps what was on the screen when $when, until it is read again",
      async ({ fails, says }) => {
        comes();
        await go(view);
        answers[method] = fails;
        await changed();

        expect(text()).toContain(shows);
        expect(alerts()).toStrictEqual([`${couldnt}${says} Try again`]);

        comes();
        await changed();

        expect(text()).toContain(shows);
        expect(alerts()).toStrictEqual([]);
      }
    );

    it("takes away what was on the screen when the server refuses, and says why", async () => {
      comes();
      await go(view);
      answers[method] = failing(new RpcRejection("You can't see the wiki."));
      await changed();

      expect(text()).not.toContain(shows);
      expect(text()).not.toContain(empty);
      expect(alerts()).toStrictEqual([
        `${couldnt} You can't see the wiki. Try again`,
      ]);
    });

    it("still says that there is nothing when the server says so", async () => {
      comesEmpty();
      await go(view);

      expect(text()).toContain(empty);
      expect(alerts()).toStrictEqual([]);

      // It may have been written meanwhile: nobody knows until it is read.
      answers[method] = lost;
      await changed();

      expect(text()).not.toContain(empty);
      expect(alerts()).toStrictEqual([SAID]);
    });
  }
);

test("lists first the page that changed last", async () => {
  answers.wiki = async () => await Promise.resolve(wikiOf("Prices", "Coupons"));
  await go({ kind: "arquivos", tab: "sabe" });
  const titles = [...document.querySelectorAll(".lv-pages .lv-file strong")];

  expect(titles.map((el) => el.textContent)).toStrictEqual([
    "Coupons",
    "Prices",
  ]);
});
