// The four buttons that restart the desktop app into its new version, for a browser to press their keys
// (test/restart-enter-browser.test.ts): the note at the sidebar's foot and the settings, and the same two in Leve. `at` is
// the one on the page. The app is a list of what it was asked.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import {
  NewVersionCard,
  VersionRow,
} from "../../src/renderer/src/components/leve/NewVersion";
import {
  UpdateNote,
  UpdateSettings,
} from "../../src/renderer/src/components/Update";
import { setLang } from "../../src/shared/lang";
import type { UpdateState } from "../../src/shared/types";

const PLACES: Record<string, () => ReactNode> = {
  "leve-card": NewVersionCard,
  "leve-settings": VersionRow,
  note: UpdateNote,
  settings: UpdateSettings,
};
const Place = PLACES[new URLSearchParams(location.search).get("at") ?? ""];

let hear: ((state: UpdateState) => void) | undefined;
const restart = {
  asked: 0,
  // What the app says of its new version from now on.
  tell: (state: UpdateState): void => {
    hear?.(state);
  },
};
export type RestartEnter = typeof restart;
Object.assign(window, {
  restart,
  tucano: {
    installUpdate: (): void => {
      restart.asked += 1;
    },
    onUpdate: (tell: typeof hear): void => {
      hear = tell;
    },
    updateState: async (): Promise<UpdateState> =>
      await Promise.resolve({
        next: "2.0.0",
        status: "ready",
        version: "1.0.0",
      }),
  },
});

setLang("en");
const host = document.querySelector("#root");
if (host && Place) {
  createRoot(host).render(
    <>
      <button id="before" type="button">
        Before
      </button>
      <Place />
    </>
  );
}
