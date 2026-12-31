// "For you", for whoever runs the installation: the month's limits on AI use
// that are near (Inbox.limits, docs/postgres-reports.md#monthly-limit). Each
// opens where the limit is changed, or is dismissed.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import type { InboxLimit } from "../../../shared/types";
import { dismissAiLimit, navigate, useStore } from "../store";
import { Place } from "./agent-answer";
import { NearRow, useDismissal } from "./NearRow";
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

export const LimitsNear = (): ReactNode => {
  const limits = useStore((s) => s.inbox.limits) ?? [];
  const { busy, dismiss, stays } = useDismissal(limits.length > 0);
  if (!stays) {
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
              <NearRow
                amount={L("ui.limitsNear.amount", {
                  limit: tokens(near.limit),
                  used: tokens(near.used),
                })}
                busy={busy}
                key={`${near.of} ${near.id ?? ""} ${near.limit}`}
                onDismiss={() => {
                  void dismiss(async () => {
                    await dismissAiLimit(near);
                  });
                }}
                onOpen={() => {
                  open(near);
                }}
                what={says(near)}
              />
            ))}
          </ul>
        </>
      )}
    </Place>
  );
};
