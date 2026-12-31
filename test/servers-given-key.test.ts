// Whose key a paired server has (src/main/servers.ts): one made for this
// computer ends on the server when the server is forgotten, and one that came
// ready-made in a link, which other devices may use, doesn't.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";

const ELECTRON = "electron";
const ORIGIN = "https://acme.example.com";

interface Cookie {
  domain: string;
  hostOnly: boolean;
  name: string;
  value: string;
}
type Changed = (
  event: unknown,
  cookie: Cookie,
  cause: string,
  isRemoved: boolean
) => void;

const { changes, signOut } = vi.hoisted(() => ({
  changes: [] as Changed[],
  signOut: vi.fn<(origin: string, key: string) => Promise<boolean>>(),
}));
vi.mock(import("../src/main/sign-out"), () => ({ signOut }));
vi.mock(import("../src/main/redeem"), async (original) => ({
  ...(await original()),
  redeemCode: async () => ({ key: "own-key" }),
}));
const nothing = vi.fn<() => void>();
const setCookie = vi.fn<() => Promise<void>>().mockResolvedValue();
const leaveDoor = vi.fn<() => void>();
// The page itself isn't what this is about: a view that holds nothing.
vi.doMock(ELECTRON, () => ({
  WebContentsView: class {
    setBounds = nothing;
    webContents = {
      close: nothing,
      focus: nothing,
      isDestroyed: () => false,
      loadURL: vi.fn<() => Promise<void>>().mockResolvedValue(),
      on: nothing,
      once: nothing,
      setWindowOpenHandler: nothing,
    };
  },
  dialog: { showMessageBox: nothing },
  session: {
    fromPartition: () => ({
      clearStorageData: nothing,
      cookies: {
        on: (_name: string, changed: Changed) => changes.push(changed),
        set: setCookie,
      },
      setDevicePermissionHandler: nothing,
      setPermissionCheckHandler: nothing,
      setDisplayMediaRequestHandler: nothing,
      setPermissionRequestHandler: nothing,
    }),
  },
}));

const { Servers } = await import("../src/main/servers");

let dir = "";
let isSafe = true;
const file = (): string => path.join(dir, "servers.json");
const kept = (): unknown => JSON.parse(readFileSync(file(), "utf-8"));

const servers = () =>
  new Servers({
    changed: nothing,
    dataDir: () => dir,
    leaveDoor,
    seal: (text) => (isSafe ? `sealed:${text}` : null),
    showLocal: nothing,
    unseal: (sealed) => sealed.replace("sealed:", ""),
    window: () => null,
  });

// Someone signs in again on the server's page: a new key, by cookie.
const signInAgain = (value: string): void => {
  for (const changed of changes) {
    changed(
      {},
      { domain: "acme.example.com", hostOnly: true, name: "tucano", value },
      "inserted",
      false
    );
  }
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "popos-given-"));
  writeFileSync(file(), "[]");
  isSafe = true;
  changes.length = 0;
  leaveDoor.mockClear();
  signOut.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

const url = encodeURIComponent(ORIGIN);
const withCode = `popos://connect?url=${url}&code=${"C".repeat(32)}`;
const withKey = `popos://connect?url=${url}&token=shared-key-of-ana`;

describe("the key of a paired server", () => {
  it("adds cloud spaces once, remembers only the last one open and keeps keys out of the menu", async () => {
    const list = servers();
    const space = { id: "oak", name: "Oak", origin: "https://oak.plik.chat" };
    const first = list.addSpace(space, "own-key");
    expect(first).toBeDefined();
    expect(list.addSpace(space, "other-account")).toBeUndefined();
    expect(kept()).toMatchObject([{ token: "sealed:own-key" }]);
    expect(list.windowsMenu()[0]?.label).toBe("Oak · oak.plik.chat");
    expect(JSON.stringify(list.summary())).not.toContain("own-key");
    const second = list.addSpace(
      { id: "elm", name: "Elm", origin: "https://elm.plik.chat" },
      "own-key-2"
    );
    expect(kept()).toHaveLength(2);
    await list.show(first!);
    await list.show(second!);
    expect(
      list
        .list()
        .filter(({ open }) => open === true)
        .map(({ id }) => id)
    ).toStrictEqual([second]);
    await list.forget(first!, false);
    expect(signOut.mock.calls).toStrictEqual([[space.origin, "own-key"]]);
  });

  it("never writes a cloud account when the key store is unavailable", () => {
    const list = servers();
    isSafe = false;
    expect(
      list.addSpace(
        { id: "oak", name: "Oak", origin: "https://oak.plik.chat" },
        "own-key"
      )
    ).toBeUndefined();
    expect(kept()).toStrictEqual([]);
  });

  it("leaves an unreadable account list untouched", () => {
    writeFileSync(file(), "{");
    expect(
      servers().addSpace(
        { id: "oak", name: "Oak", origin: "https://oak.plik.chat" },
        "own-key"
      )
    ).toBeUndefined();
    expect(readFileSync(file(), "utf-8")).toBe("{");
  });

  it("can create the first sealed entry on a fresh computer", () => {
    rmSync(file());
    const list = servers();
    const space = { id: "oak", name: "Oak", origin: "https://oak.plik.chat" };
    expect(list.addSpace(space, "own-key")).toBeDefined();
    expect(kept()).toMatchObject([{ token: "sealed:own-key" }]);
  });

  it("keeps the later choice on screen if the first space takes longer to open", async () => {
    const list = servers();
    const first = list.addSpace(
      { id: "oak", name: "Oak", origin: "https://oak.plik.chat" },
      "one"
    );
    const second = list.addSpace(
      { id: "elm", name: "Elm", origin: "https://elm.plik.chat" },
      "two"
    );
    const gate = deferred<undefined>();
    setCookie.mockReturnValueOnce(gate.promise);
    const opening = list.show(first!);
    await list.show(second!);
    gate.resolve(undefined);
    await opening;
    expect(list.summary().find(({ open }) => open)?.id).toBe(second);
    expect(leaveDoor).toHaveBeenCalledTimes(2);
    await list.forget(second!, false);
    expect(leaveDoor).toHaveBeenCalledTimes(3);
  });

  it("is this computer's own from a code, and ends with the server", async () => {
    const list = servers();
    await expect(list.pair(withCode, false)).resolves.toBe("paired");
    const id = list.list()[0]?.id ?? "";
    await expect(list.forget(id, false)).resolves.toBeTruthy();
    expect(signOut.mock.calls).toStrictEqual([[ORIGIN, "own-key"]]);
  });

  it("may be another device's too from a ready-made link, and stays there", async () => {
    const list = servers();
    await expect(list.pair(withKey, false)).resolves.toBe("paired");
    expect(kept()).toMatchObject([
      { given: true, token: "sealed:shared-key-of-ana" },
    ]);
    const id = list.list()[0]?.id ?? "";
    await expect(list.forget(id, false)).resolves.toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
    expect(kept()).toStrictEqual([]);
  });

  it("is its own again after signing in on the page, or pairing with a code", async () => {
    const list = servers();
    await list.pair(withKey, false);
    signInAgain("page-key");
    expect(list.list()[0]?.token).toBe("sealed:page-key");
    expect(list.list()[0]?.given).toBeUndefined();
    await list.pair(withKey, false);
    expect(list.list()[0]?.given).toBeTruthy();
    await list.pair(withCode, false);
    expect(list.list()[0]?.given).toBeUndefined();
  });

  it("keeps the ready-made one when the new one can't be kept safely", async () => {
    const list = servers();
    await list.pair(withKey, false);
    isSafe = false;
    signInAgain("page-key");
    expect(kept()).toMatchObject([
      { given: true, token: "sealed:shared-key-of-ana" },
    ]);
  });
});
