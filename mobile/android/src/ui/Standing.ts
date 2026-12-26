import { useRef } from 'react';
import { useStoreRef } from '../app/Store';
import { Finger, Standing } from '../core/Standing';
import { t } from './L10n';

const finger = new Finger();

/**
 * For the view around the whole app: the sheets' touches pass by it too. A touch and `performance.now()` count from the
 * same start, and the finger goes up here only after the tap was handled.
 */
export const followsFinger = {
  onTouchStartCapture: (e: { nativeEvent: { timestamp: number } }): void => finger.down(e.nativeEvent.timestamp),
  onTouchEnd: (): void => finger.up(),
  onTouchCancel: (): void => finger.up(),
  // One that was on something that left the screen goes up unheard. A click comes with no finger, and by here first.
  onClickCapture: (): void => finger.up(),
};

/**
 * Whether a tap was meant for this card; one that was not is said to have done nothing. `among`: what it is in a list
 * with, so a tap meant for the one that was in its place decides nothing.
 */
export function useStanding(among: string): () => boolean {
  const store = useStoreRef();
  const standing = useRef(new Standing()).current;
  standing.seen(among, performance.now());
  return () => {
    if (standing.takes(finger.tapped(performance.now()))) return true;
    store.tell(t('Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.'), false, true);
    return false;
  };
}
