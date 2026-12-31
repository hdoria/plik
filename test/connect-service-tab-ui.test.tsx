// The service's sign-in page opens from the one click on Connect. The server
// takes a moment to give its address, and a browser lets a page open a tab only
// at the click: so the tab opens first, and is sent there or closed after.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import type { ConnectionView } from "../src/shared/connections";
import { L } from "../src/shared/lang";
import { FAILED } from "../src/shared/rpc";
import { digestsDone, followed } from "./helpers/digests";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  document,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  window,
});

const PAGE = "https://tasks.example.com/authorize?state=1";
const sent: unknown[] = [];
let reply = (_answer: object): void => {};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: ({ id, params }: { id: number; params?: object }): void => {
    sent.push(params);
    reply = (answer) => {
      port.onmessage({ data: { id, ...answer } });
    };
  },
};
Object.assign(window, {
  tucano: {
    connect: () => {
      const event = new window.Event("message");
      const data = "core:port";
      Object.assign(event, { data, ports: [port], source: window });
      window.dispatchEvent(event);
    },
  },
});

vi.mock(import("../src/renderer/src/digest"), async (original) =>
  followed(await original())
);
const { createRoot } = await import("react-dom/client");
const { ConnectServiceDialog } =
  await import("../src/renderer/src/components/ConnectService");
const { connect } = await import("../src/renderer/src/rpc");

const tasks = (auth: ConnectionView["auth"]): ConnectionView => ({
  access: [],
  auth,
  checkedAt: 1,
  id: "tasks",
  leftOut: 0,
  name: "Tasks",
  origin: "https://tasks.example.com",
  reads: 1,
  state: "signin",
  writes: 0,
});

// A tab as the browser hands it over: where it is, and whether it is there.
const newTab = () => {
  const tab = {
    at: "",
    close: () => {
      tab.closed = true;
    },
    closed: false,
    document: { body: { textContent: "" } },
    location: {
      replace: (to: string) => {
        tab.at = to;
      },
    },
    opener: {} as object | null,
  };
  return tab;
};
let tab: ReturnType<typeof newTab>;
const opens = vi.fn<(url: string) => unknown>();

let root: Root;
const show = async (auth: ConnectionView["auth"]): Promise<void> => {
  await act(async () => {
    root.render(
      <ConnectServiceDialog
        again={tasks(auth)}
        callback=""
        onClose={vi.fn<() => void>()}
        signedIn={[]}
      />
    );
    await Promise.resolve();
  });
};
// Reached by the service's address, from the catalog.
const showByAddress = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <ConnectServiceDialog
        callback=""
        onClose={vi.fn<() => void>()}
        signedIn={[]}
      />
    );
    await Promise.resolve();
  });
  await act(async () => {
    document
      .querySelector(".catalog__top > button")
      ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await Promise.resolve();
  });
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
const type = async (field: Element | null, value: string): Promise<void> => {
  const props: unknown = Object.entries(field ?? {}).find(([key]) =>
    key.startsWith("__reactProps$")
  )?.[1];
  if (!isTyping(props)) {
    throw new Error("Nothing to type in");
  }
  await act(async () => {
    props.onChange({ target: { value } });
    await Promise.resolve();
  });
};
const pick = async (auth: ConnectionView["auth"]): Promise<void> => {
  await type(document.querySelector("form select"), auth);
};
const ownApp = (): Element[] =>
  [
    // After the address to come back to, which is only read.
    ...document.querySelectorAll(".connect-service__app input"),
  ].slice(1);
const alert = (): string | null | undefined =>
  document.querySelector("[role=alert]")?.textContent;
const press = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true })
      );
    await digestsDone();
  });
};
const answered = async (answer: object): Promise<void> => {
  await act(async () => {
    reply(answer);
    await digestsDone();
  });
};
const linked = (): string | null | undefined =>
  document.querySelector("a[target=_blank]")?.getAttribute("href");

const showEdit = async (
  onClose: () => void,
  connection = tasks("none")
): Promise<void> => {
  await act(async () => {
    root.render(
      <ConnectServiceDialog
        callback=""
        edit={{ ...connection, revision: 4 }}
        onClose={onClose}
        signedIn={[]}
      />
    );
    await Promise.resolve();
  });
};

beforeEach(async () => {
  tab = newTab();
  sent.length = 0;
  opens.mockReset().mockReturnValue(tab);
  Object.assign(window, { open: opens });
  await connect(vi.fn<() => void>());
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

test("requires replacement values when the saved connector cannot be read", async () => {
  const connection = { ...tasks("token"), state: "unreadable" } as const;
  await showEdit(vi.fn<() => void>(), connection);
  const save = document.querySelector("form button[type=submit]");
  const address = document.querySelector("form input[type=text]");
  const token = document.querySelector("form input[type=password]");
  expect(document.body.textContent).not.toContain(
    L("ui.connections.keepToken")
  );
  expect(document.body.textContent).not.toContain(
    L("ui.connections.editAddressHint", { origin: connection.origin })
  );
  expect(save?.hasAttribute("disabled")).toBeTruthy();
  await press();
  expect(sent).toHaveLength(0);
  await type(address, "https://tasks.example.com/new-path");
  await type(token, "   ");
  expect(save?.hasAttribute("disabled")).toBeTruthy();
  await pick("none");
  expect(save?.hasAttribute("disabled")).toBeFalsy();
  await pick("oauth");
  expect(save?.hasAttribute("disabled")).toBeFalsy();
  await pick("token");
  expect(save?.hasAttribute("disabled")).toBeTruthy();
  await type(document.querySelector("form input[type=password]"), "new-token");
  expect(save?.hasAttribute("disabled")).toBeFalsy();
  await press();
  expect(sent[0]).toMatchObject({
    auth: "token",
    id: connection.id,
    token: "new-token",
    url: "https://tasks.example.com/new-path",
  });
  await answered({ result: { id: connection.id } });
});

describe("an edit whose save cannot be confirmed by its answer", () => {
  it.each([true, false])(
    "waits for its receipt when the server reports FAILED (%s)",
    async (kept) => {
      const close = vi.fn<() => void>();
      await showEdit(close);
      await press();
      await answered({ code: FAILED, error: "Could not answer." });
      expect(sent).toHaveLength(2);
      const [edit] = sent;
      if (typeof edit !== "object" || edit === null || !("clientId" in edit)) {
        throw new Error("The edit supplied no receipt identifier");
      }
      expect(edit).toMatchObject({ auth: "none", id: "tasks", revision: 4 });
      expect(edit.clientId).toBeTypeOf("string");
      expect(sent[1]).toStrictEqual({ clientId: edit.clientId });
      expect(close).not.toHaveBeenCalled();
      await answered({ result: kept });
      expect(close).toHaveBeenCalledTimes(Number(kept));
      expect(alert()).toBe(
        kept ? undefined : L("ui.connections.editUnconfirmed")
      );
    }
  );

  it("shows a refusal without asking for a receipt", async () => {
    const close = vi.fn<() => void>();
    await showEdit(close);
    await press();
    await answered({ code: "invalid", error: "Use a valid address." });
    expect(sent).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
    expect(alert()).toBe("Use a valid address.");
  });
});

// The service asks for the app, and it goes up without one.
const askedForApp = async (): Promise<void> => {
  await showByAddress();
  await type(document.querySelector("form input"), "https://a.example/mcp");
  await press();
  await answered({ result: { needsApp: true } });
  await press();
  await answered({ result: { needsApp: true } });
};

describe("the service's sign-in page", () => {
  it("has its tab at the click, and is shown there once known", async () => {
    await show("oauth");
    expect(document.body.textContent).toContain(
      L("ui.connections.signInAhead")
    );
    await press();
    expect(opens).toHaveBeenCalledOnce();
    expect(tab.at).toBe("");
    await answered({ result: { page: PAGE, signIn: "1" } });
    expect(tab.at).toBe(PAGE);
    expect(tab.opener).toBeNull();
    expect(opens).toHaveBeenCalledOnce();
    expect(linked()).toBe(PAGE);
  });

  it("is still a link where no tab could open", async () => {
    opens.mockReturnValue(null);
    await show("oauth");
    await press();
    await answered({ result: { page: PAGE, signIn: "1" } });
    expect(opens).toHaveBeenLastCalledWith(
      PAGE,
      "_blank",
      "noopener,noreferrer"
    );
    expect(linked()).toBe(PAGE);
  });

  it("leaves no empty tab when the service can't be reached", async () => {
    await show("oauth");
    await press();
    await answered({ error: "It didn't answer." });
    expect(tab.closed).toBeTruthy();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(
      "It didn't answer."
    );
  });

  it("leaves none either when the service asks for the company's own app", async () => {
    await show("oauth");
    await press();
    await answered({ result: { needsApp: true } });
    expect(tab.closed).toBeTruthy();
    expect(document.body.textContent).toContain(L("ui.connections.appTitle"));
    // Without the app's id there is no page to come, so no tab.
    await press();
    await answered({ result: { needsApp: true } });
    expect(opens).toHaveBeenCalledOnce();
  });

  it("doesn't open once the window that asked for it was closed", async () => {
    await show("oauth");
    await press();
    await act(async () => {
      root.render(null);
      await Promise.resolve();
    });
    await answered({ result: { page: PAGE, signIn: "1" } });
    expect(tab.closed).toBeTruthy();
    expect(tab.at).toBe("");
  });

  it("doesn't open while the window the person closed is still fading", async () => {
    // Where the browser animates, the window is there until it has faded.
    const fading = vi.fn<() => object>().mockReturnValue({
      finished: new Promise(() => {}),
    });
    Object.assign(window.HTMLElement.prototype, { animate: fading });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    try {
      await show("oauth");
      await press();
      await act(async () => {
        document
          .querySelector(`[title="${L("ui.modal.close")}"]`)
          ?.dispatchEvent(new window.Event("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(fading.mock.calls.length).toBeGreaterThan(0);
      expect(document.querySelector("form")).not.toBeNull();
      await answered({ result: { page: PAGE, signIn: "1" } });
      expect(tab.closed).toBeTruthy();
      expect(tab.at).toBe("");
      expect(opens).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(window.HTMLElement.prototype, "animate");
    }
  });

  it("opens no tab for a service signed in to with a token", async () => {
    await show("token");
    await press();
    await answered({ result: { id: "tasks" } });
    expect(opens).not.toHaveBeenCalled();
  });
});

describe("the company's own app, of a service by its address", () => {
  it.each(["token", "none"] as const)(
    "is asked for only with the service's page, and comes back as it was after %s",
    async (auth) => {
      await askedForApp();
      expect(alert()).toBe(L("ui.connections.appMissing"));
      await type(ownApp()[0] ?? null, "app-1");
      await type(ownApp()[1] ?? null, "app-secret");
      await pick(auth);
      expect(ownApp()).toHaveLength(0);
      expect(alert()).toBeUndefined();
      await pick("oauth");
      expect(ownApp().map((f) => f.getAttribute("value"))).toStrictEqual([
        "app-1",
        "app-secret",
      ]);
      await press();
      expect(sent.at(-1)).toStrictEqual({
        app: { clientId: "app-1", clientSecret: "app-secret" },
        auth: "oauth",
        name: "",
        url: "https://a.example/mcp",
      });
    }
  );

  it("isn't sent with a token, which connects", async () => {
    await askedForApp();
    await type(ownApp()[0] ?? null, "app-1");
    await type(ownApp()[1] ?? null, "app-secret");
    await pick("token");
    await type(document.querySelector("form input[type=password]"), "a-key");
    await press();
    expect(sent.at(-1)).toMatchObject({
      auth: "token",
      name: "",
      token: "a-key",
      url: "https://a.example/mcp",
    });
    expect(sent.at(-1)).not.toHaveProperty("app");
  });

  it("isn't missed when the answer comes after another way to sign in was picked", async () => {
    await showByAddress();
    await press();
    await answered({ result: { needsApp: true } });
    await press();
    await pick("none");
    await answered({ result: { needsApp: true } });
    expect(ownApp()).toHaveLength(0);
    expect(alert()).toBeUndefined();
  });
});
