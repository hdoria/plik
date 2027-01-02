// Where an answer takes the person, such as the page they saved. It may come late, with them already somewhere else.
import { answerScope, getState, navigate, sameView, subscribe } from "./store";
import type { State, View } from "./store";

type Arrival = "here" | "away" | "expired";

interface Continuation {
  current: () => boolean;
  finish: (to?: View) => Arrival;
  // It expired only because the page starts over, with whoever asked still here.
  startsOver: () => boolean;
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
  const { view: from } = getState();
  const scope = answerScope(getState());
  let stayed = true;
  let expired = false;
  let startsOver = false;
  const stop = (): void => {
    expired = true;
    unsubscribe();
  };
  const arrival = (): Arrival => {
    if (expired) {
      return "expired";
    }
    const state = getState();
    if (scope === null || answerScope(state) !== scope || !allowed(state)) {
      startsOver =
        scope !== null &&
        answerScope({ ...state, answersClosed: false }) === scope &&
        allowed(state);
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
    startsOver: () => startsOver,
  };
};
