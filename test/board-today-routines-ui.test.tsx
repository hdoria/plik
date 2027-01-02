// The board's "to do" lists the routines that still run today: to midnight of
// the calendar, also on the day the clocks change, which has 23 or 25 hours.
// The real store, with the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Agent, Routine } from "../src/shared/types";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
Object.assign(window.HTMLElement.prototype, {
  animate: noop,
  getBoundingClientRect: () => ({ height: 0, left: 0, top: 0, width: 0 }),
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  addEventListener: noop,
  document,
  getComputedStyle: () => ({ transform: "none" }),
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  removeEventListener: noop,
  window,
});

const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "lia",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};
const routine = (name: string, nextAt: number): Routine => ({
  agentId: "lia",
  conversationId: "dm",
  createdAt: 1,
  enabled: true,
  id: name,
  name,
  nextAt,
  prompt: "",
  schedule: { days: [], time: "00:00" },
});

let routines: Routine[] = [];
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  snapshot: () => {
    const { postgres: _, ...snapshot } = postgresSnapshot(
      {
        agents: [LIA],
        boardReplies: [],
        conversations: [
          {
            id: "dm",
            kind: "dm",
            members: ["lia"],
            name: "lia",
            owner: "ana",
          },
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
    return { ...snapshot, routines };
  },
  tasks: () => [],
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await Promise.resolve(answer(params!));
  },
  connect: async () => {
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { BoardPage } = await import("../src/renderer/src/components/Board");

const HOUR = 3_600_000;
const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
let root: Root;

// What the board lists as today's when it opens at `now`.
const listed = async (now: number): Promise<string[]> => {
  vi.setSystemTime(now);
  await act(async () => {
    await store.start();
    root.render(<BoardPage />);
    await settled();
  });
  return [...document.querySelectorAll(".bd-card.routine .bd-c-title")].map(
    (title) => title.textContent
  );
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  root = createRoot(document.querySelector("#root")!);
});
// Named, not deleted: on Windows, Node keeps the last zone when TZ goes away.
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await settled();
  });
  vi.useRealTimers();
  process.env.TZ = zone;
});

// `day` is [month, day] of 2026, with the month from 0, as Date takes it.
describe.each([
  {
    begins: 0,
    day: [2, 8],
    hours: 23,
    title: "a day of 23 hours",
    tz: "America/New_York",
  },
  {
    begins: 0,
    day: [10, 1],
    hours: 25,
    title: "a day of 25 hours",
    tz: "America/New_York",
  },
  {
    begins: 0,
    day: [8, 5],
    hours: 24,
    title: "the day before one that begins at 1:00",
    tz: "America/Santiago",
  },
  {
    begins: 1,
    day: [8, 6],
    hours: 23,
    title: "a day that begins at 1:00",
    tz: "America/Santiago",
  },
  {
    begins: 0,
    day: [2, 8],
    hours: 24,
    title: "a day like any other",
    tz: "America/Sao_Paulo",
  },
] as const)(
  "on $title, in $tz",
  ({ begins, day: [month, date], hours, tz }) => {
    const at = (day: number, hour = 0, minute = 0): number =>
      new Date(2026, month, date + day, hour, minute).getTime();

    it.each([
      ["as it begins", begins, 1],
      ["at noon", 12, 0],
      ["at its end", 23, 29],
    ] as const)("lists %s what runs to midnight", async (_, hour, minute) => {
      process.env.TZ = tz;
      // Without the change of the clocks, the rest would prove nothing.
      expect(new Date(at(0)).getHours()).toBe(begins);
      expect((at(1) - at(0)) / HOUR).toBe(hours);

      routines = [
        routine("00:30 tomorrow", at(1, 0, 30)),
        routine("midnight", at(1)),
        routine("23:30 today", at(0, 23, 30)),
      ];

      await expect(listed(at(0, hour, minute))).resolves.toStrictEqual([
        "23:30 today",
        "midnight",
      ]);
    });
  }
);
