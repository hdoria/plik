// That a routine's run asked for this, on its card (PostgresToolApprovals.tsx): nobody was there, and only whoever saved
// it last may approve it.
import type { ReactNode } from "react";

import { L } from "../../../shared/lang";
import type { ToolProposalView } from "../../../shared/tool-approvals";

export function FromRoutine({
  proposal: { routine, status },
}: {
  proposal: Pick<ToolProposalView, "routine" | "status">;
}): ReactNode {
  return routine === undefined ? null : (
    <p className="approval__why">
      {L(
        status === "pending"
          ? "ui.toolApprovals.fromRoutine"
          : "ui.toolApprovals.cameFromRoutine",
        { name: routine }
      )}
    </p>
  );
}
