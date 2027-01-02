// The page's access ended: a message takes the place of the app without asking
// it (src/server/web-shim.ts). It is closed here before that, or a camera and a
// microphone would stay on with nothing on screen to turn them off.
import type { Root } from "react-dom/client";

import { forgetAgentEdits } from "./agent-edits";
import { forgetAskedEmails } from "./asked-email";
import { closeCalls } from "./call-room";
import { forgetComposerDrafts } from "./composer-drafts";
import { forgetChanges } from "./file-change";
import { forgetFormDrafts } from "./form-drafts";
import { forgetUnconfirmed } from "./made-once";
import { forgetMessageEdits } from "./own-messages";
import { forgetProposalCards } from "./proposal-cards";
import { forgetProposalDrafts } from "./proposal-drafts";
import { forgetPlaces } from "./reading-places";
import { forgetSearch } from "./search-results";
import { forgetToDoSaves } from "./to-do-saves";
import { forgetUnsavedWiki } from "./wiki-unsaved";

export const closeWithAccess = (root: Pick<Root, "unmount">): void => {
  window.addEventListener(
    "tucano:signed-out",
    () => {
      // Whoever opens this browser next doesn't find what was written in it, nor
      // where it was being read.
      forgetAgentEdits();
      forgetAskedEmails();
      forgetComposerDrafts();
      forgetChanges();
      forgetFormDrafts();
      forgetMessageEdits();
      forgetPlaces();
      forgetProposalCards();
      forgetProposalDrafts();
      forgetSearch();
      forgetToDoSaves();
      forgetUnconfirmed();
      forgetUnsavedWiki();
      root.unmount();
      void closeCalls();
    },
    { once: true }
  );
};
