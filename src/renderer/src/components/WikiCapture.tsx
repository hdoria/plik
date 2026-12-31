import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { confirmDialog } from "../confirm";
import { pressOnce } from "../held-key";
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

async function confirmCapture(
  name: string,
  stillCurrent: () => boolean
): Promise<boolean> {
  if (!stillCurrent()) {
    return false;
  }
  // Keep every setting change, including one that is undone before React renders.
  let valid = true;
  const stop = subscribe(() => {
    valid &&= stillCurrent();
  });
  try {
    const confirmed = await confirmDialog({
      body: L("ui.wiki.captureBody"),
      confirm: L("ui.wiki.captureConfirm"),
      title: L("ui.wiki.captureQuestion", { name }),
    });
    return confirmed && valid;
  } finally {
    stop();
  }
}

export function WikiCapture({ id }: { id: string }): ReactNode {
  const [busy, setBusy] = useState(false);
  // The same, known at once: a second press may come before the page is drawn again.
  const isBusy = useRef(false);
  const conv = useStore((s) => s.conversations.find((c) => c.id === id));
  const admin = useStore(reportAdmin);
  const on = conv?.wikiCapture === true;
  if (
    conv?.kind !== "channel" ||
    conv.pair === true ||
    conv.people ||
    conv.archived === true ||
    !(on || admin)
  ) {
    return null;
  }
  const label = on ? L("ui.wiki.disable") : L("ui.wiki.enable");
  const change = async (): Promise<void> => {
    const revision = conversationRevision(id);
    const { you } = getState();
    const current = (expected?: boolean): boolean => {
      const state = getState();
      return (
        !state.coreDown &&
        window.tucano.isSignedOut?.() !== true &&
        state.you === you &&
        reportAdmin(state) &&
        conversationRevision(id) === revision &&
        state.conversations.some(
          (c) =>
            c.id === id &&
            c.name === conv.name &&
            !c.people &&
            c.archived !== true &&
            (expected === undefined || (c.wikiCapture === true) === expected)
        )
      );
    };
    try {
      if (!on && !(await confirmCapture(conv.name, () => current(on)))) {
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
    <div className="row small">
      {on && <span role="status">{L("ui.wiki.capture")}</span>}
      {/* While it is asked and saved it does nothing, and still holds the keyboard's
          place: a `disabled` one loses it, and the question couldn't give it back. */}
      {admin && (
        <button
          aria-disabled={busy || undefined}
          className="btn btn--ghost btn--sm"
          onClick={submit}
          onKeyDown={pressOnce}
          type="button"
        >
          {label}
        </button>
      )}
    </div>
  );
}
