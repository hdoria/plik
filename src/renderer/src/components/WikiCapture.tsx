import { useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { confirmDialog } from "../confirm";
import { callWithTimeout } from "../rpc";
import { RpcRejection } from "../rpc-errors";
import {
  conversationRevision,
  getState,
  reportAdmin,
  rereadWikiCapture,
  toast,
  useStore,
} from "../store";

export function WikiCapture({ id }: { id: string }): ReactNode {
  const [busy, setBusy] = useState(false);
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
    const current = (): boolean => {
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
            c.archived !== true
        )
      );
    };
    try {
      if (
        !on &&
        !(await confirmDialog({
          body: L("ui.wiki.captureBody"),
          confirm: L("ui.wiki.captureConfirm"),
          title: L("ui.wiki.captureQuestion", { name: conv.name }),
        }))
      ) {
        return;
      }
      // A live update can change the setting and change it back while the
      // confirmation is open. Only send from the channel version shown then.
      if (current() && getState().conversations.includes(conv)) {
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
    setBusy(true);
    void change().finally(() => {
      setBusy(false);
    });
  };
  return (
    <div className="row small">
      {on && <span role="status">{L("ui.wiki.capture")}</span>}
      {admin && (
        <button
          className="btn btn--ghost btn--sm"
          disabled={busy}
          onClick={submit}
          type="button"
        >
          {label}
        </button>
      )}
    </div>
  );
}
