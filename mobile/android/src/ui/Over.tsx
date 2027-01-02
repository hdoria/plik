import { useLayoutEffect, useRef } from 'react';
import { AppState, Modal, type ModalProps } from 'react-native';
import { useTabShown } from '../app/Nav';
import { Cover, Finger, Standing } from '../core/Standing';

/** When the finger of a tap went down, wherever it is in the app (`followsFinger`, in Standing.ts). */
export const finger = new Finger();

const cover = new Cover();
const bar = new Cover();
const system = new Cover();

/** Something that was over the screen is gone, and what was under it is in sight again. */
const uncovered = (): void => cover.left(performance.now());

let covers = 0;

/** Something is over the whole screen now. If the keyboard is up, it is for what the person writes there. */
export const isCovered = (): boolean => covers > 0;

/**
 * What covers the whole screen while it is `open`, for what is under it to know when it is gone. That counts as it leaves,
 * and not at the next drawing: the tap may be waiting.
 */
export const useCovers = (open: boolean): void =>
  useLayoutEffect(() => {
    if (!open) return;
    covers += 1;
    return () => {
      covers -= 1;
      uncovered();
    };
  }, [open]);

/** As far apart as Android takes two taps for a double one. */
const DOUBLE_TAP = 100;

/**
 * The bar on top of a window is gone, by itself or by a tap on it. It went only down to `bottom`: a tap further down, and
 * not the second one of a double tap on it, was meant for what is there, which was in sight all along.
 */
export const barGone = (bottom: number): void => bar.left(performance.now(), bottom + DOUBLE_TAP);

/**
 * Follows what the phone puts over the app, from the app's start: the gallery, the files, a page in the browser, what asks
 * for a permission, or another app. They go at the first tap on them, and say nothing here: only that the app is away and
 * back. A tap may be heard before it is told that it is back, and with the app in two windows that word may not come at all:
 * one that closes says that the app is away. The notifications pulled over the app are no change of state: their only word
 * is `focus`, which also comes and goes with what leaves the screen in sight. Returns what stops it.
 */
export function watchSystemScreens(): () => void {
  const is = (state: typeof AppState.currentState): void => {
    if (state === 'background') system.came(performance.now());
    else system.left(performance.now());
  };
  // The app may be opened again with this still running, and be back before anyone here listens.
  is(AppState.currentState);
  const states = AppState.addEventListener('change', is);
  return () => states.remove();
}

/** A window of its own over the app: all that opens over the screen is one, or says so with `useCovers`. */
export function Over(props: ModalProps) {
  useCovers(props.visible !== false);
  return <Modal {...props} />;
}

/**
 * Whether a tap was meant for this: it has been there, as it is and in sight, since before the finger went down. `among`:
 * what it is in a list with, or what it says. `place`: of `usePlace`.
 */
export function useSettled(among: string, place?: Standing): () => boolean {
  const standing = useRef(new Standing()).current;
  // From when it is drawn, not from when that began: on a slow phone part of the wait would go by with nothing to see.
  useLayoutEffect(() => standing.seen(among, performance.now()), [among, standing]);
  // The screen it is in is kept, unseen, under another one and in a tab not shown. The other may go by itself.
  const above = useRef(new Cover()).current;
  const shown = useTabShown();
  useLayoutEffect(() => (shown ? undefined : () => above.left(performance.now())), [shown, above]);
  return () => {
    const tap = finger.tapped(performance.now());
    return standing.takes(tap, place) && above.takes(tap) && cover.takes(tap) && system.takes(tap) && bar.takes(tap, finger.y);
  };
}
