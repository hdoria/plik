// What someone typed and has not sent or saved, and which proposals they closed or
// decided, which the web page keeps in its tab (`sessionStorage`) through a
// reload. A new one goes on this list: the
// page to sign in and the one of who was removed take every one of them out
// (src/server/forget-texts.ts), as the app does when it hears that the device
// was signed out (src/renderer/src/signed-out.ts).
export const TAB_TEXTS = {
  agentEdits: "tucano-agent-edits",
  drafts: "tucano-drafts",
  formDrafts: "tucano-form-drafts",
  proposalCards: "tucano-proposal-cards",
  proposalDrafts: "tucano-proposal-drafts",
  toDoSaves: "tucano-to-do-saves",
  unsavedEdits: "tucano-unsaved-edits",
  wikiTexts: "tucano-wiki-texts",
} as const;
