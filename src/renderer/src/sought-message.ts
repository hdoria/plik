// The message someone came for, from a search or a link, when it is further back than what is here: asked for until an
// answer comes, by the rule of whatever else a list asks for (ask-again.ts). An answer without it settles the question: it
// was deleted, or is not theirs to read.
import { useCallback, useEffect, useState } from "react";
import type { RefObject } from "react";

import { useGone, useLost } from "./return-place";
import { loadOlder } from "./store";

// `id`: the message, while it is not here. `drawn`: the list has messages. While it looks for one, the list is on the screen
// without any too. `mine`: the newest message, when they said it. `chosenAt`: when it was chosen, so that the same one
// chosen again is looked for again.
export function useSought(
  list: RefObject<HTMLElement | null>,
  {
    conversationId,
    drawn,
    id,
    mine,
    chosenAt,
  }: {
    conversationId: string;
    drawn: boolean;
    id: string | undefined;
    mine: string | undefined;
    chosenAt: number | undefined;
  }
): { gone: boolean; leave: () => void; looking: boolean } {
  // The choice they went elsewhere from before it was found, and the one that had its answer.
  const [left, setLeft] = useState<number>();
  const [settled, setSettled] = useState<number>();
  const gone = left !== undefined && left === chosenAt;
  const looking =
    id !== undefined &&
    !gone &&
    (settled === undefined || settled !== chosenAt);
  const leave = useCallback(() => {
    if (looking) {
      setLeft(chosenAt);
    }
  }, [looking, chosenAt]);
  const lost = useLost(list, drawn || looking);
  useGone(list, { looking, mine }, leave);
  useEffect(() => {
    let here = true;
    const ask = async (message: string): Promise<void> => {
      lost.asked();
      const answered = await loadOlder(conversationId, message);
      if (!here) {
        return;
      }
      lost.answered(answered !== false);
      if (answered !== false) {
        setSettled(chosenAt);
      }
    };
    const askNow = (): void => {
      if (looking && id !== undefined) {
        void ask(id);
      }
    };
    const stop = lost.watch(askNow);
    askNow();
    return () => {
      here = false;
      stop();
    };
  }, [conversationId, id, looking, lost, chosenAt]);
  return { gone, leave, looking };
}
