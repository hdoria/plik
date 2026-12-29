import { useLayoutEffect, useRef } from 'react';
import { Modal, type ModalProps } from 'react-native';
import { useTabShown } from '../app/Nav';
import { Cover, Finger, Standing } from '../core/Standing';

/** When the finger of a tap went down, wherever it is in the app (`followsFinger`, in Standing.ts). */
export const finger = new Finger();

const cover = new Cover();
const bar = new Cover();

/** Something that was over the screen is gone, and what was under it is in sight again. */
const uncovered = (): void => cover.left(performance.now());

/**
 * What covers the whole screen while it is `open`, for what is under it to know when it is gone. That counts as it leaves,
 * and not at the next drawing: the tap may be waiting.
 */
export const useCovers = (open: boolean): void => useLayoutEffect(() => (open ? uncovered : undefined), [open]);

/** As far apart as Android takes two taps for a double one. */
const DOUBLE_TAP = 100;

/**
 * The bar on top of a window is gone, by itself or by a tap on it. It went only down to `bottom`: a tap further down, and
 * not the second one of a double tap on it, was meant for what is there, which was in sight all along.
 */
export const barGone = (bottom: number): void => bar.left(performance.now(), bottom + DOUBLE_TAP);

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
  standing.seen(among, performance.now());
  // The screen it is in is kept, unseen, under another one and in a tab not shown. The other may go by itself.
  const above = useRef(new Cover()).current;
  const shown = useTabShown();
  useLayoutEffect(() => (shown ? undefined : () => above.left(performance.now())), [shown, above]);
  return () => {
    const tap = finger.tapped(performance.now());
    return standing.takes(tap, place) && above.takes(tap) && cover.takes(tap) && bar.takes(tap, finger.y);
  };
}
