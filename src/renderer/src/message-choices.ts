// The choices in a message field that hold for one message alone: files of the
// conversation (conversation-files.ts) and of Documents (chosen-documents.ts),
// the web search (search-choice.ts) and the person's own Documents. The page's
// reload takes them, and none comes back by itself: each lets something go to
// the AI service, and what it reaches may have changed. What comes back is which
// ones there were, for the field to say so (composer-drafts.ts): the kind of
// choice, never which file.
import { useLayoutEffect } from "react";

import { L, locale } from "../../shared/lang";

const LABELS = {
  documents: "ui.chosenDocuments.open",
  files: "ui.conversationFiles.open",
  personalDocs: "ui.agentKnowledge.sharePersonal",
  searchWeb: "ui.postgresAgents.searchWeb",
} as const;
export type MessageChoice = keyof typeof LABELS;
const CHOICES: readonly MessageChoice[] = [
  "files",
  "documents",
  "searchWeb",
  "personalDocs",
];

export const NO_CHOICES: readonly MessageChoice[] = [];

// Those that the tab says there were, each once: nothing, unless it is a list of
// them.
export const choicesOf = (kept: unknown): readonly MessageChoice[] =>
  Array.isArray(kept)
    ? CHOICES.filter((choice) => kept.includes(choice))
    : NO_CHOICES;

// Lost, with these ticked since. Files, of either place, and the search never go
// together, so whoever ticks one of the two has chosen between them.
export const stillLost = (
  lost: readonly MessageChoice[],
  ticked: readonly MessageChoice[]
): readonly MessageChoice[] => {
  const settled = new Set(ticked);
  if (ticked.includes("searchWeb")) {
    settled.add("documents").add("files");
  }
  if (ticked.includes("documents") || ticked.includes("files")) {
    settled.add("searchWeb");
  }
  return lost.filter((choice) => !settled.has(choice));
};

// What each one is called in the field, for a sentence.
export const choiceNames = (choices: readonly MessageChoice[]): string =>
  new Intl.ListFormat(locale(), { type: "conjunction" }).format(
    choices.map((choice) => `“${L(LABELS[choice])}”`)
  );

// Tells the draft what is ticked in the field that shows it, as it changes: when
// the page goes there is no time to ask.
export const useTicked = (
  draft: { setTicked: (ticked: readonly MessageChoice[]) => void },
  { documents, files, personalDocs, searchWeb }: Record<MessageChoice, boolean>
): void => {
  useLayoutEffect(() => {
    draft.setTicked(
      choicesOf([
        documents && "documents",
        files && "files",
        searchWeb && "searchWeb",
        personalDocs && "personalDocs",
      ])
    );
    return () => {
      draft.setTicked(NO_CHOICES);
    };
  }, [documents, draft, files, searchWeb, personalDocs]);
};
