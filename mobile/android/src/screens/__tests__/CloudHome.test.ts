import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { disk, storage } from "../../app/__tests__/phone";
import { forgetForms, protectedForms } from "../../app/Secrets";
import { FormDrafts } from "../../core/FormDrafts";
import { brand, spaceName } from "../../app/Brand";
import { Servers } from "../../app/Servers";
import { NO_CONTACT } from "../../core/Contact";
import { Http } from "../../core/Http";
import { Home } from "../Home";
import { clearScreen, onScreen } from "./onScreen";

const vault = vi.hoisted(() => new Map<string, string>());
vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./onScreen")).hooks,
}));
vi.mock("react-native", () => {
  const move = () => ({ start: () => {}, stop: () => {} });
  const listener = () => ({ remove: () => {} });
  return {
    ActivityIndicator: "ActivityIndicator",
    Animated: {
      Value: class {
        interpolate = () => 0;
        setValue = () => {};
      },
      View: "Animated.View",
      spring: move,
      timing: move,
    },
    AppState: { addEventListener: listener },
    BackHandler: { addEventListener: listener },
    Easing: { bezier: () => 0 },
    Keyboard: { dismiss: () => {} },
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Platform: { OS: "android" },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Text: "Text",
    View: "View",
    useWindowDimensions: () => ({ height: 780, width: 390 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
}));
vi.mock(
  "@react-native-async-storage/async-storage",
  async () => await import("../../app/__tests__/phone")
);
vi.mock("expo-crypto", async () => await import("../../app/__tests__/phone"));
vi.mock(
  "expo-localization",
  async () => await import("../../app/__tests__/phone")
);
vi.mock(
  "expo-file-system",
  async () => await import("../../app/__tests__/phone")
);
vi.mock("expo-clipboard", () => ({
  hasStringAsync: async () => false,
  addClipboardListener: () => null,
  removeClipboardListener: () => {},
}));
vi.mock("expo-device", () => ({ deviceName: "Test phone" }));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "device",
  setItem: (id: string, value: string) => vault.set(id, value),
  getItem: (id: string) => vault.get(id) ?? null,
  deleteItemAsync: async (id: string) => vault.delete(id),
}));
vi.mock("../../app/ExportFile", () => ({ eraseExports: () => {} }));
vi.mock("../../app/Links", () => ({
  Links: { setAppearance: () => {} },
  useArrived: () => null,
}));
vi.mock("../../app/Notifications", () => ({ useOpening: () => null }));
vi.mock("../../app/Root", () => ({ RootView: "RootView" }));
vi.mock("../../ui/Components", () => ({ AgentFace: "AgentFace" }));
vi.mock("../../ui/Design", () => ({
  BigButton: "BigButton",
  BigField: "BigField",
  Headline: "Headline",
  Icon: "Icon",
  IconTile: "IconTile",
  Icons: {},
  QuietButton: "QuietButton",
  SoftButton: "SoftButton",
}));
vi.mock("../../ui/Scaffolds", () => ({
  Sheet: "Sheet",
  TopBar: "TopBar",
  BarAction: "BarAction",
  useKeyboardHeight: () => 0,
}));
vi.mock("../../ui/Theme", () => ({
  Theme: { agent: () => "" },
  alpha: () => "",
  body: () => ({}),
  display: () => ({}),
  useTheme: () => ({}),
}));
vi.mock("../Join", () => ({ InviteSheet: "InviteSheet" }));
vi.mock("../StartPieces", () => ({
  ProductOnBlob: "ProductOnBlob",
  ProductTile: "ProductTile",
  pullUp: () => ({}),
  reduceMotion: () => true,
}));
vi.mock("../StartScanner", () => ({ StartScanner: "StartScanner" }));

const email = "person@example.org";
const flow = "f".repeat(43);
const selection = "s".repeat(43);
const ticket = "t".repeat(43);
const first = "p_" + "a".repeat(43);
const second = "p_" + "b".repeat(43);
const west = {
  id: "west",
  origin: "https://west.plik.chat",
  name: "West",
  role: "admin",
};
const east = {
  id: "east",
  origin: "https://east.plik.chat",
  name: "East",
  role: "member",
};
const answers = [
  { server: "popos", name: "Plik", email: true, cloud: true },
  { email, expiresIn: 600, resendIn: 60, flow },
  { selection, spaces: [west, east] },
  { ticket },
  { key: first },
  { ticket },
  { key: second },
];

beforeEach(() => {
  vi.stubGlobal("__DEV__", false);
  clearScreen();
  storage.clear();
  disk.clear();
  vault.clear();
});
afterEach(() => {
  onScreen(null);
  Http.setDefault(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("signs in from Welcome, saves two spaces securely, switches after restart and keeps the other ways in", async () => {
  const replies = [...answers];
  Http.setDefault({
    request: async () => ({
      status: 200,
      text: JSON.stringify(replies.shift()),
      type: "application/json",
      bytes: new Uint8Array(),
    }),
    stream: () => Promise.reject(new Error("not a stream")),
  });
  let servers = await Servers.load();
  const home = () => onScreen(createElement(Home, { servers }));
  const button = (title: string) =>
    home().find((piece) => piece.props.title === title)?.props;
  const enter = (typed: string) =>
    home()
      .find((piece) => piece.type === "BigField")
      ?.props.onValueChange?.(typed);
  const settle = async () => {
    home();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return home();
  };
  await settle();
  expect(button("Tenho um convite ou link")).toBeDefined();
  button("Entrar com e-mail")?.onClick?.();
  enter(email);
  button("Receber código")?.onClick?.();
  await settle();
  enter("123 456");
  button("Entrar")?.onClick?.();
  const choices = await settle();
  expect(
    choices.filter((p) => p.type === "Text").map((p) => p.props.children)
  ).toEqual(["West", "west.plik.chat", "East", "east.plik.chat"]);
  button("Adicionar")?.onClick?.();
  await settle();
  expect(button("Abrir conta salva")).toBeDefined();
  button("Abrir")?.onClick?.();
  await settle();
  expect(home().find((p) => p.type === "RootView")?.props).toMatchObject({
    token: second,
  });
  expect(new Set(vault.values())).toEqual(new Set([first, second]));
  for (const secret of [
    email,
    flow,
    selection,
    ticket,
    first,
    second,
    "123456",
  ]) {
    expect([...storage.values()].join("")).not.toContain(secret);
  }
  onScreen(null);
  servers = await Servers.load();
  await settle();
  const active = home().find((p) => p.type === "RootView")?.props as {
    token: string;
    switchServer: () => void;
  };
  expect(active.token).toBe(second);
  const old = servers.at(west.origin);
  if (!old) throw new Error("missing space");
  await brand.renew(old.id, async () => ({
    name: "Server identity",
    contact: NO_CONTACT,
  }));
  const here = servers.at(east.origin)!;
  const forms = protectedForms(here.id);
  forms.write("pending");
  active.switchServer();
  expect(forms.read()).toBe("pending");
  expect(button("Entrar com e-mail")).toBeDefined();
  expect(button("Ler QR code")).toBeDefined();
  expect(button("Colar link")).toBeDefined();
  const choose = home()
    .find((p) => p.props.children === "West")
    ?.within.findLast((p) => p.type === "Pressable");
  choose?.props.onPress?.();
  expect(home().find((p) => p.type === "RootView")?.props).toMatchObject({
    token: first,
  });
  expect(forms.read()).toBe("");
  expect(await servers.addSpace(west, second)).toBe(false);
  const existing = servers.at(west.origin);
  if (!existing) throw new Error("missing space");
  expect(servers.token(existing)).toBe(first);
  servers.forget(existing);
  expect(spaceName(existing.id)).toBeNull();
  expect([...vault.values()].sort()).toEqual(["", second]);
  expect(replies).toEqual([]);
});

it("tells who has no space yet of the two ways to one, and sends them to no site", async () => {
  const servers = await Servers.load();
  const home = () => onScreen(createElement(Home, { servers }));
  home();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const welcome = home();
  welcome
    .find(({ props }) => props.title?.startsWith("Ainda não tenho"))
    ?.props.onClick?.();
  const sheet = home().filter((piece) =>
    piece.within.some(({ type }) => type === "Sheet")
  );
  expect(
    sheet.flatMap(({ type, props }) => (type === "Text" ? [props.children] : []))
  ).toEqual([
    "Na nuvem",
    "Toque em Entrar com e-mail e use o endereço confirmado no seu espaço.",
    "No seu computador ou servidor",
    expect.stringContaining("Aí é só ler o QR."),
  ]);
  // Nothing to tap but the × that closes it.
  expect(
    sheet.flatMap(({ props }) =>
      props.onPress || props.onClick ? [props.accessibilityLabel] : []
    )
  ).toEqual(["Fechar"]);
});

const index = "servers.list";
const oldAccount = { id: "existing", originText: west.origin, pin: null };
const prior = JSON.stringify([oldAccount]);
it("keeps partial records while adding a space, and recovers a readable account later", async () => {
  const damaged = { id: "bad" };
  const hidden = [oldAccount, damaged];
  storage.set(index, JSON.stringify(hidden));
  const getItem = SecureStore.getItem;
  const locked = vi.spyOn(SecureStore, "getItem").mockImplementation((key) => {
    if (key === "server-token.existing") throw new Error("locked");
    return getItem(key);
  });
  const servers = await Servers.load();
  expect(servers.list).toEqual([]);
  expect(await servers.addSpace(west, second)).toBe(false);
  expect(await servers.addSpace(east, second)).toBe(true);
  expect(JSON.parse(storage.get(index) ?? "[]")).toEqual([
    ...hidden,
    ...servers.list,
  ]);
  expect(vault.size).toBe(1);

  locked.mockRestore();
  vault.set("server-token.existing", first);
  const reopened = await Servers.load();
  expect(reopened.list.map((server) => server.origin)).toEqual([
    west.origin,
    east.origin,
  ]);
  const active = reopened.at(east.origin);
  if (!active) throw new Error("missing space");
  reopened.forget(active);
  await vi.waitFor(() =>
    expect(JSON.parse(storage.get(index) ?? "[]")).toEqual([
      damaged,
      oldAccount,
    ])
  );
  expect(vault.get("server-token.existing")).toBe(first);
});

it("can pair again with the space that lost its key", async () => {
  storage.set(index, prior);
  const servers = await Servers.load();
  const repaired = await servers.keep(west.origin, first);
  expect(repaired.id).toBe(oldAccount.id);
  expect(await servers.addSpace(east, second)).toBe(true);
  const restored = await Servers.load();
  expect(restored.list.map((server) => server.origin)).toEqual([
    west.origin,
    east.origin,
  ]);
  expect(restored.token(repaired)).toBe(first);
});

it("does not duplicate a restored account if its first write failed", async () => {
  storage.set(index, prior);
  const servers = await Servers.load();
  const write = vi
    .spyOn(AsyncStorage, "setItem")
    .mockRejectedValueOnce(new Error("full"));
  const repaired = await servers.keep(west.origin, first);
  expect(repaired.id).toBe(oldAccount.id);
  expect(await servers.addSpace(east, second)).toBe(true);
  expect(write.mock.calls.filter(([key]) => key === index)).toHaveLength(2);
  expect((await Servers.load()).list.map((server) => server.origin)).toEqual([
    west.origin,
    east.origin,
  ]);
});

it("re-pairs with the original id when forgetting and saving both fail", async () => {
  storage.set(index, prior);
  vault.set("server-token.existing", first);
  const servers = await Servers.load();
  const original = servers.at(west.origin);
  if (!original) throw new Error("missing space");
  const setItem = AsyncStorage.setItem;
  const write = vi.spyOn(AsyncStorage, "setItem").mockImplementation(
    (key, value) =>
      key === index ? Promise.reject(new Error("full")) : setItem(key, value)
  );
  let finishDeletion = () => {};
  const pendingDeletion = new Promise<void>((resolve) => {
    finishDeletion = resolve;
  });
  vi.spyOn(SecureStore, "deleteItemAsync").mockImplementationOnce(async (key) => {
    await pendingDeletion;
    vault.delete(key);
  });

  servers.forget(original);
  const rePair = servers.keep(west.origin, second);
  expect(vault.get("server-token.existing")).toBe(first);
  finishDeletion();
  const repaired = await rePair;
  expect(repaired.id).toBe(original.id);
  await vi.waitFor(() =>
    expect(write.mock.calls.filter(([key]) => key === index)).toHaveLength(2)
  );
  expect(storage.get(index)).toBe(prior);
  const reopened = await Servers.load();
  expect(reopened.at(west.origin)?.id).toBe(original.id);
  expect(reopened.token(repaired)).toBe(second);
});

it("signs in by email again when a forgotten space is still in storage", async () => {
  storage.set(index, prior);
  vault.set("server-token.existing", first);
  const servers = await Servers.load();
  const original = servers.at(west.origin);
  if (!original) throw new Error("missing space");
  const setItem = AsyncStorage.setItem;
  let failures = 2;
  vi.spyOn(AsyncStorage, "setItem").mockImplementation((key, value) => {
    if (key === index && failures > 0) {
      failures--;
      return Promise.reject(new Error("full"));
    }
    return setItem(key, value);
  });
  servers.forget(original);

  // The new key must not open the old record while its replacement is unsaved.
  expect(await servers.addSpace(west, second)).toBe(false);
  expect(storage.get(index)).toBe(prior);
  expect((await Servers.load()).list).toEqual([]);
  expect(vault.size).toBe(0);

  const reloaded = await Servers.load();
  expect(await reloaded.addSpace(west, second)).toBe(true);
  const [added] = (await Servers.load()).list;
  expect(added?.origin).toBe(west.origin);
  expect(added?.id).not.toBe(original.id);
  expect(JSON.parse(storage.get(index) ?? "[]")).toEqual([added]);
  expect([...vault.values()]).toEqual([second]);
});

it.each(["broken", "{}"])(
  "archives a corrupt index once and keeps new spaces after reload",
  async (text) => {
    storage.set(index, text);
    const servers = await Servers.load();
    expect(await servers.addSpace(east, second)).toBe(true);
    expect(await servers.addSpace(west, first)).toBe(true);
    const copies = [...storage].filter(([key]) =>
      key.startsWith("servers.list.unreadable.")
    );
    expect(copies.map(([, value]) => value)).toEqual([text]);
    expect((await Servers.load()).list).toEqual(servers.list);
  }
);

it("leaves the corrupt index in place if its backup fails", async () => {
  storage.set(index, "broken");
  const servers = await Servers.load();
  vi.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("full"));
  expect(await servers.addSpace(west, first)).toBe(false);
  expect(storage.get(index)).toBe("broken");
  expect(vault.size).toBe(0);
});

it("never treats a failed read as a fresh phone", async () => {
  storage.set(index, prior);
  vi.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(
    new Error("unavailable")
  );
  const servers = await Servers.load();
  expect(await servers.addSpace(east, second)).toBe(false);
  expect(storage.get(index)).toBe(prior);
  expect(vault.size).toBe(0);
});

it("does not replace an account added after loading the list", async () => {
  const servers = await Servers.load();
  storage.set(index, prior);
  expect(await servers.addSpace(east, second)).toBe(false);
  expect(storage.get(index)).toBe(prior);
  expect(vault.size).toBe(0);
});

it("waits for durable storage, removing the new key if writing fails", async () => {
  const servers = await Servers.load();
  vi.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("full"));
  expect(await servers.addSpace(east, second)).toBe(false);
  expect(servers.list).toEqual([]);
  expect(storage.has(index)).toBe(false);
  expect(vault.size).toBe(0);
});

it.each(["logout", "revocation", "revoked at startup", "forget"])(
  "invalidates a locked secure draft on %s before delayed deletion, without affecting another session",
  async (reason) => {
    const warn = vi.fn();
    let access = true;
    const open = () => {
      const forms = new FormDrafts(
        { serves: () => false, request: async () => null },
        protectedForms("west"),
        undefined,
        warn,
        () => access
      );
      forms.open("west/account");
      return forms;
    };
    const forms = open();
    const words = {
      kind: "skill" as const, name: "review", body: "Private words", description: "Review", agents: [],
    };
    forms.form("skill", null).send(words, crypto.randomUUID());
    protectedForms("east").write("Other private words");
    const blocked = vi.spyOn(SecureStore, "setItem").mockImplementation(() => {
      throw new Error("Locked");
    });
    const deleting = Promise.withResolvers<void>();
    const remove = vi.spyOn(SecureStore, "deleteItemAsync").mockImplementation(async (key) => {
      await deleting.promise;
      vault.delete(key);
    });
    if (reason === "logout") forms.clear();
    else if (reason === "forget") forgetForms("west");
    else {
      access = false;
      if (reason === "revoked at startup") expect(open().has("skill", null)).toBe(false);
      else forms.review();
    }
    expect(warn).not.toHaveBeenCalled();
    expect([...disk.values()]).toEqual([expect.stringMatching(/^[a-f0-9-]{36}$/i)]);
    access = true;
    blocked.mockRestore();
    const next = open();
    expect(next.has("skill", null)).toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
    const newer = { ...words, body: "Replacement words" };
    next.form("skill", null).send(newer, crypto.randomUUID());
    deleting.resolve();
    await Promise.all(remove.mock.results.map((call) => call.value));
    expect(open().form("skill", null).get()?.current).toEqual(newer);
    expect(protectedForms("east").read()).toBe("Other private words");
    expect([...disk.values()].join("")).not.toMatch(/words|review|account/i);
    expect([...vault.values()].join("")).not.toContain("Private words");
  }
);

it.each(["skill", "routine"])(
  "keeps another pending form after losing only one %s with secure writes blocked",
  (lost) => {
    const warn = vi.fn();
    let revoked = false;
    const open = () => {
      const drafts = new FormDrafts(
        { serves: () => false, request: async () => null },
        protectedForms("west"), undefined, warn,
        (kind, target) => !revoked || (lost === "skill" ? kind !== "skill" : target !== "removed")
      );
      drafts.open("west/account");
      return drafts;
    };
    const drafts = open();
    const routine = {
      kind: "routine" as const, name: "Review", agentId: "agent", prompt: "Preserved private words",
      place: "channel", days: [1], model: null, once: false, time: 600, enabled: true,
    };
    drafts.form("routine", "kept").send(routine, null);
    if (lost === "skill") {
      drafts.form("skill", null).send({
        kind: "skill", name: "review", body: "Removed words", description: "Review", agents: [],
      }, crypto.randomUUID());
    } else {
      drafts.form("routine", "removed").send({ ...routine, prompt: "Removed words" }, null);
    }
    const blocked = vi.spyOn(SecureStore, "setItem").mockImplementation(() => {
      throw new Error("Locked");
    });
    revoked = true;
    drafts.review();
    revoked = false;
    const reopened = open();
    expect(reopened.form("routine", "kept").get()?.current).toEqual(routine);
    expect(reopened.has("skill", null)).toBe(false);
    expect(reopened.has("routine", "removed")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect([...disk.values()].join("")).not.toMatch(/words|review|account|agent|channel|kept|removed|routine|skill/i);
    blocked.mockRestore();
    const restored = open();
    expect(restored.has("routine", "kept")).toBe(true);
    expect(restored.has("routine", "removed")).toBe(false);
    expect(restored.has("skill", null)).toBe(false);
    expect(protectedForms("west").read()).not.toContain("Removed words");
  }
);

it("upgrades older pending forms without exposing a revoked edit during a locked restart", () => {
  const store = protectedForms("old");
  const open = (denied: string | null) => {
    const drafts = new FormDrafts(
      { serves: () => false, request: async () => null },
      protectedForms("old"), undefined, undefined,
      (_, target) => !denied || target !== denied
    );
    drafts.open("old/account");
    return drafts;
  };
  const previous = open(null);
  for (const target of ["one", "two"]) {
    previous.form("skill", target).send({
      kind: "skill", name: "review", body: "Private " + target, description: "Review", agents: [],
    }, null);
  }
  const beforeIds = store.read()!.replace(/"localId":"[A-Fa-f0-9-]{36}",/g, "");
  expect(beforeIds).not.toContain("localId");
  store.write(beforeIds);
  const blocked = vi.spyOn(SecureStore, "setItem").mockImplementation(() => {
    throw new Error("Locked");
  });
  expect(open("one").has("skill", "two")).toBe(true);
  expect(open(null).has("skill", "one")).toBe(false);
  expect(open(null).has("skill", "two")).toBe(true);
  blocked.mockRestore();
  expect(open(null).has("skill", "two")).toBe(true);
  expect(store.read()).toContain("localId");
  expect(store.read()).not.toContain("Private one");
  expect(disk.size).toBe(0);
});
