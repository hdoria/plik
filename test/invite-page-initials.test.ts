// The initials on the page of an invite (src/server/people.ts): of whoever invites and of each person who is there.
import { expect, test } from "vitest";

import { invitePage } from "../src/server/people";
import {
  brandPageCss,
  contrast,
  defaultBrand,
  ICON_CONTRAST,
  TEXT_CONTRAST,
} from "../src/shared/brand";
import { inLang } from "../src/shared/lang";

// As a server with no brand of its own sends it.
const page = inLang("en", () =>
  invitePage({
    brand: { css: brandPageCss(defaultBrand().theme), name: "Acme" },
    code: "k7Qm",
    info: {
      by: "Eduardo",
      people: [{ name: "Marina", role: "admin" }],
      role: "member",
      team: "Costa & Lima",
    },
    lang: "en",
    owner: "Eduardo",
  })
);

const PANEL = {
  dark: /@media\(prefers-color-scheme:dark\)\{:root\{[^}]*--panel:(?<color>#[\da-f]{6})/u,
  light: /<style>:root\{[^}]*--panel:(?<color>#[\da-f]{6})/u,
};

// Every color that any rule of the page gives an initial's circle, or its letter.
function colorsOf(property: "background" | "color"): string[] {
  const rules = [...page.matchAll(/\.face[^{}]*\{(?<says>[^}]*)\}/gu)];
  return rules
    .flatMap((rule) => (rule.groups?.says ?? "").split(";"))
    .filter((line) => line.startsWith(`${property}:`))
    .map((line) => line.slice(property.length + 1))
    .map((color) => (color === "#fff" ? "#ffffff" : color));
}

test.each(["light", "dark"] as const)(
  "keeps each person's initial readable, and its circle seen on the panel, in the %s theme",
  (theme) => {
    expect(page).toContain(
      '<div class="by"><span class="face" aria-hidden="true">E</span>'
    );
    expect(page).toContain(
      '<div class="who"><span class="face" aria-hidden="true">M</span>'
    );
    const shown = [
      PANEL[theme].exec(page)?.groups?.color ?? "",
      ...colorsOf("background"),
      ...colorsOf("color"),
    ];
    expect(shown.join(" ")).toMatch(/^#[\da-f]{6} #[\da-f]{6} #[\da-f]{6}$/u);
    const [panel = "", circle = "", letter = ""] = shown;
    expect(contrast(letter, circle)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    expect(contrast(circle, panel)).toBeGreaterThanOrEqual(ICON_CONTRAST);
  }
);
