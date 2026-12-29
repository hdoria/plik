import { useLayoutEffect, useRef } from 'react';
import { Modal, type ModalProps } from 'react-native';
import { Cover, Finger, Standing } from '../core/Standing';

/** When the finger of a tap went down, wherever it is in the app (`followsFinger`, in Standing.ts). */
export const finger = new Finger();

const cover = new Cover();

/** Something that was over the screen is gone, and what was under it is in sight again. */
export const uncovered = (): void => cover.left(performance.now());

/**
 * A window of its own over the app: all that opens over the screen is one, for what was under it to know when it is gone.
 * That counts as the window leaves, and not at the next drawing: the tap may be waiting.
 */
export function Over(props: ModalProps) {
  const open = props.visible !== false;
  useLayoutEffect(() => (open ? uncovered : undefined), [open]);
  return <Modal {...props} />;
}

/**
 * Whether a tap was meant for this: it has been there, as it is and in sight, since before the finger went down. `among`:
 * what it is in a list with, or what it says. `place`: of `usePlace`.
 */
export function useSettled(among: string, place?: Standing): () => boolean {
  const standing = useRef(new Standing()).current;
  standing.seen(among, performance.now());
  return () => {
    const tap = finger.tapped(performance.now());
    return standing.takes(tap, place) && cover.takes(tap);
  };
}
