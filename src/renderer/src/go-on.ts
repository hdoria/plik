// Where an answer takes the person, such as the page they saved. It may come late, with them already somewhere else.
import { getState, navigate, sameView, subscribe } from "./store";
import type { View } from "./store";

/**
 * Asked for together with what is waited for. What it gives takes the person on, and says whether it did: not once
 * they left the screen they were on, even if they are back on it, where they may have begun something else.
 *
 * It looks at the screen and not at what is mounted: the wiki's map stays under its pages, and a deleted page may be
 * gone from the screen before the answer to who deleted it.
 */
export const goOnFromHere = (): ((to: View) => boolean) => {
  const from = getState().view;
  let isHere = true;
  // Until they leave: a refused try may be followed by another one from the same screen.
  const stop = subscribe(() => {
    const { view } = getState();
    if (view !== from && (view === null || !sameView(from, view))) {
      isHere = false;
      stop();
    }
  });
  return (to) => {
    stop();
    if (isHere) {
      navigate(to);
    }
    return isHere;
  };
};
