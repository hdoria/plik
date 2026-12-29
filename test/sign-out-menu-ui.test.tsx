// The menu of my picture at the rail's foot (MeButton.tsx), and signing out from
// it or from Leve's settings (sign-out-here.ts): asked first, once however many
// times it is clicked, over only when the server says so, and only where the
// server answers what it takes. Made-up people and devices.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NoAnswer } from "../src/renderer/src/rpc-errors";
import type { State } from "../src/renderer/src/store";
import { L } from "../src/shared/lang";
import type { Method, Params, Result } from "../src/shared/rpc";
import type { Device, Person } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const page = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const { document, window } = page;
const reload = vi.fn<() => void>();
Object.assign(window, {
  location: { host: "pomar.example.com", pathname: "/", reload },
  tucano: { onNavigate: vi.fn<() => void>(), viewing: vi.fn<() => void>() },
});
Object.assign(globalThis, {
  Element: window.Element,
  Event: window.Event,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
Object.assign(document, { oninput: null });
const keys = keyboardOf(page);
focusShows(window);

const people: Person[] = [
  { about: "", id: "ana", name: "Ana Fictícia", role: "member" },
  { about: "", id: "bia", name: "Bia", role: "owner" },
];
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original<typeof import("../src/renderer/src/store")>();
  return {
    ...real,
    useStore: <T,>(select: (s: State) => T): T => {
      const state = real.getState();
      const settings = { ...state.settings, workspaceLabel: "Pomar" };
      return select({ ...state, people, ready: true, settings, you: "ana" });
    },
  };
});

const HERE: Device = {
  createdAt: 1,
  current: true,
  id: "here",
  label: "Notebook",
};
const PHONE: Device = { createdAt: 1, id: "phone", label: "Telefone" };

// What the server was asked, and what comes back of taking a device out.
const taken: string[] = [];
let list: Device[] = [];
let take: () => Promise<void>;
type Answers = {
  [M in Method]?: (params?: Params<M>) => Result<M> | Promise<Result<M>>;
};
const answers: Answers = {
  myDevices: () => list,
  removeDevice: async (params) => {
    taken.push(params?.id ?? "");
    await take();
  },
  vaultLogins: () => [],
};
const fakeCall = async <M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> => {
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`nothing answers ${method}`);
  }
  return await answer(params);
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: fakeCall,
}));

const { createRoot } = await import("react-dom/client");
const { Rail } = await import("../src/renderer/src/components/Rail");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { LeveSettings } =
  await import("../src/renderer/src/components/leve/LeveSettings");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

const SIGN_OUT = L("ui.account.signOut2");
const PROFILE = L("ui.rail.yourProfile");
const ALL: Method[] = [
  "peopleAndRoles",
  "setMyTheme",
  "myDevices",
  "removeDevice",
];
const serve = (methods: Method[]): void => {
  Object.assign(window, { __TUCANO_WEB__: true });
  setServed({ postgres: { methods } });
};

let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};
const show = async (node: ReactNode): Promise<void> => {
  await act(async () => {
    root.render(
      <>
        {node}
        <Dialogs />
      </>
    );
    await Promise.resolve();
  });
  await settle();
};
const find = (selector: string, label?: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (el) => label === undefined || el.textContent.includes(label)
  );
const press = async (button: HTMLElement | undefined): Promise<void> => {
  if (!button) {
    throw new Error("no such button");
  }
  await act(async () => {
    button.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), { detail: 1 })
    );
    await Promise.resolve();
  });
  await settle();
};
const face = (): HTMLElement | undefined => find(".rail__me");
const menu = (): HTMLElement | undefined => find('[role="menu"]');
const items = (): string[] =>
  [...document.querySelectorAll('[role="menuitem"]')].map((i) =>
    i.textContent.trim()
  );
const dialog = (): HTMLElement | undefined => find('[role="dialog"]');
const openMenu = async (): Promise<void> => {
  await show(<Rail />);
  await press(face());
};
const ask = async (): Promise<void> => {
  await openMenu();
  await press(find('[role="menuitem"]', SIGN_OUT));
};
const answer = async (label: string): Promise<void> => {
  await press(find('[role="dialog"] footer button', label));
  // The window plays its way out before it goes.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
};
const said = (): string[] => getState().toasts.map((t) => t.text);
const heard = vi.fn<() => void>();

// One answer of the server that comes when the test says.
const waiting = (): {
  fail: (why: Error) => Promise<void>;
  go: () => Promise<void>;
} => {
  let settleIt: { no: (e: Error) => void; yes: () => void } | undefined;
  take = async () => {
    await new Promise<void>((resolve, reject) => {
      settleIt = { no: reject, yes: resolve };
    });
  };
  return {
    fail: async (why) => {
      settleIt?.no(why);
      await settle();
    },
    go: async () => {
      settleIt?.yes();
      await settle();
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  taken.length = 0;
  list = [PHONE, HERE];
  take = async () => {
    await Promise.resolve();
  };
  reload.mockClear();
  heard.mockClear();
  window.addEventListener("tucano:signed-out", heard);
  serve(ALL);
  const at = document.querySelector("#root");
  if (!at) {
    throw new Error("No root to draw in");
  }
  root = createRoot(at);
});
afterEach(async () => {
  // Whatever a test left waiting for a lost answer hears it is over.
  window.dispatchEvent(new window.Event("tucano:signed-out"));
  window.removeEventListener("tucano:signed-out", heard);
  await act(async () => {
    root.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
  });
  setServed({});
  vi.useRealTimers();
});

describe("the menu of my picture", () => {
  it("says who I am and where, then my profile and, apart, signing out", async () => {
    await openMenu();
    expect(find(".menu__head")?.textContent).toContain("Ana Fictícia");
    expect(find(".menu__head")?.textContent).toContain("Pomar");
    expect(find(".menu__head")?.textContent).toContain("pomar.example.com");
    expect(find(".menu__head .avatar")?.textContent).toBe("AF");
    expect(items()).toStrictEqual([PROFILE, SIGN_OUT]);
    expect(find('[role="menu"] .menu__sep')).toBeDefined();
  });

  it("goes to my profile", async () => {
    await openMenu();
    await press(find('[role="menuitem"]', PROFILE));
    expect(getState().view).toStrictEqual({ kind: "people" });
    expect(menu()).toBeUndefined();
  });

  it.each(["Enter", " "])(
    "opens with the key %j, is gone through with the arrows, and Esc goes back to my picture",
    async (key) => {
      await show(<Rail />);
      await keys.focus(face());
      expect(face()?.getAttribute("aria-haspopup")).toBe("menu");
      expect(face()?.getAttribute("aria-expanded")).toBe("false");
      await keys.press(key);
      expect(face()?.getAttribute("aria-expanded")).toBe("true");
      expect(menu()?.getAttribute("aria-label")).toContain("Ana Fictícia");
      expect(keys.active().textContent).toBe(PROFILE);
      await keys.press("ArrowDown");
      expect(keys.active().textContent).toBe(SIGN_OUT);
      await keys.press("ArrowDown");
      expect(keys.active().textContent).toBe(PROFILE);
      await keys.press("ArrowUp");
      expect(keys.active().textContent).toBe(SIGN_OUT);
      await keys.press("Escape");
      expect(menu()).toBeUndefined();
      expect(keys.active()).toBe(face());
    }
  );

  it("closes with another click on my picture", async () => {
    await openMenu();
    await act(async () => {
      face()?.dispatchEvent(new window.Event("mousedown", { bubbles: true }));
      await Promise.resolve();
    });
    await press(face());
    expect(menu()).toBeUndefined();
  });

  it.each([
    ["removeDevice", ["peopleAndRoles", "setMyTheme", "myDevices"]],
    ["myDevices", ["peopleAndRoles", "setMyTheme", "removeDevice"]],
  ] as [string, Method[]][])(
    "has no way out on a server that doesn't answer %s",
    async (_missing, methods) => {
      serve(methods);
      await openMenu();
      expect(items()).toStrictEqual([PROFILE]);
      expect(find('[role="menu"] .menu__sep')).toBeUndefined();
    }
  );

  it("has no way out on one's own computer, where there is no account", async () => {
    Object.assign(window, { __TUCANO_WEB__: false });
    setServed({});
    await openMenu();
    expect(items()).toStrictEqual([PROFILE]);
  });
});

describe("signing out", () => {
  it.each([
    [["myEmail"], "entre com o e-mail do seu perfil"],
    [[], "peça um link novo a quem cuida do servidor"],
  ] as [Method[], string][])(
    "says how to come back where the server also answers %j",
    async (more, how) => {
      serve([...ALL, ...more]);
      await ask();
      expect(dialog()?.textContent).toContain(how);
      await answer(L("ui.dialogs.cancel"));
    }
  );

  it("asks first, saying that only this device goes", async () => {
    await ask();
    expect(dialog()?.textContent).toContain(L("ui.account.signOut"));
    expect(dialog()?.textContent).toContain(
      "Só este aparelho sai. Os outros continuam conectados."
    );
    expect(taken).toStrictEqual([]);
  });

  it("does nothing when the answer is no, and can be asked again", async () => {
    await ask();
    await answer(L("ui.dialogs.cancel"));
    expect(taken).toStrictEqual([]);
    expect(reload).not.toHaveBeenCalled();
    expect(keys.active()).toBe(face());
    await press(face());
    await press(find('[role="menuitem"]', SIGN_OUT));
    expect(dialog()).toBeDefined();
    await answer(L("ui.dialogs.cancel"));
  });

  it("takes out this device alone, forgets what was unsent, and goes to the way in", async () => {
    await ask();
    await answer(SIGN_OUT);
    expect(taken).toStrictEqual(["here"]);
    // What the app does with an access that ended (signed-out.ts).
    expect(heard).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    expect(said()).toStrictEqual([]);
  });

  it("is not asked twice while the first is on its way", async () => {
    const out = waiting();
    await ask();
    await answer(SIGN_OUT);
    await press(face());
    await press(find('[role="menuitem"]', SIGN_OUT));
    expect(dialog()).toBeUndefined();
    expect(said()).toStrictEqual([L("ui.signOut.leaving")]);
    expect(taken).toStrictEqual(["here"]);
    expect(reload).not.toHaveBeenCalled();
    await out.go();
    expect(taken).toStrictEqual(["here"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says why it failed, stays in, and can be tried again", async () => {
    take = async () => {
      await Promise.reject(new Error("O banco está fora do ar."));
    };
    await ask();
    await answer(SIGN_OUT);
    expect(said()).toStrictEqual(["O banco está fora do ar."]);
    expect(reload).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
    take = async () => {
      await Promise.resolve();
    };
    await press(face());
    await press(find('[role="menuitem"]', SIGN_OUT));
    await answer(SIGN_OUT);
    expect(taken).toStrictEqual(["here", "here"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says it failed when the server marks no device as this one", async () => {
    list = [PHONE];
    await ask();
    await answer(SIGN_OUT);
    expect(taken).toStrictEqual([]);
    expect(said()).toStrictEqual([L("ui.signOut.failed")]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("never says it is out when the answer is lost, and goes to the way in once the page learns it is", async () => {
    const out = waiting();
    await ask();
    await answer(SIGN_OUT);
    await out.fail(new NoAnswer("lost"));
    expect(said()).toStrictEqual([L("ui.signOut.noAnswer")]);
    expect(reload).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
    // The page's bridge asks the server, which no longer knows the key.
    window.dispatchEvent(new window.Event("tucano:signed-out"));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("leaves to the page what it says of an access that someone else ended", async () => {
    take = async () => {
      await Promise.reject(new Error("não"));
    };
    await ask();
    await answer(SIGN_OUT);
    window.dispatchEvent(new window.Event("tucano:signed-out"));
    expect(reload).not.toHaveBeenCalled();
  });
});

const line = (): HTMLElement | undefined =>
  find("button.lv-set__row", SIGN_OUT);

describe("signing out in Leve", () => {
  it("is among what is mine in the settings, and does the same", async () => {
    await show(<LeveSettings />);
    await press(line());
    expect(dialog()?.textContent).toContain("Só este aparelho sai.");
    await answer(SIGN_OUT);
    expect(taken).toStrictEqual(["here"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("is not there where the server doesn't answer it", async () => {
    serve(["myDevices"]);
    await show(<LeveSettings />);
    expect(line()).toBeUndefined();
  });
});
