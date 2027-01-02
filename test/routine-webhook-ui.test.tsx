import { setImmediate } from "node:timers/promises";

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
  Element: window.Element,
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
const shownSecret = (secret: string): Element | null =>
  document.querySelector(`input[value="${secret}"]`);
const dialogs = (): (string | null)[] =>
  [...document.querySelectorAll('[role="dialog"]')].map((item) =>
    item.getAttribute("aria-label")
  );
const existing = (selector: string): Element => {
  const element = document.querySelector(selector);
  if (!element) {
    throw new Error(`Missing ${selector}`);
  }
  return element;
};
const closeButton = (): Element => existing('[role="dialog"] button.icon-btn');
const press = async (
  target: EventTarget,
  type: string,
  fields: object
): Promise<Event> => {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, fields);
  await act(async () => {
    target.dispatchEvent(event);
    await Promise.resolve();
  });
  return event;
};
const escape = async (): Promise<void> => {
  await press(window, "keydown", { key: "Escape", repeat: false });
};
const pressOutside = async (): Promise<Event> =>
  await press(existing(".modal"), "mousedown", { detail: 1 });
const WAYS: [string, () => Promise<unknown>][] = [
  [
    "the button",
    async () => {
      await click(closeButton());
    },
  ],
  ["Esc", escape],
  ["a press outside", pressOutside],
];
const clipboard = vi.fn<(text: string) => Promise<void>>();
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: { writeText: clipboard },
});
const copySecret = async (): Promise<void> => {
  await click(
    existing(`button[aria-label="${word("secret")} · ${word("copy")}"]`)
  );
};
const copyByHand = async (secret: string, upTo: number): Promise<void> => {
  const field = existing(`input[value="${secret}"]`);
  Object.assign(field, { selectionEnd: upTo, selectionStart: 0 });
  await press(field, "copy", {});
};
// The window, with a secret just issued in it.
const issued = async (secret: string): Promise<void> => {
  request
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ secret, view })
    .mockResolvedValue(view);
  await render();
  existingButton(word("title")).focus();
  await open();
  await rotate();
  expect(shownSecret(secret)).not.toBeNull();
};

describe("GitHub routine webhook", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2027-03-10T08:00:00Z"));
    request.mockReset();
    clipboard.mockReset();
    clipboard.mockResolvedValue();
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
    await click(closeButton());
    await click(existingButton(word("closeAnyway")));
    expect(dialogs()).toStrictEqual([]);
    await open();
    expect(document.querySelector('input[value="one-time"]')).toBeNull();
  });

  it.each(WAYS)(
    "asks before %s closes a secret nobody copied",
    async (_, leave) => {
      await issued("not-copied");
      await leave();
      expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
      const back = existingButton(word("back"));
      expect(document.activeElement).toBe(back);
      expect(
        existing(`[id="${back.getAttribute("aria-describedby")}"]`).textContent
      ).toBe(word("secretWarning"));
      expect(text()).not.toContain("not-copied");

      await click(back);
      expect(dialogs()).toStrictEqual([word("title")]);
      expect(shownSecret("not-copied")).not.toBeNull();
      expect(
        existing('[role="dialog"]').contains(document.activeElement)
      ).toBeTruthy();

      await leave();
      await click(existingButton(word("closeAnyway")));
      expect(dialogs()).toStrictEqual([]);
      expect(shownSecret("not-copied")).toBeNull();
      expect(document.activeElement).toBe(existingButton(word("title")));
    }
  );

  it("takes a second Esc for the question, and not for the window", async () => {
    await issued("still-here");
    await escape();
    await escape();
    expect(dialogs()).toStrictEqual([word("title")]);
    expect(shownSecret("still-here")).not.toBeNull();
  });

  it("does not take the second click of a double one for an answer", async () => {
    await issued("twice");
    await click(existingButton(word("hideSecret")));
    await press(existingButton(word("hideAnyway")), "click", { detail: 2 });
    expect(dialogs()).toStrictEqual([word("title"), word("hideQuestion")]);
    expect(shownSecret("twice")).not.toBeNull();
  });

  it("leaves the keyboard on the question that a press outside brings", async () => {
    await issued("pressed");
    const first = await pressOutside();
    expect(first.defaultPrevented).toBeTruthy();
    // The second press of a double one falls on what the first brought.
    const second = await press(existing(".modal:last-child"), "mousedown", {
      detail: 2,
    });
    expect(second.defaultPrevented).toBeTruthy();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
  });

  it("asks over the calendar too, and the routine stays open there", async () => {
    request
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ secret: "over-calendar", view });
    await act(async () => {
      root.render(<RoutinesPage />);
      await Promise.resolve();
    });
    const block = [...document.querySelectorAll(".cal__ev")].find(
      (node) => node.textContent?.includes(routine.name) ?? false
    );
    if (!block) {
      throw new Error("Missing calendar event");
    }
    await click(block);
    await open();
    await rotate();
    await pressOutside();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
    await press(existing(".modal:last-child"), "mousedown", { detail: 1 });
    expect(dialogs()).toStrictEqual([word("title")]);
    expect(shownSecret("over-calendar")).not.toBeNull();
    await copySecret();
    await click(closeButton());
    expect(dialogs()).toStrictEqual([]);
    expect(button(word("title"))).toBeDefined();
    await press(document.body, "mousedown", { detail: 1 });
    expect(button(word("title"))).toBeUndefined();
  });

  it("asks before it hides a secret nobody copied", async () => {
    await issued("hidden");
    await click(existingButton(word("hideSecret")));
    expect(dialogs()).toStrictEqual([word("title"), word("hideQuestion")]);
    await click(existingButton(word("back")));
    expect(shownSecret("hidden")).not.toBeNull();
    existingButton(word("hideSecret")).focus();
    await click(existingButton(word("hideSecret")));
    await click(existingButton(word("hideAnyway")));
    expect(dialogs()).toStrictEqual([word("title")]);
    expect(shownSecret("hidden")).toBeNull();
    // Its button went with it: the keyboard stays in the window.
    expect(document.activeElement).toBe(closeButton());
    await escape();
    expect(dialogs()).toStrictEqual([]);
  });

  it.each(WAYS)(
    "closes at once with %s when the secret was copied",
    async (_, leave) => {
      await issued("copied");
      await copySecret();
      expect(clipboard).toHaveBeenCalledExactlyOnceWith("copied");
      await leave();
      expect(dialogs()).toStrictEqual([]);
      expect(document.activeElement).toBe(existingButton(word("title")));
    }
  );

  it("hides at once a secret that was copied by hand", async () => {
    await issued("by-hand");
    await copyByHand("by-hand", "by-hand".length);
    await click(existingButton(word("hideSecret")));
    expect(dialogs()).toStrictEqual([word("title")]);
    expect(shownSecret("by-hand")).toBeNull();
  });

  it("still asks after a copy that failed, and after one of a part of the secret", async () => {
    await issued("in-part");
    clipboard.mockRejectedValueOnce(new Error("Denied"));
    await copySecret();
    await copyByHand("in-part", 2);
    await escape();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
  });

  it("takes the question away when the copy ends under it", async () => {
    await issued("slow-copy");
    const copy = deferred<undefined>();
    clipboard.mockReturnValueOnce(copy.promise);
    await copySecret();
    await escape();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
    await act(async () => {
      copy.resolve(undefined);
      await Promise.resolve();
    });
    expect(dialogs()).toStrictEqual([word("title")]);
    expect(shownSecret("slow-copy")).not.toBeNull();
    expect(
      existing('[role="dialog"]').contains(document.activeElement)
    ).toBeTruthy();
    await escape();
    expect(dialogs()).toStrictEqual([]);
  });

  it.each(["before", "after"])(
    "asks again for a new secret, with the one before copied %s it came",
    async (when) => {
      await issued("first");
      const copy = deferred<undefined>();
      clipboard.mockReturnValueOnce(copy.promise);
      await copySecret();
      const finish = async (): Promise<void> => {
        await act(async () => {
          copy.resolve(undefined);
          await Promise.resolve();
        });
      };
      if (when === "before") {
        await finish();
      }
      request.mockReset();
      request.mockResolvedValueOnce({ secret: "second", view });
      await rotate();
      await finish();
      expect(shownSecret("second")).not.toBeNull();
      await escape();
      expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
    }
  );

  it.each(WAYS)(
    "stays open at %s until a change is answered, and says why",
    async (_, leave) => {
      const pending = deferred<unknown>();
      request.mockResolvedValueOnce(view).mockReturnValueOnce(pending.promise);
      await render();
      await open();
      await rotate();
      await leave();
      expect(dialogs()).toStrictEqual([word("title")]);
      expect(existing('[role="status"]').textContent).toBe(word("answerFirst"));
      await act(async () => {
        pending.resolve({ secret: "on-its-way", view });
        await Promise.resolve();
      });
      expect(shownSecret("on-its-way")).not.toBeNull();
      expect(text()).not.toContain(word("answerFirst"));
      expect(dialogs()).toStrictEqual([word("title")]);
    }
  );

  it("is not held for good by an Esc between the answer and its drawing", async () => {
    const pending = deferred<unknown>();
    request.mockResolvedValueOnce(view).mockReturnValueOnce(pending.promise);
    await render();
    await open();
    await rotate();
    await act(async () => {
      pending.resolve({ secret: "just-came", view });
      await setImmediate();
      expect(shownSecret("just-came")).toBeNull();
      await escape();
    });
    expect(shownSecret("just-came")).not.toBeNull();
    await escape();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
  });

  it("closes once the answer to a change is lost, without waiting for the reading after it", async () => {
    const pending = deferred<unknown>();
    request
      .mockResolvedValueOnce(view)
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(deferred<unknown>().promise);
    await render();
    await open();
    await rotate();
    await escape();
    expect(text()).toContain(word("answerFirst"));
    await act(async () => {
      pending.reject(new NoAnswer());
      await Promise.resolve();
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(text()).not.toContain(word("answerFirst"));
    await escape();
    expect(dialogs()).toStrictEqual([]);
  });

  it("asks also while a reading keeps the secret out of sight", async () => {
    await issued("out-of-sight");
    request.mockReset();
    request.mockRejectedValueOnce(new NoAnswer()).mockResolvedValueOnce(view);
    await render({ ...routine });
    expect(shownSecret("out-of-sight")).toBeNull();
    await escape();
    expect(dialogs()).toStrictEqual([word("title"), word("closeQuestion")]);
    await click(existingButton(word("back")));
    await click(existingButton(L("ui.peopleRoles.tryAgain")));
    expect(shownSecret("out-of-sight")).not.toBeNull();
  });

  it.each(["a lost role", "tucano:signed-out", "tucano:reloading"])(
    "takes the question along when the window goes by itself, with %s",
    async (why) => {
      await issued("withdrawn");
      await escape();
      expect(dialogs()).toHaveLength(2);
      if (why === "a lost role") {
        state = {
          ...state,
          people: [{ about: "", id: "fern", name: "Fern", role: "member" }],
        };
        await render();
      } else {
        await press(window, why, {});
      }
      expect(dialogs()).toStrictEqual([]);
    }
  );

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
