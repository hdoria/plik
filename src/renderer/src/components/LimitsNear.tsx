// "For you", for whoever runs the installation: the month's limits on AI use
// that are near (Inbox.limits, docs/postgres-reports.md#monthly-limit). Each
// opens where the limit is changed, or is dismissed.
import { useState } from "react";
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import type { InboxLimit } from "../../../shared/types";
import { dismissAiLimit, navigate, toast, useStore } from "../store";
import { Place, useLeaving } from "./agent-answer";
import { tokens } from "./ui";

function open({ id, of }: InboxLimit): void {
  if (of === "agent" && id !== undefined) {
    navigate({ id, kind: "agent" });
  } else {
    navigate({ kind: of === "person" ? "people" : "usage" });
  }
}

function says({ limit, name, of, short, used }: InboxLimit): string {
  const whose = name ?? "";
  if (short === true) {
    return of === "installation"
      ? L("ui.limitsNear.shortHere")
      : L("ui.limitsNear.short", { name: whose });
  }
  const percent = Math.min(100, Math.floor((used / limit) * 100));
  return of === "installation"
    ? L("ui.limitsNear.usedHere", { percent })
    : L("ui.limitsNear.used", { name: whose, percent });
}

const Near = ({
  busy,
  near,
  onDismiss,
}: {
  busy: boolean;
  near: InboxLimit;
  onDismiss: () => void;
}): ReactNode => {
  const what = says(near);
  const row = useLeaving();
  return (
    <li className="to-read" ref={row}>
      <button
        className="to-read__open"
        onClick={() => {
          open(near);
        }}
        type="button"
      >
        <span className="limits-near__what">{what}</span>
        <span className="to-read__who muted small">
          {L("ui.limitsNear.amount", {
            limit: tokens(near.limit),
            used: tokens(near.used),
          })}
        </span>
      </button>
      <button
        aria-disabled={busy || undefined}
        aria-label={L("ui.limitsNear.dismissOne", { what })}
        className="btn btn--ghost btn--sm"
        onClick={onDismiss}
        type="button"
      >
        {L("ui.limitsNear.dismiss")}
      </button>
    </li>
  );
};

export const LimitsNear = (): ReactNode => {
  const limits = useStore((s) => s.inbox.limits) ?? [];
  const [busy, setBusy] = useState(false);
  // Without the last one, its place still has the focus its button had.
  const [stays, setStays] = useState(false);
  const dismiss = async (near: InboxLimit): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setStays(true);
    try {
      await dismissAiLimit(near);
    } catch {
      toast(L("ui.limitsNear.failed"));
    }
    setBusy(false);
  };
  if (limits.length === 0 && !stays) {
    return null;
  }
  return (
    <Place name={L("ui.limitsNear.place")}>
      {limits.length > 0 && (
        <>
          <div className="caps-title">
            {L("ui.limitsNear.title", { count: limits.length })}
          </div>
          <ul className="to-read__list">
            {limits.map((near) => (
              <Near
                busy={busy}
                key={`${near.of} ${near.id ?? ""} ${near.limit}`}
                near={near}
                onDismiss={() => {
                  void dismiss(near);
                }}
              />
            ))}
          </ul>
        </>
      )}
    </Place>
  );
};
