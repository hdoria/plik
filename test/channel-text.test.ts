import { expect, test } from "vitest";

import { saved, shown, toSave, typed } from "../src/renderer/src/channel-text";
import type { TextEdit } from "../src/renderer/src/channel-text";

// The same cases as in the phone apps, in ChannelText.test.ts (Android) and ChannelTextTests.swift (iPhone).

// The field of a channel called `team`, with each of these typed in it, one after the other.
const over = (...texts: string[]): TextEdit => {
  let edit: TextEdit;
  for (const text of texts) {
    edit = typed(edit, text, "team");
  }
  return edit;
};

test("follows what someone else writes with nothing typed, and sends nothing", () => {
  expect(shown(undefined, "team")).toBe("team");
  expect(shown(undefined, "sales")).toBe("sales");
  expect(toSave(undefined, "sales")).toBeUndefined();
});

test("keeps what the person typed, whatever someone else writes, and the last one to save stands", () => {
  const mine = over("teams", " deals ");
  expect(shown(mine, "team")).toBe(" deals ");
  expect(shown(mine, "sales")).toBe(" deals ");
  expect(toSave(mine, "team")).toBe("deals");
  expect(toSave(mine, "sales")).toBe("deals");
  // Someone else wrote the same: it already is as asked.
  expect(toSave(mine, "deals")).toBeUndefined();
});

test("takes a field left empty as a change: that is how a topic goes away", () => {
  expect(shown(over(""), "team")).toBe("");
  expect(toSave(over(""), "team")).toBe("");
  expect(toSave(over("   "), "team")).toBe("");
});

test("has nothing to save once typed back to what it was, and follows again", () => {
  expect(over("teams", "team")).toBeUndefined();
  expect(toSave(over(" team "), "team")).toBeUndefined();
});

test("leaves someone else's text where it was typed back after they changed it, and doesn't jump meanwhile", () => {
  const back = typed(over("teams"), "team", "sales");
  expect(shown(back, "sales")).toBe("team");
  expect(toSave(back, "sales")).toBeUndefined();
  // On the way to something else, it is only another letter gone.
  expect(toSave(typed(back, "tea", "sales"), "sales")).toBe("tea");
});

test("takes the text from before, typed over what someone else wrote, as a change like any other", () => {
  expect(
    toSave(typed(typed(undefined, "sale", "sales"), "team", "sales"), "sales")
  ).toBe("team");
});

test("is empty before the channel is here, and sends nothing of what then comes", () => {
  expect(shown(undefined, "")).toBe("");
  expect(toSave(undefined, "team")).toBeUndefined();
  expect(
    toSave(typed(typed(undefined, "x", ""), "", ""), "team")
  ).toBeUndefined();
});

test("leaves what someone else wrote after the server took it, when the person saves again", () => {
  const taken = saved(over("Our deals"), "Our deals");
  expect(shown(taken, "our-deals")).toBe("Our deals");
  expect(toSave(taken, "our-deals")).toBeUndefined();
  expect(toSave(taken, "sales")).toBeUndefined();
  expect(toSave(typed(taken, "Our deal", "sales"), "sales")).toBe("Our deal");
  // Typed while the answer was on its way: that wasn't taken yet.
  expect(toSave(saved(over("deals", "deals 2"), "deals"), "deals")).toBe(
    "deals 2"
  );
  expect(saved(undefined, "deals")).toBeUndefined();
});
