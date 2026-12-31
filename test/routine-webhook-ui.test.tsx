import { parseHTML } from "linkedom";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import { deferred } from "../src/runner/browser/deferred";
import { toAgent } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import type { RoutineWebhookView } from "../src/shared/routine-webhook";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Routine } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = vi.fn<() => void>();
    observe = vi.fn<() => void>();
  },
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
  innerHeight: 840,
  innerWidth: 1200,
  matchMedia: () => ({ matches: true }),
  requestAnimationFrame: () => 1,
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { innerHeight: 840, innerWidth: 1200 });
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: vi.fn<() => { destroy: () => void; update: () => void }>(() => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  })),
}));

const request =
  vi.fn<
    (
      timeout: number | undefined,
      method: Method,
      params: unknown
    ) => Promise<unknown>
  >();
let state: State;
async function answer<M extends Method>(
  timeout: number | undefined,
  method: M,
  ...params: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  const result = await request(timeout, method, params[0]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each test queues the fixture for its RPC method
  return result as Result<M>;
}
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  callWithTimeout: answer,
}));
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  getState: () => state,
  loadOlder: async () => await Promise.resolve(true),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));
const originalStore = await vi.importActual<
  typeof import("../src/renderer/src/store")
>("../src/renderer/src/store");
const initialState = originalStore.getState();
const { createRoot } = await import("react-dom/client");
const { RoutineWebhook } =
  await import("../src/renderer/src/components/RoutineWebhook");
const { RoutinesPage } =
  await import("../src/renderer/src/components/Routines");
const { RoutinePage } =
  await import("../src/renderer/src/components/leve/Routine");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { setServed } = await import("../src/renderer/src/served");
const { NoAnswer, RpcRejection } =
  await import("../src/renderer/src/rpc-errors");

const routine: Routine = {
  agentId: "cedar",
  conversationId: "garden",
  createdAt: 1,
  enabled: true,
  id: "weekly",
  name: "Seeds",
  owner: "fern",
  prompt: "Review the garden log.",
  schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
  scope: "channel",
};
const view: RoutineWebhookView = {
  deliveries: [],
  hook: {
    id: "hook-id",
    repository: "garden/seeds",
    url: "https://popos.test/hooks/hook-id",
  },
  manageable: true,
};
const word = (key: string): string => L(`ui.routineWebhook.${key}`);
const text = (): string => document.body.textContent ?? "";
const button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label
  );
const existingButton = (label: string): HTMLButtonElement => {
  const element = button(label);
  if (!element) {
    throw new Error(`Button not found: ${label}`);
  }
  return element;
};
const click = async (element: Element): Promise<void> => {
  await act(async () => {
    element.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
};
const repository = async (value: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>("form input");
  if (!input) {
    throw new Error("Missing repository field");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};
const submit = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    await Promise.resolve();
  });
};

let root: ReturnType<typeof createRoot>;
const render = async (current = routine, mayChange = true): Promise<void> => {
  await act(async () => {
    root.render(<RoutineWebhook mayChange={mayChange} routine={current} />);
    await Promise.resolve();
  });
};
const open = async (): Promise<void> => {
  await click(existingButton(word("title")));
};
const rotate = async (): Promise<void> => {
  await submit();
  await click(existingButton(word("confirmRotate")));
};

describe("GitHub routine webhook", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2027-03-10T08:00:00Z"));
    request.mockReset();
    setServed({
      postgres: {
        methods: [
          "listRoutines",
          "routineWebhook",
          "configureRoutineWebhook",
          "removeRoutineWebhook",
        ],
      },
    });
    state = {
      ...initialState,
      agents: [
        toAgent(
          {
            createdAt: 1,
            handle: "cedar",
            id: "cedar",
            instructions: "",
            name: "cedar",
            updatedAt: 1,
            wiki: "none",
          },
          false
        ),
      ],
      conversations: [
        { id: "garden", kind: "channel", members: [], name: "garden" },
      ],
      coreDown: false,
      people: [{ about: "", id: "fern", name: "Fern", role: "owner" }],
      ready: true,
      routines: [routine],
      you: "fern",
    };
    setAgentAccess({ manage: false, service: "available" });
    const element = document.querySelector("#root");
    if (!element) {
      throw new Error("Missing root");
    }
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    setServed({});
    setAgentAccess(undefined);
    vi.useRealTimers();
  });

  it.each(["Leve", "calendar"])(
    "opens from the saved routine in %s",
    async (mode) => {
      request.mockResolvedValueOnce(view);
      await act(async () => {
        root.render(
          mode === "Leve" ? <RoutinePage id={routine.id} /> : <RoutinesPage />
        );
        await Promise.resolve();
      });
      if (mode === "calendar") {
        const block = [...document.querySelectorAll(".cal__ev")].find(
          (node) => node.textContent?.includes(routine.name) ?? false
        );
        if (!block) {
          throw new Error("Missing calendar event");
        }
        await click(block);
      }
      await open();
      expect(text()).toContain(word("deliveries"));
      expect(request).toHaveBeenCalledWith(
        expect.any(Number),
        "routineWebhook",
        { id: routine.id }
      );
    }
  );

  it("validates a repository before creating a webhook and shows the secret once", async () => {
    request
      .mockResolvedValueOnce({ ...view, hook: undefined })
      .mockResolvedValueOnce({ secret: "one-time", view })
      .mockResolvedValueOnce(view);
    await render();
    await open();
    await submit();
    expect(text()).toContain(word("invalidRepository"));
    expect(request).toHaveBeenCalledOnce();
    await repository("garden/seeds");
    await submit();
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.any(Number),
      "configureRoutineWebhook",
      { expected: undefined, id: routine.id, repository: "garden/seeds" }
    );
    expect(document.querySelector('input[value="one-time"]')).not.toBeNull();
    const close = document.querySelector('[role="dialog"] button.icon-btn');
    if (!close) {
      throw new Error("Missing close button");
    }
    await click(close);
    await open();
    expect(document.querySelector('input[value="one-time"]')).toBeNull();
  });

  it("removes the webhook after confirmation", async () => {
    request
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ ...view, hook: undefined });
    await render();
    await open();
    await click(existingButton(word("disable")));
    expect(request).toHaveBeenCalledOnce();
    await click(existingButton(word("confirmDisable")));
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.any(Number),
      "removeRoutineWebhook",
      { expected: "hook-id", id: routine.id }
    );
    expect(button(word("configure"))).toBeDefined();
    expect(button(word("disable"))).toBeUndefined();
  });

  it.each(["configure", "remove"])(
    "reconciles a malformed %s acknowledgement before offering another change",
    async (kind) => {
      const empty = { ...view, hook: undefined };
      request
        .mockResolvedValueOnce(kind === "configure" ? empty : view)
        .mockResolvedValueOnce(
          kind === "configure"
            ? { secret: "unbound-secret", view: empty }
            : view
        )
        .mockResolvedValueOnce(kind === "configure" ? view : empty);
      await render();
      await open();
      if (kind === "configure") {
        await repository("garden/seeds");
        await submit();
      } else {
        await click(existingButton(word("disable")));
        await click(existingButton(word("confirmDisable")));
      }
      expect(request).toHaveBeenNthCalledWith(
        3,
        expect.any(Number),
        "routineWebhook",
        { id: routine.id }
      );
      expect(text()).toContain(word("couldNotConfirm"));
      expect(text()).not.toContain("unbound-secret");
      expect(
        button(word(kind === "configure" ? "disable" : "configure"))
      ).toBeDefined();
    }
  );

  it("withdraws an issued secret on a loss of admin access", async () => {
    request
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ secret: "withdrawn", view });
    await render();
    await open();
    await rotate();
    expect(document.querySelector('input[value="withdrawn"]')).not.toBeNull();
    state = {
      ...state,
      people: [{ about: "", id: "fern", name: "Fern", role: "member" }],
    };
    await render();
    expect(document.querySelector('input[value="withdrawn"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens on request and shows the delivery and its execution", async () => {
    request.mockResolvedValueOnce({
      ...view,
      deliveries: [
        { at: 1, execution: "done", id: "test-delivery", status: "accepted" },
      ],
    } satisfies RoutineWebhookView);
    await render();
    expect(request).not.toHaveBeenCalled();
    await open();
    expect(request).toHaveBeenCalledWith(expect.any(Number), "routineWebhook", {
      id: routine.id,
    });
    expect(text()).toContain(word("accepted"));
    expect(text()).toContain(word("done"));
  });

  it("checks the generation when a refresh arrives during rotation", async () => {
    const pending = deferred<unknown>();
    request
      .mockResolvedValueOnce(view)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...view, hook: undefined });
    await render();
    await open();
    await rotate();
    await render({ ...routine });
    await act(async () => {
      pending.resolve({ secret: "prior-generation", view });
      await Promise.resolve();
    });
    expect(request).toHaveBeenNthCalledWith(
      3,
      expect.any(Number),
      "routineWebhook",
      { id: routine.id }
    );
    expect(
      document.querySelector('input[value="prior-generation"]')
    ).toBeNull();
    expect(button(word("configure"))).toBeDefined();
  });

  it("recovers a confirmed secret after a temporary verification failure", async () => {
    const pending = deferred<unknown>();
    request
      .mockResolvedValueOnce(view)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new NoAnswer())
      .mockResolvedValueOnce(view);
    await render();
    await open();
    await rotate();
    await render({ ...routine });
    await act(async () => {
      pending.resolve({ secret: "confirmed-secret", view });
      await Promise.resolve();
    });
    expect(
      document.querySelector('input[value="confirmed-secret"]')
    ).toBeNull();
    await click(existingButton(L("ui.peopleRoles.tryAgain")));
    expect(
      document.querySelector('input[value="confirmed-secret"]')
    ).not.toBeNull();
  });

  it("treats a delivery with an invalid date as an unavailable response", async () => {
    request.mockResolvedValueOnce({
      ...view,
      deliveries: [
        { at: Number.MAX_SAFE_INTEGER, id: "bad", status: "accepted" },
      ],
    });
    await render();
    await open();
    expect(text()).toContain(word("unavailable"));
    expect(button(word("rotate"))).toBeUndefined();
  });

  it("reads current state after a lost rotation and never submits it again", async () => {
    const recovered = {
      ...view,
      hook: {
        ...view.hook!,
        id: "new-id",
        url: "https://popos.test/hooks/new-id",
      },
    };
    request
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(new NoAnswer())
      .mockResolvedValueOnce(recovered);
    await render();
    await open();
    await rotate();
    expect(request.mock.calls.map((call) => call[1])).toStrictEqual([
      "routineWebhook",
      "configureRoutineWebhook",
      "routineWebhook",
    ]);
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.any(Number),
      "configureRoutineWebhook",
      {
        expected: "hook-id",
        id: routine.id,
        repository: "garden/seeds",
      }
    );
    expect(text()).toContain(word("couldNotConfirm"));
    expect(
      document.querySelector<HTMLInputElement>(
        'input[value="https://popos.test/hooks/new-id"]'
      )
    ).not.toBeNull();
    expect(text()).not.toContain(word("secretOnce"));
  });

  it.each(["tucano:signed-out", "tucano:reloading"])(
    "does not show a late response after %s",
    async (event) => {
      const later: {
        answer?: (result: { view: RoutineWebhookView; secret: string }) => void;
      } = {};
      request.mockResolvedValueOnce(view).mockReturnValueOnce(
        new Promise((resolve) => {
          later.answer = resolve;
        })
      );
      await render();
      await open();
      await rotate();
      await act(async () => {
        window.dispatchEvent(new window.Event(event));
        await Promise.resolve();
      });
      await act(async () => {
        later.answer?.({ secret: "late-secret", view });
        await Promise.resolve();
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector('input[value="late-secret"]')).toBeNull();
    }
  );

  it("refreshes privileges after a refusal and hides management controls", async () => {
    request
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(new RpcRejection("Access changed"))
      .mockResolvedValueOnce({ ...view, hook: undefined, manageable: false });
    await render();
    await open();
    await rotate();
    expect(text()).toContain("Access changed");
    expect(button(word("rotate"))).toBeUndefined();
    expect(button(word("disable"))).toBeUndefined();
  });
});
