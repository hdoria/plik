import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { clearScreen, onScreen } from "../../screens/__tests__/onScreen";
import { brand, loadBrands, useBrandName, useServerBrand } from "../Brand";
import { Help } from "../Help";
import { eraseOffline } from "../Offline";
import type { Store } from "../Store";
import { storage } from "./phone";

/** What each server answers about its name, by its address, when the test lets it. */
const asked = vi.hoisted(
  () => new Map<string, (name: string | null) => void>()
);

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
  readBrandName: async (origin: string) =>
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
const answer = async (id: string, name: string | null): Promise<void> => {
  asked.get(`https://${id}.test`)?.(name);
  await new Promise((done) => {
    setTimeout(done);
  });
};
const ONE = "app:brand-one";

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

test("an e-mail about a problem says the name of the server that is open", async () => {
  expect(decodeURIComponent(Help.contact)).toContain(
    `subject=${brand.product} no Android`
  );
  shown({ id: "one", phase: "live" });
  await answer("one", "Acme Works");
  expect(decodeURIComponent(Help.contact)).toContain(
    "subject=Acme Works no Android"
  );
  const report = Help.report({ id: "m1", text: "Oi" }, "Lia", "acme.test");
  expect(decodeURIComponent(report)).toMatch(
    /subject=Denúncia: uma mensagem em Acme Works&body=[^]*\nServidor: acme\.test\n/u
  );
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
