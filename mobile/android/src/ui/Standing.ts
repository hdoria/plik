import { useRef } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { type Store, useStoreRef } from '../app/Store';
import { Finger, Standing, Stops } from '../core/Standing';
import { t } from './L10n';

const finger = new Finger();

/** What React Native tells of a touch: `touches` are the fingers still down in that window, a new one included. */
interface Touch { nativeEvent: { touches?: readonly unknown[] } }
const fingersDown = (e?: Touch): number => e?.nativeEvent.touches?.length ?? 0;
const goesUp = (e?: Touch): void => {
  if (fingersDown(e) === 0) finger.up();
};

/**
 * For the view around the whole app: the sheets' touches pass by it too. A touch and `performance.now()` count from the
 * same start, and the finger goes up here only after the tap was handled.
 */
export const followsFinger = {
  onTouchStartCapture: (e: Touch & { nativeEvent: { timestamp: number } }): void => finger.down(e.nativeEvent.timestamp, fingersDown(e) > 1),
  onTouchEnd: goesUp,
  onTouchCancel: goesUp,
  // One that was on something that left the screen goes up unheard. A click comes with no finger, and by here first.
  onClickCapture: (): void => finger.up(),
};

/** Of a tap that was not meant for what is on screen, and so did nothing. */
function ignored(store: Store): false {
  store.tell(t('Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.'), false, true);
  return false;
}

/**
 * Whether a tap was meant for this card; one that was not is said to have done nothing. `among`: what it is in a list
 * with, so a tap meant for the one that was in its place decides nothing. `place`: of `usePlace`.
 */
export function useStanding(among: string, place?: Standing): () => boolean {
  const store = useStoreRef();
  const standing = useRef(new Standing()).current;
  standing.seen(among, performance.now());
  return () => standing.takes(finger.tapped(performance.now()), place) || ignored(store);
}

/** Whether a tap on Stop was meant for that reply; one that was not is said to have done nothing. `among`: the ones on screen. */
export function useStops(among: string): (id: string) => boolean {
  const store = useStoreRef();
  const stops = useRef(new Stops()).current;
  return (id) => stops.takes(id, among, finger.tapped(performance.now())) || ignored(store);
}

/**
 * Where a card over the field is: it goes up and down with all that is under it, as the line of a reply that failed, a
 * photo taken out or the keyboard. It hears of it as it is laid out, not at the next drawing: the tap may be waiting.
 */
export function usePlace(): { place: Standing; onLayout: (e: LayoutChangeEvent) => void } {
  const place = useRef(new Standing()).current;
  return {
    place,
    // Where it ends: it may grow up from there with its buttons where they were.
    onLayout: ({ nativeEvent: { layout } }) => place.seen(String(Math.round(layout.y + layout.height)), performance.now()),
  };
}
