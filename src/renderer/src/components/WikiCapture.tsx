import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { L } from "../../../shared/lang";
import type { Conversation } from "../../../shared/types";
import { answerQuestion, confirmDialog, questionNow } from "../confirm";
import type { Ask } from "../confirm";
import { pressOnce } from "../held-key";
import { goesByItself } from "../keep-keyboard";
import { callWithTimeout } from "../rpc";
import { RpcRejection } from "../rpc-errors";
import {
  conversationRevision,
  getState,
  reportAdmin,
  rereadWikiCapture,
  subscribe,
  toast,
  useStore,
} from "../store";

// A press this soon after the question closed by itself was on its way to it.
const TOO_SOON_MS = 700;

// The last one asked closes, if it is still open. One that something else asked stays.
const withdraw = ({ current }: RefObject<Ask | null>): void => {
  if (current !== null) {
    answerQuestion(current, false);
  }
};

async function confirmCapture(
  name: string,
  { isHere, isSame }: { isHere: () => boolean; isSame: () => boolean },
  questionRef: RefObject<Ask | null>
): Promise<boolean> {
  if (!isSame()) {
    return false;
  }
  // Keep every setting change, including one that is undone before React renders.
  let valid = true;
  const stop = subscribe(() => {
    valid &&= isSame();
    // Nobody is left to agree to what can no longer be done.
    if (!valid) {
      withdraw(questionRef);
    }
  });
  try {
    const answer = confirmDialog({
      body: L("ui.wiki.captureBody"),
      confirm: L("ui.wiki.captureConfirm"),
      title: L("ui.wiki.captureQuestion", { name }),
    });
    questionRef.current = questionNow();
    const agreed = await answer;
    // When the button went too, the page shows why.
    if (!valid && isHere()) {
      toast(L("ui.wiki.captureChanged"));
      // The button has the keyboard again, and may turn off by now what someone else has
      // just turned on. Until then it does nothing.
      // oxlint-disable-next-line promise/avoid-new -- a timer has no promise of its own
      await new Promise((resolve) => {
        setTimeout(resolve, TOO_SOON_MS);
      });
    }
    return agreed && valid;
  } finally {
    stop();
  }
}

export function WikiCapture({ id }: { id: string }): ReactNode {
  const [busy, setBusy] = useState(false);
  // The same, known at once: a second press may come before the page is drawn again.
  const isBusy = useRef(false);
  // The last one asked before turning it on.
  const questionRef = useRef<Ask | null>(null);
  const conv = useStore((s) => s.conversations.find((c) => c.id === id));
  const admin = useStore(reportAdmin);
  const on = conv?.wikiCapture === true;
  const isOpenChannel =
    conv?.kind === "channel" &&
    conv.pair !== true &&
    !conv.people &&
    conv.archived !== true;
  const hasButton = isOpenChannel && admin;
  // What the button asked closes as it goes: by itself, as when someone else changes the
  // role of whoever is here, or with the channel, as when someone deletes it. The window
  // is drawn away only after that: what looks for the keyboard as either goes finds it.
  useLayoutEffect(
    () => (): void => {
      if (hasButton) {
        withdraw(questionRef);
      }
    },
    [hasButton]
  );
  if (!isOpenChannel || !(on || admin)) {
    return null;
  }
  const label = on ? L("ui.wiki.disable") : L("ui.wiki.enable");
  const change = async (): Promise<void> => {
    const revision = conversationRevision(id);
    const { you } = getState();
    const channel = (): Conversation | undefined => {
      const state = getState();
      return !state.coreDown &&
        window.tucano.isSignedOut?.() !== true &&
        state.you === you &&
        reportAdmin(state) &&
        conversationRevision(id) === revision
        ? state.conversations.find(
            (c) => c.id === id && !c.people && c.archived !== true
          )
        : undefined;
    };
    const current = (expected?: boolean): boolean => {
      const now = channel();
      return (
        now?.name === conv.name &&
        (expected === undefined || (now.wikiCapture === true) === expected)
      );
    };
    try {
      if (
        !on &&
        !(await confirmCapture(
          conv.name,
          {
            isHere: () => channel() !== undefined,
            isSame: () => current(on),
          },
          questionRef
        ))
      ) {
        return;
      }
      if (current(on)) {
        await callWithTimeout(15_000, "setWikiCapture", {
          conversationId: id,
          on: !on,
        });
      }
    } catch (error) {
      if (!current()) {
        return;
      }
      if (error instanceof RpcRejection) {
        toast(error.message);
      } else {
        const saved = await rereadWikiCapture(id).catch(() => null);
        if (current() && saved !== !on) {
          toast(L("ui.wiki.captureUnknown"));
        }
      }
    }
  };
  const submit = (): void => {
    if (isBusy.current) {
      return;
    }
    isBusy.current = true;
    setBusy(true);
    void change().finally(() => {
      isBusy.current = false;
      setBusy(false);
    });
  };
  return (
    <div className="row row--wrap small wiki-capture">
      {on && <span role="status">{L("ui.wiki.capture")}</span>}
      {/* While it is asked and saved it does nothing, and still holds the keyboard's
          place: a `disabled` one loses it, and the question couldn't give it back. */}
      {admin && (
        <button
          aria-disabled={busy || undefined}
          className="btn btn--ghost btn--sm"
          onClick={submit}
          onKeyDown={pressOnce}
          ref={goesByItself}
          type="button"
        >
          {label}
        </button>
      )}
    </div>
  );
}
