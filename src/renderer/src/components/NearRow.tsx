// "For you", what is nearly used up: a line that opens where it is seen to, and
// what dismisses it for whoever reads it (LimitsNear.tsx, RoomNear.tsx).
import { useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import { ownClick } from "../repeat-click";
import { toast } from "../store";
import { useLeaving } from "./agent-answer";

export const NearRow = ({
  amount,
  busy,
  onDismiss,
  onOpen,
  what,
}: {
  amount: string;
  busy: boolean;
  onDismiss: () => void;
  onOpen: () => void;
  what: string;
}): ReactNode => {
  const row = useLeaving();
  return (
    <li className="to-read" ref={row}>
      <button className="to-read__open" onClick={onOpen} type="button">
        <span className="limits-near__what">{what}</span>
        <span className="to-read__who muted small">{amount}</span>
      </button>
      <button
        aria-disabled={busy || undefined}
        aria-label={L("ui.limitsNear.dismissOne", { what })}
        className="btn btn--ghost btn--sm"
        onClick={ownClick(onDismiss)}
        type="button"
      >
        {L("ui.limitsNear.dismiss")}
      </button>
    </li>
  );
};

// One dismissal at a time. `stays`: once there was `some`, its place takes the
// focus the last line had, whoever took that away.
export function useDismissal(some: boolean): {
  busy: boolean;
  dismiss: (send: () => Promise<void>) => Promise<void>;
  stays: boolean;
} {
  const [busy, setBusy] = useState(false);
  const [stays, setStays] = useState(some);
  if (some && !stays) {
    setStays(true);
  }
  const dismiss = async (send: () => Promise<void>): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await send();
    } catch {
      toast(L("ui.limitsNear.failed"));
    }
    setBusy(false);
  };
  return { busy, dismiss, stays };
}
