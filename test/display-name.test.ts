// The rule for a name that people read (src/shared/product.ts): a server's, the
// product's and a company's own app's.
import { describe, expect, it } from "vitest";

import { DISPLAY_NAME, displayNameProblem } from "../src/shared/product";

const problemOf = (name: string): string | undefined =>
  displayNameProblem(name, "name", 40);

describe("a name with something that doesn't show", () => {
  it.each([
    ["alone, so the name is blank", "\u3164", "U+3164"],
    ["in the middle", "Acme\u3164Works", "U+3164"],
    ["at the end", "Acme\u3164", "U+3164"],
    ["alone, that joins letters", "\u034F", "U+034F"],
    ["in the middle, that joins letters", "Ac\u034Fme", "U+034F"],
    ["that asks for another drawing", "葛\u{E0100}飾", "U+E0100"],
    ["alone, that is a blank by its number", "\u{13441}", "U+13441"],
    ["at the end, that is a blank by its number", "Acme\u{13442}", "U+13442"],
    ["that tells how to draw the others", "Acme\u2D7FWorks", "U+2D7F"],
    ["that was refused before too", "Acme\u200BWorks", "U+200B"],
    ["at the end, where a space would be", "Acme\uFEFF", "U+FEFF"],
    ["more than once", "\u3164A\u034Fc\u3164me", "U+3164, U+034F"],
    ["after 40 letters that show", `${"A".repeat(40)}\u3164`, "U+3164"],
  ])("is refused by its number: %s", (_, name, signs) => {
    expect(problemOf(name)).toBe(
      `name has hidden characters (${signs}): write it again without them`
    );
    // What the page has is only this (src/server/web-shim.ts).
    expect(name).not.toMatch(DISPLAY_NAME);
  });
});

describe("a name in any writing", () => {
  it.each([
    ["Portuguese", "Açaí & Pão de Ló Ltda."],
    ["Turkish", "Ünal İnşaat (Iğdır)"],
    ["Japanese", "東京がんばるサービス"],
    ["Japanese, without the other drawing", "葛飾"],
    ["Arabic", "شركة النُّور"],
    ["Hindi", "हिन्दी सेवा केंद्र"],
  ])("is accepted, with its accents joined or loose: %s", (_, name) => {
    expect(problemOf(name.normalize("NFC"))).toBeUndefined();
    expect(problemOf(name.normalize("NFD"))).toBeUndefined();
  });

  it("is told of what else is wrong with it, as before", () => {
    expect(problemOf("<b>Acme</b>")).toMatch(/^name has characters outside/u);
    expect(problemOf(" Acme")).toBe("name has spaces at its ends");
    expect(problemOf("")).toBe("name is empty");
    expect(problemOf("A".repeat(41))).toBe("name is longer than 40 characters");
  });
});
