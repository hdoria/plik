// Where each conversation was left, as the browser keeps it: for which server and person, and until when. How the
// screen uses it is in test/conversation-return-ui.test.ts.
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { document } = parseHTML("<!doctype html><html><body></body></html>");
let places: typeof import("../src/renderer/src/reading-places");

// As the browser's: what is kept is a property of it, and what it does is not.
const newStorage = (): Record<string, string> => {
  const kept: Record<string, string> = {};
  const does = {
    getItem: (key: string) => kept[key] ?? null,
    removeItem: (key: string) => {
      Reflect.deleteProperty(kept, key);
    },
    setItem: (key: string, value: string) => {
      kept[key] = value;
    },
  };
  for (const [name, value] of Object.entries(does)) {
    Object.defineProperty(kept, name, { configurable: true, value });
  }
  return kept;
};
let kept = newStorage();
const openAt = (pathname: string): void => {
  vi.stubGlobal("location", { pathname });
};
// What the lists on the screen are told.
let told: unknown[] = [];

const ROOT = "popos.places./ ana.reading";
const OS = "popos.places./os/ ana.reading";

// A list whose first row on the screen is `id`, cut by 10 px, with this much more below the screen.
const listAt = (id: string, below = 500): HTMLElement => {
  const list = document.createElement("div");
  for (const [n, row] of ["above", id, "after"].entries()) {
    const element = document.createElement("div");
    element.dataset.id = row;
    element.textContent = "Words nobody keeps";
    Object.assign(element, {
      getBoundingClientRect: () => ({ bottom: n * 50 - 10, top: n * 50 - 60 }),
    });
    list.append(element);
  }
  Object.defineProperties(list, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { value: 1000 + below },
    scrollTop: { value: 900 },
  });
  return Object.assign(list, {
    getBoundingClientRect: () => ({ bottom: 100, top: 0 }),
  });
};
const keep = (name: string, id = "m1", personId = "ana"): void => {
  places.keepPlace(personId, name, { atOf: () => 7, list: listAt(id) });
};
const chat = (id: string): string => places.placeName(id);

beforeEach(async () => {
  kept = newStorage();
  vi.stubGlobal("localStorage", kept);
  told = [];
  vi.stubGlobal("window", {
    dispatchEvent: ({ detail }: CustomEvent) => told.push(detail),
  });
  openAt("/");
  vi.resetModules();
  places = await import("../src/renderer/src/reading-places");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the places someone stopped reading at", () => {
  it("are kept with what the way back needs, and none of the words", () => {
    keep(chat("c1"));
    expect(places.placeIn("ana", chat("c1"))).toStrictEqual({
      at: 7,
      id: "m1",
      next: "after",
      offset: -10,
    });
    expect(Object.keys(kept)).toStrictEqual([ROOT]);
    expect(kept[ROOT]).not.toContain("Words");
  });

  it("are none at the end, nor of a list that is not drawn", () => {
    keep(chat("c1"));
    const undrawn = listAt("m2");
    Object.defineProperty(undrawn, "clientHeight", { value: 0 });
    places.keepPlace("ana", chat("c1"), { atOf: () => 7, list: undrawn });
    expect(places.placeIn("ana", chat("c1"))?.id).toBe("m1");
    places.keepPlace("ana", chat("c1"), {
      atOf: () => 7,
      list: listAt("m2", 40),
    });
    expect(kept).toStrictEqual({});
  });

  it("are apart for each person and each server of this address", () => {
    keep(chat("c1"));
    expect(places.placeIn("bia", chat("c1"))).toBeUndefined();
    openAt("/os/");
    expect(places.placeIn("ana", chat("c1"))).toBeUndefined();
    keep(chat("c1"), "m2");
    expect(Object.keys(kept).toSorted()).toStrictEqual([ROOT, OS]);
    // Someone else signed in there: only there does Ana's go.
    keep(chat("c1"), "m3", "bia");
    places.openPlaces("bia", [{ id: "c1" }]);
    expect(places.placeIn("bia", chat("c1"))?.id).toBe("m3");
    expect(kept[OS]).toBeUndefined();
    expect(kept[ROOT]).toContain("m1");
  });

  it("are not kept before the page knows whose they are", () => {
    keep(chat("c1"), "m1", "");
    expect(kept).toStrictEqual({});
  });

  it("go with a conversation, and its threads, that the person lost", () => {
    keep(chat("c1"));
    keep(places.placeName("c1", "root"));
    keep(chat("c10"));
    places.forgetConversation("ana", "c1");
    expect(places.placeIn("ana", chat("c1"))).toBeUndefined();
    const thread = places.placeName("c1", "root");
    expect(places.placeIn("ana", thread)).toBeUndefined();
    expect(places.placeIn("ana", chat("c10"))?.id).toBe("m1");
    // Lost while the page was closed.
    places.openPlaces("ana", [{ id: "c2" }]);
    expect(kept).toStrictEqual({});
  });

  it("give way to a notice, there and in its thread alone", () => {
    const [mine, other] = ["mine", "other"].map((r) =>
      places.placeName("c1", r)
    );
    for (const name of [chat("c1"), chat("c2"), mine, other]) {
      keep(name ?? "");
    }
    places.openForNotice("ana", undefined);
    expect(places.placeIn("ana", chat("c1"))?.id).toBe("m1");
    expect(told).toStrictEqual([]);
    places.openForNotice("ana", { conversationId: "c1", threadId: "mine" });
    expect(told).toStrictEqual([mine]);
    const left = [chat("c1"), chat("c2"), mine, other].map(
      (name) => places.placeIn("ana", name ?? "")?.id
    );
    expect(left).toStrictEqual([undefined, "m1", undefined, "m1"]);
  });

  it("all go when the device is signed out, and none comes after", () => {
    keep(chat("c1"));
    kept["popos.places./os/ bia.reading"] = "{}";
    kept.theme = "dark";
    places.forgetPlaces();
    keep(chat("c1"));
    expect(Object.keys(kept)).toStrictEqual(["theme"]);
  });

  it("are the last 40, with the one just left among them", () => {
    for (let n = 0; n < 45; n += 1) {
      keep(chat(`c${n}`));
    }
    keep(chat("c5"), "m2");
    keep(chat("c45"));
    const names = [
      ...(kept[ROOT] ?? "").matchAll(/"(?<name>chat\/\w+)"/gu),
    ].map(({ groups }) => groups?.name);
    expect(names).toHaveLength(40);
    expect(names.slice(-2)).toStrictEqual(["chat/c5", "chat/c45"]);
    expect(names).not.toContain("chat/c6");
  });

  it.each(["not JSON", "null", "[]", "7", '{"chat/c1":{"id":4,"offset":0}}'])(
    "start over from what can't be read: %s",
    (text) => {
      kept[ROOT] = text;
      expect(places.placeIn("ana", chat("c1"))).toBeUndefined();
      keep(chat("c1"));
      expect(places.placeIn("ana", chat("c1"))?.id).toBe("m1");
    }
  );

  it("are the desktop app's own for a workspace, and never a server's page's", async () => {
    const { scopeSession: scope } = await import("../src/renderer/src/session");
    scope("garden", "ana");
    keep(chat("c1"));
    expect(Object.keys(kept)).toStrictEqual(['["garden","ana"]reading']);
    scope(undefined, "");
    expect(places.placeIn("ana", chat("c1"))).toBeUndefined();
  });

  it("are none, without an error, where the browser keeps nothing", () => {
    vi.stubGlobal(
      "localStorage",
      new Proxy(
        {},
        {
          get: () => {
            throw new DOMException("Access is denied", "SecurityError");
          },
        }
      )
    );
    keep(chat("c1"));
    places.openPlaces("ana", []);
    places.forgetConversation("ana", "c1");
    expect(places.placeIn("ana", chat("c1"))).toBeUndefined();
  });
});
