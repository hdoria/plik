import { describe, expect, it } from "vitest";

import cases from "../mobile/form-draft-cases.json";
import { formAction } from "../src/renderer/src/form-drafts";

describe("form save decisions", () => {
  it.each(cases)("$name", ({ result, changed, protectedWindow, action }) => {
    expect(formAction(result, changed, protectedWindow)).toBe(action);
  });
});
