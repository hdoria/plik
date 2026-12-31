// A memory and a message kept in the wiki sent again after their answer was
// lost, from the page (src/renderer/src/made-once.ts), to a server that keeps
// receipts as PostgreSQL's does and to one from before them. Everything is made
// up, and nothing leaves the test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { setServed } from "../src/renderer/src/served";
import type { State } from "../src/renderer/src/store";
import type { Method } from "../src/shared/rpc";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  matchMedia: () => ({ matches: false }),
  window,
});
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: {} });

type Sent = Record<string, string | undefined>;
const { confirms, rpc } = vi.hoisted(() => ({
  confirms: vi.fn<() => Promise<boolean>>(),
  rpc: vi.fn<(method: Method, params?: Sent) => Promise<unknown>>(),
}));
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: rpc as never,
}));
vi.mock(import("../src/renderer/src/components/Dialogs"), async (original) => ({
  ...(await original()),
  confirmDialog: confirms,
}));
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T =>
      select({ ...real.getState(), ready: true, you: "one" }),
  };
});
const { createRoot } = await import("react-dom/client");
const { getState } = await import("../src/renderer/src/store");
const { KeepInWiki } = await import("../src/renderer/src/components/Wiki");
const { MemoryPage } = await import("../src/renderer/src/components/Memory");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");

const GONE = "This no longer exists.";
const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;
// What the server has, by the order it was made in, and what each request that had an id made.
let made: string[] = [];
let receipts = new Map<string, { content: string; made: string }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests, in order: made with the answer lost, or refused with nothing made.
let next: ("lost" | "refused" | undefined)[] = [];

const make = (method: Method, params: Sent = {}): unknown => {
  const { clientId, ...rest } = params;
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  const content = JSON.stringify([method, rest]);
  const before =
    knowsIds && clientId !== undefined ? receipts.get(clientId) : undefined;
  if (before === undefined) {
    count += 1;
    made.push(`item-${count}`);
    if (clientId !== undefined) {
      receipts.set(clientId, { content, made: `item-${count}` });
    }
  } else if (before.content !== content) {
    throw new RpcRejection("Another content.");
  } else if (!made.includes(before.made)) {
    throw new Refused(GONE, "not-found");
  }
  if (fate === "lost") {
    throw new NoAnswer("No answer.");
  }
  return 0;
};

const sent = (): Sent[] => rpc.mock.calls.map(([, params]) => params ?? {});
const ids = (): (string | undefined)[] => sent().map((one) => one.clientId);
const said = (): string => getState().toasts.at(-1)?.text ?? "";
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const show = async (screen: ReactNode): Promise<void> => {
  root = createRoot(host);
  root.render(screen);
  await settle();
};
const leave = async (): Promise<void> => {
  root.unmount();
  await settle();
};

const field = (): HTMLInputElement => {
  const input = host.querySelector<HTMLInputElement>(".read-add input");
  if (input === null) {
    throw new Error("No field");
  }
  return input;
};
const write = async (text: string): Promise<void> => {
  const input = field();
  input.type = "text";
  // React listens to the native setter, as when someone types.
  Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )?.set?.call(input, text);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  await settle();
};
const button = (): HTMLButtonElement | null =>
  host.querySelector<HTMLButtonElement>(".wiki-keep button");

// Each of the two, as the person asks for it: `ask` with the text the thing has then.
const MEMORY = {
  ask: async (text: string): Promise<void> => {
    if (field().value !== text) {
      await write(text);
    }
    host
      .querySelector(".read-add")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    await settle();
  },
  // The text is still in the field, or the button still on the message.
  asks: (text: string): boolean => field().value === text,
  method: "addMemory" as const,
  open: async (): Promise<void> => {
    await show(<MemoryPage />);
  },
  params: (text: string): Sent => ({ scope: "me", text }),
};
const MESSAGE = {
  ask: async (text: string): Promise<void> => {
    root.render(<KeepInWiki icon message={{ id: "m1", text }} />);
    await settle();
    button()?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await settle();
  },
  asks: (): boolean => button()?.disabled === false,
  method: "wikiKeepMessage" as const,
  open: async (): Promise<void> => {
    await show(<KeepInWiki icon message={{ id: "m1", text: "" }} />);
  },
  params: (): Sent => ({ messageId: "m1" }),
};

beforeEach(() => {
  made = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  confirms.mockReset().mockResolvedValue(true);
  setServed({
    postgres: { methods: ["snapshot", "addMemory", "wikiKeepMessage"] },
  });
  rpc.mockReset().mockImplementation(async (method, params) => {
    await Promise.resolve();
    return make(method, params);
  });
});
afterEach(async () => {
  await leave();
  closeWithAccess({ unmount: () => {} });
  window.dispatchEvent(new window.Event("tucano:signed-out"));
  setServed({});
});

describe.each([MEMORY, MESSAGE])("$method", ({ ask, asks, open, params }) => {
  const text = "Closed on Mondays";

  beforeEach(open);

  it("makes one when it is asked again after a lost answer, and the person can ask until then", async () => {
    next = ["lost", "refused", "lost"];
    await ask(text);
    expect(said()).toContain("No answer.");
    expect(asks(text)).toBeTruthy();
    // A no to the second try says nothing of the first.
    await ask(text);
    expect(said()).toContain("No room.");
    expect(asks(text)).toBeTruthy();
    await ask(text);
    await ask(text);
    expect(sent()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(made).toStrictEqual(["item-1"]);
    expect(asks(text)).toBeFalsy();
  });

  it("is the same request on the screen opened again", async () => {
    next = ["lost"];
    await ask(text);
    await leave();
    await open();
    await ask(text);
    expect(made).toStrictEqual(["item-1"]);
  });

  it("is another request with other text, and the first one again when it is put back", async () => {
    next = ["lost", "lost", "lost"];
    await ask(text);
    await ask("Open on Mondays");
    await ask(text);
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  it("makes another when it is asked again on purpose", async () => {
    await ask(text);
    await leave();
    await open();
    await ask(text);
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(made).toStrictEqual(["item-1", "item-2"]);
  });

  it("isn't made again once it was removed until the person asks once more", async () => {
    next = ["lost"];
    await ask(text);
    made = [];
    await ask(text);
    expect(said()).toContain(GONE);
    expect(asks(text)).toBeTruthy();
    expect(made).toStrictEqual([]);
    await ask(text);
    expect(made).toStrictEqual(["item-2"]);
  });

  it("is made by a server that doesn't know the id, which makes it again as before", async () => {
    knowsIds = false;
    next = ["lost"];
    await ask(text);
    await ask(text);
    expect(made).toStrictEqual(["item-1", "item-2"]);
    expect(asks(text)).toBeFalsy();
  });

  it("leaves nothing for whoever signs in next, also when its answer is lost after", async () => {
    next = ["lost", "lost"];
    await ask(text);
    closeWithAccess(root);
    // Sent before the sign-out, and unanswered until after it.
    const line: { drop?: (why: Error) => void } = {};
    rpc.mockImplementationOnce(
      async () =>
        await new Promise((_resolve, reject) => {
          line.drop = reject;
        })
    );
    await ask(text);
    window.dispatchEvent(new window.Event("tucano:signed-out"));
    line.drop?.(new NoAnswer("No answer."));
    await settle();
    await open();
    await ask(text);
    const [first, second, third] = ids();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it.each([undefined, "lost" as const])(
    "is one request when it is asked again while the first is on its way (%s)",
    async (fate) => {
      const line: { answer?: (value?: unknown) => void } = {};
      const answered = new Promise((resolve) => {
        line.answer = resolve;
      });
      next = [fate];
      rpc.mockImplementationOnce(async (method, asked) => {
        await answered;
        return make(method, asked);
      });
      await ask(text);
      await leave();
      await open();
      await ask(text);
      expect(sent()).toHaveLength(1);
      line.answer?.();
      await settle();
      expect(sent()).toHaveLength(1);
      // The screen that asked again hears it too.
      expect(asks(text)).toBe(fate === "lost");
      await leave();
      await open();
      await ask(text);
      // Lost, it was made already, and this one finds it. Confirmed, this one is asked on purpose.
      expect(new Set(ids())).toHaveProperty("size", fate === "lost" ? 1 : 2);
      expect(made).toHaveLength(fate === "lost" ? 1 : 2);
    }
  );

  it("isn't kept waiting by another on its way, nor by the one of who signed out", async () => {
    const line: { answer?: (value?: unknown) => void } = {};
    const answered = new Promise((resolve) => {
      line.answer = resolve;
    });
    rpc.mockImplementation(async (method, asked) => {
      await answered;
      return make(method, asked);
    });
    await ask(text);
    await leave();
    await open();
    await ask("Open on Mondays");
    expect(sent()).toHaveLength(2);
    closeWithAccess(root);
    window.dispatchEvent(new window.Event("tucano:signed-out"));
    await settle();
    await open();
    await ask(text);
    expect(new Set(ids())).toHaveProperty("size", 3);
    line.answer?.();
    await settle();
    expect(made).toHaveLength(3);
  });

  it("goes without an id to the SQLite core", async () => {
    setServed({});
    await ask(text);
    expect(sent()).toStrictEqual([params(text)]);
  });
});

describe("a memory", () => {
  it("is the same one with other spaces around it", async () => {
    await MEMORY.open();
    next = ["lost"];
    await MEMORY.ask("Closed");
    await MEMORY.ask(" Closed ");
    expect(new Set(ids())).toHaveProperty("size", 1);
  });
});

describe("a message kept in the wiki", () => {
  it("is what it says once the person confirms, when it was edited with the window open", async () => {
    await MESSAGE.open();
    next = ["lost"];
    const line: { confirm?: (yes: boolean) => void } = {};
    confirms.mockImplementationOnce(
      async () =>
        await new Promise((resolve) => {
          line.confirm = resolve;
        })
    );
    await MESSAGE.ask("Closed on Mondays");
    root.render(
      <KeepInWiki icon message={{ id: "m1", text: "Open on Mondays" }} />
    );
    await settle();
    expect(sent()).toHaveLength(0);
    line.confirm?.(true);
    await settle();
    expect(said()).toContain("No answer.");
    await MESSAGE.ask("Open on Mondays");
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(made).toStrictEqual(["item-1"]);
    expect(MESSAGE.asks()).toBeFalsy();
  });
});
