// With dictation off, the microphone opens a balloon that offers to turn it on.
// One click opens it and another closes it, with the mouse or the keyboard, in the
// four places that have the microphone. The real screens, with the microphone
// itself and the server replaced.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act, useEffect } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  tucano: { onNavigate: noop, viewing: noop },
});
Object.assign(window.HTMLElement.prototype, {
  animate: noop,
  getBoundingClientRect: () => ({ height: 0, left: 0, top: 0, width: 0 }),
  scrollIntoView: noop,
});
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    observe = noop;
    unobserve = noop;
    disconnect = noop;
  },
  addEventListener: window.addEventListener.bind(window),
  cancelAnimationFrame: clearTimeout,
  document,
  getComputedStyle: () => ({ transform: "none" }),
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  removeEventListener: window.removeEventListener.bind(window),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});
const { focus, press } = keyboardOf({ document, window });
focusShows(window, () => true);

type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  harnessMcps: () => [],
  localSkills: () => [],
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [],
        boardReplies: [],
        conversations: [
          { id: "ch", kind: "channel", members: [], name: "sales" },
        ],
        former: [],
        managesAgents: true,
        memories: [],
        messages: [],
        pendingDms: [],
        people: [{ about: "", id: "ana", name: "Ana", role: "owner" }],
        you: "ana",
      },
      { installation: "Casa", methods: [], name: "Ana", prefs: {} }
    );
    const { settings } = snapshot;
    // An AI is ready, so the introduction goes on to its question.
    const claude = { installed: true, loggedIn: true, route: "plan" as const };
    return {
      ...snapshot,
      settings: { ...settings, engines: { ...settings.engines, claude } },
    };
  },
  testEngine: () => ({ message: "ok", ok: true, seconds: 1 }),
  voiceStatus: () => ({ ready: false }),
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    // Nothing here waits for what has no answer.
    return answer === undefined
      ? await new Promise<never>(noop)
      : await Promise.resolve(answer(params!));
  },
  connect: async () => {
    await Promise.resolve();
  },
  disconnect: noop,
}));
vi.mock(import("../src/renderer/src/voice"), async (original) => ({
  ...(await original()),
  canRecord: () => true,
}));
// The opening animation: over at once.
vi.mock(import("../src/renderer/src/components/Splash"), () => ({
  Splash: ({ onDone }: { onDone: () => void }): ReactNode => {
    useEffect(onDone, [onDone]);
    return null;
  },
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { Composer } =
  await import("../src/renderer/src/components/Conversation");
const { AskCard } = await import("../src/renderer/src/components/Decisions");
const { Intro } = await import("../src/renderer/src/components/Intro");
const { Home } = await import("../src/renderer/src/components/leve/Home");

const mic = (): Element | undefined =>
  [...document.querySelectorAll(".voice-btn")][0];
const button = (label: string): Element | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === label
  );
// Whether the balloon is open, as the button says it too.
const isOffered = (): boolean => {
  const isShown = document.querySelectorAll(".voice-pop").length > 0;
  expect(mic()?.getAttribute("aria-expanded")).toBe(String(isShown));
  return isShown;
};

let root: Root;
let now = 0;
// `count`: which click of the same burst it is, as the browser tells it.
const click = async (el: Element | undefined, count = 1): Promise<void> => {
  expect(el).toBeDefined();
  now += count > 1 ? 200 : 1000;
  const at = {
    clientX: 100,
    clientY: 100,
    detail: count,
    pointerId: 1,
    pointerType: "mouse",
    timeStamp: now,
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "click"]) {
    // oxlint-disable-next-line no-await-in-loop -- One after the other, as a browser tells them.
    await act(async () => {
      el!.dispatchEvent(
        Object.assign(
          new window.Event(type, { bubbles: true, cancelable: true }),
          at
        )
      );
      await settled();
    });
  }
};

interface Place {
  // The buttons that lead to it.
  first?: () => string[];
  page: ReactNode;
  where: string;
}
const PLACES: Place[] = [
  {
    page: <Composer conversationId="ch" members={[]} placeholder="" />,
    where: "the message field",
  },
  {
    page: (
      <AskCard
        badge=""
        id="card"
        mode="answer"
        questions={[{ kind: "text", question: "Why?" }]}
      />
    ),
    where: "a card with a question",
  },
  { page: <Home />, where: "the first screen of Leve" },
  {
    first: () => [L("ui.intro.getStarted"), L("ui.intro.continue")],
    page: <Intro />,
    where: "the introduction",
  },
];

beforeEach(() => {
  setLang("pt");
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await settled();
  });
});

describe.each(PLACES)(
  "The microphone of $where, with dictation off",
  ({ first, page }) => {
    beforeEach(async () => {
      await act(async () => {
        await store.start();
      });
      await act(async () => {
        root.render(page);
        await settled();
      });
      for (const label of first?.() ?? []) {
        // oxlint-disable-next-line no-await-in-loop -- Each one leads to the next.
        await click(button(label));
      }
    });

    it("opens the balloon with a click, and closes it with another", async () => {
      await click(mic());
      expect(isOffered()).toBeTruthy();
      await click(mic());
      expect(isOffered()).toBeFalsy();
      await click(mic());
      expect(isOffered()).toBeTruthy();
      // Also the second of a double click.
      await click(mic(), 2);
      expect(isOffered()).toBeFalsy();
    });

    it.each(["Enter", " "])("does the same with the key %j", async (key) => {
      await focus(mic());
      await press(key);
      expect(isOffered()).toBeTruthy();
      await press(key);
      expect(isOffered()).toBeFalsy();
    });
  }
);
