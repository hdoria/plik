import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { Said } from "../../core/Brand";
import { NO_CONTACT } from "../../core/Contact";
import type { Contact } from "../../core/Contact";
import { clearScreen, onScreen } from "../../screens/__tests__/onScreen";
import {
  brand,
  loadBrands,
  useBrandName,
  useContact,
  useServerBrand,
} from "../Brand";
import { eraseOffline } from "../Offline";
import type { Store } from "../Store";
import { storage } from "./phone";

/** What each server answers about itself, by its address, when the test lets it. */
const asked = vi.hoisted(() => new Map<string, (said: Said | null) => void>());

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock(
  "@react-native-async-storage/async-storage",
  async () => await import("./phone")
);
vi.mock("expo-crypto", async () => await import("./phone"));
vi.mock("expo-file-system", async () => await import("./phone"));
vi.mock("expo-localization", async () => await import("./phone"));
vi.mock("../ExportFile", () => ({ eraseExports: () => null }));
vi.mock("../Links", () => ({ Links: { setAppearance: () => null } }));
vi.mock("../../core/Brand", async (original) => ({
  ...(await original<object>()),
  readBrand: async (origin: string) =>
    await new Promise((answer) => {
      asked.set(origin, answer);
    }),
}));

interface Opened {
  id: string;
  phase: string;
}

/** The app with this server open, or with none: what a screen in it says the name is. */
const shown = (server?: Opened): string => {
  const Name = (): string => useBrandName();
  const Open = ({ id, phase }: Opened): null => {
    useServerBrand({
      phase,
      server: { id, origin: `https://${id}.test` },
      subscribe: () => () => null,
    } as unknown as Store);
    return null;
  };
  onScreen(
    server === undefined
      ? null
      : createElement(Open, { key: server.id, ...server })
  );
  return Name();
};
/** What a screen of this server says of who answers there. */
const answers = (id: string): Contact | null => {
  const Screen = (): Contact | null => useContact(id);
  return Screen();
};
const answer = async (
  id: string,
  name: string,
  contact = NO_CONTACT
): Promise<void> => {
  asked.get(`https://${id}.test`)?.({ contact, name });
  await new Promise((done) => {
    setTimeout(done);
  });
};
const ONE = "app:brand-one";
const HELP: Contact = {
  email: "help@acme.example",
  page: "https://help.acme.example/",
  privacy: "/brand/legal/privacy",
};

beforeEach(() => {
  clearScreen();
  for (const id of ["one", "two"]) {
    brand.erase(id);
    brand.left(id);
  }
  asked.clear();
  storage.clear();
});

test("the product's name is the one in config/product.json", () => {
  const manifest: unknown = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../../../../config/product.json"),
      "utf-8"
    )
  );
  expect(manifest).toMatchObject({ displayName: brand.product });
  expect(shown()).toBe(brand.product);
});

describe("with a server open", () => {
  test("it is asked when its line comes up, and nothing waits for the answer", async () => {
    expect(shown({ id: "one", phase: "opening" })).toBe(brand.product);
    expect(asked.size).toBe(0);
    expect(shown({ id: "one", phase: "live" })).toBe(brand.product);
    await answer("one", "Acme Works");
    expect(shown({ id: "one", phase: "live" })).toBe("Acme Works");
    expect(storage.get(ONE)).toBe("Acme Works");
  });

  test("it is asked again when the line comes back", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works");
    asked.clear();
    shown({ id: "one", phase: "offline" });
    expect(asked.size).toBe(0);
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Labs");
    expect(shown({ id: "one", phase: "live" })).toBe("Acme Labs");
  });

  test("without the network it is the last name it said, once the phone's storage was read", async () => {
    storage.set(ONE, "Acme Works");
    storage.set("app:brand-two", "<b>");
    await loadBrands(["one", "two"]);
    // The app's start waits for this, so it asks no server.
    expect(asked.size).toBe(0);
    expect(shown()).toBe(brand.product);
    expect(shown({ id: "one", phase: "offline" })).toBe("Acme Works");
    expect(shown({ id: "two", phase: "offline" })).toBe(brand.product);
  });

  test("each server has its own, and with none open it is the product's", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works");
    expect(shown({ id: "two", phase: "live" })).toBe(brand.product);
    await answer("two", "Blue Harbor");
    expect(shown({ id: "two", phase: "live" })).toBe("Blue Harbor");
    expect(shown({ id: "one", phase: "offline" })).toBe("Acme Works");
    expect(shown()).toBe(brand.product);
  });
});

describe("who answers on a server", () => {
  test("stays on the phone for when there is no network, and is checked when it is read", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works", HELP);
    expect(answers("one")).toStrictEqual(HELP);
    expect(storage.get("app:contact-one")).toBe(
      '{"legal":{"privacy":"/brand/legal/privacy"},"support":{"email":"help@acme.example","url":"https://help.acme.example/"}}'
    );
    storage.set("app:contact-two", '{"support":{"email":"a@b.example\\n"}}');
    storage.set("app:contact-one", '{"support":{"email":"new@acme.example"}}');
    await loadBrands(["one", "two"]);
    shown({ id: "two", phase: "offline" });
    expect(answers("two")).toStrictEqual(NO_CONTACT);
    shown({ id: "one", phase: "offline" });
    expect(answers("one")).toStrictEqual({
      ...NO_CONTACT,
      email: "new@acme.example",
    });
  });

  test("is unknown for a name kept by an older version of the app", async () => {
    storage.set(ONE, "Acme Works");
    await loadBrands(["one"]);
    expect(shown({ id: "one", phase: "offline" })).toBe("Acme Works");
    expect(answers("one")).toBeNull();
  });

  test("is never shown on another server's screen", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works", HELP);
    shown({ id: "two", phase: "live" });
    expect([answers("one"), answers("two")]).toStrictEqual([
      null,
      null,
    ]);
  });

  test("goes with the access, and doesn't come back with an answer on its way", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works", HELP);
    shown({ id: "one", phase: "offline" });
    shown({ id: "one", phase: "live" });
    eraseOffline("one");
    await answer("one", "Acme Works", HELP);
    expect(answers("one")).toBeNull();
    expect([...storage.keys()]).toStrictEqual([]);
  });
});

describe("a server forgotten", () => {
  test("its name goes from the phone and from the screen", async () => {
    shown({ id: "one", phase: "live" });
    await answer("one", "Acme Works");
    eraseOffline("one");
    expect(storage.has(ONE)).toBe(false);
    expect(brand.name).toBe(brand.product);
    expect(shown({ id: "one", phase: "offline" })).toBe(brand.product);
  });

  test("a name still on its way doesn't come back", async () => {
    shown({ id: "one", phase: "live" });
    eraseOffline("one");
    await answer("one", "Acme Works");
    expect(brand.name).toBe(brand.product);
    expect(storage.has(ONE)).toBe(false);
  });
});
