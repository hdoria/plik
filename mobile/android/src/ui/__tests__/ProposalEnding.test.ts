import { afterEach, expect, it, vi } from "vitest";

import { L10n } from "../L10n";
import { endingWords } from "../ProposalEnding";

vi.mock("expo-localization", () => ({ getLocales: () => [] }));

afterEach(() => {
  L10n.setLanguage(null);
});

// The agent may have left the channel, or another may answer there, with the person's own access as it was.
it.each([
  ["revokedCreated", "Nada foi criado", "Nothing was created"],
  ["revokedKept", "Nada foi guardado", "Nothing was kept"],
  ["revokedSaved", "Nada foi salvo", "Nothing was saved"],
] as const)("%s says that the person's access or the agent's changed", (ending, pt, en) => {
  L10n.setLanguage("pt");
  expect(endingWords(ending)).toMatch(new RegExp(`^${pt}: o seu acesso, ou o do agente, mudou antes`, "u"));
  L10n.setLanguage("en");
  expect(endingWords(ending)).toMatch(new RegExp(`^${en}: your access, or the agent's, changed before`, "u"));
});
