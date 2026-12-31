// Who has an agent's desktop, by the rules alone (docs/adr/0021).
import { describe, expect, it } from "vitest";

import {
  acts,
  begin,
  FIRST,
  sees,
  settle,
  whyOpen,
} from "../src/core/desk-control";
import type { Ask, Control } from "../src/core/desk-control";

const began = (now: Control, ask: Ask) => {
  const on = begin(now, ask);
  if (typeof on === "string") {
    throw new TypeError(on);
  }
  return on;
};
const after = (now: Control, ask: Ask): Control =>
  settle(began(now, ask).control, true);

const held = after(FIRST, { do: "take", personId: "ana" });
const hidden = after(held, { do: "hide" });

describe("an agent's desktop, by its turns", () => {
  it("is seen by whoever may, until somebody takes it", () => {
    expect(sees(FIRST, "bia", 1)).toBeTruthy();
    expect(acts(FIRST, "bia", 1)).toBeFalsy();
    const { control, fresh } = began(FIRST, { do: "take", personId: "ana" });
    expect(fresh).toBeFalsy();
    // On its way, it is nobody's.
    for (const turn of [1, 2]) {
      expect(sees(control, "ana", turn)).toBeFalsy();
      expect(sees(control, "bia", turn)).toBeFalsy();
      expect(acts(control, "ana", turn)).toBeFalsy();
    }
    expect(sees(held, "ana", 2)).toBeTruthy();
    expect(acts(held, "ana", 2)).toBeTruthy();
    expect(sees(held, "bia", 2)).toBeFalsy();
    // What was of the turn before.
    expect(acts(held, "ana", 1)).toBeFalsy();
  });

  it("goes to one of two who take it, and from nobody who has it", () => {
    const { control } = began(FIRST, { do: "take", personId: "ana" });
    expect(begin(control, { do: "take", personId: "bia" })).toBe("busy");
    expect(begin(held, { do: "take", personId: "bia" })).toBe("busy");
  });

  it("is as it was when what was asked is refused at the end", () => {
    const { control } = began(FIRST, { do: "take", personId: "ana" });
    const back = settle(control, false);
    expect(back).toStrictEqual({ standing: { is: "shown" }, turn: 2 });
    const { control: taking } = began(hidden, { do: "take", personId: "bia" });
    expect(settle(taking, false).standing).toStrictEqual({ is: "hidden" });
  });

  it("is shown again only when given back or cleared", () => {
    const back = { clean: false, do: "return", personId: "ana" } as const;
    expect(began(held, { ...back, turn: 2 }).fresh).toBeFalsy();
    expect(began(held, { ...back, clean: true, turn: 2 }).fresh).toBeTruthy();
    expect(begin(held, { ...back, turn: 1 })).toBe("changed");
    expect(begin(held, { ...back, personId: "bia", turn: 2 })).toBe("changed");
    const shown = after(held, { ...back, turn: 2 });
    expect(sees(shown, "bia", 3)).toBeTruthy();

    // Hidden from the start, whoever had it included.
    const { control } = began(held, { do: "hide" });
    expect(control.standing).toStrictEqual({ is: "hidden" });
    expect(sees(hidden, "ana", 3)).toBeFalsy();
    expect(sees(hidden, "bia", 3)).toBeFalsy();
    expect(begin(hidden, { ...back, turn: 3 })).toBe("changed");
    // Whoever takes it finds it as it was left.
    expect(began(hidden, { do: "take", personId: "bia" }).fresh).toBeFalsy();
    const cleared = began(hidden, { do: "clear", turn: 3 });
    expect(cleared.fresh).toBeTruthy();
    expect(sees(settle(cleared.control, true), "ana", 4)).toBeTruthy();
    expect(begin(held, { do: "clear", turn: 2 })).toBe("changed");
  });

  it("loses nothing to a page that is behind", () => {
    expect(begin(hidden, { do: "clear", turn: 2 })).toBe("changed");
    expect(whyOpen(hidden, "bia", 2)).toBe("changed");
    expect(whyOpen(hidden, "bia", 3)).toBeUndefined();
    expect(whyOpen(held, "ana", 1)).toBe("changed");
    expect(whyOpen(held, "ana", 2)).toBeUndefined();
    expect(whyOpen(held, "bia", 2)).toBe("busy");
    const { control } = began(held, { do: "hide" });
    expect(whyOpen(control, "ana", control.turn)).toBe("busy");
  });
});
