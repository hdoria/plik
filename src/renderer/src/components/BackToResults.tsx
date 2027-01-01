import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { pressOnce } from "../held-key";
import { goBack, useStore } from "../store";

import "../search-page.css";

// Over what was opened from a result, the way back to them. The app's own way back has no button on the screen: it is a
// shortcut, or the mouse's side button (nav-keys.ts), and the browser's way back leaves the app.
export const BackToResults = (): ReactNode => {
  const isFromResults = useStore(
    (s) =>
      s.navBack.at(-1)?.kind === "search" &&
      (s.view?.kind === "conversation" ||
        s.view?.kind === "documents" ||
        s.view?.kind === "wiki")
  );
  return isFromResults ? (
    <nav className="back-to-results" aria-label={L("ui.searchPage.title")}>
      <button type="button" onKeyDown={pressOnce} onClick={goBack}>
        ‹ {L("ui.searchPage.back")}
      </button>
    </nav>
  ) : null;
};
