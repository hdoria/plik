// What a service lets agents do, said before connecting it: every service a
// server reaches has it, in each language, in a line or two.
import { describe, expect, it } from "vitest";

import { abilitiesOf } from "../src/shared/connector-abilities";
import { CATALOG } from "../src/shared/connector-catalog";
import { inLang } from "../src/shared/lang";

const remote = CATALOG.filter((entry) => entry.local === undefined);

// Words, not a message's id, with no full stop at the end.
const FITS = /^\p{Lu}.{10,148}[^.]$/u;

describe("what a service lets agents do", () => {
  it.each(["pt", "en", "tr"])("is said for every service, in %s", (lang) => {
    // By its service, so a failure names the one it is about.
    const wrong = inLang(lang, () =>
      remote.filter(({ id }) => {
        const { reads = "", writes = reads } = abilitiesOf(id) ?? {};
        return ![reads, writes].every((text) => FITS.test(text));
      })
    );
    expect(wrong.map(({ id }) => id)).toStrictEqual([]);
  });

  it("is nothing for a service that isn't in the catalog", () => {
    expect(abilitiesOf("constructor")).toBeUndefined();
  });
});
