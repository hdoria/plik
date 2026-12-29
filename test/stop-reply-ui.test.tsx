// Stop, on each of the answers on their way in a conversation (components/ReplyRows.tsx). With one stopped, the other
// takes its place at once, and the second click of a double click, or tap of a double tap, would stop that one too.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentReplyView } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import { AGAIN, fingerOf, LATER } from "./helpers/finger";

type Answers = {
  [M in Method]?: () => Result<M> | Promise<Result<M>>;
};
let answers: Answers = {};
const asked = vi.fn<(params: unknown) => void>();
async function fakeCall<M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  asked(params);
  return await Promise.resolve(answer());
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));
const { window, document } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  window,
});
const { createRoot } = await import("react-dom/client");
const { setServed } = await import("../src/renderer/src/served");
const { agentNews, setAgentAccess } =
  await import("../src/renderer/src/postgres-agents");
const { ReplyRows } = await import("../src/renderer/src/components/ReplyRows");
const finger = fingerOf({ document, window });

const reply = (id: string, more: object = {}): AgentReplyView => ({
  agentId: "a1",
  conversationId: "dm",
  createdAt: 1,
  id,
  requestId: `m-${id}`,
  status: "running",
  ...more,
});
const buttons = (): Element[] => [
  ...document.querySelectorAll(
    `button[aria-label="${L("ui.postgresAgents.cancelReply")}"]`
  ),
];
const stopped = (): unknown[] => asked.mock.calls.map(([params]) => params);

let root: Root;
// The latest comes first from the server, and last on the page.
const news = async (...replies: AgentReplyView[]): Promise<void> => {
  await act(async () => {
    agentNews({ conversationId: "dm", replies, type: "agent_replies" });
    await Promise.resolve();
  });
};
const click = async (el: Element, says: object): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), says)
    );
    await Promise.resolve();
  });
};

beforeEach(async () => {
  asked.mockClear();
  answers = {
    cancelAgentReply: () => {
      // It is stopped at once.
    },
  };
  setServed({ postgres: { methods: ["cancelAgentReply"] } });
  setAgentAccess({ manage: false, service: "available" });
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    root.render(<ReplyRows conversationId="dm" />);
    await Promise.resolve();
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  setServed({});
  setAgentAccess(undefined);
});

describe("Stop, on each answer on its way", () => {
  it.each([
    {
      again: () => ({ detail: 2 }),
      own: () => ({ detail: 1 }),
      what: "click of a double click",
    },
    {
      again: (el: Element) => finger(el, AGAIN),
      own: (el: Element) => finger(el, LATER),
      what: "tap of a double tap",
    },
  ])(
    "stops one, and the second $what leaves the one that took its place",
    async ({ again, own }) => {
      await news(reply("r2"), reply("r1"));
      const [first] = buttons();
      await click(first!, own(first!));
      await news(reply("r2"), reply("r1", { status: "cancelled" }));
      const [next, ...rest] = buttons();
      expect(rest).toStrictEqual([]);
      await click(next!, again(next!));
      expect(stopped()).toStrictEqual([{ id: "r1" }]);
      await click(next!, own(next!));
      expect(stopped()).toStrictEqual([{ id: "r1" }, { id: "r2" }]);
    }
  );

  it.each([
    { says: () => ({ detail: 0 }), what: "the keyboard" },
    {
      says: (el: Element, row: number) =>
        finger(el, row === 0 ? LATER : AGAIN, {
          clientX: 100,
          clientY: 100 + 80 * row,
        }),
      what: "a finger that goes fast from one to the other",
    },
  ])("stops both, one after the other, with $what", async ({ says }) => {
    await news(reply("r2"), reply("r1"));
    const [first, last] = buttons();
    await click(first!, says(first!, 0));
    await click(last!, says(last!, 1));
    expect(stopped()).toStrictEqual([{ id: "r1" }, { id: "r2" }]);
  });

  it("stops one whose agent was just picked, and asks again after a refusal", async () => {
    answers = {
      cancelAgentReply: () => {
        throw new Error("Try again in a moment.");
      },
    };
    await news(reply("r1", { picked: "choosing" }));
    await news(reply("r1", { picked: "auto" }));
    const [button] = buttons();
    await click(button!, finger(button!, LATER));
    expect(stopped()).toStrictEqual([{ id: "r1" }]);
    // Whoever insists goes on faster than two clicks of their own.
    await click(button!, finger(button!, AGAIN));
    await click(button!, { detail: 3 });
    expect(stopped()).toHaveLength(3);
  });
});
