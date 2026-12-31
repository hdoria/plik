// Where an answer takes the person, such as the page they saved. It may come late, with them already somewhere else.
import { onPostgres } from "./served";
import { sessionScope } from "./session";
import {
  getState,
  navigate,
  openingRevision,
  sameView,
  subscribe,
  youPerson,
} from "./store";
import type { State, View } from "./store";

type Arrival = "here" | "away" | "expired";

interface Continuation {
  current: () => boolean;
  finish: (to?: View) => Arrival;
}

/**
 * A late answer can take the person on only while they are still on the same
 * screen. It can still tell someone who left, as long as their access held.
 * Look at the screen rather than what is mounted: a deleted page may be gone
 * before the answer comes. Finish on refusals and cancellations too.
 */
export const goOnFromHere = (
  allowed: (state: State) => boolean
): Continuation => {
  const { view: from, you } = getState();
  const opening = openingRevision();
  const account = sessionScope();
  let stayed = true;
  let expired = false;
  const stop = (): void => {
    expired = true;
    unsubscribe();
    window.removeEventListener("tucano:reloading", stop);
    window.removeEventListener("tucano:signed-out", stop);
  };
  const arrival = (): Arrival => {
    if (expired) {
      return "expired";
    }
    const state = getState();
    if (
      state.you !== you ||
      sessionScope() !== account ||
      openingRevision() !== opening ||
      state.coreDown ||
      window.tucano.isSignedOut?.() === true ||
      (onPostgres() && youPerson(state) === undefined) ||
      !allowed(state)
    ) {
      stop();
      return "expired";
    }
    if (
      stayed &&
      state.view !== from &&
      (state.view === null || !sameView(from, state.view))
    ) {
      stayed = false;
    }
    return stayed ? "here" : "away";
  };
  const unsubscribe = subscribe(() => {
    arrival();
  });
  window.addEventListener("tucano:reloading", stop);
  window.addEventListener("tucano:signed-out", stop);
  return {
    current: () => arrival() !== "expired",
    finish: (to) => {
      const where = arrival();
      stop();
      if (where === "here" && to !== undefined) {
        navigate(to);
      }
      return where;
    },
  };
};
