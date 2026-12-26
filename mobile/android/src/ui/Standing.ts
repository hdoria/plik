import { useRef } from 'react';
import { useStoreRef } from '../app/Store';
import { Standing } from '../core/Standing';
import { t } from './L10n';

/**
 * Whether a tap was meant for this card; one that was not is said to have done nothing. `among`: what it is in a list
 * with, so a tap meant for the one that was in its place decides nothing.
 */
export function useStanding(among: string): () => boolean {
  const store = useStoreRef();
  const standing = useRef(new Standing()).current;
  standing.seen(among, performance.now());
  return () => {
    if (standing.takes(performance.now())) return true;
    store.tell(t('Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.'), false, true);
    return false;
  };
}
