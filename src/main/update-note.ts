// What the app's own page (connect-page.ts) says of a newer version, words
// included, as a server's page says it (Update.tsx). Only what the person waits
// for or can do something about: with updates off, nothing new or no internet,
// there is nothing to say.
import { IDENTITY } from "../shared/identity";
import { L, locale } from "../shared/lang";
import type { UpdateState } from "../shared/types";

export interface UpdateNote {
  // Where to get it by hand.
  download?: { label: string; url: string };
  // How far it is. Apart from the text, which is read aloud each time it changes.
  progress?: string;
  // What the button that puts it in says.
  restart?: string;
  text: string;
}

const LATEST = "https://github.com/hdoria/popos/releases/latest";
// A company's own app (docs/desktop-client.md) isn't on that page: whoever gave
// it out has the new one.
const isThere = IDENTITY.name === "PopOS";

export function updateNote(state: UpdateState): UpdateNote | null {
  const next = state.next ?? "";
  if (state.status === "downloading") {
    const done = new Intl.NumberFormat(locale(), { style: "percent" });
    return {
      progress: done.format((state.percent ?? 0) / 100),
      text: L("main.updates.downloadingNext", { next }),
    };
  }
  if (state.status === "ready") {
    return {
      restart: L("main.updates.restartAndUpdate"),
      text: L("main.updates.nextIsReady", { next }),
    };
  }
  // Without a newer version it only failed to look, and there is none to get.
  if (
    state.status === "error" &&
    state.errorKind === "other" &&
    state.next !== undefined
  ) {
    return isThere
      ? {
          download: {
            label: L("main.updates.downloadFromReleases"),
            url: LATEST,
          },
          text: L("main.updates.iCouldntUpdateOnMyOwnDownload"),
        }
      : { text: L("main.updates.iCouldntUpdateOnMyOwnAsk") };
  }
  return null;
}
