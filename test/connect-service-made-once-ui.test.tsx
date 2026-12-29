// A service connected again after the answer was lost, from the page
// (src/renderer/src/made-once.ts), to a server that keeps receipts as
// PostgreSQL's does and to one from before them. Everything is made up, and
// nothing leaves the test.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NoAnswer,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import { UnconfirmedRequests } from "../src/renderer/src/unconfirmed-requests";
import type { ConnectionView } from "../src/shared/connections";
import type { Method } from "../src/shared/rpc";
import { digestsDone, followed } from "./helpers/digests";
import { Gate } from "./helpers/gate";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  window,
});
Object.assign(window, { open: () => null, tucano: {} });

type Sent = Record<string, unknown>;
const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn<(method: Method, params?: Sent) => Promise<unknown>>(),
}));
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: rpc as never,
}));
vi.mock(import("../src/renderer/src/digest"), async (original) =>
  followed(await original())
);
const { createRoot } = await import("react-dom/client");
const { ConnectServiceDialog } =
  await import("../src/renderer/src/components/ConnectService");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");

const KEY = "fixture-key-that-opens-nothing-1";
const OTHER_KEY = "fixture-key-that-opens-nothing-2";
const ADDRESS = "https://tracker.example/mcp";
const GONE = "This connector was removed.";
const PAGE = "https://tracker.example/authorize?state=1";

const host = document.querySelector("#root");
if (host === null) {
  throw new Error("The page has no root");
}
let root: Root;
const closed = vi.fn<() => void>();
// What the server has, and what each request that had an id made.
let made: string[] = [];
let receipts = new Map<string, { content: string; made: string }>();
let knowsIds = true;
let count = 0;
// What becomes of the next requests, in order: made with the answer lost, or
// refused with nothing made.
let next: ("lost" | "refused" | undefined)[] = [];

const make = (params: Sent = {}): unknown => {
  const { clientId, ...rest } = params;
  const fate = next.shift();
  if (fate === "refused") {
    throw new RpcRejection("No room.");
  }
  if (rest.auth === "oauth") {
    return { page: PAGE, signIn: "1" };
  }
  const content = JSON.stringify(rest);
  const before =
    knowsIds && typeof clientId === "string"
      ? receipts.get(clientId)
      : undefined;
  let id = before?.made;
  if (id === undefined) {
    count += 1;
    id = `service-${count}`;
    made.push(id);
    if (typeof clientId === "string") {
      receipts.set(clientId, { content, made: id });
    }
  } else if (!made.includes(id)) {
    throw new Refused(GONE, "not-found");
  }
  if (fate === "lost") {
    throw new NoAnswer("No answer.");
  }
  return { id };
};

const sent = (): Sent[] => rpc.mock.calls.map(([, params]) => params ?? {});
const ids = (): unknown[] => sent().map((one) => one.clientId);
const alert = (): string | null | undefined =>
  host.querySelector("[role=alert]")?.textContent;
const settle = async (): Promise<void> => {
  await act(digestsDone);
};
const press = async (selector: string, event = "click"): Promise<void> => {
  host
    .querySelector(selector)
    ?.dispatchEvent(
      new window.Event(event, { bubbles: true, cancelable: true })
    );
  await settle();
};
// linkedom's fields don't reach React's onChange: their own, as typing calls it.
interface Typing {
  onChange: (e: { target: { value: string } }) => void;
}
const isTyping = (v: unknown): v is Typing =>
  typeof v === "object" &&
  v !== null &&
  "onChange" in v &&
  typeof v.onChange === "function";
const type = async (selector: string, value: string): Promise<void> => {
  const props: unknown = Object.entries(
    host.querySelector(selector) ?? {}
  ).find(([key]) => key.startsWith("__reactProps$"))?.[1];
  if (!isTyping(props)) {
    throw new Error(`Nothing to type in at ${selector}`);
  }
  props.onChange({ target: { value } });
  await settle();
};
const open = async (again?: ConnectionView): Promise<void> => {
  root = createRoot(host);
  root.render(
    <ConnectServiceDialog
      {...(again === undefined ? {} : { again })}
      callback=""
      onClose={closed}
      signedIn={[]}
    />
  );
  await settle();
};
const leave = async (): Promise<void> => {
  root.unmount();
  await settle();
};
const reopen = async (): Promise<void> => {
  await leave();
  await open();
};
const go = async (): Promise<void> => {
  await press("form", "submit");
};

// Each way in, from a window just opened, with what the person types.
const byAddress = async (key = KEY, name = "Tracker"): Promise<void> => {
  await press(".catalog__top > button");
  await type("form select", "token");
  await type("form input", ADDRESS);
  await type("form .field:nth-of-type(2) input", name);
  await type("form input[type=password]", key);
};
const fromCatalog = async (key = KEY): Promise<void> => {
  await press('[data-service="github"] button');
  await type("form input[type=password]", key);
};

const signOut = (): void => {
  closeWithAccess({ unmount: () => {} });
  window.dispatchEvent(new window.Event("tucano:signed-out"));
};

beforeEach(async () => {
  made = [];
  receipts = new Map();
  knowsIds = true;
  count = 0;
  next = [];
  closed.mockReset();
  rpc.mockReset().mockImplementation(async (_method, params) => {
    await Promise.resolve();
    return make(params);
  });
  await open();
});
afterEach(async () => {
  await leave();
  signOut();
  vi.restoreAllMocks();
});

describe.each([
  { fill: byAddress, way: "by its address" },
  { fill: fromCatalog, way: "from the catalog" },
])("a service connected $way", ({ fill }) => {
  it("is one when it is asked for again after a lost answer, and the window closes as it would have", async () => {
    next = ["lost", "refused", "lost"];
    await fill();
    await go();
    expect(alert()).toBe("No answer.");
    // A no to the second try says nothing of the first.
    await go();
    expect(alert()).toBe("No room.");
    await go();
    expect(closed).not.toHaveBeenCalled();
    await go();
    expect(closed).toHaveBeenCalledOnce();
    expect(sent()).toHaveLength(4);
    expect(new Set(ids())).toHaveProperty("size", 1);
    expect(ids()[0]).toMatch(/^[\u0021-\u007E]{1,100}$/u);
    expect(made).toStrictEqual(["service-1"]);
  });

  it("is the same request in the window opened again, with spaces around the key", async () => {
    next = ["lost"];
    await fill();
    await go();
    await reopen();
    await fill(` ${KEY} `);
    await go();
    expect(made).toStrictEqual(["service-1"]);
  });

  it("is another with another key, and the first one again when it is put back", async () => {
    next = ["lost", "lost"];
    await fill();
    await go();
    await type("form input[type=password]", OTHER_KEY);
    await go();
    await type("form input[type=password]", KEY);
    await go();
    const [first, second, third] = ids();
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  it("is another when it is asked for again on purpose", async () => {
    await fill();
    await go();
    await reopen();
    await fill();
    await go();
    expect(new Set(ids())).toHaveProperty("size", 2);
    expect(made).toStrictEqual(["service-1", "service-2"]);
  });

  it("isn't connected again once removed, until the person asks once more", async () => {
    next = ["lost"];
    await fill();
    await go();
    made = [];
    await go();
    expect(alert()).toBe(GONE);
    expect(closed).not.toHaveBeenCalled();
    await go();
    expect(made).toStrictEqual(["service-2"]);
  });

  it("goes once when it is asked for in another window while on its way", async () => {
    const answered = new Gate();
    rpc.mockImplementationOnce(async (_method, params) => {
      await answered.passed();
      return make(params);
    });
    await fill();
    await go();
    await reopen();
    await fill();
    await go();
    expect(sent()).toHaveLength(1);
    answered.open();
    await settle();
    expect(sent()).toHaveLength(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("leaves nothing for whoever signs in next", async () => {
    next = ["lost"];
    await fill();
    await go();
    signOut();
    await go();
    expect(new Set(ids())).toHaveProperty("size", 2);
  });

  it("keeps nothing of the key to know the request by", async () => {
    const known = vi.spyOn(UnconfirmedRequests.prototype, "send");
    next = ["lost"];
    await fill();
    await go();
    expect(known).toHaveBeenCalledOnce();
    const by = await known.mock.calls[0]?.[0];
    expect(by).toMatch(/^[\da-f]{64}$/u);
  });

  it("works as before with a server that doesn't know the id", async () => {
    knowsIds = false;
    next = ["lost"];
    await fill();
    await go();
    await go();
    expect(closed).toHaveBeenCalledOnce();
    expect(made).toStrictEqual(["service-1", "service-2"]);
  });
});

describe("a service connected", () => {
  it("is another service with another name or address", async () => {
    next = ["lost", "lost", "lost"];
    await byAddress();
    await go();
    await type("form .field:nth-of-type(2) input", "Support desk");
    await go();
    await type("form input", `${ADDRESS}?team=2`);
    await go();
    expect(new Set(ids())).toHaveProperty("size", 3);
  });

  it("goes without an id to the service's own page, and to one connected already", async () => {
    await press(".catalog__top > button");
    await type("form input", ADDRESS);
    await go();
    expect(sent()).toStrictEqual([{ auth: "oauth", name: "", url: ADDRESS }]);
    await leave();
    await open({
      access: [],
      auth: "token",
      checkedAt: 1,
      id: "tracker",
      leftOut: 0,
      name: "Tracker",
      origin: "https://tracker.example",
      reads: 1,
      state: "signin",
      writes: 0,
    });
    await type("form input[type=password]", KEY);
    await go();
    expect(rpc).toHaveBeenLastCalledWith("reconnectService", {
      id: "tracker",
      token: KEY,
    });
  });
});
