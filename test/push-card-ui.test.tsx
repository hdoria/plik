// Choosing what this device is told of (docs/postgres-push.md): the real card
// and store, with the browser and the server replaced at their boundaries.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L, setLang } from "../src/shared/lang";
import type { PushLevel } from "../src/shared/push";
import type { Params } from "../src/shared/rpc";
import type { Role } from "../src/shared/types";
import { keepFocus } from "./helpers/keep-focus";

// The folder the page is in, and its server's.
const HERE = "https://acme.example/os/";

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
keepFocus(window);
Object.assign(document, { oninput: null });
Object.assign(window, {
  isSecureContext: true,
  location: new URL(HERE),
  tucano: { onNavigate() {}, viewing() {} },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});

const KEY = Buffer.alloc(65, 4).toString("base64url");
const OTHER = Buffer.alloc(65, 5).toString("base64url");

// The browser: what it allows, and the subscription it holds.
let permission: NotificationPermission = "default";
let answer: NotificationPermission = "granted";
let subscription: { key: string; serial: number } | null = null;
let registered = false;
let serial = 0;
const unsubscribed = vi.fn<(serial: number) => void>();
const ask = vi.fn<() => Promise<NotificationPermission>>(async () => {
  await Promise.resolve();
  permission = answer;
  return answer;
});

const held = (now: { key: string; serial: number }) => ({
  options: {
    applicationServerKey: Uint8Array.from(Buffer.from(now.key, "base64url"))
      .buffer,
  },
  toJSON: () => ({
    endpoint: `https://push.example/${now.serial}`,
    keys: { auth: "auth", p256dh: "p256dh" },
  }),
  unsubscribe: async () => {
    await Promise.resolve();
    unsubscribed(now.serial);
    subscription = null;
    return true;
  },
});
const registration = {
  // Another system's, at the root of the same address, when it isn't this page's folder.
  scope: HERE,
  pushManager: {
    getSubscription: async () => {
      await Promise.resolve();
      return subscription && held(subscription);
    },
    subscribe: async (o: { applicationServerKey: Uint8Array }) => {
      await Promise.resolve();
      serial += 1;
      subscription = {
        key: Buffer.from(o.applicationServerKey).toString("base64url"),
        serial,
      };
      return held(subscription);
    },
  },
};
const worker = {
  getRegistration: async () => {
    await Promise.resolve();
    return registered ? registration : undefined;
  },
  ready: Promise.resolve(registration),
  register: vi.fn<(path: string) => Promise<typeof registration>>(async () => {
    await Promise.resolve();
    registered = true;
    if (registration.scope !== HERE) {
      // One of its own, beside the root's, which keeps what it had.
      registration.scope = HERE;
      subscription = null;
    }
    return registration;
  }),
};
const browser = (has: boolean, userAgent = "Chrome", secure = true): void => {
  vi.stubGlobal("navigator", {
    maxTouchPoints: 0,
    userAgent,
    ...(has ? { serviceWorker: worker } : {}),
  });
  Object.assign(window, { isSecureContext: secure });
  for (const name of ["Notification", "PushManager"]) {
    Reflect.deleteProperty(window, name);
  }
  if (has) {
    Object.assign(window, {
      Notification: {
        get permission() {
          return permission;
        },
        requestPermission: ask,
      },
      PushManager: Object,
    });
    vi.stubGlobal("Notification", Reflect.get(window, "Notification"));
  }
};

// The server.
let kept: PushLevel = "off";
let away = false;
// Held back until the test lets the answer go.
let slow: Promise<void> | undefined;
const nothing = (): void => undefined;
const set = vi.fn<(asked: Params<"setWebPush">) => Promise<void>>();
const taken = vi.fn<(id: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the card asks for these two alone
  call: (async (method: string, params: Params<"setWebPush">) => {
    if (method === "webPush") {
      await slow;
      if (away) {
        throw new Error("offline");
      }
      return await Promise.resolve({ level: kept, publicKey: KEY });
    }
    if (method === "noticeTaken") {
      taken(Reflect.get(params, "id"));
      if (away) {
        throw new Error("offline");
      }
      return null;
    }
    await set(params);
    kept = params.level;
    return null;
  }) as Awaited<ReturnType<typeof original>>["call"],
}));

const { createRoot } = await import("react-dom/client");
const { PushCard } = await import("../src/renderer/src/components/PushCard");
const { noticeArrived, refreshPush } = await import("../src/renderer/src/push");
const { setServed } = await import("../src/renderer/src/served");
const { getState, setNav } = await import("../src/renderer/src/store");

let root: Root;
const serve = (...methods: ("setWebPush" | "webPush")[]): void => {
  setServed({ postgres: { methods } });
};
beforeEach(() => {
  permission = "default";
  answer = "granted";
  subscription = null;
  registered = false;
  registration.scope = HERE;
  kept = "off";
  away = false;
  slow = undefined;
  set.mockReset().mockResolvedValue(undefined);
  unsubscribed.mockReset();
  ask.mockClear();
  worker.register.mockClear();
  serve("webPush", "setWebPush");
  browser(true);
  root = createRoot(document.querySelector("#root") ?? document.body);
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
  vi.unstubAllGlobals();
});

const show = async (): Promise<void> => {
  await act(async () => {
    root.render(<PushCard />);
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
const words = (): string => document.querySelector("#root")?.textContent ?? "";
const chosen = (): string =>
  document.querySelector('[role="radio"][aria-checked="true"]')?.textContent ??
  "";
const choose = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (one) => one.textContent === label
  );
  await act(async () => {
    button?.click();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
};
const ALL = L("ui.pushCard.all");
const MINE = L("ui.pushCard.mine");
const OFF = L("ui.pushCard.off");

describe("what this device is told of", () => {
  it("is nothing until chosen, and only then the browser asks", async () => {
    await show();
    expect(chosen()).toBe(OFF);
    expect(ask).not.toHaveBeenCalled();
    expect(worker.register).not.toHaveBeenCalled();
    await choose(MINE);
    expect(ask).toHaveBeenCalledOnce();
    expect(worker.register).toHaveBeenCalledExactlyOnceWith("./sw.js");
    expect(set).toHaveBeenCalledExactlyOnceWith({
      auth: "auth",
      endpoint: `https://push.example/${serial}`,
      lang: "pt",
      level: "mine",
      p256dh: "p256dh",
    });
    expect(chosen()).toBe(MINE);
    const first = serial;
    await choose(ALL);
    expect(set).toHaveBeenLastCalledWith(
      expect.objectContaining({
        endpoint: `https://push.example/${first}`,
        level: "all",
      })
    );
    await choose(OFF);
    expect(set).toHaveBeenLastCalledWith({ level: "off" });
    expect(unsubscribed).toHaveBeenCalledExactlyOnceWith(first);
    expect(chosen()).toBe(OFF);
  });

  it("stays as it was when the person says no to the browser", async () => {
    answer = "default";
    await show();
    await choose(ALL);
    expect(set).not.toHaveBeenCalled();
    expect(chosen()).toBe(OFF);
    expect(words()).toContain(L("ui.pushCard.notAllowed"));
    answer = "denied";
    await choose(ALL);
    expect(set).not.toHaveBeenCalled();
    expect(words()).toContain(L("ui.pushCard.blocked"));
    expect(words()).not.toContain(L("ui.pushCard.notAllowed"));
  });

  it("stays as it was when the server says no", async () => {
    await show();
    set.mockRejectedValueOnce(new Error("no"));
    await choose(ALL);
    expect(chosen()).toBe(OFF);
    await choose(ALL);
    expect(chosen()).toBe(ALL);
  });

  it("says so when it can't be read, and reads it again when asked", async () => {
    permission = "granted";
    kept = "mine";
    away = true;
    await show();
    expect(words()).toContain(L("ui.peopleRoles.couldntLoad"));
    expect(document.querySelector('[role="radio"]')).toBeNull();
    await choose(L("ui.peopleRoles.tryAgain"));
    expect(words()).toContain(L("ui.peopleRoles.couldntLoad"));
    away = false;
    await choose(L("ui.peopleRoles.tryAgain"));
    expect(words()).not.toContain(L("ui.peopleRoles.couldntLoad"));
    expect(chosen()).toBe(MINE);
  });

  it("keeps the keyboard here while it is read again, and says what came of it", async () => {
    away = true;
    await show();
    const region = document.querySelector('.sr-only[role="status"]');
    document.querySelector<HTMLButtonElement>('[role="alert"] button')?.focus();
    let letGo = nothing;
    slow = new Promise((resolve) => {
      letGo = resolve;
    });
    // The choice, still locked, takes the button's place as soon as it is pressed.
    await choose(L("ui.peopleRoles.tryAgain"));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('[role="radio"]')).not.toBeNull();
    expect(document.activeElement).toBe(region);
    expect(region?.textContent).toBe("");
    await act(async () => {
      letGo();
      await slow;
    });
    // Another failure is another alert, right after where the keyboard is.
    expect(document.querySelector('[role="alert"]')).toBe(
      region?.nextElementSibling
    );
    expect(document.activeElement).toBe(region);
    expect(region?.textContent).toBe("");

    away = false;
    slow = undefined;
    await choose(L("ui.peopleRoles.tryAgain"));
    expect(document.querySelector('.sr-only[role="status"]')).toBe(region);
    expect(region?.textContent).toBe(
      L("ui.agentPage.loaded", { names: L("ui.pushCard.title") })
    );
    expect(document.activeElement).toBe(region);
    expect(
      region?.nextElementSibling?.querySelector('[role="radio"]')
    ).not.toBeNull();
  });

  it("is nothing on a browser that stopped allowing it", async () => {
    kept = "all";
    await show();
    expect(chosen()).toBe(OFF);
  });

  it.each([
    ["insecure", [true, "Chrome", false]],
    ["install", [false, "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0)", true]],
    ["unsupported", [false, "Chrome", true]],
  ] as const)("says why it can't be: %s", async (why, [has, agent, secure]) => {
    browser(has, agent, secure);
    await show();
    expect(words()).toContain(L(`ui.pushCard.${why}`));
    expect(document.querySelector('[role="radio"]')).toBeNull();
  });

  it.each([
    // But for the ones they asked for: what comes from a channel by itself,
    // whoever enabled that is told of too.
    [
      "en",
      "wiki proposals for you to decide on (except any you made or asked for)",
    ],
    [
      "pt",
      "propostas para a wiki que esperam a sua decisão (menos os que você fez ou pediu)",
    ],
    ["tr", "wiki önerileri (sizinkiler ve talep ettikleriniz hariç)"],
  ] as const)(
    "says what only whoever runs the installation is told of, and to nobody else: %s",
    async (lang, proposals) => {
      const { people, you } = getState();
      const as = async (role: Role): Promise<string> => {
        const ana = { about: "", id: "ana", name: "Ana", role };
        await act(async () => {
          Object.assign(getState(), { people: [ana], you: ana.id });
          // Any change of the page has the card read who this is again.
          setNav(false);
          await Promise.resolve();
        });
        await show();
        return words();
      };
      setLang(lang);
      try {
        await expect(as("owner")).resolves.toContain(proposals);
        await expect(as("admin")).resolves.toContain(proposals);
        // Someone who stops running it, with the card open.
        const said = await as("member");
        expect(said).toContain(L("ui.pushCard.mineIs"));
        expect(said).not.toContain(L("ui.pushCard.adminsToo"));
        expect(said).not.toContain("wiki");
      } finally {
        setLang("pt");
        Object.assign(getState(), { people, you });
      }
    }
  );

  it("isn't offered where it isn't served", async () => {
    serve("webPush");
    await show();
    expect(words()).toBe("");
  });
});

describe("in the desktop app", () => {
  let says = "shown";
  let front = false;
  const tell = vi.fn<(note: object) => Promise<string>>(
    async () => await Promise.resolve(says)
  );
  const note = {
    again: true,
    body: "Mencionaram você.",
    conversationId: "c1",
    tag: "mention:c1",
    title: "Pomar",
  };
  beforeEach(async () => {
    // Its page is Chromium's, with everything a browser has.
    front = false;
    Object.assign(window, {
      tucanoDesktop: {
        front: async () => await Promise.resolve(front),
        tell,
      },
    });
    // What the last case left the computer saying is over.
    says = "unknown";
    await noticeArrived({ id: "n0", note }, undefined);
    says = "shown";
    tell.mockClear();
    taken.mockClear();
  });
  afterEach(() => {
    Reflect.deleteProperty(window, "tucanoDesktop");
  });

  it("is chosen the same way, for this device and with nothing of a browser's", async () => {
    await show();
    expect(chosen()).toBe(OFF);
    expect(words()).toContain(L("ui.pushCard.inTheApp"));
    await choose(MINE);
    // One is shown at once: it says whether the computer lets the app.
    expect(tell).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ body: L("ui.pushCard.sample") })
    );
    expect(set).toHaveBeenCalledExactlyOnceWith({
      desktop: true,
      lang: "pt",
      level: "mine",
    });
    expect(chosen()).toBe(MINE);
    await choose(ALL);
    expect(tell).toHaveBeenCalledOnce();
    await choose(OFF);
    expect(set).toHaveBeenLastCalledWith({ level: "off" });
    expect(ask).not.toHaveBeenCalled();
    expect(worker.register).not.toHaveBeenCalled();
  });

  it("stays as it was, and says why, when the computer refuses", async () => {
    says = "refused";
    await show();
    await choose(ALL);
    expect(set).not.toHaveBeenCalled();
    expect(chosen()).toBe(OFF);
    expect(words()).toContain(L("ui.pushCard.systemRefused"));
    expect(words()).not.toContain(L("ui.pushCard.inTheApp"));
    says = "shown";
    await choose(ALL);
    expect(chosen()).toBe(ALL);
    expect(words()).not.toContain(L("ui.pushCard.systemRefused"));
  });

  it("checks the system again when desktop notices are re-enabled", async () => {
    await show();
    await choose(MINE);
    await choose(OFF);
    set.mockClear();
    says = "refused";
    await choose(ALL);
    expect(set).not.toHaveBeenCalled();
    expect(chosen()).toBe(OFF);
    expect(words()).toContain(L("ui.pushCard.systemRefused"));
  });

  it("doesn't say it is on when the computer refused the last one", async () => {
    kept = "all";
    says = "refused";
    await noticeArrived({ id: "n1", note }, undefined);
    await show();
    expect(words()).toContain(L("ui.pushCard.systemRefused"));
  });

  it("is chosen where the computer doesn't say", async () => {
    says = "unknown";
    await show();
    await choose(ALL);
    expect(chosen()).toBe(ALL);
  });

  it("says that an app from before shows none", async () => {
    Object.assign(window, { tucanoDesktop: { notify() {} } });
    await show();
    expect(words()).toContain(L("ui.pushCard.outdated"));
    expect(document.querySelector('[role="radio"]')).toBeNull();
  });

  it("says the language again on opening, and nothing when it is told of nothing", async () => {
    await refreshPush();
    expect(set).not.toHaveBeenCalled();
    kept = "mine";
    await refreshPush();
    expect(set).toHaveBeenCalledExactlyOnceWith({
      desktop: true,
      lang: "pt",
      level: "mine",
    });
    expect(tell).not.toHaveBeenCalled();
  });

  it("shows what comes, says it took it, and leaves out what is being read", async () => {
    await noticeArrived({ id: "n1", note }, undefined);
    expect(tell).toHaveBeenCalledExactlyOnceWith(note);
    front = true;
    await noticeArrived({ id: "n2", note }, "c1");
    expect(tell).toHaveBeenCalledOnce();
    // Another conversation is on screen, or this one is behind another window.
    await noticeArrived({ id: "n3", note }, "c2");
    front = false;
    await noticeArrived({ id: "n4", note }, "c1");
    expect(tell).toHaveBeenCalledTimes(3);
    expect(taken.mock.calls).toStrictEqual([["n1"], ["n2"], ["n3"], ["n4"]]);
  });

  it("says again that it took one when that was lost on the way", async () => {
    vi.useFakeTimers();
    try {
      away = true;
      await noticeArrived({ id: "n1", note }, undefined);
      await vi.advanceTimersByTimeAsync(2000);
      expect(taken).toHaveBeenCalledTimes(2);
      away = false;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(taken.mock.calls).toStrictEqual([["n1"], ["n1"], ["n1"]]);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(taken).toHaveBeenCalledTimes(3);
      // It was shown once.
      expect(tell).toHaveBeenCalledOnce();
    } finally {
      away = false;
      vi.useRealTimers();
    }
  });
});

describe("on opening the app", () => {
  it("does nothing on a device that never asked", async () => {
    permission = "granted";
    await refreshPush();
    expect(set).not.toHaveBeenCalled();
    expect(worker.register).not.toHaveBeenCalled();
  });

  it("lets go of the browser's address once it is told of nothing", async () => {
    // Another person signed in here, or this device was signed out.
    permission = "granted";
    registered = true;
    subscription = { key: KEY, serial: 90 };
    await refreshPush();
    expect(unsubscribed).toHaveBeenCalledExactlyOnceWith(90);
    expect(set).not.toHaveBeenCalled();
  });

  // Beside another system: where this server has no worker yet, the browser answers with the root's.
  it("leaves alone what another system at the root of the address is told of", async () => {
    permission = "granted";
    registered = true;
    registration.scope = "https://acme.example/";
    subscription = { key: OTHER, serial: 93 };
    await refreshPush();
    expect(unsubscribed).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(worker.register).not.toHaveBeenCalled();
    kept = "mine";
    await show();
    await choose(OFF);
    expect(set).toHaveBeenLastCalledWith({ level: "off" });
    expect(unsubscribed).toHaveBeenCalledExactlyOnceWith(serial);
    expect(serial).not.toBe(93);
  });

  // The server moved from the root into this folder: what it sends would wake the worker of whatever is there now.
  it("takes its notices from the root's worker to its own once the server moved into a folder", async () => {
    permission = "granted";
    registered = true;
    registration.scope = "https://acme.example/";
    subscription = { key: KEY, serial: 94 };
    kept = "mine";
    await refreshPush();
    expect(ask).not.toHaveBeenCalled();
    expect(unsubscribed).not.toHaveBeenCalled();
    expect(worker.register).toHaveBeenCalledExactlyOnceWith("./sw.js");
    expect(set).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        endpoint: `https://push.example/${serial}`,
        level: "mine",
      })
    );
    expect(serial).not.toBe(94);
  });

  it("tells the server the address the browser has now", async () => {
    permission = "granted";
    registered = true;
    kept = "mine";
    subscription = { key: KEY, serial: 91 };
    await refreshPush();
    expect(set).toHaveBeenLastCalledWith(
      expect.objectContaining({
        endpoint: "https://push.example/91",
        level: "mine",
      })
    );
    // Made for another key: this server's messages would never arrive.
    subscription = { key: OTHER, serial: 92 };
    await refreshPush();
    expect(unsubscribed).toHaveBeenCalledExactlyOnceWith(92);
    expect(set).toHaveBeenLastCalledWith(
      expect.objectContaining({
        endpoint: `https://push.example/${serial}`,
        level: "mine",
      })
    );
  });

  it("fails quietly", async () => {
    permission = "granted";
    registered = true;
    kept = "all";
    set.mockRejectedValueOnce(new Error("offline"));
    await expect(refreshPush()).resolves.toBeUndefined();
  });
});
