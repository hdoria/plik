// The list of companies someone signs in to shows each by the first letter of
// its name, and a letter is what is seen as one: a flag was cut in half.
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";

import { parseHTML } from "linkedom";
import { expect, test, vi } from "vitest";

import { DEFAULT_PAGE_BRAND } from "../src/server/brand";
import { choosePage } from "../src/server/cloud-page";

const letterOf = (name: string): string | null | undefined => {
  const res = new ServerResponse(new IncomingMessage(new Socket()));
  const end = vi.spyOn(res, "end");
  choosePage({ brand: DEFAULT_PAGE_BRAND, lang: "en", res }, "selection", [
    { id: "a", name, origin: "https://a.example.com", role: "member" },
  ]);
  const { document } = parseHTML(String(end.mock.lastCall?.[0]));
  return document.querySelector(".space .initial")?.textContent;
};

test.each([
  ["Flores da Ana", "F"],
  ["flores", "f"],
  ["<Flores>", "<"],
  ["🌺 Flores", "🌺"],
  ["🇧🇷 Flores", "🇧🇷"],
  ["👩🏽‍💻 Lia", "👩🏽‍💻"],
  ["", ""],
])("is the first letter of the company's name: %s is %s", (name, letter) => {
  expect(letterOf(name)).toBe(letter);
});
