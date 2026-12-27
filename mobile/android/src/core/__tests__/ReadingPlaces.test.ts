import { beforeEach, describe, expect, it } from "vitest";

import {
  erasePlaces,
  placeName,
  placeOn,
  ReadingPlaces,
} from "../ReadingPlaces";
import type { KeptPlaces, Place } from "../ReadingPlaces";

// What the phone keeps of where each person stopped reading. The iPhone's core has the same cases (ReadingPlacesTests.swift).
const at = (id: string): Place => ({ at: 5, id, next: "after", offset: -10 });
const chat = placeName("c", null);
const thread = placeName("c", "root");
const other = placeName("d", null);

/** The files of the phone, one for each server. */
let phone: Record<string, KeptPlaces | null>;
const open = (person: string | null = "me", server = "s"): ReadingPlaces =>
  new ReadingPlaces(server, {
    kept: JSON.parse(JSON.stringify(phone[server] ?? null)),
    person,
    save: (kept) => {
      phone[server] = kept;
    },
  });
const leave = (places: ReadingPlaces, ...names: string[]): void => {
  for (const name of names) {
    places.keep(places.visit(name), at(name));
  }
};
const kept = (server = "s"): string[] =>
  (phone[server]?.places ?? []).map(([name]) => name);

beforeEach(() => {
  phone = {};
});

describe("the place on the screen", () => {
  const rows = [
    { at: 1, bottom: -20, id: "a", top: -90 },
    { at: 2, bottom: 40, id: "b", top: -20 },
    { at: 3, bottom: 90, id: "c", top: 40 },
  ];

  it("is the first message that shows, how far down it is, when it was said and the one after", () => {
    expect(placeOn(rows, { below: 61, height: 500 })).toStrictEqual({
      at: 2,
      id: "b",
      next: "c",
      offset: -20,
    });
    expect(placeOn(rows.slice(1, 2), { below: 61, height: 500 })).toStrictEqual(
      { at: 2, id: "b", offset: -20 }
    );
  });

  it("is none at the end, and says nothing of a list that isn't drawn", () => {
    expect(placeOn(rows, { below: 60, height: 500 })).toBeNull();
    expect(placeOn(rows, { below: 900, height: 0 })).toBeUndefined();
    expect(placeOn([], { below: 900, height: 500 })).toBeUndefined();
  });
});

describe("the places kept", () => {
  it("are there when the app opens again, and gone for who left at the end", () => {
    leave(open(), chat, thread);
    expect([open().of(chat), open().of(thread)]).toStrictEqual([
      at(chat),
      at(thread),
    ]);
    const places = open();
    places.keep(places.visit(chat), null);
    expect([open().of(chat), open().of(thread)]).toStrictEqual([
      null,
      at(thread),
    ]);
  });

  it("hold nothing but where each one is", () => {
    leave(open(), chat);
    expect(phone.s).toStrictEqual({
      person: "me",
      places: [[chat, { at: 5, id: chat, next: "after", offset: -10 }]],
    });
  });

  it("are the last 40, with the one just left among them", () => {
    const places = open();
    leave(places, ...Array.from({ length: 41 }, (_, n) => `chat/${n}`));
    leave(places, "chat/1", "chat/41");
    expect(kept()).toHaveLength(40);
    expect([open().of("chat/0"), open().of("chat/2")]).toStrictEqual([
      null,
      null,
    ]);
    expect(kept().slice(-2)).toStrictEqual(["chat/1", "chat/41"]);
  });

  it("are apart for each server", () => {
    leave(open(), chat);
    leave(open("me", "t"), other);
    expect([kept("s"), kept("t")]).toStrictEqual([[chat], [other]]);
    erasePlaces("t");
    leave(open(), other);
    expect(kept("s")).toStrictEqual([chat, other]);
  });

  it("are nobody's until the server says who is here, and never another person's", () => {
    leave(open(), chat);
    const unknown = open(null);
    leave(unknown, other);
    expect([unknown.of(chat), kept()]).toStrictEqual([null, [chat]]);
    unknown.opened("me", new Set(["c"]));
    expect(unknown.of(chat)).toStrictEqual(at(chat));
    const theirs = open("pat");
    expect(theirs.of(chat)).toBeNull();
    theirs.opened("pat", new Set(["c", "d"]));
    expect(phone.s).toBeNull();
    leave(theirs, other);
    expect(phone.s).toMatchObject({ person: "pat", places: [[other, {}]] });
  });

  it("take nothing from a list the person before had open", () => {
    const places = open();
    const theirs = places.visit(chat);
    places.opened("pat", new Set(["c"]));
    places.keep(theirs, at("m"));
    expect(kept()).toStrictEqual([]);
  });

  it("go with the conversation the person lost, its threads too, and only them", () => {
    const places = open();
    leave(places, chat, thread, other);
    const still = [places.visit(chat), places.visit(thread)];
    places.forget("c");
    for (const visit of still) {
      places.keep(visit, at("m"));
    }
    expect(kept()).toStrictEqual([other]);
    // Let in again, it is a conversation like the others.
    leave(places, chat);
    expect(kept()).toStrictEqual([other, chat]);
  });

  it("go when the app opens and the conversation was lost meanwhile", () => {
    leave(open(), chat, thread, other);
    open().opened("me", new Set(["d"]));
    expect(kept()).toStrictEqual([other]);
  });

  it("give way to a notice, there and in its thread alone", () => {
    const places = open();
    const another = placeName("c", "another");
    leave(places, chat, thread, another, other);
    places.notice("c", "root");
    expect(kept()).toStrictEqual([another, other]);
    leave(places, thread);
    places.notice("c", null);
    expect(kept()).toStrictEqual([another, other, thread]);
  });

  it("don't come back from a list that closes as the notice opens another", () => {
    const places = open();
    const before = places.visit(chat);
    places.notice("c", null);
    const after = places.visit(chat);
    places.keep(before, at("old"));
    expect(places.of(chat)).toBeNull();
    places.keep(after, at("new"));
    expect(places.of(chat)).toStrictEqual(at("new"));
  });

  it("all go when the phone is signed out, and none comes after", () => {
    const places = open();
    leave(places, chat, other);
    const still = places.visit(chat);
    places.left();
    expect(phone.s).toBeNull();
    places.keep(still, at("late"));
    leave(places, other);
    expect([phone.s, places.of(chat)]).toStrictEqual([null, null]);
    // Someone signs in on the same line.
    places.opened("me", new Set(["c"]));
    places.keep(still, at("late"));
    expect(phone.s).toBeNull();
    leave(places, chat);
    expect(kept()).toStrictEqual([chat]);
  });

  it("don't come back to a server that was forgotten with a list still open", () => {
    const places = open();
    const still = places.visit(chat);
    erasePlaces("s");
    phone = {};
    places.keep(still, at("late"));
    places.opened("me", new Set(["c"]));
    leave(places, chat);
    places.forget("c");
    expect(phone).toStrictEqual({});
    // The same server, added again.
    leave(open(), chat);
    expect(kept()).toStrictEqual([chat]);
  });

  it.each([
    ["nothing", null],
    ["something else", "no"],
    ["places of no one", { places: [[chat, at("m")]] }],
    ["what isn't a list", { person: "me", places: { [chat]: at("m") } }],
    [
      "places that lack something",
      {
        person: "me",
        places: [
          [chat, { at: 1, id: "m" }],
          [chat, { at: null, id: "m", offset: 0 }],
          [chat, { at: 1, id: 7, offset: 0 }],
          [chat, { at: 1, id: "m", next: 7, offset: 0 }],
          [7, at("m")],
          chat,
        ],
      },
    ],
  ])("are none when the phone's file has %s", (_, file) => {
    const places = new ReadingPlaces("s", {
      kept: file,
      person: "me",
      save: () => null,
    });
    expect(places.of(chat)).toBeNull();
  });
});
