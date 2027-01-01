// What the package of another app has and an import doesn't bring: each kind by the
// names it has there, with what the agent goes without here
// (docs/agent-transfer.md, "From OpenClaw").
import type { ReactNode } from "react";

import type {
  AgentFileOut,
  AgentFilePreview,
} from "../../../shared/agent-transfer";
import { L } from "../../../shared/lang";

const OUT: Record<AgentFileOut["what"], string> = {
  connections: "ui.agentTransfer.out.connections",
  files: "ui.agentTransfer.out.files",
  "first-run": "ui.agentTransfer.out.firstRun",
  plugins: "ui.agentTransfer.out.plugins",
  routines: "ui.agentTransfer.out.routines",
  settings: "ui.agentTransfer.out.settings",
  "skill-parts": "ui.agentTransfer.out.skillParts",
  skills: "ui.agentTransfer.out.skills",
  unknown: "ui.agentTransfer.out.unknown",
};

const namesIn = ({ more = 0, names }: AgentFileOut): string => {
  const all = names.join(", ");
  return more === 0
    ? all
    : L("ui.agentTransfer.out.more", { n: more, names: all });
};

const NONE: never[] = [];

export const Out = ({ out = NONE }: Pick<AgentFilePreview, "out">): ReactNode =>
  out.length > 0 && (
    <section className="note">
      <strong>{L("ui.agentTransfer.out")}</strong>
      <ul className="agent-transfer__list">
        {out.map((one) => (
          <li key={one.what}>{L(OUT[one.what], { names: namesIn(one) })}</li>
        ))}
      </ul>
    </section>
  );
